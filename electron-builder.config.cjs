/**
 * electron-builder 正式打包配置（E3）。
 * 与 tools/package-win.cjs 便携包互补：
 *   - 便携包输出 release/win-unpacked（手动测试用，不依赖 node_modules）
 *   - 本配置输出 release/installer（被索引器句柄占用时 package-builder 自动改用
 *     release/installer-<时间戳>），两者互不覆盖
 * 运行时无需 node_modules：main/preload 仅 external electron；
 * pglite / react 等依赖均由 vite 打进 dist 静态资源。
 */
module.exports = {
  appId: 'com.memagent.desktop',
  productName: 'MultiAgent Memory',
  directories: {
    buildResources: 'build-resources',
    output: process.env.MAM_OUTPUT || 'release/installer',
  },
  // 不含 default_app.asar 的 Electron 发行目录（tools/prepare-electron-dist.cjs 生成），
  // 避免该文件被扫描进程占用导致后续构建清理旧输出时 EBUSY。
  electronDist: '.data/electron-dist',
  files: [
    'dist/**/*',
    'dist-electron/**/*',
    'package.json',
    '!node_modules/**/*',
  ],
  // 浏览器插件必须作为真实目录存在才能「加载已解压的扩展程序」，不能塞进 asar。
  // 图标一并外置：托盘要 createFromPath 读它（buildResources 只在打包期用，不进安装包）。
  extraResources: [
    { from: 'browser-extension/webchat-exporter', to: 'webchat-exporter', filter: ['**/*'] },
    { from: 'build-resources/icon.png', to: 'icon.png' },
    // 批次B（2026-11-27）：DSH 折叠卡插件随安装包分发。一键接入时从
    // <resources>/dsh-plugins/memagent-recall-card 复制进 ~/.dsh/profiles/<name>，
    // 别的用户装完应用就自带插件，不需要手工传文件；也避免 link 回仓库（仓库一挪即静默失效）。
    { from: 'dsh-plugins/memagent-recall-card', to: 'dsh-plugins/memagent-recall-card', filter: ['**/*'] },
    // T1 原生包不走这里：tokenizers / onnxruntime-node 经 build-electron.cjs 复制进
    // dist-electron/node_modules（与 pglite 同机制，dist-electron/** 已在 asarUnpack 与 files 内）。
    // T2（2026-12-04）：bge-m3 int8 模型随包（<resources>/models/bge-m3-int8/）。
    // 源目录 models/bge-m3-int8/ 由构建机缓存（.gitignore，不入库），打包前由
    // tools/ensure-native-runtime.cjs 校验存在与 SHA256，缺失时打包中止（守零出网红线：
    // 模型随包则不破，运行时首次下载即破——specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §五）。
    { from: 'models/bge-m3-int8', to: 'models/bge-m3-int8', filter: ['**/*'] },
    // 2026-12-10：Trae CN 加密会话库密钥扫描器（Python ctypes 标准库，无三方依赖）。
    // 必须与主进程 traeImport.ts 的定位 <resources>/trae-tools/trae-key-scan.py 一致；
    // 不随包则「采集 Trae 会话」按钮明确报「扫描器脚本不存在」，绝不静默伪造会话。
    { from: 'tools/trae-key-scan.py', to: 'trae-tools/trae-key-scan.py' },
  ],
  asarUnpack: ['dist-electron/**/*'],
  npmRebuild: false,
  win: {
    icon: 'build-resources/icon.png',
    target: ['nsis', 'dir'],
    artifactName: '${productName}-${version}-setup.${ext}',
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
  },
  mac: { target: ['dmg'] },
  linux: { target: ['AppImage'] },
};
