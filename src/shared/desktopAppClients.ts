// 桌面聊天类 AI 应用目录（2026-12-12 用户口径：这些不是 Agent）。
//
// 为什么单列：腾讯 ima / 豆包 / 千问 / 腾讯元宝 / Kimi 是聊天桌面端，没有 MCP 客户端配置面，
// 不能作为 Agent 接入。此前批次92 为「补全品牌表」把它们写进 Agent 指纹 → 扫到安装目录就
// auto_bind 成 CONNECTED，页面上出现了「腾讯 ima 已接入」这类误接入。
// 现口径：Agent 接入页不再识别/建卡；改由「AI 助手接入 → APP」页签如实展示本机安装状态（页面 2026-12-13 更名）。
// name 必须与 src/electron/agentDetect.ts 的探测名一致（按名字过滤）。

export interface DesktopAppClient {
  /** 探测名（agentDetect 的 agent 字段） */
  name: string;
  /** 对应可采集的网页版站点 key（src/shared/webchatSites.ts）；null = 无网页采集支持 */
  webSiteKey: string | null;
  /** 为什么它不属于 Agent 接入（直接展示，避免再被加回指纹表） */
  reason: string;
}

export const DESKTOP_APP_CLIENTS: DesktopAppClient[] = [
  { name: '腾讯 ima', webSiteKey: null, reason: '腾讯 AI 搜索/知识库桌面端，无 MCP 配置面' },
  { name: '豆包', webSiteKey: 'doubao', reason: '字节聊天桌面端，无 MCP 配置面；网页版可在「站点」页签采集' },
  { name: '千问', webSiteKey: 'qianwen', reason: '阿里聊天桌面端，无 MCP 配置面；网页版可在「站点」页签采集' },
  { name: '腾讯元宝', webSiteKey: null, reason: '腾讯聊天桌面端，无 MCP 配置面' },
  { name: 'Kimi', webSiteKey: 'kimi', reason: '月之暗面聊天桌面端，无 MCP 配置面；网页版可在「站点」页签采集' },
];

/** 归一化名比对（大小写/空白不敏感） */
export function isDesktopAppClient(name: string): boolean {
  const k = name.trim().toLowerCase();
  return DESKTOP_APP_CLIENTS.some((a) => a.name.trim().toLowerCase() === k);
}
