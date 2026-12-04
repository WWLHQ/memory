import '@testing-library/jest-dom/vitest';

// vmThreads 在同一个 VM 内共享模块实例。Node 的 BroadcastChannel 会把某个测试文件
// afterEach 发出的 SESSION_CLEAR 投递到另一个文件正在渲染的会话里，造成随机「未登录」。
// 单测不验证跨标签页同步（该行为由浏览器/桌面壳保证），这里关闭全局频道以隔离测试。
Object.defineProperty(globalThis, 'BroadcastChannel', {
  value: undefined,
  configurable: true,
  writable: true,
});

// 测试专用固定口令：产品代码不再内置默认管理员口令（P1-6）。
// 该值只存在于测试进程，生产未设置 ADMIN_SEED_PASSWORD 时由首次启动生成随机口令。
process.env.ADMIN_SEED_PASSWORD ||= 'Admin@123456';