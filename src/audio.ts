import type { Logger } from '@qqbot/sdk'
import { AudioError, audioUrl } from './netease.js'

const failures = {
  network: '连接音源服务失败，请稍后再试。',
  service: '音源服务暂时不可用，请稍后再试。',
  invalid: '音源服务返回的数据无法解析，请稍后再试。',
  mismatch: '音源服务返回的歌曲与所选歌曲不符。',
  unavailable: '暂时没有这首歌的可用音源。',
}

type AudioResult = { url: string } | { reason: keyof typeof failures; message: string }

// 分享和播放共用一套提示。异常原文可能带有签名链接，日志只记录分类和 HTTP 状态。
export async function resolveAudio(id: string, logger?: Pick<Logger, 'warn'>, signal?: AbortSignal): Promise<AudioResult> {
  try {
    const url = await (signal ? audioUrl(id, signal) : audioUrl(id))
    if (url) return { url }
    logger?.warn('网易云音源不可用', { reason: 'unavailable' })
    return { reason: 'unavailable', message: failures.unavailable }
  } catch (error) {
    signal?.throwIfAborted()
    const reason = error instanceof AudioError ? error.reason : 'network'
    const status = error instanceof AudioError ? error.status : undefined
    logger?.warn('网易云音源解析失败', { reason, status })
    return { reason, message: failures[reason] }
  }
}
