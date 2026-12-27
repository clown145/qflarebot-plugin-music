import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audioUrl, hotComments, lyrics, searchSongs, songDetail } from './netease.js'

const id = '3411268312'
const media = 'https://m801.music.126.net/song.mp3?token=a%2Fb%2Bc%3D&from=share'
const redirector = `https://api.qijieya.cn/meting/?server=netease&type=url&id=${id}&auth=a%2Bb`
const request = vi.fn<typeof fetch>()

beforeEach(() => { vi.stubGlobal('fetch', request.mockReset()) })
afterEach(() => { vi.unstubAllGlobals() })

describe('搜索诊断', () => {
  it('区分接口未返回歌曲、返回空数组以及本地过滤掉全部条目', async () => {
    const debug = vi.fn()
    for (const [result, received] of [
      [{ songCount: 0 }, null],
      [{ songCount: 0, songs: [] }, 0],
      [{ songCount: 1, songs: [{ id: 0 }] }, 1],
    ] as const) {
      const payload = { code: 200, result }
      request.mockResolvedValueOnce(Response.json(payload))
      expect(await searchSongs('测试', 5, 0, { debug })).toEqual({ songs: [], hasNext: false })
      expect(debug).toHaveBeenLastCalledWith('网易云搜索响应', {
        status: 200, code: 200, limit: 6, offset: 0, received, parsed: 0,
        songCount: result.songCount, resultType: 'object',
      })
    }
  })

  it('正常响应只记录统计，预读条目不计入本页', async () => {
    const debug = vi.fn()
    const songs = [{ id: 1, name: '甲' }, { id: 2, name: '乙' }]
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songs, songCount: 8 } }))
    await searchSongs('搜索内容', 1, 3, { debug })
    expect(debug).toHaveBeenCalledExactlyOnceWith('网易云搜索响应', {
      status: 200, code: 200, limit: 2, offset: 3, received: 2, parsed: 1, songCount: 8, resultType: 'object',
    })
  })

  it('记录字符串结果的格式和长度，省略原文', async () => {
    const debug = vi.fn()
    const result = '123abc'.repeat(500)
    request.mockResolvedValueOnce(Response.json({ code: 200, result }))
    await searchSongs('测试', 5, 0, { debug })
    expect(debug).toHaveBeenCalledExactlyOnceWith('网易云搜索响应', {
      limit: 6, offset: 0, status: 200, code: 200, received: null, parsed: 0,
      resultType: 'string', length: result.length, hex: true,
    })
  })

  it('保留验证错误码和提示，省略临时令牌、签名与验证链接', async () => {
    const debug = vi.fn()
    request.mockResolvedValueOnce(Response.json({
      code: -462, message: '请完成验证操作',
      data: { verifyType: 40, verifyToken: 'private', params: { sign: 'private' }, url: 'https://example.org/?token=private' },
    }))
    await expect(searchSongs('测试', 5, 0, { debug })).rejects.toThrow('网易云音乐请求失败')
    expect(debug).toHaveBeenCalledExactlyOnceWith('网易云搜索响应', {
      limit: 6, offset: 0, status: 200, code: -462, message: '请完成验证操作', verifyType: 40,
      received: null, parsed: 0, resultType: 'undefined',
    })
  })

  it('记录 HTTP 失败状态，不转发 HTML 正文', async () => {
    const debug = vi.fn()
    request.mockResolvedValueOnce(new Response('<html/>', { status: 503, headers: { 'Content-Type': 'text/html' } }))
    await expect(searchSongs('测试', 5, 0, { debug })).rejects.toThrow('音乐服务暂时不可用')
    expect(debug).toHaveBeenCalledExactlyOnceWith('网易云搜索请求失败', {
      status: 503, contentType: 'text/html', limit: 6, offset: 0, reason: '响应不可用',
    })
  })
})

describe('网易云歌曲数据', () => {
  it('按关键词和偏移量搜索，保留大整数 ID、歌手顺序和时长，忽略无效条目', async () => {
    const song = {
      id: Number(id), name: '生年不满百 Vive Hodie', artists: [{ name: '甲' }, { name: '乙' }],
      album: { name: '专辑' }, duration: 189000,
    }
    const songs = [null, { id: 0, name: '无效' }, song]
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songs } }))
    expect(await searchSongs('甲 & 乙 +', 5, 10)).toEqual({
      songs: [{ id, title: song.name, artist: '甲 / 乙', album: '专辑', durationMs: 189000 }],
      hasNext: false,
    })
    const [url, init] = request.mock.calls[0]!
    expect(url).toBe('https://music.163.com/api/search/get/web')
    expect(init?.method).toBe('POST')
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
      s: '甲 & 乙 +', type: '1', limit: '6', offset: '10',
    })
  })

  it('本页有无效条目时不提前显示下一页首曲', async () => {
    const first = { id: 1, name: '第一首' }
    const next = { id: 3, name: '第三首' }
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songs: [first, null, next] } }))
      .mockResolvedValueOnce(Response.json({ code: 200, result: { songs: [next] } }))
    expect(await searchSongs('歌', 2, 0)).toMatchObject({ songs: [{ id: '1' }], hasNext: true })
    expect(await searchSongs('歌', 2, 2)).toMatchObject({ songs: [{ id: '3' }], hasNext: false })
  })

  it('整页无效时保留原始分页边界', async () => {
    const songs = [null, { id: 0 }, { id: 3, name: '第三首' }]
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songs } }))
    expect(await searchSongs('歌', 2, 0)).toEqual({ songs: [], hasNext: true })
  })

  it.each([
    [5, true], [4, false], [4.5, false], ['5', false],
  ] as const)('未多返回一条时按有效总数 %j 判断是否还有下一页', async (songCount, expected) => {
    const songs = [{ id: 3, name: '第三首' }, { id: 4, name: '第四首' }]
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songs, songCount } }))
    expect((await searchSongs('歌', 2, 2)).hasNext).toBe(expected)
  })

  it('详情只接受指定的歌曲', async () => {
    request.mockResolvedValueOnce(Response.json({ code: 200, songs: [{ id: 42, name: '另一首歌' }] }))
    expect(await songDetail(id)).toBeUndefined()
  })

  it('保留歌词时间戳，缺少歌词时不补请求', async () => {
    const lyric = '[00:00.10]第一行\n[00:03.20]第二行'
    request.mockResolvedValueOnce(Response.json({ code: 200, lrc: { lyric } }))
      .mockResolvedValueOnce(Response.json({ code: 200, nolyric: true }))
    expect(await lyrics(id)).toBe(lyric)
    expect(await lyrics(id)).toBeUndefined()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('热评保留昵称，跳过空内容', async () => {
    request.mockResolvedValueOnce(Response.json({ code: 200, hotComments: [
      { content: ' ' }, { content: '好听', user: { nickname: '听众' } },
    ] }))
    expect(await hotComments(id)).toEqual(['好听 —— 听众'])
  })
})

describe('音频直链', () => {
  it('已返回媒体链接时直接使用，不请求音频', async () => {
    request.mockResolvedValueOnce(Response.json([{ url: media }]))
    expect(await audioUrl(id)).toBe(media)
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `https://api.qijieya.cn/meting/?server=netease&type=song&id=${id}`,
      expect.objectContaining({ redirect: 'manual' }),
    )
  })

  it('共用一次超时预算解析受信任的跳转，保留签名参数', async () => {
    const outer = `https://music.163.com/song/media/outer/url?id=${id}.mp3`
    request.mockResolvedValueOnce(Response.json([{ url: redirector }]))
      .mockResolvedValueOnce(Response.redirect(outer))
      .mockResolvedValueOnce(Response.redirect(media))
    expect(await audioUrl(id)).toBe(media)
    expect(request.mock.calls.slice(1).map(([url]) => url)).toEqual([redirector, outer])
    const signal = request.mock.calls[0]![1]?.signal
    expect(signal).toBeInstanceOf(AbortSignal)
    for (const [, init] of request.mock.calls) {
      expect(init?.redirect).toBe('manual')
      expect(init?.signal).toBe(signal)
    }
  })

  it.each([
    'https://api.qijieya.cn.evil.test/meting/?type=url&id=3411268312',
    'https://m801.music.126.net.evil.test/a.mp3',
    'https://someone@m801.music.126.net/a.mp3',
    'https://music.163.com/song/media/outer/url?id=42',
    `${redirector}&id=42`,
    `${redirector}&server=other`,
  ])('不请求或返回异常的跳转目标 %s', async target => {
    request.mockResolvedValueOnce(Response.json([{ url: redirector }]))
      .mockResolvedValueOnce(Response.redirect(target))
    expect(await audioUrl(id)).toBeUndefined()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('网络错误不向上层泄露带签名的 URL', async () => {
    request.mockResolvedValueOnce(Response.json([{ url: redirector }]))
      .mockRejectedValueOnce(new Error(redirector))
    await expect(audioUrl(id)).rejects.toThrow(/^音乐服务请求失败$/)
  })
})
