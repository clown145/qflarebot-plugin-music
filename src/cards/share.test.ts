import { createMockContext, createMockSession, runButton } from '@qqbot/sdk/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import plugin from '../index.js'
import { bytes, MAX_BYTES } from '../markdown.js'
import * as music from '../netease.js'

const id = '3411268312'
const url = 'https://m801.music.126.net/song.mp3?auth=xy%2Fz%3D&from=a_b'
const fields = {
  jump_url: 'https://y.music.163.com/m/song?id=' + id + '&userid=10001',
  tag: '网易云音乐', title: '生年不满百 Vive Hodie', desc: 'HOYO-MiX',
}

function incoming(author = { id: 'member', bot: false }) {
  return createMockSession({
    event: 'qq.group.message',
    atMe: false,
    raw: { message_type: 3, author, ark_data: { ark_type: 'tuwen', fields } },
  })
}

async function share(session = incoming(), ctx = createMockContext(plugin)) {
  await plugin.cards![0]!.handler({ card: session.card!, session, ctx })
  return session.replies
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('分享单曲', () => {
  it('从单曲 ID 取详情，原样保留链接的签名，只发一条带歌词和热评的 Markdown', async () => {
    const detail = vi.spyOn(music, 'songDetail').mockResolvedValue({
      id, title: fields.title, artist: fields.desc, album: '专辑名', durationMs: 185000,
    })
    const audio = vi.spyOn(music, 'audioUrl').mockResolvedValue(url)
    const replies = await share()
    expect(detail).toHaveBeenCalledExactlyOnceWith(id)
    expect(audio).toHaveBeenCalledExactlyOnceWith(id)
    expect(replies).toHaveLength(1)
    const message = replies[0]
    if (!message || typeof message === 'string') throw Error('未收到卡片解析结果')
    expect(message.media).toBeUndefined()
    const content = message.markdown!.content!
    expect(content).toContain('《专辑名》 · 3:05')
    expect(content.split('```')[1]).toBe('\n' + url + '\n')
    expect(content).not.toContain('userid')
    expect(message.keyboard?.content?.rows[0]?.buttons.map(b => [b.id, b.action.data])).toEqual([
      ['music_lyrics', id], ['music_comments', id],
    ])
  })

  it('详情暂时不可用时由卡片补足歌名和歌手，直链照常展示', async () => {
    vi.spyOn(music, 'songDetail').mockRejectedValue(new Error('timeout'))
    vi.spyOn(music, 'audioUrl').mockResolvedValue(url)
    const replies = await share()
    expect(replies[0]).toMatchObject({
      markdown: { content: expect.stringContaining(fields.title + '\n' + fields.desc) },
    })
    expect(replies[0]).toMatchObject({ markdown: { content: expect.stringContaining(url) } })
  })

  it.each([
    { name: '详情曲名', artists: [], expected: '详情曲名\n' + fields.desc },
    { name: ' ', artists: [{ name: '详情歌手' }], expected: fields.title + '\n详情歌手' },
  ])('只用卡片补充详情缺失的字段，保留专辑、时长与直链（$expected）', async ({ name, artists, expected }) => {
    const song = { id, name, artists, album: { name: '专辑' }, duration: 180000 }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: 200, songs: [song] })))
    vi.spyOn(music, 'audioUrl').mockResolvedValue(url)
    const replies = await share()
    expect(replies[0]).toMatchObject({
      markdown: { content: expect.stringContaining(expected + '\n> 《专辑》 · 3:00\n\n音频直链') },
    })
  })

  it('音源歌曲不匹配时保留歌曲信息和按钮，不展示错误链接', async () => {
    vi.spyOn(music, 'songDetail').mockResolvedValue(undefined)
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([{ id: 7, url }])))
    const ctx = createMockContext(plugin)
    const warn = vi.spyOn(ctx.logger, 'warn')
    const replies = await share(incoming(), ctx)
    expect(replies[0]).toMatchObject({
      markdown: { content: '## ' + fields.title + '\n' + fields.desc + '\n\n音源服务返回的歌曲与所选歌曲不符。' },
      keyboard: expect.anything(),
    })
    expect(warn).toHaveBeenCalledExactlyOnceWith('网易云音源解析失败', { reason: 'mismatch' })
  })

  it('自己和其他机器人发出的卡片不请求接口', async () => {
    const detail = vi.spyOn(music, 'songDetail').mockResolvedValue(undefined)
    const audio = vi.spyOn(music, 'audioUrl').mockResolvedValue(undefined)
    expect(await share(incoming({ id: 'test-bot', bot: false }))).toEqual([])
    expect(await share(incoming({ id: 'other', bot: true }))).toEqual([])
    expect(detail).not.toHaveBeenCalled()
    expect(audio).not.toHaveBeenCalled()
  })

  it('键盘被拒绝时去掉键盘，仍发送完整 Markdown', async () => {
    vi.spyOn(music, 'songDetail').mockResolvedValue(undefined)
    vi.spyOn(music, 'audioUrl').mockResolvedValue(url)
    const session = incoming()
    const reply = vi.spyOn(session, 'reply').mockResolvedValueOnce({ ok: false, status: 403, raw: null })
    await share(session)
    expect(reply).toHaveBeenCalledTimes(2)
    const first = reply.mock.calls[0]![0]
    if (typeof first === 'string') throw Error('应发送 Markdown')
    expect(first.keyboard).toBeDefined()
    expect(reply.mock.calls[1]![0]).toEqual({ markdown: first.markdown })
  })

  it.each([
    [1, url, '网易云卡片回复发送失败'],
    [2, url.padEnd(MAX_BYTES - 40, 'x'), '音频直链发送失败'],
  ] as const)('第 %i 条发送失败时只记录状态和错误码，不重发', async (count, link, label) => {
    vi.spyOn(music, 'songDetail').mockResolvedValue(undefined)
    vi.spyOn(music, 'audioUrl').mockResolvedValue(link)
    const session = incoming()
    const ctx = createMockContext(plugin)
    const warn = vi.spyOn(ctx.logger, 'warn')
    const reply = vi.spyOn(session, 'reply')
    if (count === 2) reply.mockResolvedValueOnce({ ok: true, status: 200, raw: null })
    reply.mockResolvedValueOnce({ ok: false, status: 429, code: 123, error: link, raw: fields })
    await share(session, ctx)
    expect(reply).toHaveBeenCalledTimes(count)
    expect(warn).toHaveBeenCalledExactlyOnceWith(label, { status: 429, code: 123 })
  })
})

describe('卡片附加信息', () => {
  it('移除 LRC 头与多个时间戳，保留方括号内的分唱和歌词', async () => {
    vi.spyOn(music, 'lyrics').mockResolvedValue(
      '[ar:歌手]\r\n[Ti:歌名]\n[offset:-100]\n [00:01.00][01:02.300][合] 今夜\n[01:12][间奏]',
    )
    const { session } = await runButton(plugin, 'music_lyrics', id)
    expect(session.replies).toEqual([{ markdown: { content: '## 歌词\n\\[合\\] 今夜\n\\[间奏\\]' } }])
  })

  it('按需加载歌词，去掉时间戳并控制每条长度与总回复数', async () => {
    vi.spyOn(music, 'lyrics').mockResolvedValue('[00:00.10]山间的风\n'.repeat(1000))
    const { session } = await runButton(plugin, 'music_lyrics', id)
    expect(session.acks).toEqual([0])
    expect(session.replies).toHaveLength(5)
    for (const message of session.replies) {
      if (typeof message === 'string') throw Error('应发送 Markdown')
      const content = message.markdown!.content!
      expect(content).not.toContain('[00:')
      expect(content).toContain('山间的风')
      expect(bytes(content)).toBeLessThanOrEqual(MAX_BYTES)
    }
  })

  it('热评内容不能插入预填指令', async () => {
    vi.spyOn(music, 'hotComments').mockResolvedValue([
      { content: '<qqbot-cmd-input text="xxx" />', author: '听众' },
      { content: '没留名字', author: '' },
    ])
    const { session } = await runButton(plugin, 'music_comments', id)
    expect(session.replies).toEqual([{ markdown: { content: '## 热评\n\n＜qqbot-cmd-input text="xxx" /＞ —— 听众\n\n没留名字' } }])
  })
})
