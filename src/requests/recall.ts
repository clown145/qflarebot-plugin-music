import type { CronInput, PluginContext } from '@qqbot/sdk'
import { claimExpired, RECALL_GRACE_MS, type Receipt } from './store.js'

const RETRY_MS = 5000
const CONCURRENCY = 4

async function recall(ctx: PluginContext, row: Receipt): Promise<boolean> {
  try {
    return await ctx.api.recallMessage({ scene: row.scene, id: row.target_id }, row.message_id)
  } catch {
    return false
  }
}

function delay(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

async function closeSelected(ctx: PluginContext, row: Receipt) {
  let ok = await recall(ctx, row)
  if (!ok && Date.now() + RETRY_MS < row.expires_at) {
    await delay(RETRY_MS)
    ok = await recall(ctx, row)
  }
  if (ok) {
    await ctx.db.run('DELETE FROM {lists} WHERE token = ?', row.token)
  } else {
    // 即时撤回失败也不丢弃回执。到原截止时间后，定时任务仍会尝试撤回。
    await ctx.db.run('UPDATE {lists} SET due_at = expires_at WHERE token = ?', row.token)
    ctx.logger.warn('列表即时撤回失败，已保留到期任务', { scene: row.scene })
  }
}

export function recallNow(ctx: PluginContext, row: Receipt) {
  // 立即发起撤回，音源解析无需等待 QQ 的响应。
  ctx.waitUntil(closeSelected(ctx, row).catch(() => {
    ctx.logger.warn('更新撤回记录失败，将由定时任务清理')
  }))
}

async function recallBatch(ctx: PluginContext, rows: Receipt[]) {
  const failed: Receipt[] = []
  for (let start = 0; start < rows.length; start += CONCURRENCY) {
    const group = rows.slice(start, start + CONCURRENCY)
    const results = await Promise.all(group.map(row => recall(ctx, row)))
    failed.push(...group.filter((_, i) => !results[i]))
  }
  return failed
}

export async function sweep({ ctx }: CronInput) {
  const rows = await claimExpired(ctx.db, ctx.botId, Date.now())
  if (!rows.length) return

  const failed = await recallBatch(ctx, rows)
  // 每分钟才调度一次。首轮超时撤回失败时，尽量在 QQ 的两分钟窗口内补一次。
  const retry = failed.filter(row => Date.now() + RETRY_MS < row.expires_at + RECALL_GRACE_MS)
  if (retry.length) await delay(RETRY_MS)
  const remaining = await recallBatch(ctx, retry)
  const missed = failed.length - retry.length + remaining.length
  if (missed) ctx.logger.warn('部分列表到期撤回失败', { count: missed })

  const placeholders = rows.map(() => '?').join(',')
  await ctx.db.run(`DELETE FROM {lists} WHERE token IN (${placeholders})`, ...rows.map(row => row.token))
}
