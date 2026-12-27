import { createMockSession, runCommand, type MockSessionOptions } from '@qqbot/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import plugin from '../index.js'
import { requestSong } from './search.js'
import { fixture, listView, stream, tracks } from './testing.js'

async function setup(pageSize = 5) {
  const state = await fixture({ pageSize })
  const { ctx } = state
  const owner = { userId: 'owner', targetId: 'group' }
  const next = vi.fn(async () => {})

  async function reply(content: string, options: MockSessionOptions = {}) {
    const session = createMockSession({ ...owner, content, atMe: false, ...options })
    await plugin.middleware!({ ctx, session }, next)
    return session
  }

  async function show(messageId: string) {
    const session = createMockSession(owner)
    vi.spyOn(session, 'reply').mockResolvedValue({ ok: true, status: 200, raw: {}, messageId, refIndex: 'REFIDX_' + messageId })
    await requestSong({ ctx, session, command: '点歌', argText: '歌曲', args: ['歌曲'] })
  }
  return { ...state, reply, show, next }
}

describe('序号选歌', () => {
  it.each([
    ['引用原消息', { quote: { messageId: 'first' } }, 'first', '101'],
    ['跨实例只有引用索引', { quote: { messageId: '', refIndex: 'REFIDX_first' } }, 'first', '101'],
    ['@ 机器人', { atMe: true }, 'second', '106'],
  ] as const)('同一人有两张列表，%s 时选对列表和歌曲', async (_, options, messageId, id) => {
    const { reply, show, search, recall, resolve, next } = await setup()
    await show('first')
    search.mockResolvedValueOnce({ songs: tracks.slice(5, 10), hasNext: false })
    await show('second')
    await reply('2')
    expect(recall).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledOnce()
    const { replies } = await reply('2', options)
    expect(next).toHaveBeenCalledOnce()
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
    const { send, reply, resolve, recall, next } = await setup()
    await reply('1')
    expect(next).toHaveBeenCalledOnce()
    await send('曲目')
    for (const content of ['0', '2026', '1首', '1 2']) await reply(content)
    for (const options of [
      { userId: 'other' }, { targetId: 'other' }, { botId: 'other' }, { scene: 'c2c' },
      { raw: { author: { bot: true } } }, { addressedToOthers: true },
      { atMe: true, quote: { messageId: 'unrelated' } }, { quote: { messageId: '', refIndex: 'REFIDX_unknown' } },
    ] as const) await reply('1', options)
    const invalid = await reply('6', { atMe: true })
    expect(invalid.replies).toMatchObject([{ markdown: { content: expect.stringContaining('1–5') } }])
    expect(recall).not.toHaveBeenCalled()
    await reply('3')
    expect(resolve).toHaveBeenCalledExactlyOnceWith('102')
  })

  it('普通聊天、卡片、其他场景和交互事件直接交给后续插件，不读列表', async () => {
    const { ctx, reply, next } = await setup()
    const read = vi.spyOn(ctx.db, 'all')
    await reply('普通消息')
    await reply('1', { raw: { message_type: 3, ark_data: { ark_type: 'tuwen', fields: {} } } })
    await reply('1', { scene: 'guild' })
    await reply('1', { event: 'qq.interaction' })
    expect(next).toHaveBeenCalledTimes(4)
    expect(read).not.toHaveBeenCalled()
  })

  it('找到本人列表时不让聊天插件重复回答，未匹配或选完后照常分发', async () => {
    const { send, reply, next } = await setup()
    await send('曲目')
    const at = { atMe: true }
    await reply('2', { ...at, userId: 'other' })
    expect(next).toHaveBeenCalledOnce()
    next.mockClear()
    await reply('9', at)
    await reply('2', at)
    expect(next).not.toHaveBeenCalled()
    await reply('2', at)
    expect(next).toHaveBeenCalledOnce()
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
