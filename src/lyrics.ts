// 只剥离 LRC 时间轴和常见元数据，保留 [合] 等歌词正文。
const lrcPrefix = /^(?:\[(?:\d+:\d{2}(?:[.:]\d+)?|(?:ar|ti|al|by|offset|length|re|ve|au|tool):[^\]]*)\]\s*)+/i

export function lyricLines(lrc = ''): string[] {
  return lrc.split(/\r?\n/)
    .map(line => line.trim().replace(lrcPrefix, ''))
    .filter(Boolean)
}
