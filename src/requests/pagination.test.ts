import { createMockSession } from '@qqbot/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import { turnPage } from './search.js'
import { fixture, listView } from './testing.js'

describe('翻页', () => {
  it('按配置分页，登记新消息后再撤回旧消息，重置有效期', async () => {
    const { send, turn, ctx, search, recall, resolve, rows } = await fixture({ pageSize: 3 })
    const { choices, token } = listView(await send('一个 歌名'))
    expect(choices).toHaveLength(3)
    await ctx.db.run('UPDATE {lists} SET message_id = ?', 'old')
    vi.advanceTimersByTime(1000)
    const { session } = await turn(token)
    expect(session.acks).toEqual([0])
    expect(search).toHaveBeenLastCalledWith('一个 歌名', 3, 3, ctx.logger)
    const next = listView(session)
    expect(next.content).toContain('曲目 4')
    expect(next.buttons.map(b => b.id)).toEqual(['music_prev', 'music_next'])
    expect(recall).toHaveBeenCalledExactlyOnceWith({ scene: 'group', id: 'group' }, 'old')
    await ctx.flushWaitUntil()
    expect(await rows()).toMatchObject([{ message_id: 'mock-msg', expires_at: 161_000 }])
    await send(choices[0]!)
    expect(resolve).not.toHaveBeenCalled()
    const back = await turn(next.token, 'music_prev')
    expect(listView(back.session).content).toContain('曲目 1')
  })

  it.each(['查询失败', '新页为空', '读取失败', '登记失败'])('%s 后仍能选择原页', async failure => {
    const { ctx, send, turn, search, resolve, recall } = await fixture()
    const { token, choices } = listView(await send('曲目'))
    const error = new Error('offline')
    if (failure === '查询失败') search.mockRejectedValueOnce(error)
    if (failure === '新页为空') search.mockResolvedValueOnce({ songs: [], hasNext: false })
    if (failure === '读取失败') vi.spyOn(ctx.db, 'first').mockRejectedValueOnce(error)
    if (failure === '登记失败') vi.spyOn(ctx.db, 'batch').mockRejectedValueOnce(error)
    const { session } = await turn(token)
    expect(session.replies.at(-1)).toMatchObject({ markdown: { content: expect.any(String) } })
    expect(session.recalled).toEqual(failure === '登记失败' ? ['mock-msg'] : [])
    expect(recall).not.toHaveBeenCalled()
    await send(choices[2]!)
    expect(resolve).toHaveBeenCalledExactlyOnceWith('102')
  })

  it('翻页连续两次要求验证时保留原页，发起人仍可选歌', async () => {
    const { send, turn, search, recall, resolve } = await fixture()
    const { token, choices } = listView(await send('海滨小城'))
    search.mockRestore()
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ code: -462 }))
    const pending = turn(token)
    await vi.advanceTimersByTimeAsync(1000)
    const { session } = await pending
    expect(request).toHaveBeenCalledTimes(2)
    expect(session.acks).toEqual([0])
    expect(session.replies).toMatchObject([{ markdown: { content: expect.stringContaining('安全验证（-462）') } }])
    expect(recall).not.toHaveBeenCalled()
    await send(choices[0]!)
    expect(resolve).toHaveBeenCalledExactlyOnceWith('100')
  })

  it('新消息被 QQ 拒绝时不撤回旧页', async () => {
    const { send, ctx, recall, resolve } = await fixture()
    const { token, choices } = listView(await send('曲目'))
    const session = createMockSession({ userId: 'owner', targetId: 'group', interaction: { buttonData: token } })
    vi.spyOn(session, 'reply').mockResolvedValue({ ok: false, status: 500, raw: null })
    const result = await turnPage(1)({
      session, ctx, interaction: session.interaction!, buttonId: 'music_next', buttonData: token,
    })
    expect(result).toMatchObject({ markdown: { content: expect.stringContaining('发送失败') } })
    expect(recall).not.toHaveBeenCalled()
    await send(choices[0]!)
    expect(resolve).toHaveBeenCalledOnce()
  })

  it('换页时原页被选中，只清理未生效的新消息', async () => {
    const { send, search, turn, resolve, rows, ctx } = await fixture()
    const { token, choices } = listView(await send('曲目'))
    search.mockImplementationOnce(async () => {
      await send(choices[0]!)
      return { songs: [{ id: '555', title: '新曲', artist: '歌手' }], hasNext: false }
    })
    const { session } = await turn(token)
    await ctx.flushWaitUntil()
    expect(session.recalled).toEqual(['mock-msg'])
    expect(await rows()).toEqual([])
    expect(resolve).toHaveBeenCalledOnce()
  })
})
