// MCP 工具配置行（规格 T5 / 19.5 · 须带 project_id）
// 开关只写入接入档案；MCP 执行端尚未按 Agent 禁用工具，UI 必须标注「仅档案」。
import type { ToolToggle, ToolToggleOrFalse, UiRecallTool } from '../../types/agentOnboard.ts';

/**
 * 工具开关取值归一化。原型用 `pref:false` 表示未启用；直接写 `false.on` 会抛
 * "Cannot create property 'on' on boolean 'false'"（真实 BUG，勿改回直接赋值）。
 */
export function toolRef(t: ToolToggleOrFalse): ToolToggle {
  if (typeof t !== 'object' || t === null) return { on: false };
  return t;
}

interface Props {
  tools: {
    recall: UiRecallTool;
    write: ToolToggle;
    pref: ToolToggleOrFalse;
  };
  onChange: (tool: 'recall' | 'write' | 'pref', checked: boolean) => void;
}

export function McpToolConfig({ tools, onChange }: Props) {
  const recall = toolRef(tools.recall);
  const write = toolRef(tools.write);
  const pref = toolRef(tools.pref);
  return (
    <>
      <div className="config-row">
        <span>召回记忆</span>
        <span className="right">
          <span className="mini">top_k {tools.recall.topk} · {tools.recall.scene}</span>
          <label className="sw" title="仅保存接入档案">
            <input type="checkbox" className="af-switch" data-tool="recall" checked={recall.on} onChange={(e) => onChange('recall', e.target.checked)} />
          </label>
        </span>
      </div>
      <div className="config-row">
        <span>写入记忆</span>
        <span className="right">
          <label className="sw" title="仅保存接入档案">
            <input type="checkbox" className="af-switch" data-tool="write" checked={write.on} onChange={(e) => onChange('write', e.target.checked)} />
          </label>
        </span>
      </div>
      <div className="config-row">
        <span>读取偏好</span>
        <span className="right">
          <label className="sw" title="仅保存接入档案">
            <input type="checkbox" className="af-switch" data-tool="pref" checked={pref.on} onChange={(e) => onChange('pref', e.target.checked)} />
          </label>
        </span>
      </div>
    </>
  );
}
