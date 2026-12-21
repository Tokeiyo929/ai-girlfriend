import { createHash, createHmac, randomUUID } from "node:crypto";

const host = "dypnsapi.aliyuncs.com";
const hash = value => createHash("sha256").update(value).digest("hex");
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c =>
  "%" + c.charCodeAt(0).toString(16).toUpperCase());

// 阿里云号码认证 2017-05-25。RPC 业务参数和请求头按 ACS3 规范签名。
async function call(env, action, params, request) {
  const query = Object.keys(params).sort().map(key => key + "=" + encode(params[key])).join("&");
  const headers = {
    host,
    "x-acs-action": action,
    "x-acs-content-sha256": hash(""),
    "x-acs-date": new Date().toISOString().split(".")[0] + "Z",
    "x-acs-signature-nonce": randomUUID(),
    "x-acs-version": "2017-05-25"
  };
  const names = Object.keys(headers).sort();
  const signed = names.join(";");
  const lines = names.map(key => key + ":" + headers[key] + "\n").join("");
  const canonical = ["POST", "/", query, lines, signed, headers["x-acs-content-sha256"]].join("\n");
  const algorithm = "ACS3-HMAC-SHA256";
  const signature = createHmac("sha256", env.ALIBABA_CLOUD_ACCESS_KEY_SECRET)
    .update(algorithm + "\n" + hash(canonical)).digest("hex");
  headers.authorization = algorithm + " Credential=" + env.ALIBABA_CLOUD_ACCESS_KEY_ID +
    ",SignedHeaders=" + signed + ",Signature=" + signature;
  const res = await request("https://" + host + "/?" + query, {
    method: "POST", headers, redirect: "manual", signal: AbortSignal.timeout(8000)
  });
  const result = await res.json().catch(() => null);
  if (!res.ok || result?.Code !== "OK" || result.Success !== true) {
    // 只记录服务错误码。响应正文、请求地址和供应商提示可能包含凭据或手机号。
    const code = /^[A-Za-z][A-Za-z_.:-]{1,64}$/.test(result?.Code || "") ? result.Code : "Unknown";
    console.warn("SMS provider", action, res.status, code);
    throw new Error("SMS request rejected");
  }
  return result.Model;
}

export function aliyun(env, request = fetch) {
  const common = { CountryCode: "86", PhoneNumber: env.OWNER_PHONE.slice(3) };
  if (env.SMS_SCHEME) common.SchemeName = env.SMS_SCHEME;
  return {
    async send() {
      await call(env, "SendSmsVerifyCode", {
        ...common, SignName: env.SMS_SIGN_NAME, TemplateCode: "100001",
        TemplateParam: JSON.stringify({ code: "##code##", min: "5" }),
        CodeType: 1, CodeLength: 6, ValidTime: 300, DuplicatePolicy: 1,
        Interval: 60, ReturnVerifyCode: false, AutoRetry: 0
      }, request);
    },
    async verify(code) {
      const model = await call(env, "CheckSmsVerifyCode", { ...common, VerifyCode: code }, request);
      return model?.VerifyResult === "PASS";
    }
  };
}
