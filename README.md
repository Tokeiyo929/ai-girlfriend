# 数字人 · 陪伴聊天小程序

个人使用的微信陪伴聊天小程序。AI 是由「他的档案」里的真实数据定义的数字人：饮食、学历、家人朋友、穿搭足迹都是它本人的亲身经历，第一人称自然记得；聊天另一端的身份可以换预设（女朋友/哥哥/弟弟/爸爸/妈妈/朋友）。回复只依据档案事实、真实天气节日热点与长期记忆，不内置任何虚构人设语料；档案里带链接的文本资料（写过的文章等），聊到相关话题时经服务端抓取正文注入。聊天支持流式文字和照片，识图需要支持 `image_url` 的模型。

点击聊天头像进入资料页，可以查看朋友圈、点赞评论，也可以打开心动相册，在手机上保存和预览照片。设置页可调整对话参数、查看情绪与长期记忆，选择自己的聊天身份预设和她的语音音色。相册原图另存。设置页「聊天备份」可把全部本地数据（聊天记录、记忆、档案、收藏清单等）打包转发到微信留存，换机或误删后从备份文件恢复（图片文件不包含）。

## 本地运行

1. 在微信开发者工具中导入 `miniprogram/`，目录内含 `project.config.json`。项目固定使用基础库 `3.8.12`，以兼容开发者工具的域名校验设置。
2. 聊天走 bridge。模型 key 只在 bridge 侧，公网 Worker 用 `wrangler secret put DEEPSEEK_KEY`，本地调试用环境变量 `DEEPSEEK_KEY` 启动服务，详见 `bridge/README.md`。主聊天经 `/chatv2` 在服务端完成提示词预算和 SSE 转发，小请求经 `/chat` 原样转发。
3. 公网 bridge 默认是 `https://aigf.tuqingyu.xyz`，小程序开箱使用内置地址和 PIN。开发者工具本地调试时可在 storage 设置 `aigf_bridge_base` 覆盖地址。真机使用前，将 bridge HTTPS 域名加入微信公众平台的 request 合法域名。

```js
// miniprogram/utils/secret.js（Git 已忽略，只保留语义检索和语音 key）
module.exports = {
  siliconKey: "语义检索/语音转写/她发语音用（可选）"
};
```

`siliconKey` 配好后添加 `https://api.siliconflow.cn` 为合法域名。热点服务默认使用 `https://60s.viki.moe`，也可通过 `trendingApiBase` 指向自己的服务。

## 架构与维护

- 微信页面位于 `miniprogram/pages/`，会话与消息用例位于 `miniprogram/application/`。
- `miniprogram/utils/chatFlow.js` 直接调用档案、记忆、检索和天气模块，组装聊天请求。微信存储、网络和文件适配位于 `miniprogram/platform/`。
- Node bridge 与 Cloudflare Worker 共用聊天与事实协议。模型密钥由 bridge 管理。

运行路径和数据边界见 [架构说明](docs/architecture.md)。

## 验证

在仓库根目录运行以下命令，离线检查平台适配器、bridge 契约、页面逻辑、聊天规则、情绪、记忆、语音链和账本窗口链。

```sh
npm --prefix test test
```

Windows 模拟器测试需要已登录的微信开发者工具和已开启的服务端口。脚本使用临时项目副本和本地 bridge 验证发送、流式回复、鉴权失败、重试和资料备注。

```sh
npm ci --prefix test
node test/automator.run.js
node test/automator.run.js --live
```

`--live` 会额外用合成消息验证默认公网 bridge 和真实模型。若开发者工具仍指向已停止的本地 bridge，请在调试控制台执行 `wx.removeStorageSync('aigf_bridge_base')` 后重新编译。

开发者工具的 `App.captureScreenshot` 只返回 CSS 像素，细节检查使用 Electron 宿主的 CDP compositor surface。开发者工具开启自动化端口后运行：

CLI 验收必须先用完整工作区模式打开项目。`auto` 命令会启动 liteMode 小窗口，不能用于最终视觉截图。

```powershell
& 'D:/Tencent/微信web开发者工具/cli.bat' close --project 'D:/GitHub/ai-girlfriend/miniprogram'
& 'D:/Tencent/微信web开发者工具/cli.bat' open --project 'D:/GitHub/ai-girlfriend/miniprogram' --windowMode fullMode
```

也可以直接运行仓库脚本：

```powershell
node ci/open-devtools-fullmode.js
```

需要同时等待 CDP 截图端口时使用 `--wait-cdp`。

```sh
node ci/capture-devtools-cdp.js ci/output/uitest/devtools-phone.png --parent
```

需要保留开发者工具宿主的完整原始 compositor surface 时，加上 `--surface`。这个模式不裁剪、不二次缩放，适合排查中转或截图链路是否压缩。

```powershell
node ci/capture-devtools-cdp.js ci/output/uitest/devtools-surface.png --parent --surface
```

手机画布需要设备像素级原图时使用 `--dpr3`。脚本会在宿主页临时按 3 倍设备像素渲染，再裁出模拟器，不改小程序代码。

```powershell
node ci/capture-devtools-cdp.js ci/output/uitest/devtools-phone-dpr3.png --parent --dpr3
```

脚本读取 `.simulator` 的实际 DOM 边界，只裁剪手机画布，不会把开发者工具外围缩略图当成页面截图。直接抓 WebView 会得到黑帧，这是当前开发者工具的合成层限制。

要验证出泡/淡出这类时序态（模拟器画布不吃合成 wheel/drag 事件），用驱动器连「小程序逻辑层」直调页面方法，再抓宿主合成层截图。开发者工具壳需带调试端口启动（`cli auto --auto-port` 只给 WS 不给 HTTP）：

```powershell
powershell -Command "Start-Process 'D:/Tencent/微信web开发者工具/微信开发者工具.exe' -ArgumentList '--remote-debugging-port=9333'"
node ci/drive-devtools.js ci/output/uitest/shot.png --eval "..." --delay 700
```

## 预览与上传

上传脚本需要 `miniprogram-ci`（支持全局安装）和微信公众平台下载的代码上传私钥。私钥放在 `ci/profiles/private.<appid>.key`，其中 `<appid>` 取自 `miniprogram/project.config.json`。

```sh
node ci/upload-miniprogram.js --preview
node ci/upload-miniprogram.js --version 1.648.0 --desc "本次改动说明" --robot 3
```

第一条命令生成 `ci/output/preview-qr.png`，供体验成员或管理员扫码。第二条命令上传开发版本，执行时填写本次的实际版本号和说明。本项目使用机器人 3，与山河手帖等项目共用 AppID。上传会更新后台开发版本，切换体验版会影响其他项目的体验入口。

## 版本记录

当前工作区版本为 v1.665.0。完整的历史实现记录见 [`docs/changelog.md`](docs/changelog.md)。
