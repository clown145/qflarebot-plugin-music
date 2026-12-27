import { normalizePlugin } from '@qqbot/sdk'
import { createMockSession, runCommand, type MockSessionOptions } from '@qqbot/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import plugin from '../index.js'
import { requestSong } from './search.js'
import { fixture, listView, stream, tracks } from './testing.js'

async function setup(pageSize = 5) {
  const state = await fixture({ pageSize })
  const { ctx } = state
  const rule = normalizePlugin(plugin).regex[0]!
  const pattern = new RegExp(rule.pattern, rule.flags)
  const owner = { userId: 'owner', targetId: 'group' }

  async function reply(content: string, options: MockSessionOptions = {}) {
    const session = createMockSession({ ...owner, content, atMe: false, ...options })
    const match = content.match(pattern)
    const result = match ? await rule.handler({ ctx, session, match }) : undefined
    return { result, replies: session.replies }
  }

  async function show(messageId: string) {
    const session = createMockSession(owner)
    vi.spyOn(session, 'reply').mockResolvedValue({ ok: true, status: 200, raw: {}, messageId, refIndex: 'REFIDX_' + messageId })
    await requestSong({ ctx, session, command: '点歌', argText: '歌曲', args: ['歌曲'] })
  }
  return { ...state, reply, show }
}

describe('序号选歌', () => {
  it.each([
    ['引用原消息', { quote: { messageId: 'first' } }, 'first', '101'],
    ['跨实例只有引用索引', { quote: { messageId: '', refIndex: 'REFIDX_first' } }, 'first', '101'],
    ['@ 机器人', { atMe: true }, 'second', '106'],
  ] as const)('同一人有两张列表，%s 时选对列表和歌曲', async (_, options, messageId, id) => {
    const { reply, show, search, recall, resolve } = await setup()
    await show('first')
    search.mockResolvedValueOnce({ songs: tracks.slice(5, 10), hasNext: false })
    await show('second')
    await reply('2')
    expect(recall).not.toHaveBeenCalled()
    const { replies } = await reply('2', options)
    expect(recall).toHaveBeenCalledExactlyOnceWith({ scene: 'group', id: 'group' }, messageId)
    expect(recall).toHaveBeenCalledBefore(resolve)
    expect(resolve).toHaveBeenCalledExactlyOnceWith(id)
    expect(replies).toEqual([{ media: { type: 'voice', url: stream } }])
  })

  it('单聊直接发 10 可以选第十首，过期或选过的列表不再生效', async () => {
    const { ctx, reply, resolve } = await setup(10)
    const options = { scene: 'c2c', targetId: 'private', userId: 'owner' } as const
    await runCommand(plugin, '点歌', '歌名', { ctx, session: options })
    await reply('10', options)
    await reply('10', options)
    expect(resolve).toHaveBeenCalledExactlyOnceWith('109')
    await runCommand(plugin, '点歌', '歌名', { ctx, session: options })
    vi.advanceTimersByTime(60_000)
    await reply('1', options)
    expect(resolve).toHaveBeenCalledOnce()
  })

  it('无关数字、其他会话、他人和错引用均不能消耗本人的列表', async () => {
    const { send, reply, resolve, recall } = await setup()
    expect(await reply('1')).toEqual({ result: undefined, replies: [] })
    await send('曲目')
    for (const content of ['0', '2026', '1首', '1 2']) await reply(content)
    for (const options of [
      { userId: 'other' }, { targetId: 'other' }, { botId: 'other' }, { scene: 'c2c' },
      { raw: { author: { bot: true } } }, { addressedToOthers: true },
      { atMe: true, quote: { messageId: 'unrelated' } }, { quote: { messageId: '', refIndex: 'REFIDX_unknown' } },
    ] as const) await reply('1', options)
    const invalid = await reply('6', { atMe: true })
    expect(invalid.result).toMatchObject({ markdown: { content: expect.stringContaining('1–5') } })
    expect(recall).not.toHaveBeenCalled()
    await reply('3')
    expect(resolve).toHaveBeenCalledExactlyOnceWith('102')
  })

  it('同一列表并发收到序号和预填指令，合计只播放一次', async () => {
    const { send, reply, recall, resolve, ctx, rows } = await setup()
    const { choices } = listView(await send('曲目'))
    await Promise.all([reply('1'), reply('2', { atMe: true }), send(choices[2]!)])
    await ctx.flushWaitUntil()
    expect(recall).toHaveBeenCalledOnce()
    expect(resolve).toHaveBeenCalledOnce()
    expect(await rows()).toEqual([])
  })
})
