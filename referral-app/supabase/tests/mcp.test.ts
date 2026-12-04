// warmintro-mcp protocol + tool logic with a fake job store (no database needed).
// Run: node --test tests/mcp.test.ts   (Node 22.18+)
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp, type JobSearch, type McpDeps, type PublicJob } from "../functions/_shared/mcp.ts";

const JOB: PublicJob = {
  id: "a1000000-0000-0000-0000-000000000001", title: "Senior Android Engineer", team: "Payments",
  company: "Movate", location: "Chennai", exp_min: 5, exp_max: 9, work_mode: "hybrid",
  skills: ["Kotlin", "Compose"], salary_range: null, last_confirmed_at: "2026-12-01T10:00:00Z",
  description: "Build the payments app.", official_url: "https://example.com/job/1", job_ref: null,
};

function deps(over: Partial<McpDeps> = {}) {
  const searches: JobSearch[] = [];
  const d: McpDeps = {
    async searchJobs(s) { searches.push(s); return s.query === "nothing" ? [] : [JOB]; },
    async getJob(id) { return id === JOB.id ? JOB : null; },
    log() {},
    ...over,
  };
  return { d, searches };
}

async function rpc(d: McpDeps, body: unknown, method = "POST") {
  const res = await handleMcp(new Request("http://x/mcp", {
    method, headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  }), d);
  const raw = await res.text();
  const isJson = res.headers.get("Content-Type")?.includes("application/json");
  return { status: res.status, body: raw && isJson ? JSON.parse(raw) : raw || null };
}
const call = (name: string, args: unknown) =>
  ({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } });

test("initialize negotiates the protocol version", async () => {
  const { d } = deps();
  const known = await rpc(d, { jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  assert.equal(known.body.result.protocolVersion, "2025-06-18");
  assert.equal(known.body.result.serverInfo.name, "warmintro");
  assert.deepEqual(known.body.result.capabilities, { tools: { listChanged: false } });
  const unknown = await rpc(d, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal(unknown.body.result.protocolVersion, "2025-11-25");
});

test("notifications get 202, GET gets 405, bad JSON gets a parse error", async () => {
  const { d } = deps();
  assert.equal((await rpc(d, { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  assert.equal((await rpc(d, null, "GET")).status, 405);
  const res = await handleMcp(new Request("http://x", { method: "POST", body: "{nope" }), d);
  assert.equal((await res.json()).error.code, -32700);
});

test("tools/list returns both tools with schemas", async () => {
  const { body } = await rpc(deps().d, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(body.result.tools.map((t: { name: string }) => t.name), ["search_openings", "get_opening"]);
  for (const t of body.result.tools) assert.equal(t.inputSchema.type, "object");
});

test("search_openings passes clamped filters and lists results without referrer info", async () => {
  const { d, searches } = deps();
  const { body } = await rpc(d, call("search_openings",
    { query: "  Android ", location: "Chennai", work_mode: "hybrid", experience_years: 7, limit: 999 }));
  assert.deepEqual(searches[0], { query: "Android", location: "Chennai", workMode: "hybrid", experienceYears: 7, limit: 25 });
  const out = body.result.content[0].text as string;
  assert.match(out, /Senior Android Engineer \(Payments\) at Movate · Chennai, hybrid · 5–9 yrs/);
  assert.match(out, new RegExp(JOB.id));
  assert.doesNotMatch(out, /referrer/i);
  assert.equal(body.result.isError, undefined);
});

test("search_openings ignores bad filter values and reports no matches", async () => {
  const { d, searches } = deps();
  const { body } = await rpc(d, call("search_openings", { query: "nothing", work_mode: "mars", experience_years: "lots" }));
  assert.deepEqual(searches[0], { query: "nothing", location: undefined, workMode: undefined, experienceYears: undefined, limit: 10 });
  assert.match(body.result.content[0].text, /No open WarmIntro openings/);
});

test("get_opening returns details and how to apply; bad or closed ids are tool errors", async () => {
  const { d } = deps();
  const ok = await rpc(d, call("get_opening", { id: JOB.id }));
  const txt = ok.body.result.content[0].text as string;
  assert.match(txt, /Official posting: https:\/\/example.com\/job\/1/);
  assert.match(txt, /Build the payments app\./);
  assert.match(txt, /com\.oamsapps\.warmintro/);
  const bad = await rpc(d, call("get_opening", { id: "1; drop table jobs" }));
  assert.equal(bad.body.result.isError, true);
  const gone = await rpc(d, call("get_opening", { id: "a1000000-0000-0000-0000-000000000009" }));
  assert.equal(gone.body.result.isError, true);
});

test("unknown tool and method are JSON-RPC errors; store failures become tool errors", async () => {
  const { d } = deps({ async searchJobs() { throw new Error("db down"); } });
  assert.equal((await rpc(d, call("delete_everything", {}))).body.error.code, -32602);
  assert.equal((await rpc(d, { jsonrpc: "2.0", id: 9, method: "resources/list" })).body.error.code, -32601);
  const failed = await rpc(d, call("search_openings", { query: "x" }));
  assert.equal(failed.body.result.isError, true);
  assert.match(failed.body.result.content[0].text, /unavailable/);
});
