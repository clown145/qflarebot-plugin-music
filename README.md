# 网易云点歌

适用于 [QFlareBot](https://github.com/QFlareBot/QFlareBot) v0.10.0 及以上版本，支持 QQ 群聊和单聊。

| 操作 | 机器人回复 |
| --- | --- |
| `/点歌 海滨小城` | 显示歌曲列表。点击歌名会把选歌指令填进输入框，发出后撤回原列表并发送语音。 |
| `/点歌 id 3411268312` | 按网易云歌曲 ID 直接发送语音。 |
| 分享网易云单曲卡片 | 显示歌名和歌手，按可用信息补充专辑、时长和可复制的音频直链。点击「歌词」或「热评」按需查看。 |

`/网易云点歌` 与 `/点歌` 等效。预填指令沿用机器人的命令前缀。纯数字按歌名搜索。只有发起人能选歌和翻页。新页发送并登记成功后，机器人撤回旧页并重新计时。翻页失败时，原页在有效期内仍可用。

搜索或翻页时，如果网易云要求安全验证（`-462`），机器人会等待 1 秒后自动重试一次。重试仍失败时，机器人会说明原因。

卡片匹配 `tuwen` 类型且 `tag` 为「网易云音乐」的消息，从 `jump_url` 读取单曲 ID。忽略机器人发出的卡片、歌单和专辑。卡片解析不发语音。

## 安装

1. 确认框架已绑定 D1 并启用每分钟的 Cron 触发器。
2. 打开面板「插件 → 添加插件 → 仓库链接」，在「插件源码」中粘贴 `clown145/qflarebot-plugin-music`。
3. 点击「预检」，通过后点击「确认安装并构建」。构建上线后即可使用 `/点歌`。
4. 要自动解析群里未 @ 机器人的分享，请群主将「机器人可获取的群聊消息范围」设为[获取群内全部消息](https://qflarebot.github.io/deploy-qq#_5-在群里打开权限)。

## 面板配置

| 配置项 | 默认值 | 可选范围 |
| --- | ---: | --- |
| `pageSize` | 5 | 每页 1–10 首 |

选歌时限固定为 **60 秒**，到期后已预填的指令和翻页按钮立即失效。

- 选歌成功后，机器人立即请求撤回列表，同时解析音源。即时撤回失败时，若有效期还剩 5 秒以上，会在 5 秒后重试。重试失败仍保留到期任务。
- Cron 每分钟检查一次到期记录，每轮最多处理 20 条。正常调度且无积压时，未选择的列表通常在发出后 60～120 秒内撤回。调度延迟或 QQ 接口失败可能导致消息保留。

## 运行条件

- 机器人需要 QQ 自定义 Markdown 和语音消息能力。翻页、歌词和热评需要内嵌按钮及交互回调。
- 插件声明 `net`、`db` 和 `recall` 权限。首次使用时自动建表，临时保存会话、发起人、查询词、候选歌曲 ID 和消息回执。撤回处理结束后清除记录。
- 搜索、详情、歌词和热评来自网易云音乐。插件把歌曲 ID 交给 `api.qijieya.cn` 的 Meting 服务解析，保留直链签名。语音由 QQ 拉取音频地址，无需转码服务。音源可能过期或因歌曲权限不可用。

## 开发

使用 Node.js 22.13+ 和 pnpm 10。将插件与 [QFlareBot 源码](https://github.com/QFlareBot/QFlareBot)（v0.10.0 或更高版本）放在同一父目录下。从该父目录执行以下命令，先构建 SDK 和插件工具，再安装插件的开发依赖。

```sh
cd QFlareBot
pnpm install --frozen-lockfile --filter '@qqbot/plugin-cli...'
pnpm --filter '@qqbot/plugin-cli...' build
cd ../qflarebot-plugin-music
npm ci
npm run typecheck
npm test
npm run sync
```

`src/index.ts` 注册插件。`src/requests/` 处理搜索、列表、选歌和撤回，`src/cards/` 处理单曲分享、歌词和热评。两者共用 `src/netease.ts` 和 `src/markdown.ts`。修改插件声明后用 `npm run sync` 更新根目录的 `manifest.json`。

面板的「模拟事件」可预览列表。模拟发送生成的消息 ID 不会写入 D1，后续选歌、翻页和自动撤回需在 QQ 会话中测试。

[插件开发指南](https://qflarebot.github.io/plugin-guide) · [卡片匹配器](https://qflarebot.github.io/plugin-guide#卡片匹配器) · [调试 API 与远程 CLI](https://qflarebot.github.io/api)

[MIT](./LICENSE)
