// 「他的档案」公网同步端到端诊断：工具模拟器里填公网地址+pin → 清档 → 全量同步 → 读 storage 断言条数
// 连接方式照抄 automator.run.js（cli auto + Connection/MiniProgram 手动组装，绕 checkVersion）
const { execSync } = require("child_process");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

const PROJECT = "D:/GitHub/ai-girlfriend/miniprogram";
const CLI = "D:/Tencent/微信web开发者工具/cli.bat";
const BASE = "https://aigf.tuqingyu.xyz";
const PIN = process.env.AIGF_PIN;

(async () => {
  try {
    execSync(`"${CLI}" auto --project "${PROJECT}" --auto-port 9420 --trust-project`, {
      timeout: 180000,
      env: process.env,
      stdio: "ignore"
    });
  } catch (e) {
    console.log("CLI_AUTO_RETRY", (e.stdout || "").toString().slice(-200));
  }
  let mp = null;
  for (let i = 0; i < 30; i += 1) {
    try {
      const conn = await Connection.create("ws://127.0.0.1:9420");
      mp = new MiniProgram(conn);
      break;
    } catch (e) {
      if (i === 29) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  console.log("CONNECTED");
  await new Promise((r) => setTimeout(r, 5000)); // cli auto 重启模拟器后等 app 挂载
  let page = null;
  for (let i = 0; i < 6; i += 1) {
    try {
      await mp.reLaunch("/pages/settings/settings");
      await new Promise((r) => setTimeout(r, 1500));
      page = await mp.currentPage();
      break;
    } catch (e) {
      console.log("NAV_RETRY", i, (e && e.message || "").slice(0, 80));
      if (i === 5) throw e;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  console.log("PAGE", page.path);

  // 先清档（其内部 onShow 会用旧 storage 重灌表单），再注入表单，再同步
  await page.callMethod("clearHisProfile"); // 工具档沙盒，清了无碍
  await new Promise((r) => setTimeout(r, 800));
  await page.setData({ "form.bridgeBase": BASE, "form.bridgePin": PIN });
  await page.callMethod("syncHisProfile");
  // 请求 timeout 8000 + merge + toast，等 9s 再读
  await new Promise((r) => setTimeout(r, 9000));
  const out = await mp.evaluate(() => {
    const raw = wx.getStorageSync("aigf_his_facts");
    const facts = Array.isArray(raw) ? raw : (raw && raw.facts) || [];
    return {
      base: wx.getStorageSync("aigf_bridge_base"),
      pinLen: (wx.getStorageSync("aigf_bridge_pin") || "").length,
      syncTs: wx.getStorageSync("aigf_his_sync_ts") || 0,
      count: facts.length,
      sample: facts.length ? facts[facts.length - 1].content || facts[facts.length - 1].text || "" : ""
    };
  });
  console.log("RESULT", JSON.stringify(out));
  // 默认只验证同步有数据，历史总数可按环境注入，避免数据增长后诊断脚本失效。
  const expected = process.env.AIGF_EXPECTED_FACTS;
  const countOk = expected == null
    ? out.count > 0
    : out.count === Number(expected);
  await mp.disconnect();
  process.exit(countOk ? 0 : 2);
})().catch((e) => { console.error("FATAL", e && e.message); process.exit(1); });
