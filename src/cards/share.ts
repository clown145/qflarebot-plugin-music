import { button, keyboard, type CardInput } from '@qqbot/sdk'
import { songIdFromCard } from './card.js'
import { resolveAudio } from '../audio.js'
import { bytes, markdownText, MAX_BYTES, sendMarkdown } from '../markdown.js'
import { songDetail, type Song } from '../netease.js'
import { fromBot } from '../sender.js'

function trackInfo(song: Song): string {
  const lines = [`## ${markdownText(song.title)}`, markdownText(song.artist)]
  const metadata: string[] = []
  if (song.album) metadata.push(`《${markdownText(song.album)}》`)
  if (song.durationMs) {
    const sec = Math.floor(song.durationMs / 1000)
    metadata.push(`${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`)
  }
  if (metadata.length) lines.push('> ' + metadata.join(' · '))
  return lines.join('\n')
}

export async function shareSong({ card, session, ctx }: CardInput) {
  if (fromBot(session) || session.addressedToOthers) return
  const id = await songIdFromCard(card)
  if (!id) return

  // 元数据接口和直链接口独立，任一失败都保留另一边的结果。
  const [detail, source] = await Promise.all([
    songDetail(id).catch(() => undefined),
    resolveAudio(id, ctx.logger),
  ])
  const { title, desc } = card.fields
  const song = {
    ...detail,
    id,
    title: detail?.title || (typeof title === 'string' && title.trim()) || '网易云单曲 ' + id,
    artist: detail?.artist || (typeof desc === 'string' && desc.trim()) || '未知歌手',
  }
  const info = trackInfo(song)
  const link = 'url' in source ? ['音频直链', '```', source.url, '```'].join('\n') : source.message
  const actions = keyboard([[
    button.callback('歌词', id, { id: 'music_lyrics' }),
    button.callback('热评', id, { id: 'music_comments' }),
  ]])
  const body = info + '\n\n' + link
  const split = bytes(body) > MAX_BYTES
  const sent = await sendMarkdown(session, split ? info : body, actions)
  if (!sent.ok) ctx.logger.warn('网易云卡片回复发送失败', { status: sent.status, code: sent.code })
  if (!split) return

  // 有签名的 URL 不能截断，也不能做 Markdown 转义。
  const followup = await sendMarkdown(session, bytes(link) <= MAX_BYTES ? link : '音频直链过长，无法完整显示。')
  if (!followup.ok) ctx.logger.warn('音频直链发送失败', { status: followup.status, code: followup.code })
}
