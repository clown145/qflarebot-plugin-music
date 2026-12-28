import type { PluginHandlerTool, PluginToolResult } from '@qqbot/sdk'
import { scenes, type Config } from '../config.js'
import { SONG_ID } from '../netease.js'

export type MusicTool = PluginHandlerTool<Config>

// 工具只读取数据，语音附件由调用方投递。
export const readOnly = {
  permission: 'member' as const,
  sideEffect: 'none' as const,
  scenes,
  version: 1,
  timeoutMs: 10_000,
}

export const songId = { type: 'string', pattern: SONG_ID.source }
export const byId = {
  ...readOnly,
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['id'],
    properties: {
      id: { ...songId, description: '网易云单曲 ID 字符串，取自用户提供的 ID 或搜索结果。请勿填写列表序号。' },
    },
  },
}

export function failed(code: string, message: string, retryable = false): PluginToolResult {
  return { status: 'failed', error: { code, message, retryable } }
}
