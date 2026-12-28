import { MAX_QUERY_LENGTH, pageSize } from '../config.js'
import { SearchError, searchSongs } from '../netease.js'
import { failed, readOnly, songId, type MusicTool } from './common.js'

export const search: MusicTool = {
  ...readOnly,
  // 首次查询、一次验证重试和末页探测分别有独立的请求时限。
  timeoutMs: 18_000,
  description: '按歌名或歌手搜索网易云单曲，返回候选歌曲和是否还有下一页。只查歌或推荐时用此工具即可。需要播放时请核对歌名、歌手和版本，再使用结果中的 id。',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['query'],
    properties: {
      query: { type: 'string', pattern: '\\S', maxLength: MAX_QUERY_LENGTH, description: '歌名、歌手或二者组合。' },
      page: { type: 'integer', minimum: 1, description: '从 1 开始的页码，默认 1。' },
    },
  },
  outputSchema: {
    type: 'object', additionalProperties: false, required: ['page', 'songs', 'hasNext'],
    properties: {
      page: { type: 'integer', minimum: 1 },
      hasNext: { type: 'boolean' },
      songs: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['id', 'title', 'artist'],
          properties: {
            id: songId, title: { type: 'string' }, artist: { type: 'string' },
            album: { type: 'string' }, durationMs: { type: 'number', description: '歌曲时长，单位为毫秒。' },
          },
        },
      },
    },
  },
  async handler({ input, ctx, signal }) {
    const { query, page = 1 } = input as { query: string; page?: number }
    const size = pageSize(ctx.config)
    if (!Number.isSafeInteger(page * size)) return failed('invalid_page', '搜索页码过大。')
    try {
      const { songs, hasNext } = await searchSongs(query.trim(), size, (page - 1) * size, ctx.logger, signal)
      return { status: 'success', output: { page, songs, hasNext } }
    } catch (error) {
      signal.throwIfAborted()
      return failed('search_failed', error instanceof SearchError ? error.message : '处理网易云搜索结果时发生错误')
    }
  },
}
