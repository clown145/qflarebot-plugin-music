import { CORE_COMMANDS_SERVICE, definePlugin, type Scene } from '@qqbot/sdk'
import { configSchema, defaults, type Config } from './config.js'
import { extra } from './cards/extras.js'
import { sweep } from './requests/recall.js'
import { install } from './requests/store.js'
import { requestSong, turnPage } from './requests/search.js'
import { selectNumber } from './requests/selection.js'
import { shareSong } from './cards/share.js'

const scenes: Scene[] = ['group', 'c2c']

export default definePlugin<Config>({
  name: 'music',
  displayName: '网易云点歌',
  description: '搜索网易云单曲并发送语音，解析分享卡片中的音频直链、歌词与热评。',
  apiVersion: 8,
  permissions: ['net', 'db', 'recall'],
  depends: { [CORE_COMMANDS_SERVICE]: '*' },
  defaultConfig: defaults,
  configSchema,
  hooks: { onInstall: install },
  cron: { sweep: { cron: '* * * * *', handler: sweep } },
  commands: {
    点歌: {
      aliases: ['网易云点歌'],
      description: '搜索网易云单曲，选歌发语音',
      usage: '/点歌 <关键词> 或 /点歌 id <歌曲 ID>',
      scenes,
      handler: requestSong,
    },
  },
  regex: [{ pattern: '^(?:[1-9]|10)$', scenes, handler: selectNumber }],
  cards: [{ type: 'tuwen', tag: '网易云音乐', scenes, handler: shareSong }],
  buttons: {
    music_prev: { scenes, handler: turnPage(-1) },
    music_next: { scenes, handler: turnPage(1) },
    music_lyrics: { scenes, handler: extra('歌词') },
    music_comments: { scenes, handler: extra('热评') },
  },
})
