import { readCard } from '@qqbot/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { songIdFromCard } from './card.js'

function share(url: unknown) {
  return readCard('qq.group.message', {
    message_type: 3,
    ark_data: {
      ark_type: 'tuwen',
      fields: { tag: '网易云音乐', title: '生年不满百 Vive Hodie', jump_url: url },
    },
  })!
}

describe('网易云单曲卡片', () => {
  const request = vi.fn<typeof fetch>()
  beforeEach(() => { vi.stubGlobal('fetch', request.mockReset()) })
  afterEach(() => { vi.unstubAllGlobals() })

  it.each([
    'https://y.music.163.com/m/song?id=3411268312&userid=123&dlt=0846',
    'https://music.163.com/song?share=qq&amp;id=3411268312',
    'https://music.163.com/#/song?id=3411268312',
    'https://y.music.163.com/m/song/3411268312/',
    'https://music.163.com/song/3411268312?userid=123',
    'https://music.163.com/#/song/3411268312/',
    'https://music.163.com/song/3411268312/?id=3411268312',
    'https://music.163.com/song/media/outer/url?id=3411268312.mp3',
  ])('从 %s 读取单曲 ID', async url => {
    expect(await songIdFromCard(share(url))).toBe('3411268312')
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    undefined, 42, 'https://',
    'https://music.163.com/playlist?id=123',
    'https://music.163.com.evil.test/song?id=123',
    'https://evil.test@music.163.com/song?id=123',
    'https://music.163.com/song?id=0',
    'https://music.163.com/song?id=123abc',
    'https://music.163.com/song?id=123.mp3',
    'https://music.163.com/song/media/outer/url?id=123.mp3.mp3',
    'https://music.163.com/song?id=123&id=456',
    'https://music.163.com/m/song/123/?id=456',
    'https://music.163.com/song/123?id=123&id=123',
    'https://music.163.com/m/song/0/',
    'https://music.163.com/m/song/123/extra',
    'https://music.163.com/album/123/',
    'https://music.163.com/playlist/123/',
    'https://163cn.tv.evil.test/abc',
    'https://163cn.tv/abc/def',
    'https://163cn.tv:8080/abc',
  ])('忽略无效或非单曲链接 %s，不按标题猜歌', async url => {
    expect(await songIdFromCard(share(url))).toBeUndefined()
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    ['https://y.music.163.com/m/song?id=123', '123'],
    ['https://music.163.com/song/123/', '123'],
    ['https://163cn.tv/next', undefined],
    ['https://evil.test/song?id=123', undefined],
    ['https://music.163.com/album?id=123', undefined],
  ] as const)('只请求规范化短链，不跟随跳转到 %s', async (location, expected) => {
    request.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
    expect(await songIdFromCard(share('http://163cn.tv/aB_1-2/?share=qq'))).toBe(expected)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('https://163cn.tv/aB_1-2', {
      redirect: 'manual', signal: expect.any(AbortSignal),
    })
  })

  it('短链请求失败时静默忽略', async () => {
    request.mockRejectedValueOnce(new Error('timeout'))
    expect(await songIdFromCard(share('https://163cn.tv/abc'))).toBeUndefined()
  })
})
