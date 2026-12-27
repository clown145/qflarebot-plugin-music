import { createMockSession } from '@qqbot/sdk/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { play } from './requests/playback.js'

const id = '3411268312'
const media = 'https://m801.music.126.net/song.mp3?auth=private'
const redirect = 'https://api.qijieya.cn/meting/?server=netease&type=url&id=' + id + '&auth=private'
const request = vi.fn<typeof fetch>()

beforeEach(() => { vi.stubGlobal('fetch', request.mockReset()) })
afterEach(() => { vi.unstubAllGlobals() })

describe('点歌音源诊断', () => {
  it.each([
    ['unavailable', [], '暂时没有这首歌的可用音源。'],
    ['unavailable', [{ id, url: null }], '暂时没有这首歌的可用音源。'],
    ['mismatch', [{ id: 7, url: media }], '音源服务返回的歌曲与所选歌曲不符。'],
    ['invalid', { id, unexpected: media }, '音源服务返回的数据无法解析，请稍后再试。'],
    ['invalid', [{ id, url: 'invalid private' }], '音源服务返回的数据无法解析，请稍后再试。'],
    ['service', { error: media }, '音源服务暂时不可用，请稍后再试。'],
  ] as const)('音源返回 %s 时不发语音，日志仅记录分类（%j）', async (reason, body, content) => {
    request.mockResolvedValueOnce(Response.json(body))
    const session = createMockSession()
    const warn = vi.fn()
    expect(await play(session, id, { warn })).toEqual({ markdown: { content } })
    expect(session.replies).toEqual([])
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), { reason })
    expect(request).toHaveBeenCalledOnce()
  })

  it('网络失败时不记录或转发异常里的签名链接', async () => {
    request.mockResolvedValueOnce(Response.json([{ url: redirect }])).mockRejectedValueOnce(new Error(redirect))
    const warn = vi.fn()
    expect(await play(createMockSession(), id, { warn })).toEqual({
      markdown: { content: '连接音源服务失败，请稍后再试。' },
    })
    expect(warn).toHaveBeenCalledExactlyOnceWith('网易云音源解析失败', { reason: 'network' })
  })

  it.each(['查询', '跳转'])('%s失败时只记录 HTTP 状态与失败类型', async stage => {
    if (stage === '跳转') request.mockResolvedValueOnce(Response.json([{ url: redirect }]))
    request.mockResolvedValueOnce(new Response(media, { status: 503 }))
    const warn = vi.fn()
    expect(await play(createMockSession(), id, { warn })).toEqual({
      markdown: { content: '音源服务暂时不可用，请稍后再试。' },
    })
    expect(warn).toHaveBeenCalledExactlyOnceWith('网易云音源解析失败', { reason: 'service', status: 503 })
  })

  it('语音发送异常时不暴露签名链接，也不重发', async () => {
    request.mockResolvedValueOnce(Response.json([{ id, url: media }]))
    const session = createMockSession()
    const reply = vi.spyOn(session, 'reply').mockRejectedValueOnce(new Error(media))
    const warn = vi.fn()
    expect(await play(session, id, { warn })).toEqual({ markdown: { content: '语音发送失败，请稍后再试。' } })
    expect(reply).toHaveBeenCalledOnce()
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private')
  })

  it('直链有效时原样发送语音，QQ 拒收与音源失败分开提示', async () => {
    request.mockResolvedValueOnce(Response.json([{ id, url: media }]))
    const session = createMockSession()
    const reply = vi.spyOn(session, 'reply').mockResolvedValueOnce({
      ok: false, status: 403, code: 17, error: media, raw: null,
    })
    const warn = vi.fn()
    expect(await play(session, id, { warn })).toEqual({ markdown: { content: '语音发送失败，请稍后再试。' } })
    expect(reply).toHaveBeenCalledExactlyOnceWith({ media: { type: 'voice', url: media } })
    expect(warn).toHaveBeenCalledExactlyOnceWith('网易云语音发送失败', { status: 403, code: 17 })
  })
})
