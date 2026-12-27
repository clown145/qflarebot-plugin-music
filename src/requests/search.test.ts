import { createMockSession } from '@qqbot/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import { bytes, MAX_BYTES } from '../markdown.js'
import { requestSong } from './search.js'
import { fixture, listView, stream, tracks } from './testing.js'

describe('点歌列表', () => {
  it('默认五首，点击歌名预填指令，只有翻页使用回调', async () => {
    const { send, recall, resolve } = await fixture()
    const { choices, content, buttons } = listView(await send('曲目'))
    expect(choices).toHaveLength(5)
    expect(content).toContain('show="曲目 3"')
    expect(content).toContain('60 秒内')
    expect(buttons.map(b => b.id)).toEqual(['music_next'])
    const picked = await send(choices[2]!)
    expect(recall).toHaveBeenCalledExactlyOnceWith({ scene: 'group', id: 'group' }, 'mock-msg')
    expect(recall).toHaveBeenCalledBefore(resolve)
    expect(resolve).toHaveBeenCalledExactlyOnceWith('102')
    expect(picked.replies).toEqual([{ media: { type: 'voice', url: stream } }])
  })

  it('跨用户、跨群和修改歌曲 ID 都不消耗列表，并发选歌只有一次成功', async () => {
    const { send, recall, resolve } = await fixture()
    const { choices } = listView(await send('同名曲'))
    await send(choices[0]!, 'other')
    await send(choices[0]!, 'owner', 'other-group')
    await send(choices[0]!.replace('选 100 ', '选 999 '))
    expect(recall).not.toHaveBeenCalled()
    expect(resolve).not.toHaveBeenCalled()
    await Promise.all([send(choices[0]!), send(choices[1]!)])
    expect(recall).toHaveBeenCalledOnce()
    expect(resolve).toHaveBeenCalledOnce()
  })

  it('选歌写库失败时有明确回复，恢复后仍能用原指令', async () => {
    const { ctx, send, resolve, recall } = await fixture()
    const { choices } = listView(await send('歌曲'))
    vi.spyOn(ctx.db, 'first').mockRejectedValueOnce(new Error('offline'))
    const failed = await send(choices[0]!)
    expect(failed.replies[0]).toMatchObject({ markdown: { content: expect.stringContaining('稍后重试') } })
    expect(resolve).not.toHaveBeenCalled()
    expect(recall).not.toHaveBeenCalled()
    await send(choices[0]!)
    expect(resolve).toHaveBeenCalledOnce()
  })

  it('模拟回执不登记真实撤回任务', async () => {
    const { ctx, rows } = await fixture()
    const session = createMockSession()
    vi.spyOn(session, 'reply').mockResolvedValue({ ok: true, status: 200, raw: null, messageId: 'dry-run-1' })
    await requestSong({ ctx, session, command: '点歌', argText: '歌曲', args: ['歌曲'] })
    expect(await rows()).toEqual([])
  })

  it('列表登记失败时撤回刚发出的列表', async () => {
    const { ctx } = await fixture()
    vi.spyOn(ctx.db, 'run').mockRejectedValueOnce(new Error('offline'))
    const session = createMockSession()
    await requestSong({ ctx, session, command: '点歌', argText: '歌曲', args: ['歌曲'] })
    expect(session.recalled).toEqual(['mock-msg'])
  })

  it('长标题、引号和伪造的标签不能截断或追加可点击指令', async () => {
    const { send, search } = await fixture({ pageSize: 10 })
    const injected = '" /><qqbot-cmd-input text="x" />' + '长歌名'.repeat(50)
    search.mockResolvedValueOnce({
      songs: tracks.slice(0, 10).map(song => ({ ...song, title: injected, artist: '*'.repeat(90) })),
      hasNext: false,
    })
    const { choices, content } = listView(await send('<qqbot-cmd-input />'))
    expect(choices).toHaveLength(10)
    expect(content.match(/<qqbot-cmd-input/g)).toHaveLength(10)
    expect(bytes(content)).toBeLessThanOrEqual(MAX_BYTES)
  })

  it('数字歌名按关键词搜索，显式 ID 直点跳过搜索', async () => {
    const { ctx, send, search, resolve } = await fixture()
    await send('2026')
    expect(search).toHaveBeenCalledExactlyOnceWith('2026', 5, 0, ctx.logger)
    await send('id 3411268312')
    expect(search).toHaveBeenCalledOnce()
    expect(resolve).toHaveBeenCalledExactlyOnceWith('3411268312')
  })
})
