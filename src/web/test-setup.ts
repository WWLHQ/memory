import '@testing-library/jest-dom/vitest';

// 测试专用固定口令：产品代码不再内置默认管理员口令（P1-6）。
// 该值只存在于测试进程，生产未设置 ADMIN_SEED_PASSWORD 时由首次启动生成随机口令。
process.env.ADMIN_SEED_PASSWORD ||= 'Admin@123456';