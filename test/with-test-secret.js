// 本地实测注入器：临时把 secret.js 换成 148 vLLM（glm-5.3-flash，key 走 env VLLM_API_KEY，不落盘），
// 执行测试任务后无条件还原原文件。绝不进 git、不进微信后台。
// 用法：node test/with-test-secret.js "node test/automator.run.js"
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const SECRET = path.resolve(__dirname, "..", "miniprogram", "utils", "secret.js");
const SECRET_BAK = SECRET + ".bak";

if (!process.env.VLLM_API_KEY) {
  console.error("TEST_SECRET_ABORT 缺少 VLLM_API_KEY 环境变量");
  process.exit(1);
}

const original = fs.existsSync(SECRET) ? fs.readFileSync(SECRET, "utf8") : null;
const hadOriginal = original !== null;
if (hadOriginal) fs.writeFileSync(SECRET_BAK, original);

const testSecret = `// 临时测试配置（with-test-secret.js 注入，用后即还原；勿提交勿上传）
module.exports = {
  apiBase: "http://192.168.1.148:8001/v1/chat/completions",
  apiKey: ${JSON.stringify(process.env.VLLM_API_KEY)},
  model: "glm-5.3-flash"
};
`;

let code = 1;
try {
  fs.writeFileSync(SECRET, testSecret);
  const cmd = process.argv[2];
  if (!cmd) {
    console.error("用法: node test/with-test-secret.js <命令>");
    process.exit(2);
  }
  execSync(cmd, { stdio: "inherit", env: process.env });
  code = 0;
} finally {
  // 无条件还原
  if (hadOriginal) fs.writeFileSync(SECRET, original);
  else if (fs.existsSync(SECRET)) fs.unlinkSync(SECRET);
  if (fs.existsSync(SECRET_BAK)) fs.unlinkSync(SECRET_BAK);
  console.log("SECRET_RESTORED");
}
process.exit(code);
