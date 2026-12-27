import type { Session } from '@qqbot/sdk'
import { md } from '../markdown.js'
import { audioUrl } from '../netease.js'

export async function play(session: Session, id: string) {
  const url = await audioUrl(id).catch(() => undefined)
  if (!url) return md('暂时没有这首歌的可用音源。')

  const sent = await session.reply({ media: { type: 'voice', url } })
  if (!sent.ok) return md('语音发送失败，请稍后再试。')
}
