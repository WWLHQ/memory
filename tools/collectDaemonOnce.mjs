/**
 * R-11：collect-daemon --once 退出码判定（抽为纯函数供单测与主脚本共用）。
 * 判据：round 失败必须 exit 1 并输出机器可读错误——任务计划/自动化才能判「采集失败」；
 * 旧实现固定 exit(0) 会让漏采被误判成功、不告警。
 */
export function onceExitPlan(ok) {
  return {
    code: ok ? 0 : 1,
    /** 失败时向 stderr 输出 JSON 机器可读错误 */
    reportError: !ok,
  };
}
