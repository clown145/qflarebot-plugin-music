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
  `)
}

const receipt = 'token, scene, target_id, message_id, expires_at'
const active = `token = ? AND bot_id = ? AND scene = ? AND target_id = ? AND owner_id = ?
  AND menu IS NOT NULL AND expires_at > ?`

function scope(session: Session, token: string, now: number) {
  return [token, session.botId, session.scene, session.targetId, session.userId, now]
}

// menu 置空即禁止再次操作。到期时间永不改变，due_at 暂时避开正在进行的撤回。
const consume = `UPDATE {lists} SET menu = NULL, due_at = MAX(expires_at, ?) WHERE ${active}`
const CLAIM_MS = 30_000

export function selectSong(db: PluginDB, session: Session, token: string, songId: string) {
  const now = Date.now()
  return db.first<Receipt>(
    `${consume} AND EXISTS (SELECT 1 FROM json_each(menu, '$.songIds') WHERE value = ?)
      RETURNING ${receipt}`,
    now + CLAIM_MS, ...scope(session, token, now), songId,
  )
}

export async function adjacentPage(db: PluginDB, session: Session, token: string, direction: -1 | 1) {
  const row = await db.first<{ menu: string }>(
    `SELECT menu FROM {lists} WHERE ${active}`, ...scope(session, token, Date.now()),
  )
  if (!row) return
  const { page, hasNext } = JSON.parse(row.menu) as Menu
  if (direction === 1 ? !hasNext : page.number <= 1) return
  return { ...page, number: page.number + direction }
}

export async function registerPage(
  db: PluginDB, session: Session, token: string, messageId: string, menu: Menu, previous?: string,
): Promise<{ ok: true; replaced?: Receipt } | { ok: false }> {
  const now = Date.now()
  const expiresAt = now + LIST_SECONDS * 1000
  const insert = `INSERT INTO {lists}
    (token, bot_id, scene, target_id, owner_id, message_id, menu, expires_at, due_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?`
  const values = [
    token, session.botId, session.scene, session.targetId, session.userId,
    messageId, JSON.stringify(menu), expiresAt, expiresAt,
  ]
  if (!previous) {
    await db.run(insert, ...values)
    return { ok: true }
  }

  // 搜索、发送期间可能已选歌、过期或翻过页。只有旧页仍有效时才能登记新页。
  const params = scope(session, previous, now)
  const [, old] = await db.batch<Receipt>([
    { sql: `${insert} WHERE EXISTS (SELECT 1 FROM {lists} WHERE ${active})`, params: [...values, ...params] },
    { sql: `${consume} RETURNING ${receipt}`, params: [now + CLAIM_MS, ...params] },
  ])
  const replaced = old?.results[0]
  return replaced ? { ok: true, replaced } : { ok: false }
}

// QQ 的两分钟撤回窗口从发送时起算，列表截止时间已包含选歌时限。
export const RECALL_GRACE_MS = (120 - LIST_SECONDS) * 1000

export async function claimExpired(db: PluginDB, botId: string, now: number) {
  // 停用或暂停调度后，先清掉已过撤回窗口的积压记录，避免挤占本轮名额。
  const [, claimed] = await db.batch<Receipt>([
    {
      sql: 'DELETE FROM {lists} WHERE bot_id = ? AND due_at <= ? AND expires_at <= ?',
      params: [botId, now, now - RECALL_GRACE_MS],
    },
    {
      sql: `UPDATE {lists} SET menu = NULL, due_at = ?
        WHERE token IN (
          SELECT token FROM {lists} WHERE bot_id = ? AND due_at <= ? ORDER BY due_at LIMIT 20
        ) RETURNING ${receipt}`,
      params: [now + CLAIM_MS, botId, now],
    },
  ])
  return claimed!.results
}
