import { extractManifest, validateToolValue, type PluginToolResult } from '@qqbot/sdk'
import { createMockContext } from '@qqbot/sdk/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import plugin from '../index.js'
import { tools } from './index.js'

const id = '3411268312'
const url = 'https://m801.music.126.net/song.mp3?auth=xy%2Fz%3D&from=a_b'
const request = vi.fn<typeof fetch>()

beforeEach(() => { vi.stubGlobal('fetch', request.mockReset()) })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function invoke(name: keyof typeof tools, input: unknown, signal = new AbortController().signal) {
  const ctx = createMockContext(plugin, { config: { pageSize: 2 } })
  const tool = tools[name]
  expect(validateToolValue(tool.inputSchema, input)).toBeNull()
  const result = await tool.handler({
    ctx, input, signal, deadline: Date.now() + 20_000,
    actor: { scene: 'group', targetId: 'group', userId: 'user', memberRole: 'member', isBotAdmin: false },
    caller: { plugin: 'agent', botId: ctx.botId }, callId: 'call', idempotencyKey: 'key',
  })
  expect(ctx.api.calls).toEqual([])
  // 框架在 JSON 序列化后校验输出，未取得的可选字段会被省略。
  const returned: PluginToolResult = JSON.parse(JSON.stringify(result))
  if (returned.status === 'success') expect(validateToolValue(tool.outputSchema!, returned.output)).toBeNull()
  return returned
}

describe('工具清单', () => {
  it('群聊和单聊的成员可调用四个只读工具', () => {
    const catalog = extractManifest(plugin, { version: '1.0.0' }).tools ?? []
    expect(catalog.map(t => t.name).sort()).toEqual(['comments', 'lyrics', 'play', 'search'])
    for (const tool of catalog) {
      expect(tool).toMatchObject({ permission: 'member', scenes: ['group', 'c2c'], sideEffect: 'none' })
    }
  })

  it('拒绝空搜索、无效页码、额外参数以及非单曲 ID', () => {
    for (const input of [{ query: '  ' }, { query: '歌'.repeat(121) }, { query: '歌', page: 0 }, { query: '歌', page: 1.5 }]) {
      expect(validateToolValue(tools.search.inputSchema, input)).not.toBeNull()
    }
    for (const tool of [tools.play, tools.lyrics, tools.comments]) {
      for (const input of [{}, { id: 12 }, { id: '0' }, { id: '1&x=2' }, { id, url }]) {
        expect(validateToolValue(tool.inputSchema, input)).not.toBeNull()
      }
    }
  })
})

describe('music.search', () => {
  it('按配置分页，保留选歌所需的版本信息，不依赖列表数据库', async () => {
    const songs = [
      { id: 7, name: '2026', ar: [{ name: '甲' }], al: { name: '专辑' }, dt: 123000 },
      { id: 8, name: '2026 (Live)', ar: [{ name: '乙' }] },
    ]
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songs, songCount: 6 } }))
    expect(await invoke('search', { query: ' 2026 ', page: 2 })).toEqual({
      status: 'success',
      output: {
        page: 2, hasNext: true,
        songs: [
          { id: '7', title: '2026', artist: '甲', album: '专辑', durationMs: 123000 },
          { id: '8', title: '2026 (Live)', artist: '乙' },
        ],
      },
    })
    const params = new URL(String(request.mock.calls[0]![0])).searchParams
    expect(Object.fromEntries(params)).toMatchObject({ s: '2026', offset: '2', limit: '2' })
  })

  it('默认从第一页开始，空结果仍是一次成功的查询', async () => {
    request.mockResolvedValueOnce(Response.json({ code: 200, result: { songCount: 0 } }))
    expect(await invoke('search', { query: '歌' })).toEqual({
      status: 'success', output: { page: 1, songs: [], hasNext: false },
    })
  })

  it('验证已重试一次后明确报告 -462，不要求 Agent 继续重试', async () => {
    vi.useFakeTimers()
    request.mockImplementation(async () => Response.json({ code: -462, data: { url } }))
    const result = invoke('search', { query: '歌' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(await result).toEqual({
      status: 'failed',
      error: { code: 'search_failed', message: '已自动重试 1 次，网易云仍要求安全验证（-462）', retryable: false },
    })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('在重试等待期间取消，立即结束且不再发请求', async () => {
    vi.useFakeTimers()
    request.mockResolvedValueOnce(Response.json({ code: -462 }))
    const controller = new AbortController()
    const pending = invoke('search', { query: '歌' }, controller.signal)
    await vi.advanceTimersByTimeAsync(500)
    const cancelled = expect(pending).rejects.toThrow('cancelled')
    controller.abort(new Error('cancelled'))
    await cancelled
    await vi.advanceTimersByTimeAsync(1000)
    expect(request).toHaveBeenCalledOnce()
  })
})

describe('music.play', () => {
  it('仅在语音附件中保留签名直链，模型收到歌名和歌手', async () => {
    request.mockImplementation(async endpoint => String(endpoint).includes('/song/detail')
      ? Response.json({ code: 200, songs: [{ id, name: '歌名', artists: [{ name: '歌手' }] }] })
      : Response.json([{ id, url }]))
    expect(await invoke('play', { id })).toEqual({
      status: 'success', output: { id, title: '歌名', artist: '歌手' }, artifacts: [{ type: 'voice', url }],
    })
  })

  it('详情缺失时仍可播放，不借用其他歌曲的信息', async () => {
    request.mockImplementation(async endpoint => String(endpoint).includes('/song/detail')
      ? Response.json({ code: 200, songs: [{ id: 1, name: '另一首歌' }] })
      : Response.json([{ id, url }]))
    expect(await invoke('play', { id })).toEqual({
      status: 'success', output: { id }, artifacts: [{ type: 'voice', url }],
    })
  })

  it('音源 ID 不符时拒绝播放，错误中不含直链', async () => {
    request.mockImplementation(async () => Response.json([{ id: 1, url }]))
    const result = await invoke('play', { id })
    expect(result).toMatchObject({ status: 'failed', error: { code: 'audio_mismatch', retryable: false } })
    expect(result.artifacts).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain(url)
  })

  it('取消播放会同时中止音源和详情请求', async () => {
    const controller = new AbortController()
    request.mockImplementation((_endpoint, init) => new Promise((_resolve, reject) => {
      const signal = init!.signal!
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const pending = invoke('play', { id }, controller.signal)
    expect(request).toHaveBeenCalledTimes(2)
    controller.abort(new Error('cancelled'))
    expect(request.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true)
    await expect(pending).rejects.toThrow('cancelled')
  })
})

describe('歌词和热评', () => {
  it('歌词去除时间轴和元数据，保留分行、角色标记和原始标点', async () => {
    const lyric = '[ar:歌手]\n[00:01.20][00:05.60][合]第一行\n[00:02]第二行 *'
    request.mockResolvedValueOnce(Response.json({ code: 200, lrc: { lyric } }))
    expect(await invoke('lyrics', { id })).toEqual({
      status: 'success', output: { id, lyrics: '[合]第一行\n第二行 *' },
    })
  })

  it('热评最多五条，正文中的破折号不影响作者字段', async () => {
    const hotComments = Array.from({ length: 6 }, (_, i) => ({ content: '甲 —— 乙 ' + i, user: { nickname: '作者' + i } }))
    request.mockResolvedValueOnce(Response.json({ code: 200, hotComments }))
    expect(await invoke('comments', { id })).toEqual({
      status: 'success',
      output: { id, comments: hotComments.slice(0, 5).map(c => ({ content: c.content, author: c.user.nickname })) },
    })
  })

  it.each([['lyrics', ''], ['comments', []]] as const)('%s 区分暂无内容与服务故障', async (name, empty) => {
    request.mockResolvedValueOnce(Response.json({ code: 200 })).mockRejectedValueOnce(new Error(url))
    expect(await invoke(name, { id })).toEqual({ status: 'success', output: { id, [name]: empty } })
    const failed = await invoke(name, { id })
    expect(failed).toMatchObject({ status: 'failed', error: { code: name + '_failed', retryable: true } })
    expect(JSON.stringify(failed)).not.toContain(url)
  })
})
