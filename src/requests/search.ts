import {
  CORE_COMMANDS_SERVICE, type ButtonHandler, type CommandInput,
  type CoreCommandsService, type EventInput, type PluginContext,
} from '@qqbot/sdk'
import { MAX_QUERY_LENGTH, pageSize, type Config } from '../config.js'
import { bytes, MAX_BYTES, md, prefill, sendMarkdown } from '../markdown.js'
import { SearchError, searchSongs, SONG_ID } from '../netease.js'
import { commandPrefix, listMessage } from './list.js'
import { play } from './playback.js'
import { discardPage, recallNow } from './recall.js'
import { choose, inactive, unavailable } from './selection.js'
import { adjacentPage, LIST_TOKEN, registerPage, releaseTurn, reserveTurn, type Page } from './store.js'

function prefix(ctx: PluginContext<Config>) {
  return commandPrefix(ctx.service<CoreCommandsService>(CORE_COMMANDS_SERVICE).list().prefixes)
}

async function showPage(input: EventInput<Config>, page: Page, previous?: string) {
  const { ctx, session } = input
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
    page, songs, hasNext, owner: session.userId, token, prefix: prefix(ctx), scene: session.scene,
  })
  if (previous && !await reserveTurn(ctx.db, session, previous, token)) return md(inactive)

  let registered = false
  try {
    const sent = await sendMarkdown(session, content, keyboard).catch(() => undefined)
    if (!sent?.ok || !sent.messageId) {
      ctx.logger.warn('未获得点歌列表消息 ID', { status: sent?.status, code: sent?.code })
      return md('选歌列表发送失败，请稍后再试。')
    }
    // 面板模拟消息没有真实回执，不写入定时撤回任务。
    if (sent.raw === null && /^dry-run-\d+$/.test(sent.messageId)) return

    const menu = { page, songIds: songs.map(song => song.id), hasNext, refIndex: sent.refIndex }
    const registration = await registerPage(ctx.db, session, token, sent.messageId, menu, previous).catch(() => {
      ctx.logger.warn('点歌列表登记失败')
      return undefined
    })
    if (!registration?.ok) {
      await discardPage(input, token, sent.messageId)
      return md(registration ? inactive : unavailable)
    }
    registered = true
    if (registration.replaced) recallNow(ctx, registration.replaced)
  } finally {
    if (previous && !registered) {
      await releaseTurn(ctx.db, session, previous, token).catch(() => ctx.logger.warn('释放翻页记录失败'))
    }
  }
}

export async function requestSong(input: CommandInput<Config>) {
  const { ctx, session, args, argText } = input
  const [action, id = '', token = ''] = args
  if (!argText) {
    const start = prefix(ctx)
    const example = prefill((start ?? '') + '点歌 海滨小城', '试试「海滨小城」', 80)
    const reminder = start === undefined && session.scene === 'group' ? '发送时请 @ 机器人。' : ''
    const hint = '## 网易云点歌\n输入歌名或歌手搜索，选歌时点击歌名或回复序号。' + reminder
    const content = hint + '\n' + example
    return md(bytes(content) <= MAX_BYTES ? content : hint)
  }
  if (action === '选' && (/^\d+$/.test(id) || LIST_TOKEN.test(token))) {
    if (args.length !== 3 || !SONG_ID.test(id) || !LIST_TOKEN.test(token)) {
      return md('选歌指令不完整，请点击列表中的歌名并发送，或引用列表回复序号。')
    }
    return choose(input, token, id)
  }
  if (action === 'id') {
    if (args.length !== 2 || !SONG_ID.test(id)) return md('请在「点歌 id」后填写有效的网易云歌曲 ID，例如「点歌 id 3411268312」。')
    return play(session, id, ctx.logger)
  }
  if (Array.from(argText).length > MAX_QUERY_LENGTH) return md(`搜索词太长，请缩短到 ${MAX_QUERY_LENGTH} 字以内。`)
  return showPage(input, { query: argText, number: 1, size: pageSize(ctx.config) })
}

export function turnPage(direction: -1 | 1): ButtonHandler<Config> {
  return async input => {
    const { ctx, session, buttonData, interaction } = input
    if (!LIST_TOKEN.test(buttonData)) return 1
    await interaction.ack(0)
    try {
      const page = await adjacentPage(ctx.db, session, buttonData, direction)
      return page ? await showPage(input, page, buttonData) : md(inactive)
    } catch {
      ctx.logger.warn('读取翻页记录失败')
      return md(unavailable)
    }
  }
}
