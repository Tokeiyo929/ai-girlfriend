"use strict";

const assert = require("node:assert/strict");
const { askAgent } = require("../bridge/shared/agent");
const { birthdayQuestion } = require("../bridge/shared/birthdays");
const question = content => ({ role: "user", content });
const recent = "最近有谁过生日吗";
const clock = new Date("2026-12-30T16:30:00Z");
const note = (text, id = text) => ({ source: "local", category: "note", id, text, ts: 1 });
const base = { allSources: true, excluded: [], timeZone: "Asia/Shanghai", local: [], messages: [question(recent)] };
const empty = { query: async () => [] };
const run = async (body = {}, sql = empty, now = clock) =>
  (await askAgent({ body: { ...base, ...body }, sql, clock: now })).data;

async function test() {
  const sql = { query: async (stmt, params) => {
    assert.deepEqual(params, []);
    assert.doesNotMatch(stmt, /phone|LIMIT/);
    if (stmt.includes("public.friends")) return [{ id: 3, name: "小方", resume: "生日：1/29" }];
    assert.match(stmt, /is_deceased IS NOT TRUE AND c.is_self IS NOT TRUE/);
    return [{ id: 1, name: "小钟", notes: "生日 1993-12-31\n私人备注" },
      { id: 2, name: "小周", birth_year: 1990, description: "生于1990" }];
  } };
  const local = [note("小钟的生日是12月31日"), note("1月2日是小明的生日"), note("小可生日1月30号"),
    note("小夏生日是2月31日"), note("小雨农历生日1月3日"), note("1月6日聚会"),
    { ...note("小乔生日1月8日"), source: "history" }, ...Array.from({ length: 50 }, (_, i) => note("其他笔记" + i))];
  const a = await run({ local }, sql);
  assert.equal(a.provider, "birthdays");
  assert.equal(a.toolCount, 1);
  assert.equal(a.birthdays.from, "2026-12-31");
  assert.equal(a.birthdays.through, "2027-01-29");
  assert.equal(a.birthdays.dated, 4);
  assert.deepEqual(a.birthdays.items.map(i => i.name), ["小钟", "小明", "小方"]);
  for (const entry of a.birthdays.items) assert.ok(a.sources[entry.ref - 1].text.includes(entry.name));
  assert.match(a.content, /今天 · 小钟/);
  assert.doesNotMatch(JSON.stringify(a), /私人备注|小乔|小夏|小雨|小周/);
  const follow = [question(recent), { role: "assistant", content: a.content }, question("那下个月呢？")];
  const january = await run({ messages: follow, local }, sql);
  assert.equal(january.birthdays.through, "2027-01-31");
  assert.deepEqual(january.birthdays.items.map(i => i.name), ["小明", "小方", "小可"]);
  const abroad = await run({ local, timeZone: "America/New_York" }, sql);
  assert.equal(abroad.birthdays.from, "2026-12-30");
  assert.doesNotMatch(abroad.content, /小方/);
  const excluded = await run({ excluded: ["friendsapp", "local"] }, sql);
  assert.deepEqual(excluded.scope, ["contactapp"]);
  assert.equal(excluded.sources.length, 1);
  assert.match((await run()).content, /缺少生日月日/);
  assert.match((await run({ local: [note("小李生日5月3日")] })).content, /没有匹配项/);
  const failure = await run({ local: [note("小张生日1月3日")] }, { query: async () => { throw Error(); } });
  assert.match(failure.content, /小张/);
  assert.match(failure.content, /读取失败/);
  const leap = { local: [note("小林的生日是2月29日")], messages: [question("这个月谁生日")] };
  assert.match((await run(leap, empty, new Date("2028-02-02"))).content, /2028-02-29 · 小林/);
  assert.equal((await run(leap, empty, new Date("2027-02-02"))).sources.length, 0);
  assert.equal(birthdayQuestion([question("帮我看看未来7天谁要过生日")]), "未来7天");
  assert.equal(birthdayQuestion([question("最近过生日的有谁")]), "未来30天");
  assert.equal(birthdayQuestion([question("下周谁的生日")]), "下周");
  assert.equal(birthdayQuestion([question("生日送什么礼物")]), undefined);
  let turn = 0;
  const result = await askAgent({ sql, clock, body: { ...base, messages: [question("一月初该给哪些人准备礼物")] },
    key: "fixture", request: async (_, opts) => {
      const input = JSON.parse(opts.body);
      assert.doesNotMatch(opts.body, /私人备注/);
      if (++turn === 1) {
        assert.ok(input.tools.some(t => t.function.name === "birthdays"));
        const call = { id: "birth", type: "function", function: { name: "birthdays", arguments: '{"period":"下月"}' } };
        return Response.json({ choices: [{ message: { tool_calls: [call] } }] });
      }
      const records = JSON.parse(input.messages.at(-1).content);
      assert.deepEqual(records.items.map(i => i.name), ["小方"]);
      return Response.json({ choices: [{ message: { content: "一月初没有匹配记录。" } }] });
    } });
  assert.equal(result.data.provider, "model");
  assert.equal(result.data.toolCount, 1);
  console.log("birthdays: pass (scope, recurring dates, partial failure, direct and model tools)");
}
test().catch(e => { console.error(e); process.exitCode = 1; });
