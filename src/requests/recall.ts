import type { CronInput, EventInput, PluginContext } from '@qqbot/sdk'
import { LIST_SECONDS } from '../config.js'
import { BATCH_SIZE, claimExpired, RECALL_GRACE_MS, saveRecall, type Receipt } from './store.js'

const RETRY_MS = 5000
const SWEEP_BUDGET_MS = 20_000

function withinWindow(row: Receipt, delay = 0) {
  return Date.now() + delay < row.expires_at + RECALL_GRACE_MS
}

async function recall(ctx: PluginContext, row: Receipt): Promise<boolean> {
  if (!withinWindow(row)) return false
  try {
    return await ctx.api.recallMessage({ scene: row.scene, id: row.target_id }, row.message_id)
  } catch {
    return false
  }
}

function delay(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

async function closeSelected(ctx: PluginContext, row: Receipt, alreadyTried: boolean) {
  let ok = !alreadyTried && await recall(ctx, row)
  if (!ok && withinWindow(row, RETRY_MS)) {
    await delay(RETRY_MS)
    ok = await recall(ctx, row)
  }
  if (ok) {
    await ctx.db.run('DELETE FROM {lists} WHERE token = ?', row.token)
  } else {
    const pending = await ctx.db.run('UPDATE {lists} SET due_at = expires_at WHERE token = ?', row.token)
    ctx.logger.warn('列表即时撤回失败', { scene: row.scene, pending: pending.changes > 0 })
  }
}

export function recallNow(ctx: PluginContext, row: Receipt, alreadyTried = false) {
  // 立即发起撤回，音源解析无需等待 QQ 的响应。
  ctx.waitUntil(closeSelected(ctx, row, alreadyTried).catch(() => {
    ctx.logger.warn('更新列表撤回记录失败')
  }))
}

// 已发送但登记失败的列表不能参与选歌。优先在当前会话撤回，失败时单独保存回执。
export async function discardPage({ ctx, session }: EventInput, token: string, messageId: string) {
  const { scene, targetId } = session
  if (scene !== 'group' && scene !== 'c2c') return
  const row = {
    token, scene, target_id: targetId, message_id: messageId, expires_at: Date.now() + LIST_SECONDS * 1000,
  } satisfies Receipt
  if (await session.recall(messageId).catch(() => false)) return
  try {
    await saveRecall(ctx.db, session, row)
  } catch {
    ctx.logger.warn('未登记列表的撤回任务保存失败，将在当前请求内重试撤回')
  }
  recallNow(ctx, row, true)
}

async function recallBatch(ctx: PluginContext, rows: Receipt[]) {
  const results = await Promise.all(rows.map(row => recall(ctx, row)))
  return rows.filter((_, i) => !results[i])
}

async function removeReceipts(ctx: PluginContext, rows: Receipt[]) {
  if (!rows.length) return
  const placeholders = rows.map(() => '?').join(',')
  await ctx.db.run(`DELETE FROM {lists} WHERE token IN (${placeholders})`, ...rows.map(row => row.token))
}

export async function sweep({ ctx }: CronInput) {
  const stopAt = Date.now() + SWEEP_BUDGET_MS
  const failures: Receipt[] = []
  // 先按撤回期限处理所有到期批次，再统一等待一次。不能让前一批的重试挡住下一批。
  do {
    const { rows, discarded } = await claimExpired(ctx.db, ctx.botId, Date.now())
    if (discarded) ctx.logger.warn('列表已超过撤回时限', { count: discarded })
    const failed = await recallBatch(ctx, rows)
    failures.push(...failed)
    await removeReceipts(ctx, rows.filter(row => !failed.includes(row)))
    if (rows.length < BATCH_SIZE) break
  } while (Date.now() < stopAt)

  if (!failures.length) return
  const retry = failures.filter(row => withinWindow(row, RETRY_MS))
  if (retry.length) await delay(RETRY_MS)
  let missed = failures.length - retry.length
  for (let i = 0; i < retry.length; i += BATCH_SIZE) {
    const remaining = await recallBatch(ctx, retry.slice(i, i + BATCH_SIZE))
    missed += remaining.length
  }
  if (missed) ctx.logger.warn('部分列表到期撤回失败', { count: missed })
  for (let i = 0; i < failures.length; i += BATCH_SIZE) {
    await removeReceipts(ctx, failures.slice(i, i + BATCH_SIZE))
  }
}
