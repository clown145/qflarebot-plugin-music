import type { Logger } from '@qqbot/sdk'

export interface Song {
  id: string
  title: string
  artist: string
  album?: string
  durationMs?: number
}

const MUSIC = 'https://music.163.com'
const METING = 'https://api.qijieya.cn/meting/'
const TIMEOUT_MS = 6500
const SEARCH_RETRY_MS = 1000
export const SONG_ID = /^[1-9]\d{0,18}$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

// 每次请求保留自己的超时，工具被取消或到达调用方的截止时间时也要停止。
function requestSignal(parent?: AbortSignal, timeout = TIMEOUT_MS) {
  const signal = AbortSignal.timeout(timeout)
  return parent ? AbortSignal.any([parent, signal]) : signal
}

async function request(url: string, signal: AbortSignal): Promise<Response> {
  signal.throwIfAborted()
  try {
    return await fetch(url, {
      method: 'GET',
      headers: url.startsWith(`${MUSIC}/`) ? { Referer: `${MUSIC}/` } : {},
      redirect: 'manual',
      signal,
    })
  } catch {
    throw new Error('音乐服务请求失败')
  }
}

async function readJson(response: Response): Promise<unknown> {
  const type = response.headers.get('content-type') ?? ''
  if (!response.ok || /^(audio\/|application\/octet-stream)/i.test(type)) {
    void response.body?.cancel().catch(() => {})
    throw new Error('音乐服务暂时不可用')
  }
  try {
    return await response.json()
  } catch {
    throw new Error('音乐服务响应异常')
  }
}

function checkCode(data: Record<string, unknown>) {
  if (data.code !== 200) throw new Error('网易云音乐请求失败')
  return data
}

async function api(path: string, signal?: AbortSignal) {
  const response = await request(`${MUSIC}/api/${path}`, requestSignal(signal))
  return checkCode(record(await readJson(response)))
}

function isMediaUrl(url: URL): boolean {
  return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.endsWith('.music.126.net')
}

function songMetadata(value: unknown): Song | undefined {
  const song = record(value)
  const id = Number.isSafeInteger(song.id) ? String(song.id) : text(song.id)
  const aliases = song.alia ?? song.alias
  const title = text(song.name) || (Array.isArray(aliases) ? aliases.map(text).find(Boolean) : undefined)
  if (!SONG_ID.test(id)) return

  const artists = song.ar ?? song.artists
  const artist = Array.isArray(artists) ? artists.map(a => text(record(a).name)).filter(Boolean).join(' / ') : ''
  const album = record(song.al ?? song.album)
  const duration = song.dt ?? song.duration
  return {
    id,
    title: title ?? '',
    artist,
    album: text(album.name) || undefined,
    durationMs: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : undefined,
  }
}

// 搜索需要可显示的曲名。卡片详情允许缺字段，由分享卡片补足。
function parseSong(value: unknown): Song | undefined {
  const song = songMetadata(value)
  if (!song?.title) return
  return song.artist ? song : { ...song, artist: '未知歌手' }
}

// 验证响应含临时令牌和签名链接，日志只取诊断所需的字段。
function searchSummary({ code, message, msg, result, data }: Record<string, unknown>) {
  const { verifyType } = record(data)
  const { songs, songCount } = record(result)
  const summary = {
    code: typeof code === 'number' ? code : null,
    message: (text(message) || text(msg)).slice(0, 160) || undefined,
    verifyType: typeof verifyType === 'number' ? verifyType : undefined,
    songCount: typeof songCount === 'number' ? songCount : undefined,
    received: Array.isArray(songs) ? songs.length : null,
  }
  if (typeof result === 'string') {
    return { ...summary, resultType: 'string', length: result.length, hex: /^[0-9a-f]+$/i.test(result) }
  }
  return { ...summary, resultType: result === null ? 'null' : Array.isArray(result) ? 'array' : typeof result }
}

// 只向会话展示插件生成的错误，不透传上游的验证链接或异常正文。
export class SearchError extends Error {}

type SearchLogger = Pick<Logger, 'debug'>
const PROBE_TIMEOUT_MS = 2500

interface SearchInput {
  query: string
  limit: number
  offset: number
  logger?: SearchLogger
  signal?: AbortSignal
}

export async function searchSongs(query: string, limit: number, offset: number, logger?: SearchLogger, signal?: AbortSignal) {
  const input = { query, limit, offset, logger, signal }
  const { songs, full, total } = await searchPage(input)
  const nextOffset = offset + limit
  if (!full) return { songs, hasNext: false }
  if (total > nextOffset) return { songs, hasNext: true }

  // 满页时 songCount 可能低估总数。只按原页长探测一次，失败或重复末页都保留本页。
  const next = await searchOnce({ ...input, offset: nextOffset }, 'probe').catch(() => null)
  signal?.throwIfAborted()
  const current = new Set(songs.map(song => song.id))
  return { songs, hasNext: next?.songs.some(song => !current.has(song.id)) ?? false }
}

function waitForRetry(signal?: AbortSignal) {
  signal?.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, SEARCH_RETRY_MS)
    function cancel() {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

async function searchPage(input: SearchInput) {
  const first = await searchOnce(input)
  if (first) return first

  input.logger?.debug('网易云搜索要求验证，准备重试一次', { code: -462, delayMs: SEARCH_RETRY_MS })
  await waitForRetry(input.signal)
  const retry = await searchOnce(input).catch((error: unknown) => {
    input.signal?.throwIfAborted()
    const reason = error instanceof SearchError ? error.message : '网易云搜索请求失败'
    throw new SearchError(`网易云要求验证（-462），自动重试 1 次后仍失败。\n${reason}`)
  })
  if (!retry) throw new SearchError('已自动重试 1 次，网易云仍要求安全验证（-462）')
  return retry
}

// 仅业务码 -462 返回 null，正常空页和其他错误都不重试。
async function searchOnce({ query, limit, offset, logger, signal: parent }: SearchInput, mode: 'page' | 'probe' = 'page') {
  // cloudsearch 的 offset 必须与每页请求量对齐，多取一首会导致跨页重复。
  const params = new URLSearchParams({ s: query, type: '1', offset: String(offset), limit: String(limit) })
  const signal = requestSignal(parent, mode === 'probe' ? PROBE_TIMEOUT_MS : TIMEOUT_MS)
  const label = mode === 'probe' ? '网易云下一页探测' : '网易云搜索'
  let response: Response | undefined
  let data: Record<string, unknown>
  try {
    response = await request(`${MUSIC}/api/cloudsearch/pc?${params}`, signal)
    data = record(await readJson(response))
  } catch {
    parent?.throwIfAborted()
    logger?.debug(`${label}请求失败`, {
      limit, offset, status: response?.status, contentType: response?.headers.get('content-type'),
      reason: signal.aborted ? '超时' : response ? '响应不可用' : '网络错误',
    })
    if (signal.aborted) throw new SearchError('网易云搜索请求超时')
    if (!response) throw new SearchError('连接网易云搜索服务失败')
    if (!response.ok) throw new SearchError(`网易云搜索服务返回 HTTP ${response.status}`)
    throw new SearchError('网易云搜索响应格式异常')
  }

  const { songs, songCount } = record(data.result)
  const items = Array.isArray(songs) ? songs : undefined
  const page = items?.slice(0, limit).map(parseSong).filter(song => song !== undefined) ?? []
  logger?.debug(`${label}响应`, {
    limit, offset, status: response.status, ...searchSummary(data), parsed: page.length,
  })
  if (data.code === -462) return null
  if (data.code === 406) throw new SearchError('网易云搜索请求过于频繁（406）')
  if (data.code !== 200) {
    if (typeof data.code === 'number') throw new SearchError(`网易云搜索失败（错误码 ${data.code}）`)
    throw new SearchError('网易云搜索响应格式异常')
  }
  if (!items && !(songCount === 0 && songs == null)) throw new SearchError('网易云搜索响应格式异常')
  if (items?.length && !page.length) throw new SearchError('网易云返回的歌曲信息无法解析')

  const total = typeof songCount === 'number' && Number.isSafeInteger(songCount) ? songCount : 0
  return { songs: page, full: (items?.length ?? 0) >= limit, total }
}

export async function songDetail(id: string, signal?: AbortSignal): Promise<Song | undefined> {
  if (!SONG_ID.test(id)) return
  const { songs } = await api(`song/detail?id=${id}&ids=[${id}]`, signal)
  if (Array.isArray(songs)) return songs.map(songMetadata).find(song => song?.id === id)
}

export async function lyrics(id: string, signal?: AbortSignal): Promise<string | undefined> {
  if (!SONG_ID.test(id)) return
  const { lrc } = await api(`song/lyric?id=${id}&lv=-1&kv=-1&tv=-1`, signal)
  return text(record(lrc).lyric) || undefined
}

export async function hotComments(id: string, signal?: AbortSignal) {
  if (!SONG_ID.test(id)) return []
  const data = await api(`v1/resource/comments/R_SO_4_${id}?offset=0&limit=1`, signal)
  if (!Array.isArray(data.hotComments)) return []
  return data.hotComments.flatMap(value => {
    const comment = record(value)
    const content = text(comment.content)
    const author = text(record(comment.user).nickname)
    return content ? [{ content, author }] : []
  }).slice(0, 5)
}

function parseUrl(raw: string, base?: string): URL | undefined {
  if (!raw || /[\s\\`]/.test(raw)) return
  try {
    const url = new URL(raw, base)
    if (!url.username && !url.password && !url.port) return url
  } catch {
    return
  }
}

function isRedirector(url: URL, id: string): boolean {
  const ids = url.searchParams.getAll('id')
  if (ids.length !== 1) return false
  if (url.origin === MUSIC && url.pathname === '/song/media/outer/url') {
    return ids[0] === id || ids[0] === `${id}.mp3`
  }
  const types = url.searchParams.getAll('type')
  return url.origin === 'https://api.qijieya.cn' && /^\/meting\/?$/.test(url.pathname)
    && types.length === 1 && types[0] === 'url' && ids[0] === id
    && url.searchParams.getAll('server').every(server => server === 'netease')
}

export class AudioError extends Error {
  constructor(readonly reason: 'mismatch' | 'invalid' | 'service', readonly status?: number) {
    super('音源解析失败')
  }
}

async function audioFromJson(response: Response, endpoint: string, id: string): Promise<URL | undefined> {
  const data = await readJson(response).catch(() => {
    throw new AudioError('invalid', response.status)
  })
  if (Array.isArray(data) && !data.length) return
  const song = record(Array.isArray(data) ? data[0] : data)
  if (song.error) throw new AudioError('service')
  if (song.id != null) {
    const actual = Number.isSafeInteger(song.id) ? String(song.id) : text(song.id)
    if (actual !== id) throw new AudioError('mismatch')
  }
  if (song.url === null || (typeof song.url === 'string' && !song.url.trim())) return
  const url = parseUrl(text(song.url), endpoint)
  if (!url || (!isMediaUrl(url) && !isRedirector(url, id))) throw new AudioError('invalid')
  return url
}

export async function audioUrl(id: string, parent?: AbortSignal): Promise<string | undefined> {
  if (!SONG_ID.test(id)) return
  const signal = requestSignal(parent)
  let url = new URL(`${METING}?server=netease&type=url&id=${id}`)
  for (let hop = 0; hop < 2; hop++) {
    const response = await request(url.href, signal)
    let target: URL | undefined
    if (hop === 0 && response.status === 200) {
      target = await audioFromJson(response, url.href, id)
    } else {
      // Meting 的跳转正文可能混有 PHP 警告，只读 Location。
      void response.body?.cancel().catch(() => {})
      if (response.status >= 400) throw new AudioError('service', response.status)
      if (![301, 302, 303, 307, 308].includes(response.status)) return
      target = parseUrl(response.headers.get('location') ?? '', url.href)
    }
    if (!target) return
    if (isMediaUrl(target)) return target.href
    if (!isRedirector(target, id)) return
    url = target
  }
}
