/**
 * build:electron 等价脚本（绕过 npx.ps1 被执行策略禁止的问题）。
 * 与旧版可正常运行的 main.cjs 行为一致：
 *   - electron 必须 external（裸 require("electron") 走 Electron 内置模块）
 *   - node_modules/electron 的 shim 源码必须 exclude（防 esbuild 误把它内联成 stub，
 *     否则 main.cjs 里 require("electron") 返回的是 exe 路径字符串，app 为 undefined，窗口打不开）
 * 用法：node tools/build-electron.cjs
 */
const { buildSync } = require('esbuild');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

/**
 * pglite 不能打进 CJS：它的 dist 用 import.meta.url 定位 initdb.wasm / pglite.wasm / pglite.data，
 * esbuild 把 import.meta 置空 → new URL(..., undefined) 抛 Invalid URL（默认单机中枢必挂）。
 * 处理：external + 把包（CJS 入口与 wasm/data 资产）复制到 dist-electron/node_modules，
 * 运行期 require 相对解析即可；electron-builder 与 package-win 都随 dist-electron 一起携带。
 */
const PGLITE_SRC = path.join(root, 'node_modules', '@electric-sql', 'pglite');
const PGLITE_DST = path.join(root, 'dist-electron', 'node_modules', '@electric-sql', 'pglite');
function copyPglite() {
  if (!fs.existsSync(PGLITE_SRC)) throw new Error(`缺少依赖：${PGLITE_SRC}`);
  fs.rmSync(PGLITE_DST, { recursive: true, force: true });
  fs.mkdirSync(PGLITE_DST, { recursive: true });
  for (const f of ['package.json', 'LICENSE', 'README.md']) {
    fs.copyFileSync(path.join(PGLITE_SRC, f), path.join(PGLITE_DST, f));
  }
  fs.cpSync(path.join(PGLITE_SRC, 'dist'), path.join(PGLITE_DST, 'dist'), {
    recursive: true,
    filter: (src) => !src.endsWith('.map'), // sourcemap 不参与运行，省 ~4MB
  });
}

buildSync({
  entryPoints: [path.join(root, 'src/electron/main.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: path.join(root, 'dist-electron/main.cjs'),
  external: ['electron', 'pg', '@electric-sql/pglite'],
  logLevel: 'warning',
});

// T1（2026-12-04）：ONNX 原生包随 dist-electron 携带（与 pglite 同机制）。
// tokenizers / onnxruntime-node 是运行时动态 require 的原生 npm 包，vite 打不进 dist。
// 依赖树由 ensure-native-runtime.cjs（package script 前置）用 npm 装进 native-runtime/
// （git 不入库）；这里整棵复制到 dist-electron/node_modules，运行期 require 相对解析。
// dev 不打包时 native-runtime 不存在 → 跳过，dev 直接用项目根 node_modules。
// 非此构建机平台二进制一并排除（本应用当前只发 win x64 安装包）。
function copyNativeRuntime() {
  const SRC = path.join(root, 'native-runtime', 'node_modules');
  const DST = path.join(root, 'dist-electron', 'node_modules');
  const ortSrc = path.join(SRC, 'onnxruntime-node');
  if (!fs.existsSync(ortSrc)) {
    console.log('native-runtime 未就绪（dev 构建），跳过 ONNX 原生包复制（运行时走项目 node_modules）');
    return false;
  }
  fs.rmSync(DST, { recursive: true, force: true });
  fs.mkdirSync(DST, { recursive: true });
  fs.cpSync(SRC, DST, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(SRC, src);
      if (/[/\\]bin[/\\]napi-v6[/\\](darwin|linux)[/\\]/.test(rel)) return false;
      if (/\.android-.*\.node$/.test(rel) || /\.darwin-.*\.node$/.test(rel) || /\.linux-.*\.node$/.test(rel)) return false;
      if (/\.win32-(arm64|ia32)-.*\.node$/.test(rel)) return false;
      return !src.endsWith('.map');
    },
  });
  const ok = fs.existsSync(path.join(DST, 'tokenizers', 'package.json'))
    && fs.existsSync(path.join(DST, 'onnxruntime-node', 'package.json'));
  if (!ok) throw new Error('ONNX 原生包复制不完整（缺 tokenizers / onnxruntime-node）');
  console.log('native-runtime 子树已复制到 dist-electron/node_modules（win-x64 二进制）');
  return true;
}
const hasNativeRuntime = copyNativeRuntime();
// 2026-12-04 修复：copyNativeRuntime 会整目录重灌 dist-electron/node_modules，
// copyPglite 必须在其之后执行，否则 pglite 被抹掉（打包后启动报 Cannot find module '@electric-sql/pglite'）。
copyPglite();

// 终检：两类外置包都必须在 dist-electron/node_modules 就位（防再犯顺序错）。
// dev 干净检出无 native-runtime 时只校验 pglite；tokenizers/onnx 走项目根 node_modules，
// 不应要求 dist-electron 里凭空出现（CI 的 build:electron 就是这条路径）。
const externals = ['@electric-sql/pglite/package.json'];
if (hasNativeRuntime) externals.push('tokenizers/package.json', 'onnxruntime-node/package.json');
for (const p of externals) {
  if (!fs.existsSync(path.join(root, 'dist-electron', 'node_modules', p))) {
    throw new Error(`外置包缺失：dist-electron/node_modules/${p}`);
  }
}
console.log(`外置包终检 OK（pglite${hasNativeRuntime ? ' + tokenizers + onnxruntime-node' : ''}）`);
console.log('main.cjs built OK（pglite 外置并随 dist-electron 携带）');

buildSync({
  entryPoints: [path.join(root, 'src/electron/preload.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: path.join(root, 'dist-electron/preload.cjs'),
  external: ['electron', 'pg'],
  logLevel: 'warning',
});
console.log('preload.cjs built OK');

/**
 * 2026-12-05：embedding worker 产物（worker_threads 入口）。
 * 为什么要单独产物：主进程 new Worker(path) 需要真实文件路径，不能塞进 main.cjs 的 bundle；
 * dist-electron 已整体 asarUnpack，worker 与 main.cjs 同目录即可用 __dirname 定位。
 * 外置包（tokenizers / onnxruntime-node）与 main 一致 → external 列表保持一致，
 * 运行期从 dist-electron/node_modules 相对解析。
 */
buildSync({
  entryPoints: [path.join(root, 'src/core/memagent/embedWorkerMain.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: path.join(root, 'dist-electron/embed-worker.cjs'),
  external: ['electron', 'pg', '@electric-sql/pglite'],
  logLevel: 'warning',
});
console.log('embed-worker.cjs built OK（ONNX 推理 worker 入口）');

/**
 * 批次62 A 方案：硬前置召回宿主钩子的**打包态产物**。
 * 宿主用系统 node 执行它，拿不到仓库源码、也不能指望原生 TS 剥离 → 必须自包含单文件（ESM）。
 * 入口 recallHookCli.ts 只是 IO 壳，逻辑复用 src/core/memagent/recallHook.ts 与 recallPrelude.ts，
 * 与开发态 `.codebuddy/hooks/force_recall.mjs` 共用同一份实现，避免两份注入逻辑漂移。
 */
buildSync({
  entryPoints: [path.join(root, 'src/core/memagent/recallHookCli.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  outfile: path.join(root, 'dist-electron/recall-hard/force_recall.mjs'),
  logLevel: 'warning',
});
console.log('recall-hard/force_recall.mjs built OK（自包含 ESM，宿主直接 node 执行）');

/**
 * 原子任务 24a：所有「非召回钩子」脚本纳入安装包。
 * 它们是自包含 ESM（无外部 import），直接字节复制到 dist-electron/recall-hard/ 即可，
 * 不需要 esbuild。主机启动时由 hostHookInject.ts 从这里 stage 到数据根再注入宿主。
 * 源在 src/electron/host-hooks/（2026-11-23 从数据根回纳入库，字节一致）。
 */
const HOST_HOOKS_DIR = path.join(root, 'src/electron/host-hooks');
const HOOK_STAGE_DIR = path.join(root, 'dist-electron/recall-hard');
const NON_RECALL_HOOKS = [
  'session_handoff.mjs', 'session_review.mjs', 'session_review_patch.mjs', 'auto_feedback.mjs', 'fold_card_check.mjs',
];
fs.mkdirSync(HOOK_STAGE_DIR, { recursive: true });
for (const name of NON_RECALL_HOOKS) {
  const src = path.join(HOST_HOOKS_DIR, name);
  if (!fs.existsSync(src)) throw new Error(`缺少宿主钩子源脚本：${src}`);
  fs.copyFileSync(src, path.join(HOOK_STAGE_DIR, name));
}
console.log(`recall-hard/ 非召回钩子 copy OK（${NON_RECALL_HOOKS.length} 个，随包安装）`);
