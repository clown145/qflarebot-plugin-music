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

  it('搜索期间原页被选中，搜索结束后不再发新列表', async () => {
    const { send, search, turn, resolve, rows, ctx } = await fixture()
    const { token, choices } = listView(await send('曲目'))
    search.mockImplementationOnce(async () => {
      await send(choices[0]!)
      return { songs: [{ id: '555', title: '新曲', artist: '歌手' }], hasNext: false }
    })
    const { session } = await turn(token)
    await ctx.flushWaitUntil()
    expect(session.replies).toEqual([{ markdown: { content: expect.stringContaining('失效') } }])
    expect(session.recalled).toEqual([])
    expect(await rows()).toEqual([])
    expect(resolve).toHaveBeenCalledOnce()
  })

  it('翻页搜索因 -462 重试跨过截止时间，不发送已失效的下一页', async () => {
    const { send, turn, search, rows } = await fixture()
    const { token } = listView(await send('曲目'))
    search.mockRestore()
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ code: -462 }))
      .mockResolvedValueOnce(Response.json({ code: 200, result: { songs: [{ id: 200, name: '新曲' }] } }))
    vi.advanceTimersByTime(59_500)
    const pending = turn(token)
    await vi.advanceTimersByTimeAsync(1000)
    const { session } = await pending
    expect(session.replies).toEqual([{ markdown: { content: expect.stringContaining('失效') } }])
    expect(session.recalled).toEqual([])
    expect(await rows()).toHaveLength(1)
  })

  it('三次同时翻页只发一张新列表，旧页只撤回一次', async () => {
    const { send, turn, recall, rows, ctx } = await fixture()
    const { token } = listView(await send('曲目'))
    const clicks = await Promise.all([turn(token), turn(token), turn(token)])
    await ctx.flushWaitUntil()
    const messages = clicks.flatMap(({ session }) => session.replies)
    expect(messages.filter(msg => typeof msg !== 'string' && msg.markdown?.content?.includes('第 2 页'))).toHaveLength(1)
    expect(clicks.flatMap(({ session }) => session.recalled)).toEqual([])
    expect(recall).toHaveBeenCalledOnce()
    expect(await rows()).toHaveLength(1)
  })

  it('发出新页后原页过期，未登记的新页撤回失败也有独立补偿任务', async () => {
    const { send, ctx, recall, rows, tick } = await fixture()
    const { token } = listView(await send('曲目'))
    const session = createMockSession({ userId: 'owner', targetId: 'group', interaction: { buttonData: token } })
    vi.advanceTimersByTime(59_500)
    vi.spyOn(session, 'reply').mockImplementation(async () => {
      vi.advanceTimersByTime(1000)
      return { ok: true, status: 200, raw: {}, messageId: 'late' }
    })
    const direct = vi.spyOn(session, 'recall').mockResolvedValue(false)
    recall.mockResolvedValueOnce(false)
    await turnPage(1)({ session, ctx, interaction: session.interaction!, buttonId: 'music_next', buttonData: token })
    expect(direct).toHaveBeenCalledExactlyOnceWith('late')
    expect(await rows()).toMatchObject([{ message_id: 'mock-msg' }, { message_id: 'late', menu: null }])
    await vi.advanceTimersByTimeAsync(5000)
    await ctx.flushWaitUntil()
    expect(recall).toHaveBeenCalledExactlyOnceWith({ scene: 'group', id: 'group' }, 'late')
    await tick()
    vi.advanceTimersByTime(55_000)
    await tick()
    expect(recall.mock.calls.map(([, id]) => id)).toEqual(['late', 'mock-msg', 'late'])
    expect(await rows()).toEqual([])
  })
})
