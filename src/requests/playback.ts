import type { Logger, Session } from '@qqbot/sdk'
import { resolveAudio } from '../audio.js'
import { md } from '../markdown.js'

export async function play(session: Session, id: string, logger?: Pick<Logger, 'warn'>) {
  const source = await resolveAudio(id, logger)
  if ('message' in source) return md(source.message)

  const sent = await session.reply({ media: { type: 'voice', url: source.url } }).catch(() => undefined)
  if (!sent?.ok) {
    logger?.warn('网易云语音发送失败', { status: sent?.status, code: sent?.code })
    return md('语音发送失败，请稍后再试。')
  }
}
