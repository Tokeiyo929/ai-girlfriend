// 本地实测注入器（v1.422.0 聊天上云改轨）：聊天不再从包里带 key——起一个本地 bridge
// （bridge/server.js）指向局域网 vLLM，小程序侧聊天桥指到 http://127.0.0.1:8787
// （automator.run.js seed），本地轨免鉴权。key 全程只走 env，不落盘。
// 包文件仍要临时动一处：model 是内置配置（config.js BASE_DEFAULTS+secret.js 合并，storage
// 一律不顶），e2e 上游 vLLM 只认别名 glm-5.3-flash——把 model 写进 secret.js（只含模型名，
// 不含任何 key）跑完无条件还原；生产包不带这段，DeepSeek 轨用内置 deepseek-chat 即可。
// 用法：node test/with-test-secret.js "node test/automator.run.js"
"use strict";

const fs = require("fs");
const path = require("path");
const { spawn, execSync } = require("child_process");

const BRIDGE = path.resolve(__dirname, "..", "bridge", "server.js");
const SECRET = path.resolve(__dirname, "..", "miniprogram", "utils", "secret.js");
const SECRET_BAK = SECRET + ".bak";

if (!process.env.VLLM_API_KEY) {
  console.error("TEST_SECRET_ABORT 缺少 VLLM_API_KEY 环境变量");
  process.exit(1);
}

const cmd = process.argv[2];
if (!cmd) {
  console.error("用法: node test/with-test-secret.js <命令>");
  process.exit(2);
}

const original = fs.existsSync(SECRET) ? fs.readFileSync(SECRET, "utf8") : null;
const hadOriginal = original !== null;
// 残留检测（v1.431.4 教训）：上次强杀会把注入态留在包里，再跑一次会把注入态当「原始」
// 读进来，「还原」= 原样写回，测试模型名就永远滞留并随上传进生产包。见到注入标记一律
// 拒绝启动，先手工还原再跑。
if (hadOriginal && original.indexOf("临时测试配置") >= 0) {
  console.error("TEST_SECRET_ABORT secret.js 仍是上次注入的测试态（缺还原），拒绝叠注入——先从 .bak 或 git 外备份还原 secret.js");
  process.exit(3);
}
if (hadOriginal && original.indexOf("glm-5.3-flash") >= 0) {
  console.error("TEST_SECRET_ABORT secret.js 带测试模型名，拒绝叠注入（防还原错位）");
  process.exit(3);
}
if (hadOriginal) fs.writeFileSync(SECRET_BAK, original);

const server = spawn(process.execPath, [BRIDGE], {
  env: Object.assign({}, process.env, {
    DEEPSEEK_KEY: process.env.VLLM_API_KEY,
    AIGF_CHAT_UPSTREAM: process.env.AIGF_CHAT_UPSTREAM || "http://192.168.1.148:8001/v1/chat/completions"
  }),
  stdio: "ignore"
});

let code = 1;
function finish(c) {
  try { server.kill(); } catch (e) { /* 已退出则忽略 */ }
  // 无条件还原 secret.js（注入的是模型名不是 key，还原是为了不把测试配置带进包）
  if (hadOriginal) fs.writeFileSync(SECRET, original);
  else if (fs.existsSync(SECRET)) fs.unlinkSync(SECRET);
  if (fs.existsSync(SECRET_BAK)) fs.unlinkSync(SECRET_BAK);
  console.log("SECRET_RESTORED");
  process.exit(c);
}
server.on("error", () => { console.error("BRIDGE_START_FAIL"); finish(1); });
server.on("exit", () => { if (code === 1) finish(1); });

// 给 bridge 一句启动时间，再临时换 secret.js 跑测试任务
setTimeout(() => {
  try {
    fs.writeFileSync(SECRET, "// 临时测试配置（with-test-secret.js 注入，只含模型名，用后即还原）\nmodule.exports = { model: \"glm-5.3-flash\" };\n");
    execSync(cmd, { stdio: "inherit", env: process.env });
    code = 0;
  } catch (e) {
    code = e.status || 1;
  }
  finish(code);
}, 500);
