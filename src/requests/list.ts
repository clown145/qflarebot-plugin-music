import { button, keyboard, type Button, type ButtonPermission } from '@qqbot/sdk'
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
  prefix: string
}

export function listMessage(view: ListView) {
  const { page, songs, hasNext, owner, token, prefix } = view
  const heading = `## ${markdownText(page.query, 90)} · 第 ${page.number} 页`
  const hint = `> ${LIST_SECONDS} 秒内点击歌名并发送预填指令。`
  const commands = songs.map(song => `${prefix}点歌 选 ${song.id} ${token}`)

  // 先给每一条完整指令留空间，只在剩余预算内截短歌名和歌手。
  const overhead = commands.reduce((sum, cmd) => sum + bytes(prefill(cmd, '', 0)) + 11, 0)
  const perSong = Math.floor((MAX_BYTES - bytes(heading + hint) - overhead - 2) / songs.length)
  const lines = songs.map((song, i) => {
    const title = prefill(commands[i]!, song.title, Math.floor(perSong * 0.6))
    const artist = markdownText(song.artist, Math.floor(perSong * 0.4))
    return `${i + 1}. ${title} · ${artist}`
  })

  const nav: Button[] = []
  const permission: ButtonPermission = { type: 0, specify_user_ids: [owner] }
  if (page.number > 1) nav.push(button.callback('上一页', token, { id: 'music_prev', permission }))
  if (hasNext) nav.push(button.callback('下一页', token, { id: 'music_next', permission }))
  return {
    content: [heading, ...lines, hint].join('\n'),
    keyboard: nav.length ? keyboard([nav]) : undefined,
  }
}
