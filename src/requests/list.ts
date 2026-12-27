import { button, keyboard, type Button, type ButtonPermission, type Scene } from '@qqbot/sdk'
import { LIST_SECONDS } from '../config.js'
import { bytes, markdownText, MAX_BYTES, prefill } from '../markdown.js'
import type { Song } from '../netease.js'
import type { Page } from './store.js'

interface ListView {
  page: Page
  songs: Song[]
  hasNext: boolean
  owner: string
  token: string
  scene: Scene
  prefix: string | undefined
}

// 选择转义后最短的前缀。框架按最长前缀匹配，需避免命令名或“选”被截掉。
export function commandPrefix(prefixes: readonly string[]): string | undefined {
  const candidates = prefixes.filter(p => p === p.trimStart() && !/[\r\n]/.test(p))
  const cost = (p: string) => bytes(prefill(p, '', 0))
  return candidates.sort((a, b) => cost(a) - cost(b)).find(prefix => {
    const start = prefix + '点歌 选 '
    return !prefixes.some(p => p.length > prefix.length && (start.startsWith(p) || p.startsWith(start)))
  })
}

function instructions({ scene, prefix }: ListView, clickable: boolean): string {
  if (scene === 'c2c') return clickable ? '点歌名并发送，或直接发送序号。' : '直接发送序号选歌。'
  if (prefix === undefined) return clickable ? '@ 机器人发送序号，点歌名后也需 @ 机器人。' : '@ 机器人发送序号选歌。'
  return (clickable ? '点歌名并发送，或' : '') + '引用本列表回复序号，也可 @ 机器人发送序号。'
}

function listContent(view: ListView, clickable = true): string {
  const { page, songs, token, prefix } = view
  const heading = `## ${markdownText(page.query, 90)} · 第 ${page.number} 页`
  const hint = `> ${LIST_SECONDS} 秒内${instructions(view, clickable)}`
  const commands = songs.map(song => `${prefix ?? ''}点歌 选 ${song.id} ${token}`)

  // 按转义后的完整指令预留空间。连简短歌名和歌手都放不下时改用编号列表。
  const overhead = commands.reduce((sum, cmd, i) =>
    sum + bytes(`\n${i + 1}.  · `) + (clickable ? bytes(prefill(cmd, '', 0)) : 0), bytes(heading + '\n' + hint))
  const perSong = Math.floor((MAX_BYTES - overhead) / songs.length)
  if (clickable && perSong < 24) return listContent(view, false)
  const titleBytes = Math.floor(perSong * 0.6)
  const lines = songs.map((song, i) => {
    const title = clickable ? prefill(commands[i]!, song.title, titleBytes) : markdownText(song.title, titleBytes)
    const artist = markdownText(song.artist, perSong - titleBytes)
    return `${i + 1}. ${title} · ${artist}`
  })
  return [heading, ...lines, hint].join('\n')
}

export function listMessage(view: ListView) {
  const { page, hasNext, owner, token } = view
  const nav: Button[] = []
  const permission: ButtonPermission = { type: 0, specify_user_ids: [owner] }
  if (page.number > 1) nav.push(button.callback('上一页', token, { id: 'music_prev', permission }))
  if (hasNext) nav.push(button.callback('下一页', token, { id: 'music_next', permission }))
  return {
    content: listContent(view),
    keyboard: nav.length ? keyboard([nav]) : undefined,
  }
}
