import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audioUrl, hotComments, lyrics, searchSongs, songDetail } from './netease.js'

const id = '3411268312'
const media = 'https://m801.music.126.net/song.mp3?token=a%2Fb%2Bc%3D&from=share'
const endpoint = `https://api.qijieya.cn/meting/?server=netease&type=url&id=${id}`
const redirector = `${endpoint}&auth=a%2Bb`
const request = vi.fn<typeof fetch>()

beforeEach(() => { vi.stubGlobal('fetch', request.mockReset()) })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('搜索诊断', () => {
  it('没有匹配时可以省略歌曲数组，日志保留空数组与未返回字段的区别', async () => {
    const debug = vi.fn()
    for (const [result, received] of [
      [{ songCount: 0 }, null],
      [{ songCount: 0, songs: [] }, 0],
    ] as const) {
      const payload = { code: 200, result }
      request.mockResolvedValueOnce(Response.json(payload))
      expect(await searchSongs('测试', 5, 0, { debug })).toEqual({ songs: [], hasNext: false })
      expect(debug).toHaveBeenLastCalledWith('网易云搜索响应', {
        status: 200, code: 200, limit: 5, offset: 0, received, parsed: 0,
        songCount: result.songCount, resultType: 'object',
      })
    }
  })

  it('有条目但全都无效时报告解析失败，不再探测下一页', async () => {
    const debug = vi.fn()
    const result = { songCount: 2, songs: [{ id: 0, name: '甲' }, { id: 2, name: '' }] }
    request.mockResolvedValueOnce(Response.json({ code: 200, result }))
    await expect(searchSongs('测试', 2, 0, { debug })).rejects.toThrow('网易云返回的歌曲信息无法解析')
    expect(request).toHaveBeenCalledOnce()
    expect(debug).toHaveBeenCalledWith('网易云搜索响应', expect.objectContaining({ received: 2, parsed: 0 }))
  })

  it('正常响应只记录统计，不记录关键词和曲目内容', async () => {
    const debug = vi.fn()
    const songs = [{ id: 1, name: '甲' }, { id: 2, name: '乙' }]
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songs, songCount: 8 } }))
    await searchSongs('搜索内容', 2, 4, { debug })
    expect(debug).toHaveBeenCalledExactlyOnceWith('网易云搜索响应', {
      status: 200, code: 200, limit: 2, offset: 4, received: 2, parsed: 2, songCount: 8, resultType: 'object',
    })
  })

  it('字符串响应按格式异常处理，记录长度但不记录原文', async () => {
    const debug = vi.fn()
    const result = '123abc'.repeat(500)
    request.mockResolvedValueOnce(Response.json({ code: 200, result }))
    await expect(searchSongs('测试', 5, 0, { debug })).rejects.toThrow('网易云搜索响应格式异常')
    expect(debug).toHaveBeenCalledExactlyOnceWith('网易云搜索响应', {
      limit: 5, offset: 0, status: 200, code: 200, received: null, parsed: 0,
      resultType: 'string', length: result.length, hex: true,
    })
  })

  it('验证后只补发一次相同的搜索，使用独立超时并返回第二次的结果', async () => {
    vi.useFakeTimers()
    const result = { songs: [{ id: 7, name: '第七首' }], songCount: 7 }
    request.mockResolvedValueOnce(Response.json({ code: -462 }))
      .mockResolvedValueOnce(Response.json({ code: 200, result }))
    const pending = searchSongs('歌名 & 歌手', 3, 6)
    await vi.advanceTimersByTimeAsync(999)
    expect(request).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toMatchObject({ songs: [{ id: '7' }], hasNext: false })
    expect(request).toHaveBeenCalledTimes(2)
    const [url, init] = request.mock.calls[0]!
    const [retryUrl, retryInit] = request.mock.calls[1]!
    expect(retryUrl).toBe(url)
    expect(retryInit?.signal).not.toBe(init?.signal)
  })

  it('连续两次要求验证时停止，日志省略临时令牌、签名与验证链接', async () => {
    vi.useFakeTimers()
    const debug = vi.fn()
    const payload = {
      code: -462, message: '请完成验证操作',
      data: { verifyType: 40, verifyToken: 'private', params: { sign: 'private' }, url: 'https://example.org/?token=private' },
    }
    request.mockResolvedValueOnce(Response.json(payload)).mockResolvedValueOnce(Response.json(payload))
    const failure = expect(searchSongs('测试', 5, 0, { debug })).rejects.toThrow('已自动重试 1 次，网易云仍要求安全验证（-462）')
    await vi.advanceTimersByTimeAsync(1000)
    await failure
    expect(request).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(debug.mock.calls)).not.toContain('private')
    expect(debug).toHaveBeenLastCalledWith('网易云搜索响应', {
      limit: 5, offset: 0, status: 200, code: -462, message: '请完成验证操作', verifyType: 40,
      received: null, parsed: 0, resultType: 'undefined',
    })
  })

  it('记录 HTTP 失败状态，不转发 HTML 正文', async () => {
    const debug = vi.fn()
    request.mockResolvedValueOnce(new Response('<html/>', { status: 503, headers: { 'Content-Type': 'text/html' } }))
    await expect(searchSongs('测试', 5, 0, { debug })).rejects.toThrow('HTTP 503')
    expect(request).toHaveBeenCalledOnce()
    expect(debug).toHaveBeenCalledExactlyOnceWith('网易云搜索请求失败', {
      status: 503, contentType: 'text/html', limit: 5, offset: 0, reason: '响应不可用',
    })
  })
})

describe('网易云歌曲数据', () => {
  it('通过 GET 查询 cloudsearch，保留原名、歌手顺序、专辑和毫秒时长', async () => {
    const song = {
      id: Number(id), name: '生年不满百 Vive Hodie', alia: ['别名'], ar: [{ name: '甲' }, { name: '乙' }],
      al: { name: '专辑' }, dt: 123744,
    }
    const songs = [null, { id: 0, name: '无效' }, song]
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songs } }))
    expect(await searchSongs('甲 & 乙 +', 5, 10)).toEqual({
      songs: [{ id, title: song.name, artist: '甲 / 乙', album: '专辑', durationMs: 123744 }],
      hasNext: false,
    })
    const [url, init] = request.mock.calls[0]!
    const endpoint = new URL(String(url))
    expect(endpoint.origin + endpoint.pathname).toBe('https://music.163.com/api/cloudsearch/pc')
    expect(init?.method).toBe('GET')
    expect(init?.body).toBeUndefined()
    expect(Object.fromEntries(endpoint.searchParams)).toEqual({
      s: '甲 & 乙 +', type: '1', limit: '5', offset: '10',
    })
  })

  it('缺少歌名时取首个非空别名，按过滤前的页长判断翻页', async () => {
    const songs = [null, { id: 2, name: ' ', alia: ['', '别名'] }]
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songs, songCount: 3 } }))
    expect(await searchSongs('歌', 2, 0)).toMatchObject({ songs: [{ id: '2', title: '别名' }], hasNext: true })
    expect(request).toHaveBeenCalledOnce()
  })

  it('四页共 16 首时最后一页从第 16 首开始，不多请求一首', async () => {
    const songs = [{ id: 3401373848, name: '第十六首' }]
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songs, songCount: 16 } }))
    expect(await searchSongs('海滨小城', 5, 15)).toMatchObject({ songs: [{ id: '3401373848' }], hasNext: false })
    expect(request).toHaveBeenCalledOnce()
    const params = new URL(String(request.mock.calls[0]![0])).searchParams
    expect([params.get('offset'), params.get('limit')]).toEqual(['15', '5'])
  })

  it('卡片详情继续读取 artists、album 和 duration', async () => {
    const song = { id, name: '原名', artists: [{ name: '甲' }], album: { name: '专辑' }, duration: 123744 }
    request.mockResolvedValueOnce(Response.json({ code: 200, songs: [song] }))
    expect(await songDetail(id)).toEqual({ id, title: '原名', artist: '甲', album: '专辑', durationMs: 123744 })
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
    expect(await hotComments(id)).toEqual([{ content: '好听', author: '听众' }])
  })
})

describe('搜索末页', () => {
  function page(ids: number[], songCount?: unknown) {
    const songs = ids.map(id => ({ id, name: `歌曲${id}` }))
    return Response.json({ code: 200, result: { songs, songCount } })
  }

  it('总数低估时以原页长确认下一页，不串页也不递归探测', async () => {
    const ids = [331, 332, 333, 334, 335]
    request.mockResolvedValueOnce(page(ids, 334))
      .mockResolvedValueOnce(page([336, 337, 338, 339, 340], 334))
    const result = await searchSongs('晴天', 5, 330)
    expect(result.songs.map(song => song.id)).toEqual(ids.map(String))
    expect(result.hasNext).toBe(true)
    expect(request).toHaveBeenCalledTimes(2)
    const probe = new URL(String(request.mock.calls[1]![0]))
    expect(Object.fromEntries(probe.searchParams)).toEqual({ s: '晴天', type: '1', offset: '335', limit: '5' })
  })

  it.each([undefined, '6', 5.5])('总数 %j 不可用时以探测结果为准', async songCount => {
    request.mockResolvedValueOnce(page([3, 4], songCount)).mockResolvedValueOnce(page([4, 5]))
    expect((await searchSongs('歌', 2, 2)).hasNext).toBe(true)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each([
    { name: '空页', ids: [] },
    { name: '顺序变化的重复页', ids: [4, 3] },
    { name: '整页无效', ids: [0] },
  ])('探测到$name时不再翻页', async ({ ids }) => {
    request.mockResolvedValueOnce(page([3, 4], 4)).mockResolvedValueOnce(page(ids))
    const result = await searchSongs('歌', 2, 2)
    expect(result.songs.map(song => song.id)).toEqual(['3', '4'])
    expect(result.hasNext).toBe(false)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('探测失败仍展示本页，日志能区分探测和主搜索', async () => {
    const debug = vi.fn()
    request.mockResolvedValueOnce(page([1], 1)).mockRejectedValueOnce(new Error('offline'))
    const result = await searchSongs('歌', 1, 0, { debug })
    expect(result).toMatchObject({ songs: [{ id: '1' }], hasNext: false })
    expect(debug).toHaveBeenLastCalledWith('网易云下一页探测请求失败', expect.objectContaining({ offset: 1 }))
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('主搜索重试成功，探测再遇验证时不追加重试', async () => {
    vi.useFakeTimers()
    request.mockResolvedValueOnce(Response.json({ code: -462 }))
      .mockResolvedValueOnce(page([1], 1))
      .mockResolvedValueOnce(Response.json({ code: -462 }))
    const pending = searchSongs('歌', 1, 0)
    await vi.runAllTimersAsync()
    await expect(pending).resolves.toMatchObject({ songs: [{ id: '1' }], hasNext: false })
    expect(request).toHaveBeenCalledTimes(3)
  })
})

describe('音频直链', () => {
  it('直接请求 type=url，只读跳转头，忽略正文中的 PHP 警告', async () => {
    const response = new Response('<br />\n<b>Deprecated</b>: Creation of dynamic property', {
      status: 302, headers: { Location: media, 'Content-Type': 'application/json' },
    })
    request.mockResolvedValueOnce(response)
    expect(await audioUrl(id)).toBe(media)
    expect(request).toHaveBeenCalledExactlyOnceWith(endpoint, expect.objectContaining({ method: 'GET', redirect: 'manual' }))
  })

  it('兼容直接返回音频链接的 JSON，不请求音频', async () => {
    request.mockResolvedValueOnce(Response.json([{ url: media }]))
    expect(await audioUrl(id)).toBe(media)
    expect(request).toHaveBeenCalledOnce()
  })

  it('共用一次超时预算解析受信任的跳转，保留签名参数', async () => {
    const outer = `https://music.163.com/song/media/outer/url?id=${id}.mp3`
    request.mockResolvedValueOnce(Response.redirect(outer))
      .mockResolvedValueOnce(Response.redirect(media))
    expect(await audioUrl(id)).toBe(media)
    expect(request.mock.calls.map(([url]) => url)).toEqual([endpoint, outer])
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
    `${redirector}&type=song`,
  ])('不请求或返回异常的跳转目标 %s', async target => {
    request.mockResolvedValueOnce(Response.redirect(target))
    expect(await audioUrl(id)).toBeUndefined()
    expect(request).toHaveBeenCalledOnce()
  })

  it('缺少 Location 时不从正文提取链接', async () => {
    request.mockResolvedValueOnce(new Response(media, { status: 302 }))
    expect(await audioUrl(id)).toBeUndefined()
    expect(request).toHaveBeenCalledOnce()
  })

  it('最多请求两次，遇到循环跳转停止', async () => {
    request.mockResolvedValueOnce(Response.redirect(redirector))
      .mockResolvedValueOnce(Response.redirect(endpoint))
    expect(await audioUrl(id)).toBeUndefined()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('网络错误不向上层泄露带签名的 URL', async () => {
    request.mockResolvedValueOnce(Response.redirect(redirector))
      .mockRejectedValueOnce(new Error(redirector))
    await expect(audioUrl(id)).rejects.toThrow(/^音乐服务请求失败$/)
  })
})
