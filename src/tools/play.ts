import { resolveAudio } from '../audio.js'
import { songDetail } from '../netease.js'
import { byId, failed, songId, type MusicTool } from './common.js'

export const play: MusicTool = {
  ...byId,
  description: '用户明确想听歌时，按网易云单曲 ID 返回一条语音附件和可用的歌曲信息。仅查询、推荐或分享卡片时无需播放。歌曲版本不明确时先询问用户。',
  outputSchema: {
    type: 'object', additionalProperties: false, required: ['id'],
    properties: { id: songId, title: { type: 'string' }, artist: { type: 'string' } },
  },
  async handler({ input, ctx, signal }) {
    const { id } = input as { id: string }
    const [source, detail] = await Promise.all([
      resolveAudio(id, ctx.logger, signal),
      songDetail(id, signal).catch(() => undefined),
    ])
    signal.throwIfAborted()
    if ('reason' in source) {
      return failed(`audio_${source.reason}`, source.message, source.reason === 'network' || source.reason === 'service')
    }

    // output 会进入模型上下文和工具历史，带签名的地址只交给媒体通道。
    return {
      status: 'success',
      output: { id, title: detail?.title || undefined, artist: detail?.artist || undefined },
      artifacts: [{ type: 'voice', url: source.url }],
    }
  },
}
