// push-neon-cron.mjs：计划任务/无人值守场景的 push-neon 包装器（v1.179.0 自动新鲜度）
// 为什么不直接挂 push-neon.mjs：
//   1. 密钥——schtasks 任务的命令行参数会被 /query /xml 完整显示，PIN 不能写进命令行；
//      这里从 bridge/worker/.dev.vars（已 gitignore）读 AIGF_PIN 再注入子进程环境，
//      保持「密钥只落 .dev.vars/环境变量」的项目纪律。
//   2. 干扰——公网直连 Cloudflare 间歇被干扰（SSL error 35），交互场景人工加代理；
//      无人值守没人加，这里直连失败自动带本机代理（127.0.0.1:7897）重试一次。
//   两段都失败就退出非零——幂等安心，下次计划任务再推自动补上。
// smoke 会 import 本文件复用 extractPin；直接运行才触发真推送（main 守卫）。
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

export function isMain() {
  return import.meta.url === pathToFileURL(process.argv[1] || "").href;
}

export function extractPin(varsText) {
  const m = varsText.match(/^AIGF_PIN=(.*)$/m);
  return m ? m[1].trim() : "";
}

function run(extra) {
  return spawnSync(process.execPath, [join(here, "push-neon.mjs")], {
    env: { ...process.env, AIGF_PIN: cronPin, ...extra },
    encoding: "utf-8",
    timeout: 180000
  });
}

function runCron() {
  const devVars = join(here, "..", "worker", ".dev.vars");
  cronPin = existsSync(devVars) ? extractPin(readFileSync(devVars, "utf-8")) : "";
  if (!cronPin) {
    console.error("push-neon-cron: bridge/worker/.dev.vars 里没有 AIGF_PIN，先配好再挂计划任务");
    process.exit(1);
  }

  let r = run({});
  if (r.status !== 0) {
    console.error("[cron] 直连失败，带本机代理 127.0.0.1:7897 重试一次");
    r = run({ NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://127.0.0.1:7897" });
  }

  process.stdout.write(r.stdout || "");
  process.stderr.write(r.stderr || "");
  process.exit(r.status ?? 1);
}

let cronPin = "";

if (isMain()) runCron();
