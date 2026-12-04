"use strict";

// Open the mini-program in the full WeChat DevTools workspace. The automation
// command intentionally uses liteMode, so visual review must use this entry.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const http = require("http");

const project = path.resolve(__dirname, "..", "miniprogram");
const candidates = [
  "D:/Tencent/微信web开发者工具/cli.bat",
  "C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat",
  "C:/Program Files/Tencent/微信web开发者工具/cli.bat",
  "C:/Program Files (x86)/Tencent/微信开发者工具/cli.bat",
  "C:/Program Files/Tencent/微信开发者工具/cli.bat"
];
const cli = candidates.find((file) => fs.existsSync(file));
if (!cli) throw new Error("微信开发者工具 cli.bat not found");

function run(args) {
  // Windows cannot spawn .bat files directly from Node 24. Route through cmd.
  execFileSync("cmd.exe", ["/d", "/s", "/c", cli, ...args], { stdio: "inherit", windowsHide: true });
}

function waitForFullModeParent(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = () => {
      const req = http.get("http://127.0.0.1:9333/json/list", (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => {
          if (body.includes("windowMode=fullMode")) {
            console.log("FULLMODE_READY");
            resolve();
            return;
          }
          if (Date.now() >= deadline) reject(new Error("fullMode DevTools target did not appear on CDP port 9333"));
          else setTimeout(poll, 1000);
        });
      });
      req.on("error", () => {
        if (Date.now() >= deadline) reject(new Error("DevTools CDP port 9333 did not become available"));
        else setTimeout(poll, 1000);
      });
      req.setTimeout(1000, () => req.destroy());
    };
    poll();
  });
}

if (require.main === module) {
  run(["quit"]);
  if (process.argv.includes("--automation")) {
    // The auto service owns the DevTools CDP endpoint. Keep its lite host in
    // the background, then open a separate fullMode host for visual review.
    run(["auto", "--project", project, "--auto-port", "9420", "--trust-project"]);
  }
  run(["open", "--project", project, "--windowMode", "fullMode"]);
  if (process.argv.includes("--wait-cdp")) {
    waitForFullModeParent(30000).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else {
    console.log("FULLMODE_OPENED");
  }
}

module.exports = { run };
