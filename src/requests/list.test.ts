import { describe, expect, it } from 'vitest'
import { bytes, MAX_BYTES } from '../markdown.js'
import { commandPrefix, listMessage } from './list.js'

const token = '0123456789ab'
const songs = Array.from({ length: 10 }, (_, i) => ({
  id: String(3411268312 + i),
  title: `曲目 ${i + 1} ` + '长歌名'.repeat(50),
  artist: '歌手'.repeat(50),
}))

function render(prefixes: readonly string[], scene: 'group' | 'c2c' = 'group') {
  return listMessage({
    page: { query: '关键词'.repeat(30), number: 2, size: songs.length },
    songs, hasNext: true, owner: 'user', token, scene, prefix: commandPrefix(prefixes),
  })
}

describe('选歌指令前缀', () => {
  it('区分仅 @ 和允许空前缀，避开会截去命令名的长前缀', () => {
    expect(commandPrefix([])).toBeUndefined()
    expect(commandPrefix(['!', ''])).toBe('')
    expect(commandPrefix(['/', '/点'])).toBe('/点')
    expect(commandPrefix([' ', '/', '/点歌 选', '?'])).toBe('?')
    expect(commandPrefix(['&', '!!'])).toBe('!!')
  })

  it('多前缀使用较短的有效前缀，保留所有完整指令', () => {
    const { content } = render(['!'.repeat(120), '/'])
    const commands = Array.from(content.matchAll(/<qqbot-cmd-input text="([^"]+)"/g), m => m[1])
    expect(commands).toEqual(songs.map(song => `/点歌 选 ${song.id} ${token}`))
    expect(bytes(content)).toBeLessThanOrEqual(MAX_BYTES)
  })

  it.each([
    ['超长前缀', '!'.repeat(120)],
    ['转义后超长的前缀', '&'.repeat(30)],
  ])('%s 仍保留编号、歌名和翻页按钮', (_, prefix) => {
    const { content, keyboard } = render([prefix])
    expect(bytes(content)).toBeLessThanOrEqual(MAX_BYTES)
    expect(content).not.toContain('<qqbot-cmd-input')
    expect(content).not.toContain('点歌名')
    expect(content).toContain('引用本列表回复序号')
    expect(content).toContain('10. 曲目 10')
    expect(keyboard?.content?.rows[0]?.buttons.map(b => b.id)).toEqual(['music_prev', 'music_next'])
  })
})

describe('选歌提示', () => {
  it('仅 @ 群聊提醒发送预填指令时也要 @，允许空前缀的群聊可直接点击发送', () => {
    const { content } = render([])
    expect(content).toContain('text="点歌 选 ')
    expect(content).toContain('@ 机器人发送序号')
    expect(content).toContain('点歌名后也需 @')
    expect(render(['']).content).toContain('引用本列表回复序号')
  })

  it('单聊可直接发送序号', () => {
    const { content } = render([], 'c2c')
    expect(content).toContain('直接发送序号')
    expect(content).not.toContain('@')
  })
})
