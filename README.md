# 知序

个人 iPhone 助理。用自然语言整理待办和随手记，结合自己已有的记录提问。支持 iOS 17 及以上。

## 安装与使用

1. 从私有仓库 Actions 的 Zhixu iOS 构建下载 zhixu-unsigned，解压外层 ZIP。用自己的 iOS 签名安装 IPA。升级时保持相同的签名团队和应用标识，保留本机资料。
2. 打开「资料库 → 连接我的数据」，输入现有数据服务的访问码。Windows 上可在仓库根目录执行 `powershell -NoProfile -File tools/copy-access-code.ps1`，将本地配置的访问码复制到剪贴板。用完清除剪贴板内容。
3. 选择资料来源，开关「允许助理检索」。本机可搜索已同步的资料。需要最新数据时点资料库刷新。
4. 输入「明天下午3点提醒我开会」或「记下周末去看展」，检查内容后保存。提问时先核对资料，取消不需要的勾选，再确认发送。可以把回答转为待办或随手记。

## 隐私

资料服务使用 HTTPS 和 X-Pin。访问码存入本机钥匙串。同步时读取所有来源，检索开关只控制助理选材。每次确认后经服务向 DeepSeek 发送问题和所选资料片段，最多 8 条，每条最多 1200 字。问答历史保留最近 80 条及对应引用，可左滑删除。关闭来源不会改写之前的历史。断开连接移除本机同步副本、访问码和问答历史，保留待办和随手记。资料文件排除在系统备份之外，卸载前请自行保留需要的内容。

## 开发

用 Xcode 16 或更新版本打开 [Zhixu.xcodeproj](ios/Zhixu.xcodeproj)，选择 Zhixu。构建与模拟器检查见 [工作流](.github/workflows/ios.yml)。服务端使用 Node 24，执行 `npm ci --prefix bridge` 和 `node tests/bridge-contract.js`。测试只使用合成数据，无需生产凭据。

[架构说明](docs/architecture.md) · [数据服务](bridge/README.md) · [来源接入](bridge/HANDBOOK.md)
