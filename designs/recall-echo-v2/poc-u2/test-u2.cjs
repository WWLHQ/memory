#!/usr/bin/env node
// PoC U2 验收：MCP 资源 + 沙箱 iframe + postMessage 回传 + 幂等反馈
// 运行：node test-u2.cjs
"use strict";

const { spawn } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const HERE = __dirname;
const ECHO = JSON.parse(fs.readFileSync(path.join(HERE, "echo.fixture.json"), "utf8"));
const PORT = 8799;

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log("PASS  " + name);
  } else {
    failed++;
    console.log("FAIL  " + name + (detail ? "  →  " + detail : ""));
  }
}

/* ---------- 1. MCP stdio 客户端 ---------- */
function startServer() {
  const child = spawn(process.execPath, [path.join(HERE, "server.mjs")], { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const pending = new Map();
  const ready = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else {
        ready.push(msg);
      }
    }
  });
  let seq = 0;
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error("timeout: " + method));
        }
      }, 5000);
    });
  return { child, rpc };
}

/* ---------- 2. 静态服务（模拟宿主页面） ---------- */
function startHttp() {
  const srv = http.createServer((req, res) => {
    const name = req.url.replace(/^\//, "").split("?")[0] || "host.html";
    const file = path.join(HERE, name);
    if (!fs.existsSync(file)) {
      res.writeHead(404).end("not found");
      return;
    }
    const type = name.endsWith(".html") ? "text/html; charset=utf-8" : "application/json; charset=utf-8";
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => srv.listen(PORT, "127.0.0.1", () => resolve(srv)));
}

(async () => {
  const { child, rpc } = startServer();
  const srv = await startHttp();
  let browser;

  try {
    /* --- A1 ~ A3：协议面 --- */
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "poc-host", version: "1" } });
    check("A0 initialize 返回 serverInfo", init.serverInfo && init.serverInfo.name === "memagent-poc-u2", JSON.stringify(init.serverInfo));

    const res = await rpc("resources/list", {});
    const uris = (res.resources || []).map((r) => r.uri);
    check("A1 resources/list 含 ui://memagent/recall-card", uris.includes("ui://memagent/recall-card"), JSON.stringify(uris));

    const read = await rpc("resources/read", { uri: "ui://memagent/recall-card" });
    const html = read.contents && read.contents[0] && read.contents[0].text;
    const sameAsFile = html === fs.readFileSync(path.join(HERE, "card.html"), "utf8");
    check("A2 resources/read 返回 text/html 且与文件逐字一致（单源）", read.contents[0].mimeType === "text/html" && sameAsFile);

    const tl = await rpc("tools/list", {});
    const rt = (tl.tools || []).find((t) => t.name === "recall_test");
    check("A3 工具声明 _meta.ui.resourceUri 指向同一资源", rt && rt._meta && rt._meta.ui && rt._meta.ui.resourceUri === "ui://memagent/recall-card", JSON.stringify(rt && rt._meta));

    /* --- A4 ~ A9：浏览器端 --- */
    browser = await chromium.launch({ channel: "msedge", headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${PORT}/host.html`, { waitUntil: "domcontentloaded" });

    await page.waitForFunction(() => window.__msgs.some((m) => m.method === "ui/hello"), null, { timeout: 8000 });
    const hello = await page.evaluate(() => window.__msgs.find((m) => m.method === "ui/hello"));
    check("A4 卡片加载后主动报到（ui/hello）", hello && hello.params.app === "memagent.recall-card", JSON.stringify(hello));

    await page.evaluate((echo) => window.__init(echo), ECHO);
    await page.waitForFunction(() => window.__msgs.some((m) => m.method === "ui/ready"), null, { timeout: 8000 });

    const frame = page.frameLocator("#app");
    const t1 = (await frame.locator(".t1").innerText()).replace(/\s+/g, " ").trim();
    const t2 = (await frame.locator(".t2").innerText()).replace(/\s+/g, " ").trim();
    const exp1 = ECHO.lineMain;
    const exp2 = ECHO.lineMoney + " ｜ " + ECHO.lineRollup;
    const t1src = await frame.locator(".t1").getAttribute("data-source");
    check("A5 标题两行与服务端片段逐字一致（且未走客户端拼装）", t1 === exp1 && t2 === exp2 && t1src === "echo.lineMain", "\n      实际: " + t1 + " / " + t2 + "  src=" + t1src);
    check("A5c 标题不重复（第二行不再出现命中/背景）", !/命中|背景/.test(t2), t2);

    const dots = await frame.locator("ul li").count();
    check("A5b 三条命中全部渲染", dots === 3, "li=" + dots);

    const links = await frame.locator("a").count();
    check("A9 卡内零链接", links === 0, "a=" + links);

    await frame.getByRole("button", { name: "有用" }).first().click();
    await page.waitForFunction(() => window.__msgs.some((m) => m.method === "ui/call"), null, { timeout: 8000 });
    const call = await page.evaluate(() => window.__msgs.find((m) => m.method === "ui/call"));
    const args = call.params && call.params.arguments;
    check(
      "A6 点按钮经 postMessage 发出工具调用（含 request_id/mem_id/hit/action）",
      call.params.tool === "feedback_confirm" && args && args.request_id === ECHO.request_id && args.mem_id === ECHO.hits[0].mem_id && args.hit === 1 && args.action === "confirm",
      JSON.stringify(call.params)
    );

    /* --- A7：把桥消息真正打到 MCP 服务，验幂等 --- */
    const r1 = await rpc("tools/call", { name: "feedback_confirm", arguments: args });
    const r2 = await rpc("tools/call", { name: "feedback_confirm", arguments: args });
    const st = await rpc("tools/call", { name: "debug_state", arguments: {} });
    check(
      "A7 同一 idem 连打两次只落一条事件",
      r1.structuredContent.duplicate === false && r2.structuredContent.duplicate === true && st.structuredContent.events === 1,
      JSON.stringify({ r1: r1.structuredContent, r2: r2.structuredContent, st: st.structuredContent })
    );

    await page.evaluate(({ id, result }) => window.__reply(id, { result }), { id: call.id, result: r1.structuredContent });
    await page.waitForTimeout(400);
    const foot = (await frame.locator("#foot").innerText()).trim();
    check("A8 宿主回传结果后卡内状态更新", foot.includes("已记录"), foot);

    await page.locator("#app").screenshot({ path: path.join(HERE, "card-render.png") });
    check("A8b 截图已生成", fs.existsSync(path.join(HERE, "card-render.png")));

    check("A10 浏览器无 JS 异常", errors.length === 0, errors.join(" | "));

    /* --- A11：负向，schema 不匹配拒绝渲染 --- */
    const p2 = await browser.newPage();
    await p2.goto(`http://127.0.0.1:${PORT}/host.html`, { waitUntil: "domcontentloaded" });
    await p2.waitForFunction(() => window.__msgs.some((m) => m.method === "ui/hello"), null, { timeout: 8000 });
    await p2.evaluate(() => window.__init({ schema: "bogus", request_id: "x" }));
    await p2.waitForTimeout(400);
    const bad = (await p2.frameLocator("#app").locator("#card").innerText()).trim();
    check("A11 非法 schema 被拒绝，不渲染半截数据", bad.includes("拒绝渲染"), bad);
  } catch (e) {
    failed++;
    console.log("FAIL  异常中断 →  " + (e && e.stack ? e.stack.split("\n")[0] : e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    srv.close();
    child.kill();
    console.log(`\n结果：${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  }
})();
