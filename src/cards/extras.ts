import type { ButtonHandler } from '@qqbot/sdk'
import { bytes, markdownText, MAX_BYTES, md } from '../markdown.js'
import { hotComments, lyrics, SONG_ID } from '../netease.js'

// 只剥离 LRC 时间轴和常见元数据，保留 [合] 等歌词正文。
const lrcPrefix = /^(?:\[(?:\d+:\d{2}(?:[.:]\d+)?|(?:ar|ti|al|by|offset|length|re|ve|au|tool):[^\]]*)\]\s*)+/i

function lyricLines(lrc: string): string[] {
  return lrc.split(/\r?\n/)
    .map(line => line.trim().replace(lrcPrefix, ''))
    .filter(Boolean)
}

export function extra(kind: '歌词' | '热评'): ButtonHandler {
  return async ({ interaction, buttonData: id }) => {
    if (!SONG_ID.test(id)) return 1
    await interaction.ack(0)
    let lines: string[]
    try {
      lines = kind === '歌词' ? lyricLines((await lyrics(id)) ?? '') : await hotComments(id)
    } catch {
      return md(`暂时无法获取${kind}，请稍后再试。`)
    }
    if (!lines.length) return md(`这首歌暂无${kind}。`)

    const chunks: ReturnType<typeof md>[] = []
    let content = '## ' + kind
    for (const line of lines) {
      const next = (kind === '歌词' ? '\n' : '\n\n') + markdownText(line, 600)
      if (bytes(content + next) > MAX_BYTES - 20) {
        if (chunks.length === 4) {
          content += '\n…'
          break
        }
        chunks.push(md(content))
        content = '## ' + kind + '（续）'
      }
      content += next
    }
    return [...chunks, md(content)]
  }
}
