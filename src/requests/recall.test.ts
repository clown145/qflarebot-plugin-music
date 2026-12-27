import { runCommand } from '@qqbot/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import plugin from '../index.js'
import { fixture, listView } from './testing.js'

describe('选歌有效期与撤回', () => {
  it('安装可重复执行，面板仅配置条数，旧配置也不会改变固定的 60 秒', async () => {
    const legacy = { pageSize: 3, timeoutSeconds: 1 }
    const { ctx, rows, send } = await fixture(legacy)
    await send('歌曲')
    await plugin.hooks!.onInstall!(ctx)
    expect(plugin.defaultConfig).toEqual({ pageSize: 5 })
    expect(Object.keys(plugin.configSchema!.properties!)).toEqual(['pageSize'])
    expect(await rows()).toMatchObject([{ expires_at: 160_000 }])
  })

  it('未满 60 秒不撤回，到期后即使定时任务尚未运行也不能选歌', async () => {
    const { send, recall, resolve, tick, rows } = await fixture()
    const { choices } = listView(await send('曲目'))
    vi.advanceTimersByTime(59_999)
    await tick()
    expect(recall).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    const expired = await send(choices[0]!)
    expect(expired.replies[0]).toMatchObject({ markdown: { content: expect.stringContaining('失效') } })
    expect(resolve).not.toHaveBeenCalled()
    await Promise.all([tick(), tick()])
    expect(recall).toHaveBeenCalledExactlyOnceWith({ scene: 'group', id: 'group' }, 'mock-msg')
    expect(await rows()).toEqual([])
  })

  it('即时撤回和短重试均失败，仍在原截止时间撤回，不能重复选歌', async () => {
    const { send, recall, resolve, ctx, tick, rows } = await fixture()
    const { choices } = listView(await send('曲目'))
    recall.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('timeout'))
    vi.advanceTimersByTime(2000)
    await send(choices[1]!)
    expect(resolve).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(5000)
    await ctx.flushWaitUntil()
    expect(recall).toHaveBeenCalledTimes(2)
    expect(await rows()).toMatchObject([{ menu: null, expires_at: 160_000 }])
    await send(choices[1]!)
    expect(resolve).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(53_000)
    await tick()
    expect(recall).toHaveBeenCalledTimes(3)
    expect(await rows()).toEqual([])
  })

  it('第 59 秒选歌不阻塞语音，跨到期时间的撤回由原请求重试，定时任务不抢占', async () => {
    const { send, ctx, recall, resolve, tick, rows } = await fixture()
    const { choices } = listView(await send('曲目'))
    vi.advanceTimersByTime(59_000)
    const pending = Promise.withResolvers<boolean>()
    recall.mockReturnValueOnce(pending.promise)
    await send(choices[0]!)
    expect(recall).toHaveBeenCalledOnce()
    expect(resolve).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1500)
    await tick()
    expect(recall).toHaveBeenCalledOnce()
    expect(await rows()).toMatchObject([{ menu: null, expires_at: 160_000 }])
    vi.advanceTimersByTime(500)
    pending.resolve(false)
    await vi.advanceTimersByTimeAsync(4999)
    expect(recall).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    await ctx.flushWaitUntil()
    expect(recall).toHaveBeenCalledTimes(2)
    expect(await rows()).toEqual([])
  })

  it('到期撤回失败且时间足够时补一次，最终释放记录', async () => {
    const { send, tick, recall, rows } = await fixture()
    await send('曲目')
    recall.mockResolvedValue(false)
    vi.advanceTimersByTime(61_000)
    const pending = tick()
    await vi.advanceTimersByTimeAsync(5000)
    await pending
    expect(recall).toHaveBeenCalledTimes(2)
    expect(await rows()).toEqual([])
  })

  it('一次定时任务可以跨批撤回 22 个群的列表，每张恰好一次', async () => {
    const { send, tick, recall, rows } = await fixture()
    const groups = Array.from({ length: 22 }, (_, i) => `group-${i}`)
    for (const group of groups) await send('曲目', 'owner', group)
    vi.advanceTimersByTime(60_000)
    await tick()
    expect(recall.mock.calls.map(([target]) => target.id).sort()).toEqual(groups.sort())
    expect(await rows()).toEqual([])
  })

  it('撤回窗口只剩 700 毫秒时，8 张列表都在慢请求返回前发起撤回', async () => {
    const { send, tick, recall, rows } = await fixture()
    for (let i = 0; i < 8; i++) await send('曲目', 'owner', `group-${i}`)
    vi.advanceTimersByTime(119_300)
    recall.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(true), 1000)))
    const pending = tick()
    await vi.advanceTimersByTimeAsync(700)
    expect(recall).toHaveBeenCalledTimes(8)
    await vi.advanceTimersByTimeAsync(300)
    await pending
    expect(await rows()).toEqual([])
  })

  it('已超窗的记录按数量记入日志，不占用当前可撤回的名额', async () => {
    const { send, ctx, tick, recall, rows } = await fixture()
    const warn = vi.spyOn(ctx.logger, 'warn')
    for (let i = 0; i < 20; i++) await send('旧曲')
    await ctx.db.run('UPDATE {lists} SET message_id = ?', 'obsolete')
    vi.advanceTimersByTime(61_000)
    await send('新曲')
    vi.advanceTimersByTime(60_000)
    await tick()
    expect(recall).toHaveBeenCalledExactlyOnceWith({ scene: 'group', id: 'group' }, 'mock-msg')
    expect(warn).toHaveBeenCalledWith('列表已超过撤回时限', { count: 20 })
    expect(await rows()).toEqual([])
  })

  it('单聊撤回使用该会话的目标，另一个机器人的定时任务不会领取', async () => {
    const { send, tick, recall, ctx } = await fixture()
    await runCommand(plugin, '点歌', '单聊', { ctx, session: { scene: 'c2c', targetId: 'private' } })
    await send('群聊')
    await ctx.db.run('UPDATE {lists} SET bot_id = ? WHERE scene = ?', 'other', 'group')
    vi.advanceTimersByTime(70_000)
    await tick()
    expect(recall).toHaveBeenCalledExactlyOnceWith({ scene: 'c2c', id: 'private' }, 'mock-msg')
  })
})
