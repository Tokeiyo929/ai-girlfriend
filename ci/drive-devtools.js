// 预览验证驱动器：连逻辑层 webview evaluate 驱动页面行为，再抓 Electron 宿主合成层截图。
// 背景：ci/capture-devtools-cdp.js 的 --parent 过滤要求目标 title 带 windowMode=fullMode，
// 而壳已在运行时 `cli open --windowMode fullMode` 不会把该参数带进目标 URL；且模拟器
// 画布不吃合成 wheel/drag 事件，纯截图链路验不了出泡/淡出这类时序态。
// 本脚本绕开过滤直接定位两类目标：「小程序逻辑层」（Runtime.evaluate 跑 getCurrentPages
// 直调页面方法）与 electron-project.html 宿主（Page.captureScreenshot 抓整窗合成层）。
//
// 壳启动方式（CDP 端口必须由壳自身持有，`cli auto --auto-port` 只给 WS 不给 HTTP）：
//   powershell -Command "Start-Process 'D:/Tencent/微信web开发者工具/微信开发者工具.exe' -ArgumentList '--remote-debugging-port=9333'"
// 再用 cli open --project ... 让项目窗口加载。端口与 json/list 不通时先查壳是否带 flag 启动。
//
// 用法：
//   node ci/drive-devtools.js ci/output/uitest/shot.png                       # 纯截图
//   node ci/drive-devtools.js shot.png --eval "..." --delay 700              # 驱动后等 700ms 截
//   node ci/drive-devtools.js shot.png --eval "..." --port 9420              # 换端口
//
// 示例（复现 v1.656.0 滚动时间胶囊出泡——首轮建缓存不显示，二轮出泡，800ms 淡出）：
//   node ci/drive-devtools.js shot.png --eval "(function(){var p=getCurrentPages().find(function(x){return x.route==='pages/chat/chat'});if(!p)return 'NO PAGE';p.onChatScroll({detail:{scrollTop:0,scrollHeight:6000}});setTimeout(function(){p.onChatScroll({detail:{scrollTop:0,scrollHeight:6000}})},300);return 'DRIVEN'})()" --delay 700
const http = require("http");
const fs = require("fs");
const path = require("path");

function parseArgs(argv) {
  const args = { port: 9333, delay: 300 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--eval") args.eval = argv[++i];
    else if (argv[i] === "--delay") args.delay = Number(argv[++i]) || 0;
    else if (argv[i] === "--port") args.port = Number(argv[++i]) || 9333;
    else args.out = argv[i];
  }
  if (!args.out) {
    console.error("用法: node ci/drive-devtools.js <output.png> [--eval <js>] [--delay ms] [--port n]");
    process.exit(1);
  }
  return args;
}

const get = (url) =>
  new Promise((ok, no) =>
    http.get(url, (r) => {
      let b = "";
      r.on("data", (c) => (b += c));
      r.on("end", () => ok(JSON.parse(b)));
    }).on("error", no)
  );

// 与目标建立一次性 CDP 连接，cmd(method, params) 返回首个同名 id 的 result
function session(wsUrl) {
  return new Promise((ok, no) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
      }
    };
    ws.onopen = () =>
      ok({
        cmd: (method, params) =>
          new Promise((res, rej) => {
            const mid = ++id;
            pending.set(mid, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
            ws.send(JSON.stringify({ id: mid, method, params }));
          }),
        close: () => ws.close(),
      });
    ws.onerror = () => no(new Error("ws error " + wsUrl));
    setTimeout(() => no(new Error("ws timeout " + wsUrl)), 8000);
  });
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  const ts = await get(`http://127.0.0.1:${args.port}/json/list`);
  const svc = ts.find((t) => t.title.includes("小程序逻辑层"));
  // 壳 quit 重启后可能并存两个 electron-project 宿主：isTemp=1 骨架窗（devid=s1，无合成
  // 内容抓屏必黑帧，v1.659.0 实测）与主窗（devid=s0）——优先非 isTemp，双窗并存不翻车
  const hosts = ts.filter((t) => t.type === "page" && t.title.includes("electron-project.html"));
  const host = hosts.find((t) => t.url.indexOf("isTemp=1") < 0) || hosts[0];
  if (!host) {
    console.error("宿主目标未找到（electron-project.html）——壳未带 --remote-debugging-port 启动或项目窗口未开");
    process.exit(1);
  }
  if (args.eval) {
    if (!svc) {
      console.error("逻辑层目标未找到——项目窗口未加载（cli open 后再试）");
      process.exit(1);
    }
    const s = await session(svc.webSocketDebuggerUrl);
    const r = await s.cmd("Runtime.evaluate", { expression: args.eval, returnByValue: true });
    const inner = r.result; // RemoteObject {type, value, ...}；异常时带 exceptionDetails
    if (!inner || inner.type === undefined) {
      console.error("eval 失败:", JSON.stringify(r, null, 2).slice(0, 500));
      process.exit(1);
    }
    console.log("eval:", "value" in inner ? inner.value : JSON.stringify(inner));
    s.close();
  }
  if (args.delay > 0) await new Promise((r) => setTimeout(r, args.delay));
  const h = await session(host.webSocketDebuggerUrl);
  await h.cmd("Page.enable");
  const shot = await h.cmd("Page.captureScreenshot", { format: "png" });
  const out = path.resolve(args.out);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(shot.data, "base64"));
  h.close();
  console.log("SAVED", out);
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
