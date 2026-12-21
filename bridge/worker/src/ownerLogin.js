import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { aliyun } from "./sms.js";

const day = 86400000;
const reject = () => reply(401, { ok: false });
const reply = (status, data) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const digest = token => createHash("sha256").update(token).digest();

async function readCredentials(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.byteLength + text.length > 512) {
      await reader.cancel();
      return null;
    }
    text += new TextDecoder().decode(value);
  }
  try { return JSON.parse(text); } catch { return null; }
}

export function smsReady(env) {
  return /^\+861[3-9]\d{9}$/.test(env.OWNER_PHONE) && !!env.LOGIN &&
    !!env.ALIBABA_CLOUD_ACCESS_KEY_ID && !!env.ALIBABA_CLOUD_ACCESS_KEY_SECRET && !!env.SMS_SIGN_NAME;
}

// 一个号码对应一个持久对象，所有边缘节点共用一次性校验状态与发送限额。
export function owner(env) {
  return env.LOGIN.get(env.LOGIN.idFromName(digest(env.OWNER_PHONE).toString("hex")));
}

export class OwnerLogin {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sms = aliyun(env);
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/auth/send" || path === "/auth/verify") {
      if (request.method !== "POST" || !request.headers.get("content-type")?.startsWith("application/json") ||
          Number(request.headers.get("content-length")) > 512) return reply(400, { ok: false });
      const body = await readCredentials(request);
      if (typeof body?.phone !== "string" || body.phone !== this.env.OWNER_PHONE) return reject();
      if (path === "/auth/verify" && (typeof body.code !== "string" || !/^\d{6}$/.test(body.code))) return reject();
      // 短信请求最长 8 秒。串行执行，避免并发重发、验证或重复签发。
      return this.ctx.blockConcurrencyWhile(async () => {
        try {
          return path === "/auth/send" ? await this.send() : await this.verify(body.code);
        } catch {
          return reply(503, { ok: false });
        }
      });
    }

    const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization") || "")?.[1];
    if (!token) return reject();
    return this.ctx.blockConcurrencyWhile(async () => {
      const saved = await this.ctx.storage.get("session");
      if (!saved || saved.expires <= Date.now() || !timingSafeEqual(digest(token), Buffer.from(saved.hash, "hex"))) {
        return reject();
      }
      if (path === "/auth/logout") await this.ctx.storage.delete("session");
      return reply(200, { ok: true });
    });
  }

  async send() {
    const store = this.ctx.storage;
    const now = Date.now();
    const times = (await store.get("sends") || []).filter(time => now - time < day);
    if (times.length >= 5 || now - times.at(-1) < 60000) {
      const until = times.length >= 5 ? times[0] + day : times.at(-1) + 60000;
      return reply(429, { ok: false, retryAfter: Math.ceil((until - now) / 1000) });
    }
    // 即使运营商响应超时也占用一次名额，避免重试产生额外费用。
    await store.put("sends", [...times, now]);
    await store.delete("challenge");
    await this.sms.send();
    await store.put("challenge", { expires: now + 300000, attempts: 5 });
    return reply(200, { ok: true });
  }

  async verify(code) {
    const store = this.ctx.storage;
    const challenge = await store.get("challenge");
    if (!challenge || challenge.expires <= Date.now() || challenge.attempts <= 0) return reject();
    await store.put("challenge", { ...challenge, attempts: challenge.attempts - 1 });
    if (!(await this.sms.verify(code)) || Date.now() >= challenge.expires) return reject();
    await store.delete("challenge");
    const token = randomBytes(32).toString("hex");
    await store.put("session", { hash: digest(token).toString("hex"), expires: Date.now() + 180 * day });
    return reply(200, { ok: true, token });
  }
}
