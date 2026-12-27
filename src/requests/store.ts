import type { PluginContext, PluginDB, Session } from '@qqbot/sdk'
import { LIST_SECONDS } from '../config.js'

export interface Page {
  query: string
  number: number
  size: number
}

interface Menu {
  page: Page
  songIds: string[]
  hasNext: boolean
  refIndex?: string
}

export interface Receipt {
  token: string
  scene: 'group' | 'c2c'
  target_id: string
  message_id: string
  expires_at: number
}

export const LIST_TOKEN = /^[a-f0-9]{12}$/

export async function install({ db }: PluginContext) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS {lists} (
      token TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      scene TEXT NOT NULL,
      target_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      menu TEXT,
      expires_at INTEGER NOT NULL,
      due_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS {lists_due} ON {lists} (bot_id, due_at);
    CREATE INDEX IF NOT EXISTS {lists_owner} ON {lists} (bot_id, scene, target_id, owner_id, expires_at);
  `)
}

const receipt = 'token, scene, target_id, message_id, expires_at'
const owned = 'bot_id = ? AND scene = ? AND target_id = ? AND owner_id = ?'
const active = `token = ? AND ${owned} AND menu IS NOT NULL AND expires_at > ?`
const ready = `${active} AND COALESCE(json_extract(menu, '$.turnUntil'), 0) <= ?`
const CLAIM_MS = 30_000

function owner(session: Session) {
  return [session.botId, session.scene, session.targetId, session.userId]
}

function available(session: Session, token: string, now: number) {
  return [token, ...owner(session), now, now]
}

// 引用只匹配原消息。跨 Worker 实例时拿不到引用消息 ID，使用发送时保存的 ref index。
export async function numberedMenu(db: PluginDB, session: Session) {
  const { quote } = session
  const filters = [owned, 'menu IS NOT NULL', 'expires_at > ?']
  const params = [...owner(session), Date.now()]
  if (quote) {
    const reference = quote.messageId || quote.refIndex
    if (!reference) return
    filters.push(quote.messageId ? 'message_id = ?' : "json_extract(menu, '$.refIndex') = ?")
    params.push(reference)
  }
  const rows = await db.all<{ token: string; menu: string }>(
    `SELECT token, menu FROM {lists} WHERE ${filters.join(' AND ')}
      ORDER BY expires_at DESC, rowid DESC LIMIT 2`,
    ...params,
  )
  const newest = rows[0]
  if (!newest) return
  if (rows.length > 1 && (quote || (session.scene === 'group' && !session.atMe))) return
  return { token: newest.token, songIds: (JSON.parse(newest.menu) as Menu).songIds }
}

// menu 置空即禁止再次操作。到期时间永不改变，due_at 暂时避开正在进行的撤回。
const consume = 'UPDATE {lists} SET menu = NULL, due_at = MAX(expires_at, ?)'

export function selectSong(db: PluginDB, session: Session, token: string, songId: string) {
  const now = Date.now()
  return db.first<Receipt>(
    `${consume} WHERE ${ready} AND EXISTS (SELECT 1 FROM json_each(menu, '$.songIds') WHERE value = ?)
      RETURNING ${receipt}`,
    now + CLAIM_MS, ...available(session, token, now), songId,
  )
}

export async function adjacentPage(db: PluginDB, session: Session, token: string, direction: -1 | 1) {
  const row = await db.first<{ menu: string }>(
    `SELECT menu FROM {lists} WHERE ${ready}`, ...available(session, token, Date.now()),
  )
  if (!row) return
  const { page, hasNext } = JSON.parse(row.menu) as Menu
  if (direction === 1 ? !hasNext : page.number <= 1) return
  return { ...page, number: page.number + direction }
}

// 搜索期间仍可选歌。准备发送时才抢占旧页，异常中断后允许原页在有效期内恢复。
export async function reserveTurn(db: PluginDB, session: Session, previous: string, token: string) {
  const now = Date.now()
  const result = await db.run(
    `UPDATE {lists} SET menu = json_set(menu, '$.turn', ?, '$.turnUntil', ?) WHERE ${ready}`,
    token, now + CLAIM_MS, ...available(session, previous, now),
  )
  return result.changes === 1
}

const reserved = `${active} AND json_extract(menu, '$.turn') = ?`

export function releaseTurn(db: PluginDB, session: Session, previous: string, token: string) {
  return db.run(
    `UPDATE {lists} SET menu = json_remove(menu, '$.turn', '$.turnUntil') WHERE ${reserved}`,
    previous, ...owner(session), Date.now(), token,
  )
}

const insert = `INSERT INTO {lists}
  (token, bot_id, scene, target_id, owner_id, message_id, menu, expires_at, due_at)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?`

export async function registerPage(
  db: PluginDB, session: Session, token: string, messageId: string, menu: Menu, previous?: string,
): Promise<{ ok: true; replaced?: Receipt } | { ok: false }> {
  const now = Date.now()
  const expiresAt = now + LIST_SECONDS * 1000
  const values = [token, ...owner(session), messageId, JSON.stringify(menu), expiresAt, expiresAt]
  if (!previous) {
    await db.run(insert, ...values)
    return { ok: true }
  }

  // 在同一事务内验证旧页仍有效且由本次翻页占用，然后替换。
  const params = [previous, ...owner(session), now, token]
  const [, old] = await db.batch<Receipt>([
    { sql: `${insert} WHERE EXISTS (SELECT 1 FROM {lists} WHERE ${reserved})`, params: [...values, ...params] },
    { sql: `${consume} WHERE ${reserved} RETURNING ${receipt}`, params: [now + CLAIM_MS, ...params] },
  ])
  const replaced = old?.results[0]
  return replaced ? { ok: true, replaced } : { ok: false }
}

export function saveRecall(db: PluginDB, session: Session, row: Receipt) {
  return db.run(
    `${insert} ON CONFLICT(token) DO UPDATE SET menu = NULL WHERE bot_id = ? AND message_id = ?`,
    row.token, ...owner(session), row.message_id, null, row.expires_at, row.expires_at, session.botId, row.message_id,
  )
}

// QQ 的两分钟撤回窗口从发送时起算，列表截止时间已包含选歌时限。
export const RECALL_GRACE_MS = (120 - LIST_SECONDS) * 1000
export const BATCH_SIZE = 20

export async function claimExpired(db: PluginDB, botId: string, now: number) {
  const [expired, claimed] = await db.batch<Receipt>([
    {
      sql: 'DELETE FROM {lists} WHERE bot_id = ? AND due_at <= ? AND expires_at <= ?',
      params: [botId, now, now - RECALL_GRACE_MS],
    },
    {
      sql: `UPDATE {lists} SET menu = NULL, due_at = ?
        WHERE token IN (
          SELECT token FROM {lists} WHERE bot_id = ? AND due_at <= ? ORDER BY expires_at, due_at LIMIT ?
        ) RETURNING ${receipt}`,
      params: [now + CLAIM_MS, botId, now, BATCH_SIZE],
    },
  ])
  return { discarded: expired!.changes, rows: claimed!.results.sort((a, b) => a.expires_at - b.expires_at) }
}
