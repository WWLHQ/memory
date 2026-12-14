#!/usr/bin/env node
// PoC U2 · 最小 MCP 服务端：只实现 MCP Apps 需要的那几个方法 + 幂等反馈写入
// 用法：node server.mjs   （stdio JSON-RPC，一行一条）
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const HERE = dirname(fileURLToPath(import.meta.url));
const CARD_HTML = readFileSync(join(HERE, "card.html"), "utf8");
const ECHO = JSON.parse(readFileSync(join(HERE, "echo.fixture.json"), "utf8"));

const UI_URI = "ui://memagent/recall-card";
const events = [];
const seen = new Map(); // idem -> event index

function idemOf(a) {
  return createHash("sha256")
    .update([a.request_id, a.mem_id, String(a.hit), a.action].join("|"))
    .digest("hex")
    .slice(0, 16);
}

const tools = [
  {
    name: "recall_test",
    description: "PoC：返回一份 echo 快照（真实现里这里是真实召回结果）",
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { resourceUri: UI_URI } },
  },
  {
    name: "feedback_confirm",
    description: "PoC：对一个命中写不可变 confirm 事件（幂等）",
    inputSchema: {
      type: "object",
      properties: {
        request_id: { type: "string" },
        mem_id: { type: "string" },
        hit: { type: "number" },
        action: { type: "string", enum: ["confirm"] },
        client: { type: "string" },
      },
      required: ["request_id", "mem_id", "hit", "action"],
    },
  },
  { name: "debug_state", description: "PoC：读取内存账本状态", inputSchema: { type: "object", properties: {} } },
];

function handle(method, params) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params?.protocolVersion || "2025-06-18",
        capabilities: { tools: {}, resources: {}, experimental: { apps: { uiResources: [UI_URI] } } },
        serverInfo: { name: "memagent-poc-u2", version: "0.1.0" },
      };

    case "tools/list":
      return { tools };

    case "resources/list":
      return {
        resources: [
          { uri: UI_URI, name: "recall-card", mimeType: "text/html", description: "召回回显卡（catalog 渲染器）" },
        ],
      };

    case "resources/read":
      if (params?.uri !== UI_URI) throw Object.assign(new Error("resource not found"), { code: -32002 });
      return { contents: [{ uri: UI_URI, mimeType: "text/html", text: CARD_HTML }] };

    case "tools/call": {
      const name = params?.name;
      const args = params?.arguments || {};
      if (name === "recall_test") {
        return { content: [{ type: "text", text: "echo 已生成" }], structuredContent: ECHO };
      }
      if (name === "feedback_confirm") {
        if (args.action !== "confirm") {
          return { isError: true, content: [{ type: "text", text: "422 action_not_open" }] };
        }
        const idem = idemOf(args);
        if (seen.has(idem)) {
          return { content: [{ type: "text", text: "duplicate" }], structuredContent: { ok: true, duplicate: true, event_id: seen.get(idem) } };
        }
        const ev = {
          event_id: "ev_" + (events.length + 1),
          idem,
          request_id: args.request_id,
          mem_id: args.mem_id,
          hit: args.hit,
          action: args.action,
          client: args.client || null,
          at: Date.now(),
        };
        events.push(ev);
        seen.set(idem, ev.event_id);
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, duplicate: false, event_id: ev.event_id } };
      }
      if (name === "debug_state") {
        return { content: [{ type: "text", text: "state" }], structuredContent: { events: events.length, ids: events.map((e) => e.event_id) } };
      }
      throw Object.assign(new Error("unknown tool"), { code: -32602 });
    }

    default:
      throw Object.assign(new Error("method not found: " + method), { code: -32601 });
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  let msg;
  try {
    msg = JSON.parse(t);
  } catch {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }) + "\n");
    return;
  }
  if (msg.id === undefined || msg.id === null) return; // notification
  try {
    const result = handle(msg.method, msg.params);
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
  } catch (e) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: e.code || -32603, message: String(e.message || e) } }) + "\n");
  }
});
process.stderr.write("poc-u2 server ready\n");
