#!/usr/bin/env python3
"""Trae CN SQLCipher 4 密钥扫描器（只读，Windows / Python 标准库）。

由主进程在「Trae 正在运行」时 spawn；通过 Windows API 读取 Trae 进程内存，
搜索密钥候选，用数据库第一页的 HMAC-SHA512 校验，命中后输出 JSON 到 stdout。
不做任何写库、联网、注入操作；扫描失败诚实返回错误，绝不猜密钥。

密钥形态（2026-12-10 本机 Trae CN 实测）：32 字节 enc_key 以 64 字符 hex 明文
存于 `type=ai` 子进程内存（不是早期版本的 ai_agent.dll 架构）。扫描必须覆盖
全部 Trae CN.exe 进程，不能只扫主进程/renderer/gpu。

多模式（按命中概率）：
  1) raw salt 定位：在内存找数据库首页 16 字节 salt，取前 32 字节当 key
  2) hex64 文本：带边界断言的 64 字符 hex（本机实测命中形态）
  3) hex96 文本：key(64) + salt(32) 拼接
  4) base64：32 字节 → 44 字符 base64

输出（stdout 单行 JSON）：
  {"ok": true, "enc_key": "<64hex>", "salt": "<32hex>", "pid": 1234, "mode": "hex64", "elapsed_ms": 123}
  {"ok": false, "error": "..."}

用法：python tools/trae-key-scan.py --db "<database.db 路径>" [--pids 1,2,3]
"""
import argparse
import base64
import ctypes
import ctypes.wintypes as wt
import hashlib
import hmac as hmac_mod
import json
import os
import re
import struct
import sys
import threading
import queue
import time

IS_WIN = os.name == "nt"
PAGE_SZ = 4096
KEY_SZ = 32
SALT_SZ = 16
MEM_COMMIT = 0x1000
READABLE = {0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80}
# CPU 密集（PBKDF2/正则）并发闸门：线程过多会让真正含密钥的 ai 线程饿死
CPU_SEM = threading.Semaphore(2)
SCAN_BUDGET = 60 * 1024 * 1024  # 单进程扫描预算，超限放弃转下一进程

if IS_WIN:
    kernel32 = ctypes.windll.kernel32

    class MBI(ctypes.Structure):
        _fields_ = [
            ("BaseAddress", ctypes.c_uint64),
            ("AllocationBase", ctypes.c_uint64),
            ("AllocationProtect", wt.DWORD),
            ("_pad1", wt.DWORD),
            ("RegionSize", ctypes.c_uint64),
            ("State", wt.DWORD),
            ("Protect", wt.DWORD),
            ("Type", wt.DWORD),
            ("_pad2", wt.DWORD),
        ]


def out(obj):
    print(json.dumps(obj, ensure_ascii=False), flush=True)


def verify_key(enc_key: bytes, page1: bytes) -> bool:
    """SQLCipher 4 HMAC-SHA512 校验：mac_salt = salt ^ 0x3a，2 轮 PBKDF2。"""
    try:
        salt = page1[:SALT_SZ]
        mac_salt = bytes(b ^ 0x3A for b in salt)
        mac_key = hashlib.pbkdf2_hmac("sha512", enc_key, mac_salt, 2, dklen=KEY_SZ)
        data = page1[SALT_SZ:PAGE_SZ - 80 + 16]  # [16:4032]，含 IV 区，排除末尾 64 字节 HMAC
        stored = page1[PAGE_SZ - 64:PAGE_SZ]
        h = hmac_mod.new(mac_key, data, hashlib.sha512)
        h.update(struct.pack("<I", 1))
        return h.digest() == stored
    except Exception:
        return False


def read_mem(h, addr, size):
    buf = ctypes.create_string_buffer(size)
    got = ctypes.c_size_t(0)
    if kernel32.ReadProcessMemory(h, ctypes.c_uint64(addr), buf, size, ctypes.byref(got)):
        return buf.raw[:got.value]
    return None


def enum_regions(h):
    regs = []
    addr = 0
    mbi = MBI()
    while addr < 0x7FFFFFFFFFFF:
        if kernel32.VirtualQueryEx(h, ctypes.c_uint64(addr), ctypes.byref(mbi), ctypes.sizeof(mbi)) == 0:
            break
        if mbi.State == MEM_COMMIT and mbi.Protect in READABLE and 0 < mbi.RegionSize < 600 * 1024 * 1024:
            regs.append((mbi.BaseAddress, mbi.RegionSize))
        nxt = mbi.BaseAddress + mbi.RegionSize
        if nxt <= addr:
            break
        addr = nxt
    return regs


def scan_pid(pid, page1, salt, result_q, stop_evt):
    """单进程扫描线程；命中则 result_q.put((pid, key_hex, mode, scanned)) 并置 stop_evt。"""
    CPU_SEM.acquire()
    try:
        return _scan_pid_locked(pid, page1, salt, result_q, stop_evt)
    finally:
        CPU_SEM.release()


def _scan_pid_locked(pid, page1, salt, result_q, stop_evt):
    h = kernel32.OpenProcess(0x0010 | 0x0400, False, pid)
    if not h:
        return
    regions = enum_regions(h)
    scanned = 0
    found = None
    pat_hex = re.compile(rb"(?<![0-9a-fA-F])([0-9a-fA-F]{64})(?![0-9a-fA-F])")
    pat_hex96 = re.compile(rb"(?<![0-9a-fA-F])([0-9a-fA-F]{96})(?![0-9a-fA-F])")
    pat_b64 = re.compile(rb"(?<![A-Za-z0-9+/])([A-Za-z0-9+/]{43}=)(?![A-Za-z0-9+/])")
    chunk = 8 * 1024 * 1024  # 分块读，避免一次分配整个 region 造成并发内存争抢
    try:
        for base, size in regions:
            cur = 0
            while cur < size and not stop_evt.is_set() and scanned < SCAN_BUDGET:
                n = min(chunk, size - cur)
                data = read_mem(h, base + cur, n)
                scanned += n
                cur += n
                if not data:
                    continue

                # 模式 1：hex64 文本（2026-12-10 本机实测命中形态，优先）
                for m in pat_hex.finditer(data):
                    try:
                        cand = bytes.fromhex(m.group(1).decode())
                    except ValueError:
                        continue
                    if verify_key(cand, page1):
                        found = (cand.hex(), "hex64")
                        break
                if found:
                    break

                # 模式 2：raw salt 定位 → 邻近 32 字节当 key
                pos = 0
                while not found:
                    i = data.find(salt, pos)
                    if i < 0:
                        break
                    for delta in (0, -32, -16, 16, 32):
                        s = i + delta
                        if 0 <= s <= len(data) - KEY_SZ:
                            cand = data[s:s + KEY_SZ]
                            if verify_key(cand, page1):
                                found = (cand.hex(), "raw")
                                break
                    pos = i + 1
                if found:
                    break

                # 模式 3：hex96 = key(64) + salt(32)
                for m in pat_hex96.finditer(data):
                    hs = m.group(1).decode()
                    if hs[KEY_SZ * 2:] == salt.hex():
                        cand = bytes.fromhex(hs[:KEY_SZ * 2])
                        if verify_key(cand, page1):
                            found = (cand.hex(), "hex96")
                            break
                if found:
                    break

                # 模式 4：base64(32 bytes)
                for m in pat_b64.finditer(data):
                    try:
                        cand = base64.b64decode(m.group(1))
                    except Exception:
                        continue
                    if verify_key(cand, page1):
                        found = (cand.hex(), "base64")
                        break
                if found:
                    break
            if found:
                break
    finally:
        kernel32.CloseHandle(h)
    if found and not stop_evt.is_set():
        stop_evt.set()
        result_q.put((pid, found[0], found[1], scanned))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True, help="Trae CN database.db 路径")
    ap.add_argument("--pids", default="", help="要扫描的进程 PID，逗号分隔；缺省从 tasklist 取全部 Trae CN.exe")
    args = ap.parse_args()

    if not IS_WIN:
        out({"ok": False, "error": "仅支持 Windows（依赖进程内存读取）"})
        return

    if not os.path.exists(args.db):
        out({"ok": False, "error": "数据库不存在"})
        return

    with open(args.db, "rb") as f:
        page1 = f.read(PAGE_SZ)
    if len(page1) < PAGE_SZ:
        out({"ok": False, "error": "数据库不足一页"})
        return
    salt = page1[:SALT_SZ]

    pids = []
    if args.pids:
        try:
            pids = [int(x) for x in args.pids.split(",") if x.strip()]
        except ValueError:
            out({"ok": False, "error": "--pids 含非数字"})
            return
    else:
        try:
            import subprocess
            raw = subprocess.check_output(
                'tasklist /FI "IMAGENAME eq Trae CN.exe" /FO CSV /NH',
                shell=True, text=True, errors="replace", timeout=5,
            )
            for line in raw.strip().splitlines():
                parts = line.strip('"').split('","')
                if len(parts) >= 2:
                    try:
                        pids.append(int(parts[1]))
                    except ValueError:
                        pass
        except Exception as exc:
            out({"ok": False, "error": "枚举 Trae 进程失败: %s" % exc})
            return

    if not pids:
        out({"ok": False, "error": "未发现 Trae CN 进程（需先启动 Trae 并保持运行）"})
        return

    # 并行扫描：任一进程命中即置 stop_evt，其余线程下一 region 前退出。
    # 关键：密钥在 type=ai 子进程（非主进程），串行按 tasklist 顺序会扫满大进程才到它 → 超时。
    t0 = time.time()
    result_q = queue.Queue()
    stop_evt = threading.Event()
    threads = [threading.Thread(target=scan_pid, args=(pid, page1, salt, result_q, stop_evt), daemon=True)
               for pid in pids]
    for t in threads:
        t.start()
    deadline_ms = 90000
    try:
        pid, key, mode, scanned = result_q.get(timeout=deadline_ms / 1000)
        out({"ok": True, "enc_key": key, "salt": salt.hex(), "pid": pid,
             "mode": mode, "elapsed_ms": int((time.time() - t0) * 1000),
             "scanned_mb": scanned // 1024 // 1024})
        return
    except queue.Empty:
        out({"ok": False, "error": "并行扫描 %d 个进程 %ds 未找到可验证密钥（本机 Trae 版本密钥格式可能已变更）"
             % (len(pids), deadline_ms // 1000)})


if __name__ == "__main__":
    main()
