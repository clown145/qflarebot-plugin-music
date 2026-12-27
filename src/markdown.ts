import type { Keyboard, Session } from '@qqbot/sdk'

const encoder = new TextEncoder()
export const MAX_BYTES = 1950

export function bytes(text: string): number {
  return encoder.encode(text).length
}

function fit(text: string, limit: number, escape: (ch: string) => string): string {
  const parts: string[] = []
  let size = 0
  for (const ch of text.replace(/\s+/g, ' ').trim()) {
    const part = escape(ch)
    size += bytes(part)
    if (size > limit) {
      size -= bytes(part)
      while (parts.length && size + 3 > limit) size -= bytes(parts.pop()!)
      return parts.join('') + '…'
    }
    parts.push(part)
  }
  return parts.join('')
}

export function markdownText(text: string, limit = 240): string {
  return fit(text, limit, ch => {
    if (ch === '<') return '＜'
    if (ch === '>') return '＞'
    return /[\\`*_[\]()~|#]/.test(ch) ? '\\' + ch : ch
  })
}

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

export function prefill(command: string, label: string, labelBytes: number): string {
  const escape = (ch: string) => entities[ch] ?? ch
  const text = Array.from(command, escape).join('')
  const show = fit(label, labelBytes, escape)
  return `<qqbot-cmd-input text="${text}" show="${show}" reference="false" />`
}

export function md(content: string) {
  return { markdown: { content } }
}

// 没有自定义键盘权限时保留可点击的正文。网络错误的投递结果未知，不重发。
export async function sendMarkdown(session: Session, content: string, keyboard?: Keyboard) {
  const message = md(content)
  if (!keyboard) return session.reply(message)
  const sent = await session.reply({ ...message, keyboard })
  if (!sent.ok && (sent.status === 400 || sent.status === 403)) return session.reply(message)
  return sent
}
