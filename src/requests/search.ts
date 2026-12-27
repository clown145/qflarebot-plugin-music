import {
  CORE_COMMANDS_SERVICE, type ButtonHandler, type CommandInput,
  type CoreCommandsService, type EventInput, type PluginContext,
} from '@qqbot/sdk'
import { pageSize, type Config } from '../config.js'
import { md, prefill, sendMarkdown } from '../markdown.js'
import { SearchError, searchSongs, SONG_ID } from '../netease.js'
import { listMessage } from './list.js'
import { play } from './playback.js'
import { recallNow } from './recall.js'
import { adjacentPage, LIST_TOKEN, registerPage, selectSong, type Page } from './store.js'

const inactive = '这张列表已失效或属于其他人，请重新点歌。'
const unavailable = '暂时无法访问选歌列表，请稍后重试。'

function commandPrefix(ctx: PluginContext<Config>): string {
  const service = ctx.service<CoreCommandsService>(CORE_COMMANDS_SERVICE)
  const prefixes = service.list().prefixes.filter(p => p === p.trimStart())
  // 框架按最长前缀匹配，避免“/点”这样的前缀吃掉“/点歌”的首字。
  return prefixes.find(p => !prefixes.some(q => q.length > p.length && (p + '点歌 ').startsWith(q))) ?? ''
}

async function showPage({ ctx, session }: EventInput<Config>, page: Page, previous?: string) {
  const { query, number, size } = page
  let result
  try {
    result = await searchSongs(query, size, (number - 1) * size, ctx.logger)
  } catch (error) {
    const reason = error instanceof SearchError ? error.message : '处理网易云搜索结果时发生错误'
    return md(`${reason}，请稍后再试。`)
  }
  const { songs, hasNext } = result
  if (!songs.length) return md(previous ? '这一页没有可选歌曲。' : '没有找到匹配的歌曲，试试歌名加歌手。')

  const token = crypto.randomUUID().replaceAll('-', '').slice(0, 12)
  const { content, keyboard } = listMessage({
    page, songs, hasNext, owner: session.userId, token, prefix: commandPrefix(ctx),
  })
  const sent = await sendMarkdown(session, content, keyboard).catch(() => undefined)
  if (!sent?.ok || !sent.messageId) {
    ctx.logger.warn('未获得点歌列表消息 ID', { status: sent?.status, code: sent?.code })
    return md('选歌列表发送失败，请稍后再试。')
  }
  // 面板模拟发送的消息不存在，不登记到定时任务。
  if (sent.raw === null && /^dry-run-\d+$/.test(sent.messageId)) return

  const menu = { page, songIds: songs.map(song => song.id), hasNext }
  let reason = inactive
  try {
    const registration = await registerPage(ctx.db, session, token, sent.messageId, menu, previous)
    if (registration.ok) {
      if (registration.replaced) recallNow(ctx, registration.replaced)
      return
    }
  } catch {
    ctx.logger.warn('点歌列表登记失败')
    reason = unavailable
  }

  // 写库失败，或其他操作抢先完成。只撤回本次未登记的新消息。
  const removed = await session.recall(sent.messageId).catch(() => false)
  if (!removed) ctx.logger.warn('未能撤回未登记的点歌列表')
  return md(reason)
}

export async function requestSong(input: CommandInput<Config>) {
  const { ctx, session, args, argText } = input
  const [action, id = '', token = ''] = args
  if (!argText) {
    const command = commandPrefix(ctx) + '点歌'
    return md(`## 网易云点歌\n输入歌名或歌手搜索，点击歌名后发送选歌指令。\n${prefill(command + ' 海滨小城', '试试「海滨小城」', 80)}`)
  }
  if (action === '选' && args.length >= 3) {
    if (args.length !== 3 || !SONG_ID.test(id) || !LIST_TOKEN.test(token)) return md(inactive)
    try {
      const receipt = await selectSong(ctx.db, session, token, id)
      if (!receipt) return md(inactive)
      recallNow(ctx, receipt)
    } catch {
      ctx.logger.warn('读取选歌记录失败')
      return md(unavailable)
    }
    return play(session, id)
  }
  if (action === 'id' && args.length === 2 && SONG_ID.test(id)) return play(session, id)
  if (argText.length > 120) return md('搜索词太长，请缩短到 120 字以内。')
  return showPage(input, { query: argText, number: 1, size: pageSize(ctx.config) })
}

export function turnPage(direction: -1 | 1): ButtonHandler<Config> {
  return async input => {
    const { ctx, session, buttonData, interaction } = input
    if (!LIST_TOKEN.test(buttonData)) return 1
    await interaction.ack(0)
    try {
      const page = await adjacentPage(ctx.db, session, buttonData, direction)
      return page ? showPage(input, page, buttonData) : md(inactive)
    } catch {
      ctx.logger.warn('读取翻页记录失败')
      return md(unavailable)
    }
  }
}
