/**
 * DSH 客户端渲染层（React 组件，不经过 Markdown 渲染器）。
 *
 * 为什么需要它：DSH 的 MarkdownText 把原始 HTML 当文本转义（`case"html": return omitHtml ? null : e.value`），
 * 服务端的 `<details>` 折叠块在会话里只会露出尖括号，所以气泡档在 DSH 上不可用。
 * 这里改走 DSH 官方扩展点，分两处注册：
 *   ① `conversation.chat.turnTail` —— **卡片本体**，挂在每轮对话末尾（用户 2026-11-27 规则：
 *      折叠卡片放对话末尾；形态沿用 2026-11-21 验收版：两行标题、放大 ▸ 箭头、默认收起、
 *      灰色小字「点击查阅详细内容」、展示底部可再收起的四段明细 + 每条命中的反馈按钮）；
 *   ② `tool.call.toolview`（key = mcp__memagent__recall_memory）—— 工具行只保留一行指针，
 *      负责把最近一次召回结果写进会话级 store 并交给末尾卡片；认不出结构化结果时才退回可折叠原文。
 * 两处同属一个插件实例，靠 sessionId 键的轻量 store 传递数据（不读 DOM、不碰其它插件）。
 *
 * 数据真源：服务端 `display.card`（标题、汇总、依据、背景、质量标签与快照指纹）。
 * 插件只做括号配对提取 JSON，不重算金额、不把估算冒充实测、不从摘要行补数字；
 * 工具结果的 content 是「一行摘要 + JSON + 回显说明」拼接，见 parsePayload 的注释。
 */
window.__ModuleLoader__.load({
  id: '@local/memagent-recall-card',
  factory(require) {
    console.info('[memagent-card] bundle script executed');
    const React = require('react');
    const h = React.createElement;

    const C = {
      primary: 'var(--dsw-alias-label-primary, inherit)',
      secondary: 'var(--dsw-alias-label-secondary, #8a8a8a)',
      border: 'var(--dsw-alias-border-neutral, rgba(127,127,127,.28))',
      surface: 'var(--dsw-alias-bg-neutral, rgba(127,127,127,.07))',
      accent: 'var(--dsw-alias-label-link, #3b82f6)',
      ok: 'var(--dsw-alias-label-success, #2f9e44)',
      bad: 'var(--dsw-alias-label-danger, #d9534f)',
    };

    /* ---------------- 数据提取 ---------------- */

    function collectStrings(value, out, depth) {
      if (out.length > 500 || depth > 7) return;
      if (typeof value === 'string') { out.push(value); return; }
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) {
        for (const item of value) collectStrings(item, out, depth + 1);
        return;
      }
      for (const key of Object.keys(value)) collectStrings(value[key], out, depth + 1);
    }

    /**
     * 从 start 处的 `{` 起做括号配对（跳过字符串内容与转义），截出完整 JSON 子串。
     * 不能直接「从第一个 { 解析到结尾」：结果文本的结构是
     *   ① 一行摘要（以 ▶ 开头）② payload JSON ③ 回显说明（「【信息来源边界】…」）
     * 三段拼在同一个字符串里（2026-11-27 用真实会话记录逐字确认），后面那段说明会让
     * JSON.parse 直接抛错，所以必须按括号配对截断，而不是取到结尾。
     */
    function sliceJson(text, start) {
      let depth = 0, inString = false, escaped = false;
      for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
          if (escaped) { escaped = false; continue; }
          if (ch === '\\') { escaped = true; continue; }
          if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') { inString = true; continue; }
        if (ch === '{') depth += 1;
        else if (ch === '}') { depth -= 1; if (depth === 0) return text.slice(start, i + 1); }
      }
      return null; // 没配对完 = 被剪断/不完整，交给上层降级
    }

    /**
     * 从工具调用条目里认出服务端 payload：含 display 与 hits 的那个 JSON 对象。
     *
     * 三个坑都是实机上踩出来的，别再改回去：
     *  ① 结果文本以「一行摘要」开头（首字符是 ▶），不是以 { 开头。旧写法要求
     *     charCodeAt(0) === 123，于是整段被跳过、卡片回落到「原始结果」，看起来像插件没生效。
     *  ② JSON 后面还跟着回显说明，所以要先括号配对截断（见 sliceJson）再解析。
     *  ③ 不同版本把结果放在 block.content / block.result / 条目本身等不同位置，
     *     只扫 content+meta 会漏，所以扫描范围由调用方给（block 认不出再扫整个条目）。
     */
    function parsePayload(source) {
      if (!source) return null;
      const strings = [];
      collectStrings(source, strings, 0);
      for (const raw of strings) {
        if (typeof raw !== 'string') continue;
        let from = 0;
        // 同一段文本里可能有多个 {（JSON 内层、说明文字里的花括号），逐个候选试到配对成功为止。
        for (let tries = 0; tries < 8; tries++) {
          const brace = raw.indexOf('{', from);
          if (brace === -1) break;
          from = brace + 1;
          const json = sliceJson(raw, brace);
          if (!json || json.length < 40) continue;
          try {
            const parsed = JSON.parse(json);
            if (parsed && typeof parsed === 'object' && parsed.display && Array.isArray(parsed.hits)) return parsed;
          } catch { /* 这个 { 不是 payload 起点，继续 */ }
        }
      }
      return null;
    }

    /** 认不出 payload 时，从原文里挑一行当折叠标题（优先 ▶ / 🧠 开头那行） */
    function summaryFromText(text) {
      const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
      const pick = lines.find((l) => l.startsWith('▶') || l.startsWith('🧠')) || lines[0] || '';
      return clip(pick, 200).replace(/^[▶\s]+/, '').trim();
    }

    /** 取纯文本兜底内容（结果不是本工具形状时用）。 */
    function fallbackText(block) {
      const strings = [];
      collectStrings(block && block.content, strings, 0);
      const joined = strings.join('\n').trim();
      return joined.length > 2000 ? joined.slice(0, 2000) + '…' : joined;
    }

    /* ---------------- 小工具 ---------------- */

    const clip = (text, max) => {
      const one = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
      return one.length > max ? one.slice(0, max) + '…' : one;
    };

    /** 标题只读服务端 display.card；缺字段时诚实降级，绝不从摘要行重排或补数。 */
    function titleLines(display) {
      const card = display && display.card;
      if (!card || typeof card.titleLine1 !== 'string') return { first: '🧠 记忆召回', second: '' };
      return { first: card.titleLine1, second: typeof card.titleLine2 === 'string' ? card.titleLine2 : '' };
    }

    /* ---------------- 会话级 store：工具行写入 → 对话末尾读取 ---------------- */

    // 卡片必须落在对话末尾，但数据是在工具调用那一行解析出来的，两处属于同一插件实例。
    // 只允许按 sessionId 传递：全局最近 payload 会把 A 会话的记忆泄进 B 会话，属于 correctness 红线。
    const stores = new Map();
    // R-07：stores 曾只增不减——长会话/多会话宿主里每个 sessionId 永久占一份 store+监听器集合。
    // 现在限制条目数：超过上限时从最旧开始淘汰「无订阅者」的条目（Map 迭代序=插入序）；
    // 全部被订阅时不淘汰（正确性优先，被订阅的 store 删了会让在挂的卡片失效）。
    const MAX_STORES = 50;
    function evictStoresIfNeeded() {
      if (stores.size <= MAX_STORES) return;
      for (const key of stores.keys()) {
        if (stores.size <= MAX_STORES) break;
        const s = stores.get(key);
        if (s && s.listeners && s.listeners.size > 0) continue;
        stores.delete(key);
      }
    }
    function storeFor(sessionId) {
      const key = sessionId == null ? '<unknown>' : String(sessionId);
      let store = stores.get(key);
      if (!store) {
        // tailMaxTurn 是 B-23 的修复落点：末尾卡片「只让最新一轮出卡」的轮次水位
        // 必须跟 payload 一样按会话隔离。曾经是插件全局单值——会话 A 到第 50 轮后，
        // 再打开会话 B 第 1 轮会被 `turnOrder < maxTurn` 判掉，B 的卡片永远不出。
        store = { payload: null, callId: null, seq: 0, lastPublishedId: null, tailMaxTurn: -Infinity, listeners: new Set() };
        // 重建前先删旧条目再插入，保持 LRU 新鲜度（最近使用的排最后）
        stores.delete(key);
        stores.set(key, store);
        evictStoresIfNeeded();
      } else {
        // 触碰即续期：重新插到末尾
        stores.delete(key);
        stores.set(key, store);
      }
      return store;
    }
    function publishRecall(store, payload, callId) {
      if (!store || !payload) return;
      store.payload = payload;
      store.callId = callId || null;
      store.seq += 1;
      const fire = () => {
        for (const listener of store.listeners) {
          try { listener(); } catch { /* 订阅者异常不影响发布 */ }
        }
      };
      if (typeof queueMicrotask === 'function') queueMicrotask(fire);
      else setTimeout(fire, 0);
    }

    /* ---------------- 视觉原子 ---------------- */

    function Sub({ title, children }) {
      const [open, setOpen] = React.useState(false);
      return h('div', { style: { marginTop: 6 } },
        h('button', {
          type: 'button',
          onClick: () => setOpen((v) => !v),
          style: {
            all: 'unset', cursor: 'pointer', display: 'block', width: '100%',
            fontSize: 12, fontWeight: 600, color: C.primary, padding: '2px 0',
          },
        }, `${open ? '▾' : '▸'} ${title}`),
        open ? h('div', {
          style: { paddingLeft: 12, paddingTop: 2, fontSize: 12, color: C.secondary, lineHeight: 1.55 },
        }, children) : null);
    }

    function Line({ children, style }) {
      return h('div', { style: { margin: '1px 0', ...style } }, children);
    }

    function Section({ title, children }) {
      return h('div', { style: { marginTop: 10 } },
        h('div', { style: { fontSize: 12, fontWeight: 700, color: C.primary, marginBottom: 3 } }, title),
        children);
    }

    /** 渲染错误边界：组件抛错时把原因显示在卡片里，而不是让整条槽位静默消失。 */
    class CardGuard extends React.Component {
      constructor(props) { super(props); this.state = { error: null }; }
      static getDerivedStateFromError(error) { return { error }; }
      render() {
        if (this.state.error) {
          const msg = String((this.state.error && this.state.error.message) || this.state.error);
          return h('div', { 'data-memagent-card': 'error', style: { fontSize: 12, color: C.bad, whiteSpace: 'pre-wrap' } },
            '🧠 记忆卡片渲染出错：' + msg);
        }
        return this.props.children;
      }
    }

    /* ---------------- 反馈（借鉴 WorkBuddy 卡片的「N 有用 / N 没用」） ---------------- */

    /**
     * 把反馈送进宿主：DSH 的 UI 只能经「会话命令」这条路到达 Host，
     * 由 Host 侧 `/memagent-feedback`（见本包 index.js）真正调用记忆库。
     * 三条入口按可用性依次尝试；都不通就如实说明，绝不假装已记录。
     */
    async function submitFeedback(sessionId, args) {
      const line = `/memagent-feedback ${args}`;
      const ctx = ctxRef;
      const attempts = [];
      try {
        // 2026-12-07：直接读 ctx.sessions / ctx.remote 会在未声明 inject 的上下文里抛
        // 「cannot get property "…" without inject」——与 Host 侧那个把 fiber 打成 failed
        // 的坑同源。改用 ctx.get 取可选服务：缺席时返回 undefined，按钮只会诚实报
        // 「宿主未暴露命令通道」，绝不会炸掉卡片本体。
        const sessions = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : null;
        if (sessions) {
          const get = typeof sessions.get === 'function' ? sessions.get.bind(sessions) : null;
          const session = get ? (get(sessionId) || (typeof sessions.open === 'function' ? sessions.open(sessionId) : null)) : null;
          if (session && typeof session.command === 'function') {
            attempts.push(session.command(line));
          }
        }
        const remote = ctx && typeof ctx.get === 'function' ? ctx.get('remote') : null;
        if (!attempts.length && remote && remote.commands && typeof remote.commands.execute === 'function') {
          attempts.push(remote.commands.execute(sessionId, line, []));
        }
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) };
      }
      if (!attempts.length) return { ok: false, error: '宿主未暴露命令通道（更新 DSH 后可用）' };
      try {
        const result = await attempts[0];
        if (!result) return { ok: false, error: '宿主未受理该命令' };
        if (result.ok === false) return { ok: false, error: (result.error && (result.error.code || result.error.message)) || '宿主拒绝' };
        return { ok: true };
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) };
      }
    }

    /* ---------------- 工具行：一行指针 ---------------- */

    /** 同一会话内最近一次发布的数据 id：只做渲染幂等，不做跨会话去重。 */

    /**
     * 兜住渲染期异常：DSH 的监督通道会把抛错的槽位条目整条撤下、静默回落到通用卡，
     * 那样「卡片没出现」就永远查不出原因。这里把异常直接留在工具行本身。
     */
    function ToolRow(props) {
      try {
        return ToolRowInner(props);
      } catch (error) {
        return h('div', {
          'data-memagent-toolrow': 'error',
          style: { fontSize: 12, color: C.bad, whiteSpace: 'pre-wrap' },
        }, `🧠 记忆召回行渲染出错：${String((error && error.message) || error)}`);
      }
    }

    function ToolRowInner(props) {
      // 实机（2026-11-27）摸清的 DSH 工具视图契约，别改回去：
      //  ① props 是一组选择器 hook（useSessions / useRemoteAccess / …），phase 在 props.call.phase；
      //  ② 结果块在 props.block（同时兜底 call.block / result / output）；
      //  ③ useEffect 不保证执行 —— 解析与发布都放在渲染期，按 request_id 幂等去重。
      const call = props.call || null;
      const phase = props.phase || (call && call.phase) || '';
      const block = props.block || (call && call.block) || props.result
        || (call && call.result) || (call && call.output) || null;
      const [open, setOpen] = React.useState(false);
      const store = props.store || (props.sessionId == null ? null : storeFor(props.sessionId));

      const payload = parsePayload(block) || parsePayload(props);
      if (payload) {
        const id = payload.request_id || props.callId || (block && block.callId) || 'unknown';
        if (store && id !== store.lastPublishedId) {
          store.lastPublishedId = id;
          publishRecall(store, payload, props.callId || (block && block.callId));
        }
      }

      if (phase !== 'result' && !payload) {
        return h('div', {
          'data-memagent-toolrow': 'pending',
          style: { font: 'inherit', fontSize: 12, color: C.secondary, padding: '2px 0' },
        }, phase === 'preparing' ? '🧠 记忆召回：准备调用…' : '🧠 记忆召回：检索中…');
      }

      const failed = block && block.isError === true;
      const display = payload && payload.display ? payload.display : null;

      // 认得结果 → 工具行只留一行指针，卡片本体在对话末尾（避免同一份数据出现两遍）。
      if (payload) {
        const title = titleLines(display);
        return h('div', {
          'data-memagent-toolrow': 'pointer',
          style: { font: 'inherit', fontSize: 12, color: C.secondary, padding: '2px 0', lineHeight: 1.5 },
        }, h('span', { style: { color: C.primary } }, '🧠 记忆召回'), ' · ', title.first || '已完成',
        h('span', { style: { color: C.secondary } }, store ? '（卡片见本轮末尾）' : '（缺少会话标识，未发布末尾卡片）'));
      }

      // 认不出结构化结果（工具报错 / 会话压缩把 JSON 剪断）：这一行自己给一张可折叠的原文卡，
      // 至少不让原文平铺进会话，也避免「看起来插件没生效」的误判。
      const text = fallbackText(block);
      const head = failed ? '🧠 记忆召回失败' : (summaryFromText(text) || '🧠 记忆召回（未识别到结构化结果）');
      return h('div', {
        'data-memagent-toolrow': 'fallback',
        style: { border: `1px solid ${C.border}`, borderRadius: 8, background: C.surface, padding: '6px 10px', font: 'inherit' },
      },
      h('button', {
        type: 'button',
        onClick: () => setOpen((v) => !v),
        style: { all: 'unset', cursor: 'pointer', display: 'flex', gap: 6, alignItems: 'baseline', width: '100%', fontSize: 12 },
      },
      h('span', { style: { color: C.accent, flex: '0 0 auto', fontSize: 16, fontWeight: 700 } }, open ? '▾' : '▸'),
      h('span', { style: { color: failed ? C.bad : C.primary, flex: '1 1 auto', wordBreak: 'break-word' } }, head),
      h('span', { style: { color: C.secondary, flex: '0 0 auto', fontSize: 11 } }, open ? '收起' : '展开')),
      open ? h('pre', {
        style: {
          margin: '6px 0 0', padding: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12,
          background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, maxHeight: 260, overflow: 'auto',
        },
      }, text || '（无内容）') : null);
    }

    /* ---------------- 对话末尾：卡片本体 ---------------- */

    function FeedbackButtons({ sessionId, payload, hit, index }) {
      const [state, setState] = React.useState(null); // null | 'sending' | ok 文本 | 错误文本
      const n = index + 1;
      const memId = hit && hit.mem_id;
      const run = async (verdict) => {
        if (state === 'sending') return;
        setState('sending');
        const args = `${n} ${verdict} ${memId || '-'} ${(payload && payload.request_id) || '-'}`;
        const result = await submitFeedback(sessionId, args);
        setState(result.ok ? '已记录' : `未记录：${result.error}`);
      };
      const btn = (label, verdict) => h('button', {
        type: 'button',
        onClick: () => run(verdict),
        disabled: state === 'sending',
        style: {
          all: 'unset', cursor: state === 'sending' ? 'default' : 'pointer', marginLeft: 6,
          padding: '1px 8px', borderRadius: 999, border: `1px solid ${C.border}`,
          fontSize: 11, color: verdict === 'useful' ? C.ok : C.bad,
        },
      }, label);
      return h('span', { style: { marginLeft: 6, whiteSpace: 'nowrap' } },
        typeof state === 'string' && state !== 'sending' && state !== '已记录'
          ? h('span', { style: { fontSize: 11, color: C.bad } }, state)
          : null,
        state === '已记录'
          ? h('span', { style: { fontSize: 11, color: C.ok } }, '已记录 ✓')
          : [btn(`${n} 有用 ↗`, 'useful'), btn(`${n} 没用 ↗`, 'useless')]);
    }

    function CardBody({ payload, sessionId }) {
      const [open, setOpen] = React.useState(false);
      const display = payload.display || {};
      const card = display.card || null;
      const title = titleLines(display);

      const header = h('button', {
        type: 'button',
        onClick: () => setOpen((v) => !v),
        style: {
          all: 'unset', cursor: 'pointer', display: 'block', width: '100%', fontSize: 12, lineHeight: 1.55,
        },
      },
      h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
        // 用户 2026-11-21 验收：小箭头放大到清晰可见，取代大黑三角 ▶
        h('span', { style: { color: C.accent, fontSize: 18, fontWeight: 700, lineHeight: 1 } }, open ? '▾' : '▸'),
        h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
          h('div', { style: { color: C.primary, fontWeight: 600, wordBreak: 'break-word' } }, title.first),
          h('div', { style: { color: C.secondary, wordBreak: 'break-word' } }, title.second,
            h('span', { style: { color: C.secondary, opacity: 0.75, marginLeft: 8, fontSize: 11 } },
              card && card.hint ? card.hint : '点击查阅详细内容'))),
        h('span', { style: { color: C.secondary, flex: '0 0 auto', fontSize: 11 } }, open ? '收起' : '展开')),
      );

      if (!open) {
        return h('div', {
          'data-memagent-card': 'collapsed',
          style: { border: `1px solid ${C.border}`, borderRadius: 8, background: C.surface, padding: '6px 10px', font: 'inherit' },
        }, header);
      }

      if (!card) {
        return h('div', {
          'data-memagent-card': 'expanded',
          style: { border: `1px solid ${C.border}`, borderRadius: 8, background: C.surface, padding: '6px 10px 10px', font: 'inherit' },
        }, header, h('div', { style: { borderTop: `1px solid ${C.border}`, marginTop: 6, paddingTop: 6 } },
          h(Line, null, '服务端未下发结构化事实卡片；本插件不重算数字、不从摘要行补数。')));
      }

      const hits = Array.isArray(card.hits) ? card.hits : [];
      const basis = Array.isArray(card.basis) ? card.basis : hits;
      const background = Array.isArray(card.background) ? card.background : [];
      const summary = Array.isArray(card.summary) ? card.summary : [];
      const warnings = Array.isArray(card.warnings) ? card.warnings : [];
      const quality = `口径：Token = ${card.token_quality || 'unavailable'}；费用 = ${card.cost_quality || 'unavailable'}`;

      const citeLines = basis.map((hit, index) => {
        const terms = Array.isArray(hit.terms) && hit.terms.length
          ? ` 🎯 命中「${hit.terms.join('」「')}」`
          : '';
        const score = typeof hit.score === 'number' ? ` · ${hit.score.toFixed(2)}` : '';
        const layer = hit.layer ? `${hit.layer}${hit.decay_class ? '/' + hit.decay_class : ''}` : '';
        return h(Line, { key: 'cite-' + index },
          h('span', { style: { color: C.accent, fontWeight: 600 } }, `[${hit.index || index + 1}] `),
          clip(hit.excerpt, 110),
          h('span', { style: { color: C.secondary } }, `（${layer}${score}）${terms}`),
          h(FeedbackButtons, { sessionId, payload, hit, index }));
      });

      return h('div', {
        'data-memagent-card': 'expanded',
        style: {
          border: `1px solid ${C.border}`, borderRadius: 8, background: C.surface,
          padding: '6px 10px 10px', font: 'inherit', maxWidth: '100%',
        },
      },
      header,
      h('div', { style: { borderTop: `1px solid ${C.border}`, marginTop: 6, paddingTop: 6 } },
        card.mode ? h('div', { style: { fontSize: 11, color: C.secondary, marginBottom: 4 } }, card.mode) : null,
        h('div', { style: { fontSize: 11, color: C.secondary, marginBottom: 4 } }, quality),
        h(Section, { title: '📊 本次召回统计汇总' },
          summary.length
            ? summary.map((row, index) => h(Line, { key: 'sum-' + index }, `${row.label}：${row.value}`))
            : h(Line, null, '服务端未提供汇总字段。')),
        warnings.length
          ? h(Section, { title: '⚠ 告警' }, warnings.map((warning, index) => h(Line, { key: 'warn-' + index }, warning)))
          : null,
        basis.length
          ? h(Section, { title: `🎯 本次用上的依据 ${basis.length} 条` },
            citeLines,
            h(Line, { key: 'hint', style: { marginTop: 4 } },
              h('span', { style: { fontSize: 11, color: C.secondary } },
                '按钮不可用时，直接回复「1 有用」或「1 没用」也能记录（N = 上面的编号）')))
          : h(Section, { title: '🎯 本次用上的依据' }, h(Line, null, '本次未检索到相关记忆（hits=0），不要编造依据。')),
        h(Sub, { title: `📎 项目背景 ${background.length} 条` },
          background.length
            ? background.map((item, index) => h(Line, { key: 'bg-' + index }, `[${item.category || 'context'}] ${clip(item.excerpt, 90)}`))
            : h(Line, null, '无')),
        h(Sub, { title: `💠 命中记忆 ${hits.length} 条` },
          hits.length
            ? hits.map((hit, index) => h(Line, { key: 'hit-' + index }, `[${hit.index || index + 1}] ${clip(hit.excerpt, 110)}（相关度 ${typeof hit.score === 'number' ? hit.score.toFixed(2) : '—'}）`))
            : h(Line, null, '无')),
        card.secondary ? h(Sub, { title: '↳ 次模式参考（未并入命中）' }, h(Line, null, card.secondary)) : null,
        h('div', { style: { marginTop: 8, fontSize: 10, color: C.secondary, wordBreak: 'break-all' } },
          `snapshot ${card.snapshot_hash || '—'} · ${card.observed_at || '—'}`)));
    }

    /**
     * 对话末尾卡片（`conversation.chat.turnTail`）。
     *
     * 三个曾经把卡片判没的坑，别再改回去（2026-11-27/28 实机逐条验证）：
     *  ① 不能用「挂载时记基线、之后有新发布才渲染」——turnTail 往往在结果到达之后才挂载，
     *     基线会等于当前序号，卡片永远不出现（末尾只有文本摘要）。
     *  ② 不能只认 inject(sessionId) 给的 store —— 工具行的 owner 里可能没有 session；
     *     没有可信 session 时不发布、不借用其它会话的数据，宁可让工具行显示降级原文。
     *  ③ 不能用 seq/shownSeq 做「是否已展示」去重 —— 发布时已推进序号，末尾再判
     *     seq > shownSeq 必然为 false（实机最后一轮 seq=2 shown=2，rows=2/2ok，卡片被自己判掉）。
     * 现在只有一条约束：只让挂载顺序最新的末尾节点出卡（避免旧轮次各挂一张）；
     * 拿到 payload 就渲染，新召回由工具行按 request_id 去重覆盖 payload。
     */
    /**
     * B-23：轮次水位按会话隔离。拿不到 session store（无参注册兜底）时才退回
     * orphanTailState——它只服务「无法定位会话」的末尾节点，不该再吞掉正常会话的卡片。
     */
    const orphanTailState = { tailMaxTurn: -Infinity };
    let tailMountSeq = 0;
    // 计数器自增抽成模块作用域函数：oxlint 的 react(globals) 禁止组件/hook 内
    // reassign 外层变量（1.90.0 起激活），但普通函数体内自增是合法模块代码。
    function nextTailMountSeq() {
      tailMountSeq += 1;
      return tailMountSeq;
    }

    /**
     * `props.turn` 是**对象**不是数字（实机诊断：turn=[object Object]），
     * 这里取出可比较的轮次序号；取不到就退回「挂载顺序」（后挂载的更新）。
     * 千万别再用 `typeof turn === 'number'` 判断——那样所有轮次都会被当成 -1，
     * maxTurn 永远停在第一个挂载的末尾节点上。
     */
    function turnOrderOf(turn) {
      if (typeof turn === 'number' && Number.isFinite(turn)) return turn;
      if (turn && typeof turn === 'object') {
        for (const key of ['number', 'index', 'ordinal', 'seq']) {
          const value = turn[key];
          if (typeof value === 'number' && Number.isFinite(value)) return value;
        }
      }
      return null;
    }

    function TailCard(props) {
      try {
        return TailCardInner(props);
      } catch (error) {
        return h('div', {
          'data-memagent-tail': 'error',
          style: { fontSize: 12, color: C.bad, whiteSpace: 'pre-wrap' },
        }, `🧠 末尾卡片渲染出错：${String((error && error.message) || error)}`);
      }
    }

    function tailPayloadFor(store) {
      return store ? store.payload : null;
    }

    /**
     * 末尾卡片出卡闸门（纯函数，供测试接缝）：
     * 先推进 state.tailMaxTurn 水位，再判断本轮次是否仍是最新（≥ 水位即出卡，
     * 平局可见——同一轮次重渲染不能把自己判没）。
     * B-23 修复后 state 来自当前会话的 store，跨会话互不影响。
     */
    function tailGateOf(state, turnOrder) {
      if (typeof turnOrder === 'number' && Number.isFinite(turnOrder) && turnOrder > state.tailMaxTurn) {
        state.tailMaxTurn = turnOrder;
      }
      return !(typeof turnOrder === 'number' && Number.isFinite(turnOrder) && turnOrder < state.tailMaxTurn);
    }

    function TailCardInner(props) {
      const store = props.store || (props.sessionId == null ? null : storeFor(props.sessionId));
      const [, force] = React.useState(0);
      const refresh = React.useCallback(() => force((v) => v + 1), []);

      // 挂载序号只用作兜底排序依据（turn 取不到数字时）
      const mountOrder = React.useMemo(() => nextTailMountSeq(), []);
      const turnOrder = turnOrderOf(props.turn) ?? mountOrder;

      React.useEffect(() => {
        if (!store) return undefined;
        store.listeners.add(refresh);
        return () => { store.listeners.delete(refresh); };
      }, [store, refresh]);

      // B-23：水位跟随当前会话的 store（没有会话标识才退回 orphan 兜底），
      // 会话 A 的高轮次不再压掉会话 B 第 1 轮的卡片。
      // 仍只让「轮次/挂载最新」的末尾节点出卡，避免旧轮次末尾各挂一张重复卡片；
      // 不用 seq/shownSeq 做显示判定（实机最后一轮 seq=2 shown=2 被自己判没的坑，
      // 见 2026-11-27/28 记录）——拿到 payload 就渲染，新召回按 request_id 去重覆盖。
      const gateState = store || orphanTailState;
      if (!tailGateOf(gateState, turnOrder)) return null;
      const payload = tailPayloadFor(store);

      if (!payload) return null; // 没有可展示的召回结果就不出卡（工具行的兜底原文卡已经交代过原因）
      return h(CardGuard, null, h(CardBody, { payload, sessionId: props.sessionId }));
    }

    /* ---------------- 探针（默认关闭） ---------------- */

    const PROBE_ENABLED = false;
    let ctxRef = null;
    let injectCallbackFired = 0;
    let cardRendered = 0;
    function LoadProbe() {
      let spec = '?';
      let entries = '?';
      try {
        if (ctxRef) {
          spec = ctxRef.slots.spec('conversation.chat.turnTail') ? '有' : '无';
          entries = String(ctxRef.slots.entries('conversation.chat.turnTail').length);
        }
      } catch { spec = 'err'; entries = 'err'; }
      return h('div', {
        'data-memagent-probe': 'loaded',
        style: { fontSize: 11, color: C.secondary, padding: '0 4px' },
      }, `🧠 插件 · turnTail 槽${spec} · 回调${injectCallbackFired}次 · 条目${entries} · 卡片渲染${cardRendered}次`);
    }

    // 测试接缝：这个包只能通过 DSH 的 ModuleLoader 在浏览器里加载，vitest/node 无法 import。
    // 把纯函数挂到 globalThis 上，让 tools/__tests__/dshRecallCardParse.test.mjs 跑的就是
    // 真实实现（而不是另抄一份同步走样）。生产环境只是多一个全局属性，无副作用。
    if (typeof globalThis !== 'undefined') {
      globalThis.__memagentRecallCard = { parsePayload, sliceJson, summaryFromText, titleLines, storeFor, publishRecall, tailPayloadFor, tailGateOf, orphanTailState };
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctxRef = ctx;
        console.info('[memagent-card] plugin applied; slots =', typeof ctx.slots);

        // ① 对话末尾的卡片本体。inject 只为拿到 sessionId（反馈命令要用）；
        //    若该槽不接受 inject，退回无参注册——卡片靠全局兜底照样能渲染，不能因为拿不到 sessionId 就整块消失。
        try {
          ctx.slots.inject('conversation.chat.turnTail', () => {
            injectCallbackFired += 1;
            try {
              return ctx.slots.register({
                name: 'conversation.chat.turnTail',
                id: '@local/memagent-recall-card',
                inject: (sessionId) => ({ sessionId, store: storeFor(sessionId) }),
              }, TailCard);
            } catch (error) {
              console.error('[memagent-card] turnTail register(with inject) failed，退回无参注册', error);
              return ctx.slots.register({
                name: 'conversation.chat.turnTail',
                id: '@local/memagent-recall-card-plain',
              }, TailCard);
            }
          });
        } catch (error) {
          console.error('[memagent-card] turnTail inject failed', error);
        }

        // ② 工具行：一行指针 + 把结果交给末尾卡片
        try {
          for (const key of ['mcp__memagent__recall_memory', 'recall_memory']) {
            ctx.slots.inject('tool.call.toolview', () => {
              injectCallbackFired += 1;
              return ctx.slots.register({
                name: 'tool.call.toolview',
                key,
                inject: (sessionId) => ({ sessionId, store: storeFor(sessionId) }),
              }, ToolRow);
            });
          }
        } catch (error) {
          console.error('[memagent-card] toolview inject failed', error);
        }

        if (PROBE_ENABLED) {
          try {
            ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
              name: 'conversation.composer.dock',
              id: 'memagent-card-probe',
              order: 99,
            }, LoadProbe));
          } catch (error) {
            console.error('[memagent-card] probe registration failed', error);
          }
        }
      },
    };
  },
});
