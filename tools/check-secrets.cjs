"use strict";

// Check the Git index, including locally staged changes. Never print a match.
const { spawnSync } = require("node:child_process");
function git(...args) {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (result.status === 1 && args[0] === "grep") return "";
  if (result.status !== 0) throw Error("Could not inspect tracked files");
  return result.stdout;
}
const failures = new Set();
for (const file of git("ls-files", "-z").split("\0")) {
  if (/(^|\/)(\.dev\.vars.*|\.env(\..*)?|[^/]+\.(p8|p12|pem|pfx|key|mobileprovision))$/i.test(file) &&
      !file.endsWith(".example")) failures.add(file);
}
const fields = "DEFAULT_BRIDGE_PIN|AIGF_PIN|DEEPSEEK_KEY|DATABASE_URL|ALIBABA_CLOUD_ACCESS_KEY_ID|ALIBABA_CLOUD_ACCESS_KEY_SECRET|OWNER_PHONE";
const literal = new RegExp("(?:^|[^a-z0-9_])(?:" + fields + ")[\\x22'\\x60]?\\s*[:=]\\s*[\\x22'\\x60]([^\\x22'\\x60\\r\\n]+)", "gi");
const fixtures = new Set(["test", "fixture", "fake", "ok", "ingest"]);
const files = git("grep", "--cached", "-IilzE", fields, "--").split("\0").filter(Boolean);
for (const file of files) {
  for (const match of git("show", ":" + file).matchAll(literal)) {
    if (file.startsWith("tests/") && fixtures.has(match[1])) continue;
    failures.add(file);
  }
}
if (failures.size) {
  console.error("Possible tracked credentials. Check these paths before publishing:", [...failures]);
  process.exitCode = 1;
} else console.log("Tracked credential check passed");
