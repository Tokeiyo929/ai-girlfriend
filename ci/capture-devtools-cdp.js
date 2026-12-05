"use strict";

// High-resolution WeChat DevTools capture. The automator App.captureScreenshot
// endpoint is fixed to CSS pixels. This script talks to the DevTools Chromium
// target directly and captures device pixels at the simulator's DPR.
const fs = require("fs");
const http = require("http");
const WebSocket = require("../test/node_modules/ws");
const { PNG } = require("../test/node_modules/pngjs");

const OUTPUT = process.argv[2] || "ci/output/uitest/devtools-cdp-device.png";
const CDP_PORT = Number(process.env.WECHAT_DEVTOOLS_CDP_PORT || 9333);
const DPR = Number(process.env.WECHAT_DEVTOOLS_DPR || 3);
const PARENT_ONLY = process.env.WECHAT_DEVTOOLS_PARENT_ONLY === "1" || process.argv.includes("--parent");
const SURFACE_ONLY = process.argv.includes("--surface") || process.env.WECHAT_DEVTOOLS_SURFACE_ONLY === "1";
const HOST_DPR = Number(process.env.WECHAT_DEVTOOLS_HOST_DPR || (process.argv.includes("--dpr3") ? 3 : 1));
const CAPTURE_SCALE = Number(process.env.WECHAT_DEVTOOLS_CAPTURE_SCALE || (process.argv.includes("--scale3") ? 3 : 1));

function getTargets() {
  return new Promise((resolve, reject) => {
    console.error("CDP_HTTP_START", CDP_PORT);
    const req = http.get(`http://127.0.0.1:${CDP_PORT}/json/list`, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => {
        console.error("CDP_HTTP_END", body.length);
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    });
    req.on("error", reject);
  });
}

function connect(url) {
  return new Promise((resolve, reject) => {
    console.error("CDP_WS_START", url);
    const socket = new WebSocket(url);
    let id = 0;
    const pending = new Map();
    socket.on("open", () => { console.error("CDP_WS_OPEN"); resolve({
      send(method, params = {}) {
        return new Promise((resolveCommand, rejectCommand) => {
          const commandId = ++id;
          pending.set(commandId, { resolve: resolveCommand, reject: rejectCommand });
          socket.send(JSON.stringify({ id: commandId, method, params }));
        });
      },
      close() { socket.close(); }
    }); });
    socket.on("message", (data) => {
      const message = JSON.parse(String(data));
      const callback = pending.get(message.id);
      if (!callback) return;
      pending.delete(message.id);
      if (message.error) callback.reject(new Error(message.error.message || "CDP command failed"));
      else callback.resolve(message.result);
    });
    socket.on("error", reject);
  });
}

async function main() {
  const targets = await getTargets();
  console.error("CDP_TARGETS", targets.length);
  const parentPages = targets.filter((item) => item.type === "page" && (item.title.includes("electron-project-lite") || item.title.includes("electron-project.html")));
  // fullMode-titled parents first; cli.open does not always embed windowMode
  // in the target title, so fall back to probing .simulator per candidate —
  // a stale boot window matches the title filter but has no simulator DOM.
  const fullModeParents = parentPages.filter((item) => item.title.includes("windowMode=fullMode") || item.title.includes("windowMode%3DfullMode"));
  const otherParents = parentPages.filter((item) => !fullModeParents.includes(item));
  if (PARENT_ONLY && !parentPages.length) {
    throw new Error("Full-mode DevTools parent not found. Open with CLI --windowMode fullMode before capturing.");
  }
  let target = PARENT_ONLY
    ? null
    : targets.find((item) => item.type === "webview" && item.title === "小程序渲染层")
      || targets.find((item) => item.type === "webview" && item.url.includes("__pageframe__"));
  if (!PARENT_ONLY && !target) throw new Error("No WeChat mini-program webview target found on the DevTools CDP port");

  let cdp = null;
  let simulatorBounds = null;
  try {
    if (PARENT_ONLY) {
      for (const candidate of [...fullModeParents, ...otherParents]) {
        console.error("CDP_PROBE", candidate.title.slice(0, 80));
        const conn = await connect(candidate.webSocketDebuggerUrl);
        const boundsResult = await conn.send("Runtime.evaluate", {
          expression: "(() => { const node = document.querySelector('.simulator'); if (!node) return null; const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, viewportWidth: innerWidth, viewportHeight: innerHeight }; })()",
          returnByValue: true
        });
        const bounds = boundsResult.result && boundsResult.result.value;
        if (bounds) {
          cdp = conn;
          simulatorBounds = bounds;
          target = candidate;
          break;
        }
        conn.close();
      }
      if (!cdp) throw new Error("WeChat simulator DOM bounds were not found in any DevTools project window");
    } else {
      cdp = await connect(target.webSocketDebuggerUrl);
    }
    console.error("CDP_COMMAND", "Page.enable");
    await cdp.send("Page.enable");
    const before = await cdp.send("Runtime.evaluate", {
      expression: "JSON.stringify({innerWidth,innerHeight,devicePixelRatio,screenWidth:screen.width,screenHeight:screen.height})",
      returnByValue: true
    });
    if (!PARENT_ONLY) await cdp.send("Emulation.setDeviceMetricsOverride", {
      // iPhone 11 reference viewport
      width: 375,
      height: 812,
      deviceScaleFactor: DPR,
      mobile: true,
      screenWidth: 375,
      screenHeight: 812,
      scale: 1
    });
    const after = await cdp.send("Runtime.evaluate", {
      expression: "JSON.stringify({innerWidth,innerHeight,devicePixelRatio,screenWidth:screen.width,screenHeight:screen.height})",
      returnByValue: true
    });
    const screenshot = await cdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
      scale: CAPTURE_SCALE,
      optimizeForSpeed: false
    });
    fs.mkdirSync(require("path").dirname(OUTPUT), { recursive: true });
    const raw = Buffer.from(screenshot.data, "base64");
    if (PARENT_ONLY && !SURFACE_ONLY) {
      const png = PNG.sync.read(raw);
      // The parent surface is captured in host pixels after metrics override.
      // Bounds are reported in CSS pixels, so use one uniform scale derived
      // from the surface width. Using separate X/Y factors stretched the
      // phone when the Electron surface had a non-square backing scale.
      const factor = png.width / (simulatorBounds.viewportWidth || png.width);
      const left = Math.max(0, Math.floor(simulatorBounds.x * factor));
      const top = Math.max(0, Math.floor(simulatorBounds.y * factor));
      const right = Math.min(png.width, Math.ceil((simulatorBounds.x + simulatorBounds.width) * factor));
      const bottom = Math.min(png.height, Math.ceil((simulatorBounds.y + simulatorBounds.height) * factor));
      const crop = new PNG({ width: right - left, height: bottom - top });
      PNG.bitblt(png, crop, left, top, crop.width, crop.height, 0, 0);
      fs.writeFileSync(OUTPUT, PNG.sync.write(crop));
    } else {
      fs.writeFileSync(OUTPUT, raw);
    }
    console.log(JSON.stringify({ target: target.title, before: before.result && before.result.value, after: after.result && after.result.value, simulatorBounds, surfaceOnly: SURFACE_ONLY, hostDpr: HOST_DPR, output: OUTPUT, bytes: raw.length }));
  } finally {
    cdp.close();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
