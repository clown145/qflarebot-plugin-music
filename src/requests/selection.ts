import type { EventInput } from '@qqbot/sdk'
import type { Config } from '../config.js'
import { md } from '../markdown.js'
import { fromBot } from '../sender.js'
import { play } from './playback.js'
import { recallNow } from './recall.js'
import { numberedMenu, selectSong } from './store.js'

export const inactive = '这张列表已失效或属于其他人，请重新点歌。'
export const unavailable = '暂时无法访问选歌列表，请稍后重试。'

// 预填指令和序号最终都要在同一条 SQL 中校验并消耗列表。
export async function choose({ ctx, session }: EventInput<Config>, token: string, id: string) {
  try {
    const receipt = await selectSong(ctx.db, session, token, id)
    if (!receipt) return md(inactive)
    recallNow(ctx, receipt)
  } catch {
    ctx.logger.warn('读取选歌记录失败')
    return md(unavailable)
  }
  return play(session, id, ctx.logger)
}

export async function selectNumber(input: EventInput<Config>) {
  const { ctx, session } = input
  if (!session.userId || session.addressedToOthers || fromBot(session) || session.card || session.attachments.length) return
  let menu
  try {
    menu = await numberedMenu(ctx.db, session)
  } catch {
    ctx.logger.warn('读取序号选歌列表失败')
    if (session.quote || session.atMe) return md(unavailable)
    return
  }
  if (!menu) return
  const id = menu.songIds[Number(session.content) - 1]
  if (!id) {
    if (session.scene === 'group' && !session.atMe && !session.quote) return
    return md(`请发送本页的歌曲序号（1–${menu.songIds.length}）。`)
  }
  return choose(input, menu.token, id)
}
