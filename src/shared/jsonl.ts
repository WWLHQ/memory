// 追加式 JSONL 的唯一格式 / 写口 / 逐行边界遍历（QUAL-03，2026-12-20）。
// home 登录审计与内核审计账本原先各写一份「追加+fsync」与「末尾半行截断」的字节处理；
// 收敛到此后两边只保留各自的错误策略（home 抛错/截残行，audit 计数跳过/坏档隔离）。
import { closeSync, fsyncSync, openSync, writeSync } from 'node:fs';

/** 单行 JSONL 序列化（含结尾换行） */
export function jsonlLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

/** 追加一段 JSONL 文本并 fsync；返回写入字节数（失败原样上抛） */
export function appendJsonlTextSync(file: string, text: string): number {
  const fd = openSync(file, 'a');
  try {
    writeSync(fd, text, null, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return Buffer.byteLength(text, 'utf8');
}

/** 追加一行 JSON 并 fsync；返回写入字节数 */
export function appendJsonlLineSync(file: string, value: unknown): number {
  return appendJsonlTextSync(file, jsonlLine(value));
}

export interface JsonlLineEntry {
  /** 0 起行号 */
  index: number;
  /** 本行内容（不含结尾 \n） */
  line: string;
  /** 是否为 split 后的最后一段（原文以 \n 结尾时最后一段为空串） */
  isLast: boolean;
  /** 本行是否带结尾换行（false = 末尾未写完的残行） */
  hasNewline: boolean;
  /** 行首字节偏移 */
  start: number;
  /** 含换行的下一行起始字节偏移 */
  next: number;
}

/**
 * 逐行枚举并给出字节偏移（UTF-8）。末尾无换行的半行同样产出（isLast=true, hasNewline=false），
 * 由调用方决定截断（home）还是计为跳过（audit）。不读盘、不截断、不改原文。
 */
export function* jsonlLineEntries(raw: string): Generator<JsonlLineEntry> {
  let offset = 0;
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isLast = i === lines.length - 1;
    const hasNewline = !isLast;
    const next = offset + Buffer.byteLength(line, 'utf8') + (hasNewline ? 1 : 0);
    yield { index: i, line, isLast, hasNewline, start: offset, next };
    offset = next;
  }
}
