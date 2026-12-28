import type { JsonSchema, Scene } from '@qqbot/sdk'

export interface Config {
  pageSize: number
}

export const defaults: Config = { pageSize: 5 }
export const scenes: Scene[] = ['group', 'c2c']
export const LIST_SECONDS = 60
export const MAX_QUERY_LENGTH = 120

const size = {
  type: 'integer', title: '每页歌曲数',
  minimum: 1, maximum: 10, default: defaults.pageSize,
}

export const configSchema: JsonSchema = {
  type: 'object',
  properties: { pageSize: size },
}

export function pageSize(config: Config): number {
  const value = config.pageSize
  return Number.isInteger(value) && value >= size.minimum && value <= size.maximum ? value : defaults.pageSize
}
