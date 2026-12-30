/**
 * 自研网页对话导出插件的纯逻辑层（无浏览器 API）。
 * 输出格式严格对齐记忆库 parseWebchatMd：## 用户 / ## 助手 + 元信息行。
 * 诚实边界：认不出角色就不产出消息；不把整页文本硬塞进 Markdown。
 */
(function (global) {
  'use strict';

  /** 站点域名按 2026-11-16 现查结果维护；选择器是兜底，优先读语义化 data-role。 */
  var SITES = [
    {
      key: 'deepseek',
      label: 'DeepSeek',
      hosts: ['chat.deepseek.com'],
      selectors: [
        { role: 'user', selector: '[class*="user-message"], [class*="message-user"], [class*="human-message"]' },
        { role: 'assistant', selector: '[class*="assistant-message"], [class*="message-assistant"], [class*="ai-message"], [class*="bot-message"]' }
      ],
      // 2026-11-17 实测（webchat-verify 诊断）：DeepSeek 每条消息一个稳定的 .ds-message 容器，
      // 助手容器里有 .ds-markdown / assistant-message 标记，用户容器没有——它的正文是构建期
      // hash 类名（如 d29f3d7d），靠 class 关键词永远认不出。所以改用「容器 + 内容特征」判角色。
      containerRules: [
        {
          role: 'user',
          selector: '[class*="ds-message"]',
          // 只排除「助手正文标记」本身，不能用泛指的 .ds-markdown：
          // 2026-11-19 实测事故——用户提问里若引用了上一轮回答/搜索卡片（复用了 .ds-markdown），
          // 旧的 excludeInside 会把整条用户容器当助手丢掉，导致导出文件首条是助手、用户提问丢失。
          // 助手正文的标志是 .ds-assistant-message-main-content，用户引用块没有它。
          excludeInside: ['.ds-assistant-message-main-content', '[class*="assistant-message-main"]'],
        },
      ],
      // 2026-12-01 补齐历史真事故（debug-deepseek.html 900000 字符快照实证）：
      // 会话行是 a._546d736[href^="/a/chat/s/<uuid>"]，整站 100 条 href 只有这一种形态；
      // 日期分组头「今天/昨天/7 天内/2026-10」是 div.f3d18f6a（不是 a，也没有 /a/chat/s/ href）。
      // 旧实现没有站点选择器，通用同类成组把日期头当会话点 → click-no-nav → 整站 dom_changed。
      // 按 href 前缀认行：构建期 hash class 会变，href 路径是站点稳定契约。
      sidebarItemSelector: 'a[href^="/a/chat/s/"]',
      strictSidebar: true
    },
    {
      key: 'doubao',
      label: '豆包',
      hosts: ['www.doubao.com'],
      selectors: [
        { role: 'user', selector: '[class*="user-message"], [class*="message-user"], [class*="human-message"], [data-testid*="user_message"]' },
        { role: 'assistant', selector: '[class*="assistant-message"], [class*="message-assistant"], [class*="ai-message"], [data-testid*="assistant_message"]' }
      ],
      // 2026-12-01 补齐历史真事故（debug-doubao.html 900107 字符快照实证）：
      // 会话行是 a#conversation_<16位数字>[href="/chat/<数字>"]，正文里有 div[data-conversation-id]；
      // 快照 94 条 /chat/ 链接里 84 条是会话、10 条是功能入口
      // （workbench / cron-jobs / skills / drive / create-image，class 是 nav-link-lzBedU、无 conversation id）。
      // 用 id 前缀而非 class：class 全是构建期 hash，id 与 href 数字段才是稳定信号。
      sidebarItemSelector: 'a[id^="conversation_"][href^="/chat/"]',
      strictSidebar: true
    },
    {
      key: 'yiyan',
      label: '文心一言',
      hosts: ['wenxin.baidu.com', 'yiyan.baidu.com'], // 2026-11-29：旧域名已 302 到 wenxin，主域名换新、旧域名兼容
      // 2026-12-29 10:15 侧栏修好后 19 条会话全 missing-user 真因：真会话页
      // （https://wenxin.baidu.com/chat/12639079503532952979）里用户气泡 class 是
      // _c-bubble_16yh3_1 _right-bubble_16yh3_7 ... _ask-content_1mu7t_100 ask，
      // 助手气泡是 _left-bubble_16yh3_56 ... _answer_1r63k_69 answer；
      // 旧 [class*="question"] / [class*="answer"] 只认出助手，用户 0 条 → 硬校验拒收。
      // 用 _right-bubble_ / _left-bubble_ 前缀跨构建 hash 精确认气泡，并压过外层 answer 容器的 rank 1。
      selectors: [
        { role: 'user', selector: '[class*="_right-bubble_"], [class*="_ask-content_"]' },
        { role: 'assistant', selector: '[class*="_left-bubble_"]' },
        { role: 'user', selector: '[class*="user-message"], [class*="message-user"], [class*="question"]' },
        { role: 'assistant', selector: '[class*="assistant-message"], [class*="message-assistant"], [class*="answer"]' }
      ],
      // 2026-12-29 登录修复后仍 dom_changed 真因：wenxin.baidu.com 侧栏改版，
      // 旧选择器 span[class*="_copy_"] > span[class*="history-item-text"] 命中 0 条；
      // strictSidebar:true 禁止回落通用三路 → scanned=0、steps 空、login-verify 也 dom_changed。
      // 真快照 debug-yiyan.html（https://wenxin.baidu.com/new-chat，sidebar 23302 chars）里
      // 会话行是 #history-list-wrapper-nomal 下 div._container_200y0_1 > div._item_200y0_18；
      // 20 行中 1 行是 _fixed-item_200y0_30「手机版文心-对话」固定入口（无 _operation_），其余 19 行是真实会话。
      // class 后缀是构建 hash（200y0），用前缀匹配跨版本稳定；固定项必须排除。
      sidebarItemSelector: '#history-list-wrapper-nomal div[class*="_container_"] > div[class*="_item_"]:not([class*="_fixed-item_"])',
      strictSidebar: true
    },
    {
      key: 'qianwen',
      label: '千问',
      hosts: ['www.qianwen.com', 'chat.qwen.ai', 'qwen.ai'],
      selectors: [
        { role: 'user', selector: '[class*="user-message"], [class*="message-user"], [class*="human-message"]' },
        { role: 'assistant', selector: '[class*="assistant-message"], [class*="message-assistant"], [class*="ai-message"], [class*="bot-message"]' },
        // 2026-11-29 18:02 真实会话页快照（/chat/<id>）实证：一轮一个 .chat-round，
        // 用户是 .message-card-wrap.question，助手是 .message-select-wrapper-answer-<构建hash>
        // （hash 每版都变，只能用前缀匹配）。通用 message-* 类在千问会话页一条都没有。
        { role: 'user', selector: '.message-card-wrap.question, [class*="message-select-wrapper-question"]' },
        { role: 'assistant', selector: '[class*="message-select-wrapper-answer"], .chat-answers-card-wrap' }
      ],
      // 2026-11-29 workbench 改版真快照：会话行是 div[data-session-id][data-session-switch-target="normal"]，
      // 无 a[href]；通用三路会把「云端/连接/技能/更多」工作台菜单当成会话（06:46 steps 实证）。
      // 站点专用选择器优先于通用三路，只认真实会话行。
      sidebarItemSelector: '[data-session-id][data-session-switch-target="normal"]',
      // 已知站点行选择器时禁止回落通用三路：回落正是「点了 18 个菜单」的成因。
      strictSidebar: true
    },
    {
      key: 'kimi',
      label: 'Kimi',
      hosts: ['www.kimi.com', 'kimi.com', 'www.kimi.ai', 'kimi.ai', 'kimi.moonshot.cn'], // 中国版 kimi.com 放首位：国内手机号/微信登录的是这一站；国际版保留兼容
      selectors: [
        // 2026-11-30 新包实测（debug-kimi.html）：点开会话后真实消息行是
        // div.chat-content-item-user / -assistant，里面包 .segment-user/.segment-assistant。
        // 旧的可选类一个都不在页面里 → 10 条全 nav-no-content:c2（地址变了正文 0）。
        // 直接认「chat-content-item-user / -assistant」，role 从类名自动识别。
        { role: 'user', selector: '.chat-content-item-user' },
        { role: 'assistant', selector: '.chat-content-item-assistant' },
        { role: 'user', selector: '[class*="user-message"], [class*="message-user"], [class*="human-message"], [data-testid*="user_message"]' },
        { role: 'assistant', selector: '[class*="assistant-message"], [class*="message-assistant"], [class*="ai-message"], [data-testid*="assistant_message"]' }
      ],
      // 2026-11-29 18:04 探针实证：未登录时侧栏只有 sidebar-nav-* 导航项（我的 Kimi/插件/任务中心/
      // 灵感库/PPT/3D/Make），采集器把它们当会话点，才跑进 /sheets、/plugins 这些功能页。
      // 2026-11-30 新包实测快照（debug-kimi.html，900117 字符 / sidebar 413664 chars）：
      // 登录态侧栏「对话」区（section.next-sidebar__section--history）有 20 条
      // a.next-sidebar-history-item__link，href=/chat/<uuid>?chat_enter_method=history，
      // 整行 textContent 就是会话标题（你好 / Claude自动放行 / 二次开发资源…）。
      sidebarItemSelector: 'a.next-sidebar-history-item__link',
      // 没有会话行可认时宁可 scanned=0 如实报「未登录/无会话」，也不能瞎点导航。
      strictSidebar: true
    },
    {
      key: 'chatglm',
      label: '智谱清言',
      hosts: ['chatglm.cn'],
      selectors: [
        { role: 'user', selector: '[class*="user-message"], [class*="message-user"], [class*="question"]' },
        { role: 'assistant', selector: '[class*="assistant-message"], [class*="message-assistant"], [class*="answer"]' }
      ],
      // 2026-11-29 18:05 探针实证：已登录但侧栏「最近」为空，能看到的只有「示例」推荐卡片和
      // 「插件」区（飞书/钉钉/WPS/Notion）。旧实现把这些当会话点 → 50 条 click-no-nav。
      // 2026-11-29 21:39 等到页面稳定后拿到真实 DOM（debug-chatglm.html）：
      // 会话行 = div.sidebar-recent__row[role="button"][aria-label="会话标题"]，标题在
      // span.sidebar-recent__row-title，整行 textContent 就是标题；父块是 section.sidebar-recent。
      // 该选择器在快照里精确命中 1 行（学习客厅英语单词），不会再点到「示例」卡片。
      sidebarItemSelector: 'div.sidebar-recent__row',
      strictSidebar: true
    },
    {
      key: 'mimo',
      label: '小米 MiMO',
      hosts: ['mimo.mi.com', 'aistudio.xiaomimimo.com'], // 2026-12-30：Studio 已迁 mimo.mi.com/studio，旧域名保留兼容
      selectors: [
        { role: 'user', selector: '[class*="user-message"], [class*="message-user"], [class*="human-message"]' },
        { role: 'assistant', selector: '[class*="assistant-message"], [class*="message-assistant"], [class*="ai-message"], [class*="bot-message"]' },
        // 2026-11-29 18:09 真实会话页快照（/#/chat/<id>）实证：用户气泡是
        // div.whitespace-pre-wrap.bg-mimo-bg-message*，助手正文是 div.markdown-prose
        { role: 'user', selector: '[class*="bg-mimo-bg-message"]' },
        { role: 'assistant', selector: '.markdown-prose' }
      ],
      // 会话行实测是 div[role="button"][aria-label="会话标题"]，没有 a[href]，
      // 通用三路识别不到（scanned=0，被误判成「未登录」）。用 :has(span.text-ellipsis)
      // 把标题行与「MiMo Chat / MiMo Claw / UltraSpeedNew」这类导航行区分开——导航行没有省略号标题 span。
      sidebarItemSelector: 'div[role="button"][aria-label]:has(span.text-ellipsis)',
      strictSidebar: true
    }
  ];

  var ROLE_USER_RE = /(^|[-_:\s])(user|human|self|question|prompt|用户|我的提问|提问)([-_:\s]|$)/i;
  var ROLE_ASSISTANT_RE = /(^|[-_:\s])(assistant|ai|bot|model|gpt|answer|response|reply|助手|回答|回复|模型)([-_:\s]|$)/i;
  var UNIVERSAL_SELECTORS = [
    '[data-message-role]',
    '[data-role]',
    '[data-chat-role]',
    '[data-testid*="message"], [data-testid*="Message"]',
    '[class*="message"], [class*="Message"]',
    '[class*="chat-item"], [class*="conversation-item"], [class*="bubble"]'
  ];

  function matchSite(url) {
    if (!url || typeof url !== 'string') return null;
    var host = '';
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return null;
    }
    for (var i = 0; i < SITES.length; i++) {
      var site = SITES[i];
      for (var j = 0; j < site.hosts.length; j++) {
        var h = site.hosts[j].toLowerCase();
        if (host === h || host.endsWith('.' + h)) return site;
      }
    }
    return null;
  }

  function detectRole(el) {
    var strong = ['data-message-role', 'data-role', 'data-chat-role'];
    var weak = ['aria-label', 'data-testid', 'class', 'id'];
    var i;
    for (i = 0; i < strong.length; i++) {
      var v = String(el.getAttribute ? (el.getAttribute(strong[i]) || '') : '');
      if (ROLE_USER_RE.test(v)) return { role: 'user', rank: 3 };
      if (ROLE_ASSISTANT_RE.test(v)) return { role: 'assistant', rank: 3 };
    }
    for (i = 0; i < weak.length; i++) {
      var raw = i === 2 ? el.className : i === 3 ? el.id : (el.getAttribute ? el.getAttribute(weak[i]) : '');
      var w = String(raw || '');
      if (ROLE_USER_RE.test(w)) return { role: 'user', rank: 1 };
      if (ROLE_ASSISTANT_RE.test(w)) return { role: 'assistant', rank: 1 };
    }
    return null;
  }

  /** 需要换行的块级标签：不顺带补换行，整段回答会被压成一坨（实测 3000+ 字一行） */
  var BLOCK_TAGS = {
    DIV: 1, P: 1, LI: 1, UL: 1, OL: 1, TR: 1, TABLE: 1, THEAD: 1, TBODY: 1,
    SECTION: 1, ARTICLE: 1, HEADER: 1, FOOTER: 1, MAIN: 1, NAV: 1, ASIDE: 1,
    H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, PRE: 1, BLOCKQUOTE: 1, FIGURE: 1,
    DL: 1, DT: 1, DD: 1, HR: 1,
  };

  /**
   * 代码块占位符：`<U+E000><n><U+E001>`（Unicode 私用区字符）。
   * 为什么必须占位：cleanText 的空白清理会把每行行首缩进整段剥掉，而代码里的缩进
   * 本身就是内容（Python 少一层缩进语义就变了）。所以代码块先进占位池、清完空白再放回来。
   * 为什么用私用区而不是 \u0000：U+0000 是控制字符，会触发静态检查（且不该出现在文本里）；
   * 私用区字符正常页面文本不会出现，同样不会跟正文撞车。
   */
  var CODE_SLOT_RE = /\uE000(\d+)\uE001/g;

  /**
   * 嵌套列表的缩进用 NBSP 而不是普通空格。
   * 理由同上：普通空格会被 `\n[ \t]+` 剥掉 → 子列表被拉平成同级，层级信息就丢了。
   * NBSP 不在 `[ \t]` 里，能活到清理之后再还原成空格。
   */
  var LIST_INDENT = '\u00a0\u00a0';

  function tagOf(node) {
    return String((node && node.tagName) || '').toUpperCase();
  }

  /** 逐字取文本（只把 BR 与块级边界换成 \n），不折叠任何空白——专供代码块 */
  function rawText(node) {
    var out = '';
    var kids = (node && node.childNodes) || [];
    for (var i = 0; i < kids.length; i++) {
      var child = kids[i];
      if (child.nodeType === 3) {
        out += child.nodeValue || '';
        continue;
      }
      if (child.nodeType !== 1) continue;
      var tag = tagOf(child);
      if (tag === 'BR') {
        out += '\n';
        continue;
      }
      var inner = rawText(child);
      out += BLOCK_TAGS[tag] ? '\n' + inner + '\n' : inner;
    }
    return out;
  }

  /** 代码块语言标识：class="language-python" / "lang-js"（DeepSeek 用 language-*） */
  function codeLang(node) {
    var cls = '';
    try {
      cls = String((node && node.className) || (node && node.getAttribute && node.getAttribute('class')) || '');
    } catch {
      cls = '';
    }
    var m = /(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(cls);
    return m ? m[1] : '';
  }

  /**
   * 把 <pre> 变成 ``` 围栏代码块。
   * 旧实现只给 PRE 补换行，围栏、语言标识全没有 → 导出的 md 里代码和正文糊在一起，
   * 入库后模型看到的是「一段普通文字」，缩进与语法高亮意图全丢（2026-11-17 用户审计发现）。
   */
  function preBlock(pre) {
    var codeEl = null;
    try {
      codeEl = pre.querySelector ? pre.querySelector('code') : null;
    } catch {
      codeEl = null;
    }
    var src = codeEl || pre;
    var text = String(src.textContent || '');
    // 有的站点一行一个 span + <br>，textContent 里一个 \n 都没有 → 退回逐字遍历
    if (text.indexOf('\n') < 0) text = rawText(src);
    text = text.replace(/\r\n?/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '');
    if (!text) return '';
    var lang = codeLang(codeEl) || codeLang(pre);
    // 围栏必须比内容里最长的一串反引号更长，否则代码里自带 ``` 会提前把块截断
    var fence = '```';
    var run = /`{3,}/g;
    var hit;
    while ((hit = run.exec(text))) {
      if (hit[0].length >= fence.length) fence = '`'.repeat(hit[0].length + 1);
    }
    return fence + lang + '\n' + text + '\n' + fence;
  }

  /** 行内代码：包反引号；内容自带反引号时用双反引号包（否则 markdown 会断开） */
  function inlineCodeText(node) {
    var text = String((node && node.textContent) || '').replace(/\r\n?/g, '\n').replace(/\n+/g, ' ');
    if (!text.trim()) return '';
    var fence = text.indexOf('`') >= 0 ? '``' : '`';
    return fence + text + fence;
  }

  /** 加粗 / 斜体：只包有内容的。图标常写成空的 <i>，包起来会产出 `****` 这种噪音 */
  function emphasisText(mark, node, state) {
    var inner = nodeText(node, state).trim();
    if (!inner) return '';
    if (inner.indexOf(mark) === 0) return inner; // 嵌套的同一标记会让 markdown 断开
    return mark + inner + mark;
  }

  /** 表格单元格：里面不能有换行，竖线要转义，否则会多切出一列 */
  function cellText(cell, state) {
    return nodeText(cell, state)
      .replace(/\s*\n+\s*/g, ' ')
      .replace(/\|/g, '\\|')
      .trim();
  }

  /**
   * <table> → 管道表格。
   * 旧实现只补换行，行列关系全靠空格猜；转成管道表后行列是可解析的结构。
   * markdown 表格必须有表头分隔行，所以第一行当表头——不这么做整张表会退化成纯文本。
   */
  function tableBlock(table, state) {
    var rows = [];
    try {
      rows = Array.prototype.slice.call(table.querySelectorAll('tr'));
    } catch {
      rows = [];
    }
    if (!rows.length) return nodeText(table, state);
    var grid = [];
    for (var i = 0; i < rows.length; i++) {
      var tr = rows[i];
      // 嵌套表格的行属于内层表，不能被外层重复算一次
      try {
        if (tr.closest && tr.closest('table') !== table) continue;
      } catch {
        /* closest 不可用就按平铺处理 */
      }
      var cells = [];
      var kids = (tr && tr.children) || [];
      for (var c = 0; c < kids.length; c++) {
        var tag = tagOf(kids[c]);
        if (tag === 'TD' || tag === 'TH') cells.push(cellText(kids[c], state));
      }
      if (cells.length) grid.push(cells);
    }
    if (!grid.length) return '';
    var width = 0;
    for (var w = 0; w < grid.length; w++) {
      if (grid[w].length > width) width = grid[w].length;
    }
    if (width === 0) return '';
    var lines = [];
    for (var r = 0; r < grid.length; r++) {
      var row = grid[r].slice();
      while (row.length < width) row.push('');
      lines.push('| ' + row.join(' | ') + ' |');
      if (r === 0) {
        var sep = [];
        for (var s = 0; s < width; s++) sep.push('---');
        lines.push('| ' + sep.join(' | ') + ' |');
      }
    }
    return lines.join('\n');
  }

  /** 列表容器：同层列表项之间只隔一个 \n（用块级换行会变成空行，markdown 会把列表切断） */
  function listBlock(list, state) {
    var items = [];
    var kids = (list && list.children) || [];
    for (var i = 0; i < kids.length; i++) {
      if (tagOf(kids[i]) === 'LI') items.push(listItemText(kids[i], state));
    }
    if (!items.length) return nodeText(list, state);
    return items.join('\n');
  }

  /**
   * <li> → markdown 列表项。
   * 旧实现靠 BLOCK_TAGS 只给 LI 补换行 → 导出的「要点一 / 要点二」变成一坨没有符号的
   * 文字，看不出是列表。现在按父级补 `- ` 或序号，并按嵌套层级缩进。
   */
  function listItemText(li, state) {
    var depth = state.depth || 0;
    var parent = li.parentElement;
    var marker = '- ';
    if (tagOf(parent) === 'OL') {
      var idx = 0;
      var sibs = (parent && parent.children) || [];
      for (var i = 0; i < sibs.length; i++) {
        if (tagOf(sibs[i]) === 'LI') idx++;
        if (sibs[i] === li) break;
      }
      var start = 1;
      try {
        var sv = Number(parent.getAttribute && parent.getAttribute('start'));
        if (Number.isFinite(sv) && sv > 0) start = sv; // <ol start="3"> 要从 3 数起
      } catch {
        start = 1;
      }
      marker = Math.max(1, start + idx - 1) + '. ';
    }
    // 列表项内部按普通块处理；子列表里的 LI 读到的是 depth+1，从而多一层缩进
    state.depth = depth + 1;
    var inner = nodeText(li, state);
    state.depth = depth;
    var indent = '';
    for (var d = 0; d < depth; d++) indent += LIST_INDENT;
    var lines = inner.replace(/^\n+/, '').replace(/\s+$/, '').split('\n');
    var out = indent + marker + lines[0];
    // 续行不加额外缩进：子列表的每一项自己带缩进，加了会缩两次
    for (var l = 1; l < lines.length; l++) out += '\n' + lines[l];
    return out;
  }

  /**
   * 取文本并保留结构。
   * 为什么不用 innerText：cleanText 里是 cloneNode 出来的游离节点，没挂到文档上，
   * innerText 拿不到渲染信息，会退化成 textContent——段落/列表/小标题的换行全丢，
   * 导出与入库都变成一整坨。这里显式按块级标签补 \n，并把列表/代码/强调/表格
   * 还原成对应的 markdown 写法（2026-11-17 审计发现「结构全丢」，只补换行不够）。
   */
  function nodeText(node, state) {
    var st = state || { codes: [], depth: 0 };
    var out = '';
    var kids = (node && node.childNodes) || [];
    for (var i = 0; i < kids.length; i++) {
      var child = kids[i];
      if (child.nodeType === 3) {
        out += child.nodeValue || '';
        continue;
      }
      if (child.nodeType !== 1) continue;
      var tag = tagOf(child);
      if (tag === 'BR') {
        out += '\n';
        continue;
      }
      if (tag === 'PRE') {
        var block = preBlock(child);
        if (!block) continue;
        st.codes.push(block);
        out += '\n\uE000' + (st.codes.length - 1) + '\uE001\n';
        continue;
      }
      if (tag === 'TABLE') {
        out += '\n' + tableBlock(child, st) + '\n';
        continue;
      }
      if (tag === 'UL' || tag === 'OL') {
        out += '\n' + listBlock(child, st) + '\n';
        continue;
      }
      if (tag === 'LI') {
        out += '\n' + listItemText(child, st) + '\n';
        continue;
      }
      // 走到这里的 CODE 都是行内代码（代码块里的 CODE 在 PRE 分支就被吃掉了）
      if (tag === 'CODE' || tag === 'KBD') {
        out += inlineCodeText(child);
        continue;
      }
      if (tag === 'STRONG' || tag === 'B') {
        out += emphasisText('**', child, st);
        continue;
      }
      if (tag === 'EM' || tag === 'I') {
        out += emphasisText('*', child, st);
        continue;
      }
      var inner = nodeText(child, st);
      out += BLOCK_TAGS[tag] ? '\n' + inner + '\n' : inner;
    }
    return out;
  }

  function cleanText(el) {
    var clone;
    try {
      clone = el.cloneNode(true);
    } catch {
      return '';
    }
    if (clone.querySelectorAll) {
      var drop = clone.querySelectorAll('button, svg, script, style, nav, aside, [aria-label*="复制"], [class*="copy"], [class*="toolbar"], [class*="action"]');
      for (var i = 0; i < drop.length; i++) {
        if (drop[i].remove) drop[i].remove();
      }
    }
    var state = { codes: [], depth: 0 };
    var text = nodeText(clone, state)
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    // NBSP → 普通空格必须放在「剥行首空白」之后：嵌套列表的缩进就是用 NBSP 写的，
    // 提前换成空格会被上一步整段剥掉，层级就没了。
    text = text.replace(/\u00a0/g, ' ');
    // 最后才把代码块放回来：这样代码里的空行与缩进一字不动
    return text.replace(CODE_SLOT_RE, function (_m, idx) {
      return state.codes[Number(idx)] || '';
    });
  }

  /**
   * 「只有媒体、没有文字」的一轮：截图/图片直接当提问。
   *
   * 2026-12-01 真事故（4 条 DeepSeek 会话恒报 missing-user）：探针实拍 DOM 证明
   * 用户容器是 `<div class="d29f3d7d ds-message"><img src="…files.deepseeksvc.com…" alt="image.png"></div>`，
   * 里面一个字都没有 → `cleanText` 返回 '' → 该容器被跳过 → 只剩助手 → 硬校验判定
   * 「没有用户提问」→ 不落文件、每轮重试、永远补不上。**不是选择器失配，是内容为纯媒体。**
   *
   * 处理口径：只描述「这一轮是什么形态」，不臆造内容、不猜图片里写了什么；
   * 有文字时永远优先文字（此函数只在 cleanText 为空时兜底）。
   * 头像/图标/表情这类装饰图不算内容（否则空壳容器会被误报成图片提问）。
   */
  function mediaPlaceholder(el) {
    if (!el || typeof el.querySelectorAll !== 'function') return '';
    var parts = [];
    var imgs = el.querySelectorAll('img');
    var imgN = 0;
    for (var i = 0; i < imgs.length; i++) {
      var im = imgs[i];
      var meta = String((im.getAttribute && im.getAttribute('class')) || '') + ' '
        + String((im.getAttribute && im.getAttribute('alt')) || '') + ' '
        + String((im.getAttribute && im.getAttribute('src')) || '').slice(0, 80);
      if (/avatar|emoji|icon|logo/i.test(meta)) continue;
      imgN += 1;
    }
    if (imgN > 0) parts.push(imgN > 1 ? '[图片 ×' + imgN + ']' : '[图片]');
    var videoN = el.querySelectorAll('video').length;
    if (videoN > 0) parts.push(videoN > 1 ? '[视频 ×' + videoN + ']' : '[视频]');
    return parts.join(' ');
  }

  function collectElements(root, siteKey) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    var site = null;
    for (var s = 0; s < SITES.length; s++) {
      if (SITES[s].key === siteKey) { site = SITES[s]; break; }
    }
    var rules = UNIVERSAL_SELECTORS.slice();
    if (site) {
      for (var r = 0; r < site.selectors.length; r++) rules.push(site.selectors[r].selector);
    }
    var byElement = new Map();
    for (var i = 0; i < rules.length; i++) {
      var found;
      try {
        found = root.querySelectorAll(rules[i]);
      } catch {
        continue;
      }
      for (var k = 0; k < found.length; k++) {
        var el = found[k];
        if (byElement.has(el)) continue;
        if (el.nodeType !== 1) continue;
        if (el.matches && el.matches('textarea, input, script, style, button')) continue;
        if (el.closest && el.closest('textarea, [contenteditable="true"]')) continue;
        var detected = detectRole(el);
        var explicit = null;
        if (site) {
          for (var q = 0; q < site.selectors.length; q++) {
            var rule = site.selectors[q];
            var matched = false;
            try { matched = el.matches(rule.selector); } catch { matched = false; }
            if (matched) { explicit = rule.role; break; }
          }
        }
        var role = detected ? detected.role : explicit;
        if (!role) continue;
        var rank = detected ? detected.rank : explicit ? 2 : 1;
        // 纯媒体提问（截图当问题）没有文字：退到形态占位，别把整轮当成不存在
        var text = cleanText(el) || mediaPlaceholder(el);
        if (!text || text.length > 20000) continue;
        byElement.set(el, { el: el, role: role, text: text, rank: rank });
      }
    }

    // 站点专用「消息容器」规则：容器稳定、但正文类名是构建期 hash 的站点（如 DeepSeek），
    // 改用「容器 + 内容特征」判角色——容器里不含 markdown/assistant 标记的那条就是用户提问。
    // 只对显式配了 containerRules 的站点生效，避免把别站的提示语误当消息。
    if (site && site.containerRules) {
      for (var cr = 0; cr < site.containerRules.length; cr++) {
        var ruleC = site.containerRules[cr];
        var foundC;
        try {
          foundC = root.querySelectorAll(ruleC.selector);
        } catch {
          continue;
        }
        for (var ci = 0; ci < foundC.length; ci++) {
          var cel = foundC[ci];
          if (cel.nodeType !== 1 || byElement.has(cel) || inChrome(cel)) continue;
          var isOther = false;
          var excludes = ruleC.excludeInside || [];
          for (var ei = 0; ei < excludes.length; ei++) {
            try {
              if (cel.querySelector(excludes[ei])) { isOther = true; break; }
            } catch {
              // 某个排除选择器不被支持就跳过它，不影响其它条件
            }
          }
          if (isOther) continue;
          // 同上：DeepSeek 的「截图提问」容器文本为空，只有里面的 <img>
          var ctext = cleanText(cel) || mediaPlaceholder(cel);
          if (!ctext || ctext.length > 20000) continue;
          byElement.set(cel, { el: cel, role: ruleC.role, text: ctext, rank: 2 });
        }
      }
    }

    var all = Array.from(byElement.values());
    all.sort(function (a, b) {
      var pos = a.el.compareDocumentPosition ? a.el.compareDocumentPosition(b.el) : 0;
      if (pos & 4) return -1;
      if (pos & 2) return 1;
      return 0;
    });

    var kept = all.filter(function (candidate) {
      for (var i = 0; i < all.length; i++) {
        var other = all[i];
        if (other === candidate) continue;
        if (!other.el.contains || !other.el.contains(candidate.el)) continue;
        if (other.rank >= candidate.rank) return false;
      }
      return true;
    });

    return kept;
  }

  function extractMessages(root, siteKey) {
    var kept = collectElements(root, siteKey);
    var out = [];
    for (var n = 0; n < kept.length; n++) {
      var m = kept[n];
      var prev = out[out.length - 1];
      if (prev && prev.role === m.role && prev.text === m.text) continue;
      out.push({ role: m.role, text: m.text });
    }
    return out;
  }

  /** 只有「读到消息、但一条用户提问都没认出来」才值得诊断——这正是选择器失效的症状 */
  function needsDiagnostics(messages) {
    if (!Array.isArray(messages) || messages.length === 0) return false;
    for (var i = 0; i < messages.length; i++) {
      if (messages[i] && messages[i].role === 'user') return false;
    }
    return true;
  }

  function clip(text, max) {
    var t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max) + '…' : t;
  }

  function describe(el, maxHead) {
    if (!el || el.nodeType !== 1) return null;
    var attr = function (name) {
      return el.getAttribute ? String(el.getAttribute(name) || '') : '';
    };
    return {
      tag: String(el.tagName || '').toLowerCase(),
      cls: clip(el.className, 120),
      dtid: clip(attr('data-testid'), 60),
      role: clip(attr('data-message-role') || attr('data-role'), 30),
      len: String(el.textContent || '').trim().length,
      head: clip(el.textContent, maxHead || 24)
    };
  }

  /**
   * 侧栏 / 导航 / 页头里的文字全是会话标题与按钮，会把诊断配额吃光（2026-11-17 实测：
   * 10 条孤儿候选全是左侧历史会话）。这些区域一律不当线索。
   */
  function inChrome(el) {
    return !!(el && el.closest && el.closest('aside, nav, header, footer, [role="navigation"]'));
  }

  // ─── 侧栏历史会话识别（0.4.0） ───────────────────────────────────────────
  //
  // 2026-11-17 真实事故（QQ 浏览器）：插件每 5 分钟都在正常跑（扩展 storage 日志实测
  // 15:29/15:34/15:39/15:44/15:49/15:56 各有一轮），但历史遍历恒定报
  // 「没在侧栏找到历史会话列表」，于是历史会话永远导不出来。
  // 根因不是浏览器、不是权限、不是 SW 没醒，而是**判据认不出 DeepSeek 的侧栏**：
  //   · 会话条目是 <div class="c08e6e93">（构建期 hash 类名、叶子节点）
  //   · 侧栏容器是 <div class="_77cdc67 _8a693f3">（同样是 hash，不含 sidebar/history 关键词）
  // 旧判据要求「a[href]/li/[role=button]」且「祖先是 aside/nav 或类名含
  // sidebar/session-list/history」——两重全落空 → 一条都找不到。
  //
  // 0.4.0 改成三路（按可靠性排序，前一路有结果就不再往后加）：
  //   ① 同类成组路：class 相同的一批短文本元素成组出现（≥3 条；同一父节点下有 ≥2 个更可信）
  //      ——hash 类名站点的历史列表必然长这样（同一组件同一个 hash 类名）
  //   ② 语义路：a[href] / li / [role=button] / [role=link]（部分站点用语义标签）
  //   ③ 几何路：位于视口左侧窄列的短文本行（容器完全不可知时的兜底）
  // 三路都明确排除对话正文区与「新建对话」类按钮。

  /** 「新建/新对话」按钮不是历史会话：点了会清空当前页面 */
  var NEW_CHAT_RE = /^(新(建|开|聊)?(对话|聊天|会话|主题)|开(始|启)?新(对话|聊天|会话)|new\s*chat|start\s*new)/i;

  /** 对话正文区容器：里面的东西一律不是历史会话 */
  var MESSAGE_AREA_SEL = [
    '.ds-message', '.ds-markdown', '[class*="ds-message"]',
    '[class*="message"]', '[class*="Message"]',
    '[class*="markdown"]', '[class*="Markdown"]',
    '[data-message-role]', '[data-chat-role]'
  ].join(', ');

  /** 语义侧栏容器（第二路用） */
  var SIDEBAR_SEL = [
    'aside', 'nav', 'header', 'footer', '[role="navigation"]',
    '[class*="sidebar"]', '[class*="side-bar"]', '[class*="sider"]',
    '[class*="session-list"]', '[class*="conversation-list"]',
    '[class*="chat-list"]', '[class*="history"]'
  ].join(', ');

  /** 是否落在对话正文区里（正文区的东西不是历史会话） */
  function isMessageArea(el) {
    try {
      return !!(el && el.closest && el.closest(MESSAGE_AREA_SEL));
    } catch {
      return false;
    }
  }

  /** 是否落在语义侧栏容器里 */
  function inSidebar(el) {
    try {
      return !!(el && el.closest && el.closest(SIDEBAR_SEL));
    } catch {
      return false;
    }
  }

  function classKeyOf(el) {
    var c = '';
    try {
      c = (typeof el.className === 'string' ? el.className : (el.getAttribute && el.getAttribute('class')) || '') || '';
    } catch {
      c = '';
    }
    return String(c).replace(/\s+/g, ' ').trim();
  }

  function shortText(el) {
    var t = '';
    try {
      t = String(el.textContent || '');
    } catch {
      t = '';
    }
    return t.replace(/\s+/g, ' ').trim();
  }

  /** 文档顺序比较（a 在 b 之前 → -1） */
  function docOrder(a, b) {
    var pos = a && a.compareDocumentPosition ? a.compareDocumentPosition(b) : 0;
    if (pos & 4) return -1;
    if (pos & 2) return 1;
    return 0;
  }

  /** 元素是否可见（display:none / visibility:hidden 不算）；取不到样式信息时一律当作可见 */
  function isVisible(el) {
    try {
      var view = el.ownerDocument && el.ownerDocument.defaultView;
      if (!view || !view.getComputedStyle) return true;
      var st = view.getComputedStyle(el);
      if (!st) return true;
      if (st.display === 'none') return false;
      if (st.visibility === 'hidden') return false;
    } catch {
      /* 取不到样式就当它可见，别漏掉真实条目 */
    }
    return true;
  }

  /**
   * 找侧栏里的历史会话条目（0.4.0）。
   * 返回 [{el, label}]，label 是会话标题（截断 40 字，供跨虚拟滚动去重）。
   * 过滤：文本 1..60 字、不在对话正文区、不是「新建对话」类按钮、不在表单里、可见。
   */
  function listSidebarItems(root, opts) {
    var o = opts || {};
    // 0.5.0：默认上限从 30 提到 200；无状态对账改造再提到 1000。
    // 为什么不能只取 200：2026-11-20 事故里侧栏识别到 213 条，游标撞 200 后
    // 循环一次都不执行却回报「扫到底」——上限本身就是死锁的一半。
    var maxItems = typeof o.max === 'number' && o.max > 0 ? o.max : 1000;
    var out = [];
    var seen = new Set();

    function acceptable(el) {
      if (!el || seen.has(el)) return false;
      if (isMessageArea(el)) return false;
      try {
        if (el.closest && el.closest('textarea, input, form, [contenteditable="true"]')) return false;
      } catch {
        /* 查不到就当不在表单里 */
      }
      var t = shortText(el);
      if (!t || t.length > 60) return false;
      if (NEW_CHAT_RE.test(t)) return false;
      if (!isVisible(el)) return false;
      return true;
    }

    function take(el) {
      if (!acceptable(el)) return false;
      seen.add(el);
      out.push({ el: el, label: shortText(el).slice(0, 40) });
      return true;
    }

    var pool = [];
    try {
      pool = Array.prototype.slice.call(root.querySelectorAll('div, span, p, a, li'));
    } catch {
      pool = [];
    }

    // ⓪ 站点专用侧栏选择器路（最高优先）：站点 DOM 稳定且已知会话行选择器时直接命中，
    // 避免通用三路把工作台菜单/欢迎语/页脚当会话。千问 2026-11-29 workbench 改版实证。
    // 只在该路识别出条目后返回；一条都没有就继续走通用三路兜底（不影响其它站点）。
    var siteCfg = null;
    for (var si = 0; si < SITES.length; si++) {
      if (SITES[si].key === o.siteKey) { siteCfg = SITES[si]; break; }
    }
    if (siteCfg && siteCfg.sidebarItemSelector) {
      var sRows = [];
      try { sRows = Array.prototype.slice.call(root.querySelectorAll(siteCfg.sidebarItemSelector)); } catch { sRows = []; }
      for (var sr = 0; sr < sRows.length; sr++) {
        var srow = sRows[sr];
        if (!acceptable(srow)) continue;
        // label 用行内文本 div 的短文本（整行 textContent 可能拼进按钮字），但 acceptable 已按整行判过长度
        take(srow);
        if (out.length >= maxItems) return out;
      }
      if (out.length) return out;
      // strictSidebar：站点已声明「什么才算会话行」时，一条都没命中就不再回落通用三路。
      // 回落的代价是实打实的：千问 18 条点在工作台菜单上、Kimi 点进 /sheets、智谱点进 /plugins，
      // 全都 click-no-nav 白跑一轮。宁可 scanned=0 如实报「未登录 / 无会话 / 结构又变了」。
      if (siteCfg.strictSidebar) return out;
    }
    // 0.6.1 修正：只声明 strictSidebar、还没拿到该站真实会话行选择器 = 未适配。
    // 旧实现把这段兜底写在上面的 if (sidebarItemSelector) 里面，没选择器时整段不执行、
    // 通用三路照旧把示例卡/插件区/导航当会话（智谱一次报了 50 条假会话）。这里是真兜底。
    if (siteCfg && siteCfg.strictSidebar) return out;

    // ① 同类成组路：class 相同的一批短文本元素成组出现
    var byClass = new Map();
    for (var i = 0; i < pool.length; i++) {
      var el = pool[i];
      if (!acceptable(el)) continue;
      var ck = classKeyOf(el);
      if (!ck) continue; // 无 class 的元素没有同类信号
      var arr = byClass.get(ck);
      if (!arr) { arr = []; byClass.set(ck, arr); }
      arr.push(el);
    }
    var groups = [];
    byClass.forEach(function (arr, ck) {
      if (arr.length < 3) return;
      // 同一父节点下的兄弟越多越可信；总数够多时同样可信
      var parentCount = new Map();
      for (var k = 0; k < arr.length; k++) {
        var p = arr[k].parentElement;
        var pk = p ? (p.tagName + '#' + classKeyOf(p)) : 'none';
        parentCount.set(pk, (parentCount.get(pk) || 0) + 1);
      }
      var maxSameParent = 0;
      parentCount.forEach(function (n) { if (n > maxSameParent) maxSameParent = n; });
      if (maxSameParent < 2 && arr.length < 5) return;
      groups.push({ cls: ck, arr: arr });
    });
    groups.sort(function (a, b) { return b.arr.length - a.arr.length; });
    for (var g = 0; g < groups.length; g++) {
      var bucket = groups[g].arr.slice().sort(docOrder);
      for (var b = 0; b < bucket.length; b++) {
        take(bucket[b]);
        if (out.length >= maxItems) return out;
      }
    }
    if (out.length) return out;

    // ② 语义路
    var semantic = [];
    try {
      semantic = Array.prototype.slice.call(root.querySelectorAll('a[href], li, [role="button"], [role="link"]'));
    } catch {
      semantic = [];
    }
    for (var s = 0; s < semantic.length; s++) {
      if (!inSidebar(semantic[s])) continue;
      take(semantic[s]);
      if (out.length >= maxItems) return out;
    }
    if (out.length) return out;

    // ③ 几何路：视口左侧窄列里的短文本行（容器类名完全不可知时的兜底）
    var vw = 1024;
    try {
      var view = root.defaultView;
      vw = (view && view.innerWidth) || 1024;
    } catch {
      vw = 1024;
    }
    var leftLimit = Math.min(320, Math.round(vw * 0.3));
    for (var gm = 0; gm < pool.length && out.length < maxItems; gm++) {
      var el3 = pool[gm];
      if (!acceptable(el3)) continue;
      var rect = null;
      try {
        rect = el3.getBoundingClientRect ? el3.getBoundingClientRect() : null;
      } catch {
        rect = null;
      }
      if (!rect || !rect.width || !rect.height) continue; // 无布局信息时这路不生效
      if (rect.left > leftLimit) continue;
      take(el3);
    }
    return out;
  }

  /**
   * 找元素往上第一个「真正能滚」的祖先（scrollHeight > clientHeight）。
   * 为什么要它：DeepSeek 的侧栏是虚拟列表，DOM 里只有当前可见的一屏；
   * 不滚动就永远只能导到眼前这十几条。
   * 注意：只看 scrollHeight/clientHeight 不可靠（内容没溢出时也是相等），
   * 所以额外要求有 overflow 样式是 auto/scroll —— 没有布局信息时按「可滚」处理。
   */
  function findScrollAncestor(el) {
    var cur = el && el.parentElement;
    for (var i = 0; i < 10 && cur; i++) {
      var canScroll = false;
      try {
        var view = cur.ownerDocument && cur.ownerDocument.defaultView;
        if (view && view.getComputedStyle) {
          var st = view.getComputedStyle(cur);
          var oy = st ? String(st.overflowY || '') : '';
          if (/auto|scroll|overlay/.test(oy)) canScroll = true;
        }
      } catch {
        /* 取不到样式就靠尺寸判断 */
      }
      var overflows = (cur.scrollHeight || 0) > (cur.clientHeight || 0) + 4;
      if (canScroll || overflows) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  /**
   * 侧栏结构体检：历史遍历找不到条目时，把「页面上到底有什么」带出来，
   * 让人一眼看出是容器类名不可知、还是根本没有列表。
   */
  /**
   * 侧栏识别模式（0.6.1）：让驱动脚本能把「0 条」拆成三种不同故障，而不是一律报「未登录」。
   *   selector  = 该站有真实会话行选择器（0 条 → 没有会话，或选择器失效）
   *   unadapted = 只声明 strictSidebar、没有行选择器（0 条 → 该站还没适配，需开发补选择器）
   *   generic   = 走通用三路（0 条 → 多半未登录或侧栏折叠）
   */
  function sidebarMode(siteKey) {
    var cfg = null;
    for (var i = 0; i < SITES.length; i++) {
      if (SITES[i].key === siteKey) { cfg = SITES[i]; break; }
    }
    if (!cfg) return 'generic';
    if (cfg.sidebarItemSelector) return 'selector';
    if (cfg.strictSidebar) return 'unadapted';
    return 'generic';
  }

  function describeSidebar(root) {
    var out = {
      semantic: 0,
      groupRows: 0,
      groups: [],
      anchors: [],
      messageAreaRows: 0
    };
    if (!root || typeof root.querySelectorAll !== 'function') return out;
    var semantic = [];
    try {
      semantic = Array.prototype.slice.call(root.querySelectorAll('a[href], li, [role="button"], [role="link"]'));
    } catch {
      semantic = [];
    }
    for (var i = 0; i < semantic.length; i++) {
      if (inSidebar(semantic[i])) out.semantic++;
    }
    var pool = [];
    try {
      pool = Array.prototype.slice.call(root.querySelectorAll('div, span, p, a, li'));
    } catch {
      pool = [];
    }
    var byClass = new Map();
    for (var j = 0; j < pool.length; j++) {
      var el = pool[j];
      var t = shortText(el);
      if (!t || t.length > 60) continue;
      if (isMessageArea(el)) { out.messageAreaRows++; continue; }
      var ck = classKeyOf(el);
      if (!ck) continue;
      var arr = byClass.get(ck);
      if (!arr) { arr = []; byClass.set(ck, arr); }
      arr.push(el);
    }
    byClass.forEach(function (arr, ck) {
      if (arr.length < 2) return;
      out.groupRows += arr.length;
      if (out.groups.length < 5) {
        out.groups.push({ cls: ck.slice(0, 40), count: arr.length, sample: shortText(arr[0]).slice(0, 24) });
      }
    });
    var anchors = [];
    try {
      anchors = Array.prototype.slice.call(root.querySelectorAll('a[href]'));
    } catch {
      anchors = [];
    }
    for (var a = 0; a < anchors.length && out.anchors.length < 5; a++) {
      var at = shortText(anchors[a]);
      if (!at || at.length > 60) continue;
      out.anchors.push({ href: String(anchors[a].getAttribute('href') || '').slice(0, 80), text: at.slice(0, 24) });
    }
    return out;
  }

  /** 从元素向上取祖先链：定位「消息列表容器」长什么样，比逐个猜 sibling 更直接 */
  function ancestorChain(el, depth) {
    var chain = [];
    var cur = el && el.parentElement;
    for (var i = 0; i < depth && cur; i++) {
      var d = describe(cur, 14);
      if (!d) break;
      d.childCount = cur.children ? cur.children.length : 0;
      chain.push(d);
      cur = cur.parentElement;
    }
    return chain;
  }

  /**
   * 采「为什么没认出用户提问」的现场线索：已识别元素长什么样、助手元素的父级兄弟结构、
   * 以及页面上有文字却被跳过的元素。只落在本机（应用写进 <数据根>/webchat-verify/），
   * 不进记忆库、不上传。文本一律截断，避免把整段对话搬进诊断文件。
   */
  function collectCandidates(root, siteKey, messages) {
    var out = {
      site: String(siteKey || ''),
      at: new Date().toISOString(),
      counted: { total: 0, user: 0, assistant: 0 },
      recognized: [],
      siblingShape: null,
      ancestors: [],
      messageLike: [],
      orphans: []
    };
    if (!root || typeof root.querySelectorAll !== 'function') return out;
    var list = Array.isArray(messages) ? messages : [];
    out.counted.total = list.length;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].role === 'user') out.counted.user++;
      else if (list[i] && list[i].role === 'assistant') out.counted.assistant++;
    }

    var kept = collectElements(root, siteKey);
    for (var r = 0; r < kept.length && out.recognized.length < 4; r++) {
      out.recognized.push(describe(kept[r].el));
    }

    // 用户气泡通常和助手气泡是兄弟节点：把助手元素的父级 children 结构记下来，
    // 一眼就能看出「用户那条用的什么 class」。
    var anchor = null;
    for (var a = 0; a < kept.length; a++) {
      if (kept[a].role === 'assistant') { anchor = kept[a].el; break; }
    }
    if (anchor && anchor.parentElement) {
      var parent = anchor.parentElement;
      var kids = parent.children || [];
      var shape = [];
      for (var c = 0; c < kids.length && shape.length < 10; c++) {
        var one = describe(kids[c], 18);
        if (one) shape.push(one);
      }
      out.siblingShape = { parent: describe(parent, 16), children: shape };
    }

    // 祖先链：从助手元素往上 6 层。消息列表容器（装着一轮轮消息的那个）必定在这条链上。
    if (anchor) out.ancestors = ancestorChain(anchor, 6);

    // 所有「像消息容器」的元素（class 或内部结构），排除侧栏。用户气泡若也用同一前缀，
    // 这里会直接把它暴露出来——这是本轮最需要的一条线索。
    var msgPool;
    try {
      msgPool = root.querySelectorAll('[class*="message"], [class*="Message"]');
    } catch {
      msgPool = [];
    }
    for (var mi = 0; mi < msgPool.length && out.messageLike.length < 20; mi++) {
      var mel = msgPool[mi];
      if (mel.nodeType !== 1 || inChrome(mel)) continue;
      var md = describe(mel, 20);
      if (!md) continue;
      md.childCount = mel.children ? mel.children.length : 0;
      md.hasMarkdown = !!(mel.querySelector && mel.querySelector('.ds-markdown, [class*="markdown"]'));
      md.hasAssistantMark = /assistant/i.test(String(mel.className || ''));
      out.messageLike.push(md);
    }

    var pool;
    try {
      pool = root.querySelectorAll('div, section, article, li');
    } catch {
      pool = [];
    }
    var scan = Math.min(pool.length, 600);
    for (var p = 0; p < scan && out.orphans.length < 15; p++) {
      var el = pool[p];
      if (inChrome(el)) continue;
      if ((el.textContent || '').trim().length < 20) continue;
      var skip = false;
      for (var k = 0; k < kept.length; k++) {
        var kEl = kept[k].el;
        // 自己被识别过、或在已识别元素内部（正文碎片）、或本身就是包住全部消息的容器 → 都不是线索
        if (kEl === el || (kEl.contains && kEl.contains(el)) || (el.contains && el.contains(kEl))) {
          skip = true;
          break;
        }
      }
      if (skip) continue;
      var d = describe(el, 24);
      d.childCount = el.children ? el.children.length : 0;
      out.orphans.push(d);
    }
    return out;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  /**
   * 导出时间统一成本机时间 + 时区偏移（`2026-11-17T21:40:17.243+08:00`）。
   *
   * 为什么不能直接用 `toISOString()`（2026-11-17 用户指出）：它给的是 UTC，
   * 东八区用户在文件里看到 `13:40:17Z`、而文件名是 `20261117-214017`，
   * 同一份导出里两个时间差 8 小时，看着像「导错了一天」。
   * 保留 ISO 8601 是因为机器还要解析（`new Date()` 认偏移），同时人也能直接读本地时间。
   */
  function formatLocalIso(value) {
    var d = value === undefined || value === null || value === '' ? new Date() : new Date(value);
    if (Number.isNaN(d.getTime())) d = new Date();
    var off = -d.getTimezoneOffset(); // 分钟；东八区 = 480
    var sign = off >= 0 ? '+' : '-';
    var abs = Math.abs(off);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
      + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())
      + '.' + String(d.getMilliseconds()).padStart(3, '0')
      + sign + pad2(Math.floor(abs / 60)) + ':' + pad2(abs % 60);
  }

  function formatMarkdown(payload) {
    var messages = payload && Array.isArray(payload.messages) ? payload.messages : [];
    var lines = [
      '# 网页对话导出',
      '',
      '- 站点：' + String((payload && payload.siteLabel) || payload.site || '网页 Agent'),
      '- 来源：' + String((payload && payload.url) || ''),
      '- 导出时间：' + formatLocalIso(payload && payload.exportedAt)
    ];
    if (payload && payload.title) lines.push('- 标题：' + String(payload.title).replace(/\s+/g, ' ').trim());
    lines.push('', '---', '');
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      lines.push('## ' + (m.role === 'user' ? '用户' : '助手'), '', String(m.text || '').trim(), '');
    }
    return lines.join('\n').replace(/\n{4,}/g, '\n\n\n');
  }

  function signature(messages) {
    if (!Array.isArray(messages)) return '';
    return messages.map(function (m) { return m.role + ':' + String(m.text || ''); }).join('\n\u001e');
  }

  /**
   * 内容指纹 → 短键（0.5.5，2026-11-17 豆包实测事故）。
   *
   * 事故形态：豆包 57 份导出里有 **42 份是同一个会话**（标题一模一样），
   * 同时其它会话一条都进不来。根因是 SPA 先改 URL 再渲染内容 →
   * 遍历点下第 N 条时抽到的还是第 N-1 条的内容，而记账键用的是 pathname（已经变成第 N 条了）
   * → 后台认为「这个路径没导过」→ 把旧内容又写一份。
   *
   * 所以除了「按路径记账」，还要有一层「按内容记账」：同一段对话，无论落在哪个路径上，
   * 只要内容一模一样，就只能落盘一次。sig 有几十 KB，不能当键名，这里取 djb2 短哈希。
   */
  function contentKey(site, sig) {
    var text = String(sig || '');
    if (!text) return '';
    var h1 = 5381;
    var h2 = 52711;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      h1 = ((h1 << 5) + h1 + c) >>> 0;       // djb2
      h2 = ((h2 << 5) + h2 ^ c) >>> 0;       // 变异一轮，降低碰撞
    }
    var hex = function (n) { return ('00000000' + n.toString(16)).slice(-8); };
    return 'webchatExporter:contentKey:v1:' + String(site || '') + ':' + hex(h1) + hex(h2) + ':' + text.length;
  }

  function safeSegment(value, max) {
    var text = String(value || '');
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      var code = text.charCodeAt(i);
      out += (code < 32 || '<>:"/\\|?*'.indexOf(ch) >= 0) ? '_' : ch;
    }
    return out.replace(/\s+/g, '_').slice(0, max || 60);
  }

  /** 插件兜底下载子目录归一化：只允许相对路径的安全段，挡 .. 与绝对路径 */
  function safeDownloadSubdir(value) {
    var raw = String(value == null ? '' : value).trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!raw || raw.split('/').some(function (seg) { return !seg || seg === '.' || seg === '..' || !/^[a-zA-Z0-9_一-龥-]+$/.test(seg); })) {
      return 'chat-exports';
    }
    return raw.slice(0, 120);
  }

  function fileNameFor(payload, downloadSubdir) {
    var site = safeSegment((payload && payload.site) || 'webchat', 40);
    var raw = payload && payload.exportedAt ? new Date(payload.exportedAt) : new Date();
    var d = Number.isNaN(raw.getTime()) ? new Date() : raw;
    var pad = function (n) { return String(n).padStart(2, '0'); };
    var stamp = String(d.getFullYear()) + pad(d.getMonth() + 1) + pad(d.getDate())
      + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    return safeDownloadSubdir(downloadSubdir) + '/' + site + '/' + stamp + '.md';
  }

  var TASK_KEY = 'webchatExporter:tasks:v1';
  var TASK_LIMIT = 6;
  var TASK_STALE_MS = 10 * 60 * 1000;

  function normalizeTasks(value) {
    if (!Array.isArray(value)) return [];
    return value
      .filter(function (t) { return t && typeof t === 'object' && typeof t.id === 'string'; })
      .slice(0, TASK_LIMIT)
      .map(function (t) {
        return {
          id: t.id,
          kind: String(t.kind || 'current'),
          status: String(t.status || 'running'),
          startedAt: String(t.startedAt || ''),
          finishedAt: t.finishedAt ? String(t.finishedAt) : '',
          message: String(t.message || '')
        };
      });
  }

  function startTask(kind, nowMs) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var workingText = kind === 'all' ? '正在导出所有已打开的对话…'
      : kind === 'history' ? '正在遍历侧栏历史会话（逐个打开导出）…'
        : kind === 'auto' ? '正在执行自动导出…'
          : '正在导出当前对话…';
    return {
      id: String(now) + '-' + Math.random().toString(36).slice(2, 8),
      kind: String(kind || 'current'),
      status: 'running',
      startedAt: new Date(now).toISOString(),
      finishedAt: '',
      message: workingText
    };
  }

  function upsertTask(tasks, task) {
    return [task].concat(normalizeTasks(tasks).filter(function (t) { return t.id !== task.id; })).slice(0, TASK_LIMIT);
  }

  function finishTask(tasks, id, patch, nowMs) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    return normalizeTasks(tasks).map(function (t) {
      if (t.id !== id) return t;
      return {
        id: t.id,
        kind: t.kind,
        status: String((patch && patch.status) || 'done'),
        startedAt: t.startedAt,
        finishedAt: new Date(now).toISOString(),
        message: String((patch && patch.message) || '导出已完成。')
      };
    });
  }

  function runningTasks(tasks) {
    return normalizeTasks(tasks).filter(function (t) { return t.status === 'running'; });
  }

  function unfinishedNotice(tasks, nowMs) {
    var running = runningTasks(tasks);
    if (running.length === 0) return null;
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var started = Date.parse(running[0].startedAt);
    if (!Number.isNaN(started) && now - started > TASK_STALE_MS) {
      return '上次导出任务状态未确认，可能浏览器被强制关闭。请重新导出一次确认，不要重复采集已入库内容。';
    }
    return running.length === 1
      ? '有 1 个未完成的导出任务：后台会继续写入，关闭窗口不会中断。'
      : '有 ' + running.length + ' 个未完成的导出任务：后台会继续写入，关闭窗口不会中断。';
  }

  /**
   * 注册用户自定义站点（设置页里加的那种）。
   * SITES 是模块内闭包里的数组，外部改不到；这里按 key 合并进同一份真源，
   * 之后 matchSite / listSidebarItems / collectElements 全部自动认得，不需要第二套查找逻辑。
   * 已存在的内置站不会被覆盖（内置适配经过实测，优先级高于用户填的选择器）。
   */
  function registerSites(list) {
    if (!Array.isArray(list)) return 0;
    var added = 0;
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (!d || typeof d.key !== 'string' || !d.key) continue;
      var exists = null;
      for (var s = 0; s < SITES.length; s++) if (SITES[s].key === d.key) { exists = SITES[s]; break; }
      if (exists) continue;
      var hosts = Array.isArray(d.hosts) ? d.hosts.filter(function (h) { return typeof h === 'string' && h; }) : [];
      if (!hosts.length) continue;
      var selectors = [];
      if (d.userSelector) selectors.push({ role: 'user', selector: String(d.userSelector) });
      if (d.assistantSelector) selectors.push({ role: 'assistant', selector: String(d.assistantSelector) });
      SITES.push({
        key: d.key,
        label: typeof d.label === 'string' && d.label ? d.label : d.key,
        hosts: hosts,
        selectors: selectors,
        sidebarItemSelector: typeof d.sidebarSelector === 'string' && d.sidebarSelector ? d.sidebarSelector : undefined,
        // 用户自定义站只有他自己填的选择器可信，不让通用启发式替他点
        strictSidebar: true
      });
      added += 1;
    }
    return added;
  }

  /** 页面是不是停在登录页/登录墙：Kimi 未登录时侧栏写着「登录以同步历史会话」，
   *  采集器把它当「没有会话」会误报成需要重新登录以外的东西，也解释不了为什么扫到 0 条。 */
  function detectLoginWall(text) {
    var t = String(text == null ? (document.body ? document.body.innerText : '') : text);
    if (!t) return null;
    // 2026-12-30：小米未登录落地页文案只有「立即登录 / 未登录」，补齐以免误判 dom_changed
    if (/登录以同步|请先登录|扫码登录|手机号登录|验证码登录|登录后(?:可|才能|使用)|立即登录|未登录/.test(t)) return '页面停在登录页';
    return null;
  }

  /**
   * Q-04：虚拟列表的「元素身份」去重。
   * 侧栏是虚拟列表，DOM 节点会被回收复用——同一个引用可能被换去渲染另一条会话。
   * 纯按引用（Set）判断会把新会话误当成已处理而漏采；必须「引用相同且标题也相同」才算重复。
   * 抽成纯函数，便于单测钉住「换标题必须放行」这条判定。
   */
  function isSeenElement(seenMap, el, label) {
    return !!seenMap && seenMap.get(el) === label;
  }

  function recordSeenElement(seenMap, el, label) {
    if (!seenMap) return;
    seenMap.set(el, label);
  }

  global.WebchatExporterCore = Object.freeze({
    SITES: SITES,
    registerSites: registerSites,
    detectLoginWall: detectLoginWall,
    matchSite: matchSite,
    extractMessages: extractMessages,
    collectCandidates: collectCandidates,
    needsDiagnostics: needsDiagnostics,
    formatMarkdown: formatMarkdown,
    formatLocalIso: formatLocalIso,
    signature: signature,
    contentKey: contentKey,
    safeSegment: safeSegment,
    safeDownloadSubdir: safeDownloadSubdir,
    fileNameFor: fileNameFor,
    listSidebarItems: listSidebarItems,
    sidebarMode: sidebarMode,
    describeSidebar: describeSidebar,
    findScrollAncestor: findScrollAncestor,
    isSeenElement: isSeenElement,
    recordSeenElement: recordSeenElement,
    TASK_KEY: TASK_KEY,
    TASK_STALE_MS: TASK_STALE_MS,
    normalizeTasks: normalizeTasks,
    startTask: startTask,
    upsertTask: upsertTask,
    finishTask: finishTask,
    runningTasks: runningTasks,
    unfinishedNotice: unfinishedNotice
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
