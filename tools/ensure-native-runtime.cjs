// T1（2026-12-04）：打包前确保 native-runtime/ 内有 ONNX 运行时生产子树。
// 背景：主包 files 排除全部 node_modules（运行时零 node_modules），但 tokenizers /
// onnxruntime-node 是运行时动态 import 的原生包，vite 打不进 dist —— 必须经
// extraResources 以真实 node_modules 布局随包分发（<resources>/native/node_modules/），
// 主进程用 createRequire(<resources>/native/)('tokenizers') 解析。
// 独立目录的好处：依赖树由 npm 自己解析（零手动枚举），且不污染主 package.json 的
// devDependencies 树；构建期一次性 npm install，之后存在即跳过（离线可重打包）。
// 版本与主 package.json dependencies 严格一致（精确版本，防漂移）。
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = process.cwd();
const RUNTIME_DIR = path.join(ROOT, 'native-runtime');
const MARKERS = ['tokenizers', 'onnxruntime-node'];

const missing = MARKERS.filter((m) => !fs.existsSync(path.join(RUNTIME_DIR, 'node_modules', m, 'package.json')));
if (missing.length === 0) {
  console.log('[native-runtime] 已就绪，跳过安装');
} else {
  console.log(`[native-runtime] 缺 ${missing.join(', ')}，执行安装…`);
  const res = spawnSync(
    'npm.cmd',
    ['install', '--prefix', 'native-runtime', '--omit=dev', '--no-audit', '--no-fund',
      'tokenizers@0.23.2', 'onnxruntime-node@1.31.1'],
    { stdio: 'inherit', cwd: ROOT },
  );
  if (res.status !== 0) {
    console.error('[native-runtime] 安装失败，打包中止（模型推理依赖必须随包，禁止静默跳过）');
    process.exit(1);
  }
  for (const m of MARKERS) {
    if (!fs.existsSync(path.join(RUNTIME_DIR, 'node_modules', m, 'package.json'))) {
      console.error(`[native-runtime] 安装后仍缺 ${m}，打包中止`);
      process.exit(1);
    }
  }
  console.log('[native-runtime] 就绪');
}

// T2（2026-12-04）：模型随包校验——构建机缓存 models/bge-m3-int8/ 必须齐全且 SHA 匹配，
// 否则打包中止。SHA 清单来自 HF LFS oid（git-lfs 的 oid 即文件 SHA256）：
// https://huggingface.co/MahradHosseini/bge-m3-onnx-int8（2026-12-04 现查）。
// 零出网红线：运行时绝不下载；这里是**构建期**一次性校验随包文件的完整性。
const { createHash } = require('node:crypto');
const MODEL_DIR = path.join(ROOT, 'models', 'bge-m3-int8');
const MODEL_SHA = {
  'model_quantized.onnx': '17dbde8d0da550b94f5b8840e4305a0374d700a5c844d65b3bc9646369c559ce',
  'tokenizer.json': '249df0778f236f6ece390de0de746838ef25b9d6954b68c2ee71249e0a9d8fd4',
};
let modelMissing = Object.keys(MODEL_SHA).filter((f) => !fs.existsSync(path.join(MODEL_DIR, f)));
if (modelMissing.length > 0) {
  console.error(
    `[native-runtime] 模型缓存缺失 ${modelMissing.join(', ')}（目录 ${MODEL_DIR}）。`
    + '构建期一次性下载：curl -L -o models/bge-m3-int8/model_quantized.onnx '
    + 'https://hf-mirror.com/MahradHosseini/bge-m3-onnx-int8/resolve/main/model_quantized.onnx'
    + '（tokenizer.json 同理）。打包中止——模型必须随包，运行时下载破零出网红线。',
  );
  process.exit(1);
}
for (const [file, expected] of Object.entries(MODEL_SHA)) {
  const actual = createHash('sha256').update(fs.readFileSync(path.join(MODEL_DIR, file))).digest('hex');
  if (actual !== expected) {
    console.error(`[native-runtime] 模型 SHA256 不匹配：${file}（期望 ${expected}，实得 ${actual}）。打包中止。`);
    process.exit(1);
  }
}
console.log('[native-runtime] 模型随包文件校验通过（model_quantized.onnx 570MB + tokenizer.json 17MB）');
