/// <reference types="node" />
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { CORE_COMMANDS_SERVICE, type DBStatement, type PluginDB } from '@qqbot/sdk'
import { createMockContext, runButton, runCommand, type MockSession } from '@qqbot/sdk/testing'
import { onTestFinished, vi } from 'vitest'
import { defaults } from '../config.js'
import plugin from '../index.js'
import * as music from '../netease.js'
import { sweep } from './recall.js'

// SQL 由 SDK 检查并改写表名，再交给真实 SQLite 引擎执行。
function database(): PluginDB {
  const db = new DatabaseSync(':memory:')
  onTestFinished(() => db.close())
  return {
    table: name => name,
    async exec(sql) { db.exec(sql) },
    async run(sql, ...params) {
      const result = db.prepare(sql).run(...params as SQLInputValue[])
      return { changes: Number(result.changes) }
    },
    async first<T>(sql: string, ...params: SQLInputValue[]) {
      return (db.prepare(sql).get(...params) as T | undefined) ?? null
    },
    async all<T>(sql: string, ...params: SQLInputValue[]) {
      return db.prepare(sql).all(...params) as T[]
    },
    async batch<T>(statements: readonly DBStatement[]) {
      db.exec('BEGIN')
      try {
        const rows = statements.map(({ sql, params = [] }) => {
          const results = db.prepare(sql).all(...params as SQLInputValue[]) as T[]
          return { results, changes: Number(db.prepare('SELECT changes() AS n').get()!.n) }
        })
        db.exec('COMMIT')
        return rows
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    },
  }
}

export const tracks = Array.from({ length: 12 }, (_, i) => ({
  id: String(100 + i), title: '曲目 ' + (i + 1), artist: '甲 / 乙',
}))
export const stream = 'https://m701.music.126.net/audio.mp3?key=a%2Fb&v=1'

export async function fixture(config = defaults) {
  vi.useFakeTimers()
  vi.setSystemTime(100_000)
  onTestFinished(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
  const ctx = createMockContext(plugin, {
    config, db: database(), rewriteSql: true,
    services: { [CORE_COMMANDS_SERVICE]: { list: () => ({ prefixes: ['!'] }) } },
  })
  await plugin.hooks!.onInstall!(ctx)
  const recall = vi.spyOn(ctx.api, 'recallMessage')
  const search = vi.spyOn(music, 'searchSongs').mockImplementation(async (_, size, offset) => ({
    songs: tracks.slice(offset, offset + size),
    hasNext: offset + size < tracks.length,
  }))
  const resolve = vi.spyOn(music, 'audioUrl').mockResolvedValue(stream)
  const send = (args: string, userId = 'owner', targetId = 'group') =>
    runCommand(plugin, '点歌', args, { ctx, session: { userId, targetId } })
  const turn = (token: string, direction = 'music_next') =>
    runButton(plugin, direction, token, { ctx, session: { userId: 'owner', targetId: 'group' } })
  const tick = () => sweep({ ctx, job: 'sweep', scheduledAt: Date.now() })
  const rows = () => ctx.db.all<{ menu: string | null; expires_at: number; message_id: string }>(
    'SELECT menu, expires_at, message_id FROM {lists} ORDER BY expires_at',
  )
  return { ctx, send, turn, recall, search, resolve, tick, rows }
}

export function listView(reply: MockSession) {
  const message = reply.replies[0]
  if (!message || typeof message === 'string' || !message.markdown?.content) throw Error('未收到选歌列表')
  const content = message.markdown.content
  const choices = Array.from(content.matchAll(/<qqbot-cmd-input text="!点歌 ([^"]+)"/g), match => match[1]!)
  const buttons = message.keyboard?.content?.rows[0]?.buttons ?? []
  return { content, choices, buttons, token: buttons[0]?.action.data ?? '' }
}
