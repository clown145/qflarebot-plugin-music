import type { Card } from '@qqbot/sdk'
import { SONG_ID } from '../netease.js'

const MUSIC_HOSTS = new Set(['music.163.com', 'y.music.163.com', 'm.music.163.com'])
const OUTER_PATH = '/song/media/outer/url'
const SONG_PATHS = new Set(['/song', '/m/song', OUTER_PATH])

function parseUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\/[^\s\\]+$/i.test(value)) return
  const url = new URL(value.replaceAll('&amp;', '&'))
  if (url.username || url.password || url.port) return
  return url
}

async function expandShortLink(url: URL): Promise<URL | undefined> {
  const code = /^\/([\w-]{1,64})\/?$/.exec(url.pathname)?.[1]
  if (!code) return

  // 只请求重建的短链。跳转目标仅用于读取歌曲 ID。
  const response = await fetch('https://163cn.tv/' + code, {
    redirect: 'manual',
    signal: AbortSignal.timeout(3000),
  })
  await response.body?.cancel()
  if (![301, 302, 303, 307, 308].includes(response.status)) return
  return parseUrl(response.headers.get('Location'))
}

export async function songIdFromCard(card: Card): Promise<string | undefined> {
  try {
    let url = parseUrl(card.fields.jump_url)
    if (url?.hostname === '163cn.tv') url = await expandShortLink(url)
    if (!url || !MUSIC_HOSTS.has(url.hostname)) return

    // 网页版的 /#/song?id=… 把路径和参数都放在了片段中。
    const route = url.pathname === '/' ? url.hash.slice(1) : url.pathname + url.search
    const query = route.indexOf('?')
    const path = (query < 0 ? route : route.slice(0, query)).replace(/\/$/, '')
    const ids = query < 0 ? [] : new URLSearchParams(route.slice(query + 1)).getAll('id')
    const pathId = /^\/(?:m\/)?song\/(\d+)$/.exec(path)?.[1]
    if (pathId) {
      if (ids.length > 1 || (ids.length === 1 && ids[0] !== pathId)) return
      return SONG_ID.test(pathId) ? pathId : undefined
    }
    if (!SONG_PATHS.has(path) || ids.length !== 1 || !ids[0]) return
    const id = path === OUTER_PATH ? ids[0].replace(/\.mp3$/, '') : ids[0]
    if (SONG_ID.test(id)) return id
  } catch {
    // 链接无效或短链解析失败时忽略卡片。
    return
  }
}
