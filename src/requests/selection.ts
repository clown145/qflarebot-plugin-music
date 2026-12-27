import { isMessageEvent, type EventInput, type Middleware } from '@qqbot/sdk'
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

// 正则规则的 block 是静态的。只有确认数字对应本人的列表后，才停止向聊天插件分发。
export const selectNumber: Middleware<Config> = async (input, next) => {
  const { ctx, session } = input
  if (!isMessageEvent(session.event) || !/^(?:[1-9]|10)$/.test(session.content)) return next()
  if (session.scene !== 'group' && session.scene !== 'c2c') return next()
  if (!session.userId || session.addressedToOthers || fromBot(session) || session.card || session.attachments.length) return next()

  let menu
  try {
    menu = await numberedMenu(ctx.db, session)
  } catch {
    ctx.logger.warn('读取序号选歌列表失败')
    return next()
  }
  if (!menu) {
    ctx.logger.debug('序号未匹配到可选列表')
    return next()
  }
  const id = menu.songIds[Number(session.content) - 1]
  if (!id && session.scene === 'group' && !session.atMe && !session.quote) return next()

  const reply = id ? await choose(input, menu.token, id) : md(`请发送本页的歌曲序号（1–${menu.songIds.length}）。`)
  if (reply) {
    const sent = await session.reply(reply).catch(() => undefined)
    if (!sent?.ok) ctx.logger.warn('发送选歌提示失败', { status: sent?.status, code: sent?.code })
  }
}
