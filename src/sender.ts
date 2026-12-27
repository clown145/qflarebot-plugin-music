import type { Session } from '@qqbot/sdk'

export function fromBot(session: Session): boolean {
  if (session.userId && session.userId === session.botId) return true
  const raw = session.raw as { author?: { bot?: boolean; id?: string } } | null
  return raw?.author?.bot === true || Boolean(session.botId && raw?.author?.id === session.botId)
}
