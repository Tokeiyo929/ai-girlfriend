"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;
const { run } = require("../ci/open-devtools-fullmode");

const repo = path.resolve(__dirname, "..");
const automation = 9421;
const bridgePort = 18787;
const chatRoute = "/pages/chat/chat";

async function until(get, message) {
  const end = Date.now() + 25000;
  while (Date.now() < end) {
    const result = await get();
    if (result) return result;
    await delay(200);
  }
  throw new Error(message);
}

async function main() {
  const temp = fs.realpathSync(os.tmpdir());
  const work = fs.mkdtempSync(path.join(temp, "aigf-simulator-"));
  const project = path.join(work, "miniprogram");
  const upstream = http.createServer();
  let mini;
  let bridge;
  let opened = false;
  let chatRequests = 0;
  let rejectChat = false;
  try {
    fs.cpSync(path.join(repo, "miniprogram"), project, {
      recursive: true,
      filter: (file) => !["project.private.config.json", "secret.js", "secret.js.bak"].includes(path.basename(file))
    });
    const projectConfig = path.join(project, "project.config.json");
    const config = JSON.parse(fs.readFileSync(projectConfig, "utf8"));
    config.projectname = path.basename(work);
    fs.writeFileSync(projectConfig, JSON.stringify(config));
    const app = path.join(project, "app.js");
    fs.writeFileSync(app, fs.readFileSync(app, "utf8").replace("App({", "App({ testRun: " + JSON.stringify(config.projectname) + ","));
    const storage = path.join(project, "platform", "storage.js");
    const prefix = JSON.stringify(config.projectname + ":");
    const storageSource = fs.readFileSync(storage, "utf8");
    fs.writeFileSync(storage, storageSource.replace(/wx\.(getStorageSync|setStorageSync|removeStorageSync)\(key/g, "wx.$1(" + prefix + " + key"));
    const files = path.join(project, "platform", "files.js");
    fs.writeFileSync(files, fs.readFileSync(files, "utf8").replace(
      "return wx.env.USER_DATA_PATH;", "return wx.env.USER_DATA_PATH + " + JSON.stringify("/" + config.projectname) + ";"
    ));

    upstream.on("request", async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const data = JSON.parse(raw);
      if (data.stream) {
        chatRequests += 1;
        if (rejectChat) {
          res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":"fixture unauthorized"}');
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"收到"}}]}\n\n');
        await delay(350);
        res.end('data: {"choices":[{"delta":{"content":"测试消息"}}]}\n\ndata: [DONE]\n\n');
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"choices":[{"message":{"content":"{\\"add\\":[],\\"del\\":[]}"}}]}');
      }
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    bridge = spawn(process.execPath, [path.join(repo, "bridge", "server.js")], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        DEEPSEEK_KEY: "fixture-key",
        AIGF_CHAT_UPSTREAM: "http://127.0.0.1:" + upstream.address().port + "/chat/completions",
        AIGF_BRIDGE_PORT: String(bridgePort),
        AIGF_BRIDGE_DATA: path.join(work, "data")
      }
    });
    await until(() => {
      if (bridge.exitCode !== null) throw new Error("本地 bridge 启动失败");
      return bridge.stdout.readableLength > 0;
    }, "本地 bridge 启动超时");

    run(["auto", "--project", project, "--auto-port", String(automation), "--trust-project"]);
    opened = true;
    mini = await until(async () => {
      try {
        return new MiniProgram(await Connection.create("ws://127.0.0.1:" + automation));
      } catch (err) {
        return null;
      }
    }, "无法连接微信开发者工具");

    await mini.evaluate((projectName, port) => {
      if (getApp().testRun !== projectName) throw new Error("自动化连接未指向测试副本");
      const keyPrefix = projectName + ":";
      wx.setStorageSync(keyPrefix + "aigf_bridge_base", "http://127.0.0.1:" + port);
      wx.setStorageSync(keyPrefix + "aigf_history", [{ id: "m0", role: "ai", content: "测试起点", ts: Date.now() }]);
    }, config.projectname, bridgePort);
    await mini.reLaunch(chatRoute);
    let page = await mini.currentPage();
    const state = async () => {
      const data = await page.data();
      return { streaming: data.streaming, messages: data.renderList.flatMap((row) => row.msg ? [row.msg] : []) };
    };
    async function send(text) {
      const input = await until(() => page.$(".input"), "聊天输入框不可用");
      await input.input(text);
      const button = await until(() => page.$(".send-btn:not(.stop)"), "输入后发送按钮未出现");
      await button.tap();
      await until(async () => (await state()).messages.some((msg) => msg.role === "user" && msg.content === text), "发送后消息未上屏");
    }
    async function expectReply() {
      await until(async () => {
        const data = await state();
        return !data.streaming && data.messages.at(-1)?.content === "收到测试消息";
      }, "流式回复未落屏");
    }

    await send("检查聊天是否可用");
    await expectReply();
    assert.equal(chatRequests, 1);
    console.log("PASS 发送与流式回复");

    rejectChat = true;
    await send("验证鉴权提示");
    const failure = await until(async () => {
      const data = await state();
      return !data.streaming && data.messages.at(-1)?.failed ? data.messages.at(-1) : null;
    }, "鉴权失败未显示在聊天页");
    assert.match(failure.content, /鉴权失败/);
    assert.equal(chatRequests, 2, "鉴权失败不可自动重试");
    rejectChat = false;
    const retry = await until(() => page.$(".ai-bubble.failed"), "未找到重试气泡");
    await retry.tap();
    await expectReply();
    assert.equal(chatRequests, 3);
    console.log("PASS 鉴权失败提示与点击重试");

    await mini.reLaunch(chatRoute);
    const reopened = await mini.currentPage();
    await until(async () => (await reopened.data()).renderList.some((row) =>
      row.msg?.content === "收到测试消息"), "重开聊天后没有已保存的回复");
    console.log("PASS 重新打开后可读到已保存的回复");

    if (process.argv.includes("--live")) {
      await mini.evaluate((projectName) => {
        const prefix = projectName + ":";
        wx.removeStorageSync(prefix + "aigf_bridge_base");
        wx.setStorageSync(prefix + "aigf_history", [{ id: "m0", role: "ai", content: "测试起点", ts: Date.now() }]);
      }, config.projectname);
      await mini.reLaunch(chatRoute);
      page = await mini.currentPage();
      const prompt = "请在简短回复中包含「连通测试成功」。";
      await send(prompt);
      const result = await until(async () => {
        const data = await state();
        const last = data.messages.at(-1);
        return !data.streaming && last?.role === "ai" ? last : null;
      }, "公网聊天没有返回");
      assert.ok(!result.failed, result.content);
      assert.match(result.content, /连通测试成功/);
      console.log("PASS 公网 bridge 与真实模型回复");
    }

    await mini.navigateTo("/pages/profile/profile");
    const profile = await mini.currentPage();
    await (await until(() => profile.$(".remark-row"), "资料页没有备注入口")).tap();
    await (await until(() => profile.$(".remark-input"), "备注输入框未出现")).input("模拟器备注");
    await (await profile.$(".remark-btn.primary")).tap();
    await mini.navigateBack();
    page = await mini.currentPage();
    await until(async () => (await page.data()).personaName === "模拟器备注", "保存后聊天页未显示备注");
    console.log("PASS 备注保存后同步到聊天页");
  } finally {
    if (mini) await mini.disconnect();
    if (bridge) bridge.kill();
    upstream.close();
    if (opened) {
      run(["close", "--project", project]);
      await delay(500);
    }
    const realWork = fs.realpathSync(work);
    if (path.dirname(realWork) === temp && path.basename(realWork).startsWith("aigf-simulator-")) {
      try {
        await fs.promises.rm(realWork, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (err) {
        const locked = err.code === "EPERM" || err.code === "EBUSY";
        if (!locked) throw err;
        console.warn("微信开发者工具仍占用临时目录：" + realWork);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
