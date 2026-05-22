#!/usr/bin/env python3
"""
gre-meshd — GRE 隧道自动管理守护进程

每 2 秒轮询 olsrd2 NHDP JSON API, 自动创建/删除 GRE 隧道。
隧道 IP 使用 /31 子网, 基于 originator IP 确定性分配。

依赖: python3 (标准库), olsrd2 telnet server (127.0.0.1:2009)
"""

import json
import os
import re
import signal
import socket
import subprocess
import sys
import syslog
import time
from collections import namedtuple
from ipaddress import IPv4Address, IPv4Network

# ============================================================
# 常量
# ============================================================
POLL_INTERVAL = 2          # 轮询间隔 (秒)
MISS_COUNT_LIMIT = 3       # 连续丢失次数阈值 (3次×2s=6s)
TELNET_HOST = "127.0.0.1"
TELNET_PORT = 2009
TELNET_TIMEOUT = 6.0
TUNNEL_PREFIX = "tgre"     # 隧道名前缀
TUNNEL_MODE = "gre"        # 隧道类型
TUNNEL_TTL = 64

# IP 池
TUNNEL_IP_POOL_OCTET3 = 254  # 隧道 IP 使用 10.254.x.x
ORIGINATOR_PREFIX = "10.255."  # 节点 originator 前缀
WAPI_SUBNET = IPv4Network("192.168.10.0/24")  # WAPI AP 骨干网
GW_ORIGINATOR_OCTET = 2    # GW 的 originator 末位 (10.255.0.2)

DOWNLINK_CONF = "/etc/gre-meshd-downlink"  # 下行口配置文件 (格式: eth0=10.0.0.1/24)

# ============================================================
# 数据结构
# ============================================================
TunnelInfo = namedtuple("TunnelInfo", [
    "name",               # 隧道名, 如 "tgre1"
    "local_tun_ip",        # 本地隧道 IP, 如 "10.254.0.2"
    "peer_tun_ip",         # 对端隧道 IP, 如 "10.254.0.3"
    "peer_originator",     # 对端 originator IP, 如 "10.255.0.3"
    "peer_physical_ip",    # 对端物理接口 IP (link_bindto)
    "iface",               # 本地物理接口名
    "miss_count",          # 连续丢失次数
])

# ============================================================
# 日志 (syslog)
# ============================================================
def log_info(msg, *args):
    syslog.syslog(syslog.LOG_INFO, msg % args if args else msg)

def log_warn(msg, *args):
    syslog.syslog(syslog.LOG_WARNING, msg % args if args else msg)

def log_error(msg, *args):
    syslog.syslog(syslog.LOG_ERR, msg % args if args else msg)

# ============================================================
# 工具函数
# ============================================================
def run(cmd, timeout=10):
    """执行命令, 返回 (success, stdout, stderr)"""
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return r.returncode == 0, r.stdout.strip(), r.stderr.strip()
    except subprocess.TimeoutExpired:
        return False, "", "timeout"
    except FileNotFoundError:
        return False, "", f"not found: {cmd[0]}"

def run_sh(script, timeout=10):
    """通过 shell 执行脚本"""
    try:
        r = subprocess.run(
            ["sh", "-c", script],
            capture_output=True, text=True, timeout=timeout)
        return r.returncode == 0, r.stdout.strip(), r.stderr.strip()
    except subprocess.TimeoutExpired:
        return False, "", "timeout"

def _write_originator_cache(originator):
    """将 originator 写入缓存文件"""
    try:
        with open("/etc/gre-meshd-originator", "w") as f:
            f.write(originator + "\n")
    except OSError:
        pass


def get_local_originator():
    """获取本节点 originator (router ID)

    优先级:
    1. 配置文件 /etc/gre-meshd-originator
    2. lo 接口上的非 127.0.0.1 IP
    3. 从 OLSRv2 查询真实 originator (/olsrv2info json originator)
    4. 所有接口中最小的非 link-local IPv4 (数值比较, 仅临时 fallback)
    """
    # 方法 1: 配置文件 (由方法 2/3 可靠写入)
    try:
        with open("/etc/gre-meshd-originator") as f:
            originator = f.read().strip()
            if originator:
                return originator
    except FileNotFoundError:
        pass

    # 方法 2: lo 接口上的非 loopback IP
    ok, out, _ = run(["ip", "-4", "addr", "show", "dev", "lo"])
    if ok:
        for m in re.finditer(r'inet\s+(\d+\.\d+\.\d+\.\d+)', out):
            ip = m.group(1)
            if not ip.startswith("127."):
                _write_originator_cache(ip)
                return ip

    # 方法 3: 从 OLSRv2 查询本机真实 originator
    originator = _get_originator_from_olsrv2()
    if originator:
        _write_originator_cache(originator)
        return originator

    # 方法 4: 取所有接口中最小的非 link-local IPv4 (数值比较, 临时 fallback)
    lowest_ip = None
    lowest_ip_int = None
    ok, out, _ = run(["ip", "-4", "addr", "show"])
    if ok:
        for m in re.finditer(
                r'^\d+:\s+(\S+):.*?\n\s+inet\s+(\d+\.\d+\.\d+\.\d+)',
                out, re.MULTILINE | re.DOTALL):
            iface = m.group(1)
            ip = m.group(2)
            if iface == "lo":
                continue
            if ip.startswith("169.254."):
                continue
            if ip.startswith("127."):
                continue
            ip_int = int(IPv4Address(ip))
            if lowest_ip_int is None or ip_int < lowest_ip_int:
                lowest_ip = ip
                lowest_ip_int = ip_int

    return lowest_ip  # 不写缓存, 等 olsrv2 可用后由周期性复检纠正


def _get_originator_from_olsrv2():
    """从 OLSRv2 查询本机真实 originator (router ID)

    查询 /olsrv2info json originator, 返回格式:
    {"originator": [{"originator": "x.x.x.x"}, {"originator": "x::x"}]}
    """
    ok, out, _ = run_sh(
        f"(echo '/olsrv2info json originator'; sleep 0.5) | nc {TELNET_HOST} {TELNET_PORT}")
    if not ok:
        return None
    try:
        data = json.loads(out[out.find("{"):])
        for entry in data.get("originator", []):
            originator = entry.get("originator", "")
            # 只取 IPv4 (包含 '.' 不含 ':')
            if originator and originator != "-" and "." in originator and ":" not in originator:
                return originator
    except (json.JSONDecodeError, ValueError):
        pass
    return None

# ============================================================
# NHDP JSON 查询
# ============================================================
def query_nhdp_json():
    """查询 /nhdpinfo json link, 返回解析后的 dict 或 None

    通过 nc 发送命令, 用 sleep 等待响应后断开。
    """
    cmd = f"(echo '/nhdpinfo json link'; sleep 0.5) | nc {TELNET_HOST} {TELNET_PORT}"
    try:
        r = subprocess.run(
            ["sh", "-c", cmd],
            capture_output=True, timeout=TELNET_TIMEOUT)
        output = r.stdout.decode("utf-8", errors="replace")
        # 找到第一个 '{' 开始解析
        idx = output.find("{")
        if idx < 0:
            log_warn("NHDP response contains no JSON")
            return None
        return json.loads(output[idx:])
    except subprocess.TimeoutExpired:
        log_warn("NHDP query timed out")
        return None
    except json.JSONDecodeError as e:
        log_warn("NHDP JSON parse error: %s", e)
        return None
    except FileNotFoundError:
        log_error("nc not found")
        return None
    except ConnectionRefusedError:
        log_warn("NHDP telnet not available (olsrd2 not running?)")
        return None

# ============================================================
# 邻居过滤
# ============================================================
def filter_neighbors(nhdp_data):
    """从 NHDP JSON 提取 symmetric 邻居

    返回: dict {neighbor_originator: {"if": iface, "link_bindto": ip}}
    """
    links = nhdp_data.get("link", [])
    active = {}

    for entry in links:
        # 必须是 symmetric
        if entry.get("link_status") != "symmetric":
            continue

        bindto = entry.get("link_bindto", "")
        iface = entry.get("if", "")

        # 排除 IPv6
        if ":" in bindto:
            continue

        # 排除隧道口
        if iface.startswith("tgre") or iface.startswith("tipip") or iface.startswith("t_"):
            continue

        # 排除 lo
        if iface == "lo":
            continue

        originator = entry.get("neighbor_originator", "")
        if not originator or originator == "-":
            continue

        # 如果链路地址是 link-local，改用 originator 作为隧道目标
        if bindto.startswith("169.254."):
            bindto = originator

        # 同一个 originator 可能在多个接口出现，只保留第一个（非隧道口）
        if originator not in active:
            active[originator] = {
                "if": iface,
                "link_bindto": bindto,
            }

    return active

# ============================================================
# 本地 IP 获取
# ============================================================
def get_local_ip_for_iface(ifname):
    """获取指定接口的最佳本地 IP"""
    ok, out, _ = run(["ip", "-4", "addr", "show", "dev", ifname])
    if not ok:
        return None

    # 提取所有 IPv4 地址
    ips = re.findall(r'inet\s+(\d+\.\d+\.\d+\.\d+)', out)

    # 优先级 1: 192.168.10.x (WAPI)
    for ip in ips:
        if ip.startswith("192.168.10."):
            return ip
    # 优先级 2: 10.x.x.x (下行/上行子网)
    for ip in ips:
        if ip.startswith("10.") and not ip.startswith("169.254."):
            return ip
    # 优先级 3: 任意非 link-local
    for ip in ips:
        if not ip.startswith("169.254."):
            return ip
    return None

# ============================================================
# /31 隧道 IP 确定性分配
# ============================================================
def get_tunnel_ips(local_originator, remote_originator):
    """两端独立调用, 得到相同的 /31 隧道 IP 对

    将两个 originator IP 转为 32 位整数, 排序后用 Szudzik 配对函数
    生成唯一 pair_id, 再映射到 10.254.0.0/16 隧道 IP 池。

    返回: (local_tun_ip, peer_tun_ip, subnet_cidr)
    """
    lo = int(IPv4Address(local_originator))
    ro = int(IPv4Address(remote_originator))

    a, b = min(lo, ro), max(lo, ro)

    # Szudzik 配对: (a,b) → 唯一整数 (a<b)
    # 用 Python 的任意精度整数, 不会溢出
    pair_id = a * a + a + b if a >= b else b * b + a

    # 取低 15 位 → 0~32767, 映射到 10.254.0.0/16 中
    pair_id = pair_id % 32768

    # pair_id → /31 子网
    base = pair_id * 2
    octet3 = (base >> 8) & 0xFF
    octet4 = base & 0xFF

    lower_ip = f"10.{TUNNEL_IP_POOL_OCTET3}.{octet3}.{octet4}"
    higher_ip = f"10.{TUNNEL_IP_POOL_OCTET3}.{octet3}.{octet4 + 1}"
    subnet = f"10.{TUNNEL_IP_POOL_OCTET3}.{octet3}.{octet4}/31"

    if lo < ro:
        return lower_ip, higher_ip, subnet
    else:
        return higher_ip, lower_ip, subnet

# ============================================================
# 隧道管理
# ============================================================
def get_next_tunnel_name():
    """扫描现有 tgre* 接口, 返回下一个可用隧道名"""
    max_idx = -1
    ok, out, _ = run(["ip", "link", "show"])
    if ok:
        for m in re.finditer(rf'{TUNNEL_PREFIX}(\d+)', out):
            idx = int(m.group(1))
            if idx > max_idx:
                max_idx = idx
    return f"{TUNNEL_PREFIX}{max_idx + 1}"

WAPI_AP_IP = "192.168.10.1"  # GW 的 WAPI AP 侧固定 IP

def should_skip_tunnel(local_phys_ip, peer_phys_ip, local_originator):
    """检查是否应跳过隧道创建

    规则: 两端都在 WAPI 子网时, 只有至少一方是 GW (192.168.10.1) 才允许。
    这防止 L2↔L2B 之间建立无物理链路的隧道。
    """
    try:
        local_in_wapi = IPv4Address(local_phys_ip) in WAPI_SUBNET
        peer_in_wapi = IPv4Address(peer_phys_ip) in WAPI_SUBNET
    except (ValueError, TypeError):
        return False

    if not (local_in_wapi and peer_in_wapi):
        return False  # 至少一方不在 WAPI, 正常

    # 两方都在 WAPI: 检查是否有 GW 参与
    if local_phys_ip == WAPI_AP_IP or peer_phys_ip == WAPI_AP_IP:
        return False  # GW 参与, 允许

    log_info("skip: both WAPI STA, no direct link (%s <-> %s)",
             local_phys_ip, peer_phys_ip)
    return True  # L2↔L2B, 禁止

def create_tunnel(peer_originator, neighbor_info, local_originator):
    """完整隧道创建链

    返回: TunnelInfo 或 None (失败/跳过时)
    """
    iface = neighbor_info["if"]
    peer_phys_ip = neighbor_info["link_bindto"]

    # 1. 获取本地物理 IP
    local_phys_ip = get_local_ip_for_iface(iface)
    if not local_phys_ip:
        log_warn("cannot get local IP on %s for %s", iface, peer_originator)
        return None

    # 2. 黑名单检查
    if should_skip_tunnel(local_phys_ip, peer_phys_ip, local_originator):
        return None

    # 3. 计算 /31 隧道 IP
    local_tun_ip, peer_tun_ip, subnet = get_tunnel_ips(
        local_originator, peer_originator)

    # 4. 生成隧道名
    tun_name = get_next_tunnel_name()

    log_info("NEW neighbor %s on %s -> creating %s (%s <-> %s)",
             peer_originator, iface, tun_name, local_tun_ip, peer_tun_ip)

    # 5. 创建 GRE 隧道
    ok, _, err = run([
        "ip", "tunnel", "add", tun_name, "mode", TUNNEL_MODE,
        "remote", peer_phys_ip, "local", local_phys_ip,
        "ttl", str(TUNNEL_TTL)
    ])
    if not ok:
        log_error("failed to create tunnel %s: %s", tun_name, err)
        return None

    # 6. 启用隧道
    run(["ip", "link", "set", tun_name, "up"])

    # 7. 分配 /31 IP
    ok, _, err = run(["ip", "addr", "add", f"{local_tun_ip}/31", "dev", tun_name])
    if not ok:
        log_error("failed to assign IP %s/31 to %s: %s", local_tun_ip, tun_name, err)
        # 清理已创建的隧道
        run(["ip", "link", "del", tun_name])
        return None

    # 8. 热添加到 NHDP
    ok, out, _ = run_sh(
        f"echo '/add_iface {tun_name}' | nc -w 1 {TELNET_HOST} {TELNET_PORT}")
    if ok and "Added" in out:
        log_info("/add_iface %s: OK", tun_name)
    else:
        log_warn("/add_iface %s: %s", tun_name, out or "no response")

    # 9. 添加 /32 路由 (防 OLSR 劫持)
    run(["ip", "route", "add", f"{peer_originator}/32", "dev", iface])

    return TunnelInfo(
        name=tun_name,
        local_tun_ip=local_tun_ip,
        peer_tun_ip=peer_tun_ip,
        peer_originator=peer_originator,
        peer_physical_ip=peer_phys_ip,
        iface=iface,
        miss_count=0,
    )

def remove_tunnel(tun_info):
    """完整隧道删除链"""
    log_info("DEL neighbor %s gone -> removing %s",
             tun_info.peer_originator, tun_info.name)

    # 1. 从 NHDP 热删除
    ok, out, _ = run_sh(
        f"echo '/del_iface {tun_info.name}' | nc -w 1 {TELNET_HOST} {TELNET_PORT}")
    if ok and "removed" in out.lower():
        log_info("/del_iface %s: OK", tun_info.name)
    else:
        # "cannot hot-remove" 或 "not found" 都跳过
        log_info("/del_iface %s: %s (continuing)", tun_info.name, out or "no response")

    # 2. 删除 /32 路由
    run(["ip", "route", "del", f"{tun_info.peer_originator}/32",
         "dev", tun_info.iface])

    # 3. 删除隧道
    run(["ip", "link", "del", tun_info.name])

# ============================================================
# 启动恢复
# ============================================================
def scan_existing_tunnels(local_originator):
    """启动时扫描现有 tgre* 隧道, 恢复状态

    返回: dict {peer_originator: TunnelInfo}
    """
    recovered = {}
    ok, out, _ = run(["ip", "tunnel", "show"])
    if not ok:
        return recovered

    # 解析每个 GRE 隧道
    for m in re.finditer(
            rf'^{TUNNEL_PREFIX}(\d+):.*?remote\s+([0-9.]+).*?local\s+([0-9.]+)',
            out, re.MULTILINE):
        tun_idx = m.group(1)
        tun_name = f"{TUNNEL_PREFIX}{tun_idx}"
        remote_ip = m.group(2)
        local_ip = m.group(3)

        # 获取隧道上的 /31 IP
        ok_ip, ip_out, _ = run(["ip", "-4", "addr", "show", "dev", tun_name])
        if not ok_ip:
            continue
        ip_match = re.search(r'inet\s+(\d+\.\d+\.\d+\.\d+)/(\d+)', ip_out)
        if not ip_match:
            continue
        tun_ip = ip_match.group(1)

        # 从 /32 路由反查 peer_originator
        peer_originator = None
        ok_rt, rt_out, _ = run(["ip", "route", "show", "dev", tun_name])
        if ok_rt:
            for rm in re.finditer(
                    rf'^({ORIGINATOR_PREFIX}\d+)\s+', rt_out, re.MULTILINE):
                candidate = rm.group(1)
                if candidate != local_originator:
                    peer_originator = candidate
                    break

        if not peer_originator:
            log_warn("tunnel %s has no /32 route, can't identify peer, skipping",
                     tun_name)
            continue

        # 确定对端的隧道 IP (/31 中不是本机的那一个)
        peer_tun_ip = None
        # /31 只有 2 个地址, 根据 local_tun_ip 的末位判断
        last_octet = int(tun_ip.rsplit(".", 1)[1])
        if last_octet % 2 == 0:  # 偶数 → 低地址
            # peer 是高地址
            parts = tun_ip.rsplit(".", 1)
            peer_tun_ip = f"{parts[0]}.{last_octet + 1}"
        else:  # 奇数 → 高地址
            parts = tun_ip.rsplit(".", 1)
            peer_tun_ip = f"{parts[0]}.{last_octet - 1}"

        # 推断物理接口 (从 local tunnel IP 的 remote 找)
        # 简化: 从 remote_ip 所在子网找对应的本地接口
        iface = find_iface_for_ip(local_ip)

        recovered[peer_originator] = TunnelInfo(
            name=tun_name,
            local_tun_ip=tun_ip,
            peer_tun_ip=peer_tun_ip,
            peer_originator=peer_originator,
            peer_physical_ip=remote_ip,
            iface=iface or "unknown",
            miss_count=0,
        )

        # 补加缺失的 /32 路由
        ensure_route(peer_originator, iface or tun_name)

        log_info("recovered tunnel: %s -> %s (%s)", tun_name, peer_originator, tun_ip)

    return recovered

def find_iface_for_ip(local_ip):
    """根据 IP 找到对应的接口名"""
    ok, out, _ = run(["ip", "-4", "addr", "show"])
    if not ok:
        return None
    # 找到包含该 IP 的接口
    for m in re.finditer(r'^\d+:\s+(\S+):', out, re.MULTILINE):
        iface = m.group(1)
        if iface == "lo":
            continue
        ok2, out2, _ = run(["ip", "-4", "addr", "show", "dev", iface])
        if ok2 and local_ip in out2:
            return iface
    return None

def ensure_route(peer_originator, dev_name):
    """确保存在到 peer_originator 的 /32 路由"""
    ok, out, _ = run(["ip", "route", "show", f"{peer_originator}/32"])
    if ok and out:
        return  # 已存在
    ok, _, _ = run(["ip", "route", "add", f"{peer_originator}/32", "dev", dev_name])
    if ok:
        log_info("ROUTE add %s/32 dev %s", peer_originator, dev_name)

# ============================================================
# TCP 拥塞控制
# ============================================================
def setup_tcp_cc():
    """配置 TCP 拥塞控制为 BBR + fq qdisc"""
    run(["sysctl", "-w", "net.core.default_qdisc=fq"])
    ok, _, _ = run(["sysctl", "-w", "net.ipv4.tcp_congestion_control=bbr"])
    if ok:
        log_info("TCP CC: BBR + fq")
    else:
        # 回退 CUBIC
        run(["sysctl", "-w", "net.ipv4.tcp_congestion_control=cubic"])
        log_info("TCP CC: CUBIC (BBR not available)")

# ============================================================
# 下行口配置
# ============================================================
def _persist_iface_stanza(iface, ip, prefix):
    """幂等写入 /etc/network/interfaces"""
    try:
        with open("/etc/network/interfaces") as f:
            content = f.read()
    except FileNotFoundError:
        content = ""

    if f"iface {iface} inet static" in content:
        log_info("%s already in /etc/network/interfaces, skip", iface)
        return

    mask = str(IPv4Network(f"0.0.0.0/{prefix}").netmask)
    stanza = f"""

auto {iface}
iface {iface} inet static
    address {ip}
    netmask {mask}
"""
    try:
        with open("/etc/network/interfaces", "a") as f:
            f.write(stanza)
        log_info("persisted %s to /etc/network/interfaces", iface)
    except OSError as e:
        log_warn("write /etc/network/interfaces failed: %s", e)


def setup_downlink():
    """配置下行口

    从 /etc/gre-meshd-downlink 读取配置 (格式: eth0=10.0.0.1/24),
    无配置文件则跳过 (GW 不需要下行口, 不创建此文件即可)。包括:
    0. 删除 dummy0 黑洞接口 (干扰默认路由)
    1. 配置 IP 并持久化到 /etc/network/interfaces
    2. 删除 169.254 link-local 地址 (避免干扰 NHDP)
    3. 确保 dnsmasq 运行
    4. 在 dhcpcd.conf 中 deny downlink 接口, 防止 IPv4LL
    """
    # 0. 删除 dummy0 (黑洞接口, 会生成错误的默认路由)
    run(["ip", "link", "del", "dummy0"])

    try:
        with open(DOWNLINK_CONF) as f:
            line = f.read().strip()
    except FileNotFoundError:
        return

    m = re.match(r'^(\S+)=(\d+\.\d+\.\d+\.\d+)/(\d+)$', line)
    if not m:
        log_warn("invalid downlink config: %s", line)
        return

    iface = m.group(1)
    ip = m.group(2)
    prefix = m.group(3)

    log_info("setting up downlink: %s %s/%s", iface, ip, prefix)

    # 1. 配置 IP
    ok, out, _ = run(["ip", "-4", "addr", "show", "dev", iface])
    if ok and f"{ip}/{prefix}" in out:
        log_info("downlink %s already configured, skip", iface)
    else:
        # 清除旧的非 link-local 地址
        if ok:
            for old_ip in re.findall(r'inet\s+(\d+\.\d+\.\d+\.\d+/\d+)', out):
                if not old_ip.startswith("169.254."):
                    run(["ip", "addr", "del", old_ip, "dev", iface])
        ok, _, err = run(["ip", "addr", "add", f"{ip}/{prefix}", "dev", iface])
        if not ok:
            log_error("failed to set %s IP: %s", iface, err)
            return
        _persist_iface_stanza(iface, ip, prefix)

    # 2. 删除 169.254 link-local 地址
    ok, out, _ = run(["ip", "-4", "addr", "show", "dev", iface])
    if ok:
        for link_local in re.findall(r'inet\s+(169\.254\.\d+\.\d+)/\d+', out):
            run(["ip", "addr", "del", f"{link_local}/16", "dev", iface])
            log_info("removed link-local %s from %s", link_local, iface)

    # 3. 确保 dnsmasq 运行
    ok, out, _ = run_sh("pgrep -x dnsmasq")
    if ok and out.strip():
        log_info("dnsmasq already running")
    else:
        ok, _, _ = run_sh("systemctl start dnsmasq 2>/dev/null || dnsmasq")
        if ok:
            log_info("dnsmasq started")
        else:
            log_warn("dnsmasq start failed")

    # 4. 在 dhcpcd.conf 中 deny downlink 接口, 防止 IPv4LL 分配 169.254
    deny_rule = f"denyinterfaces {iface}"
    ok, out, _ = run_sh("cat /etc/dhcpcd.conf 2>/dev/null")
    if ok and deny_rule not in out:
        run_sh(f"echo '{deny_rule}' >> /etc/dhcpcd.conf")
        run_sh("killall dhcpcd 2>/dev/null; dhcpcd")
        log_info("dhcpcd: added %s, restarted", deny_rule)

# ============================================================
# dhcpcd.conf 修复
# ============================================================
def fix_dhcpcd_config():
    """检查并修复 dhcpcd 配置

    添加 noipv4ll 抑制 dhcpcd 的 IPv4LL 行为 (内核仍可能生成,
    C patch 在 OS 层额外过滤)。清理残留的 169.254 地址和旧租约后
    重启 dhcpcd, 确保每个接口只有一个干净租约。
    """
    conf = "/etc/dhcpcd.conf"
    try:
        with open(conf) as f:
            content = f.read()
    except FileNotFoundError:
        return

    need_restart = False

    # 添加 noipv4ll (抑制 dhcpcd 自身的 IPv4LL)
    if "noipv4ll" not in content:
        content += "\nnoipv4ll\n"
        log_info("dhcpcd.conf: added noipv4ll")
        need_restart = True

    if need_restart:
        try:
            with open(conf, "w") as f:
                f.write(content)
        except OSError:
            log_warn("failed to write %s", conf)

    # 清理 169.254 地址 + 旧租约 + 重启 dhcpcd
    ok, out, _ = run(["ip", "-4", "addr", "show"])
    has_linklocal = False
    if ok:
        current_iface = None
        for line in out.splitlines():
            m = re.match(r'^\d+:\s+(\S+):', line)
            if m:
                current_iface = m.group(1)
                continue
            m = re.search(r'inet\s+(169\.254\.\d+\.\d+)', line)
            if m and current_iface:
                run(["ip", "addr", "del", f"{m.group(1)}/16",
                     "dev", current_iface])
                has_linklocal = True

    if need_restart or has_linklocal:
        run_sh("killall dhcpcd 2>/dev/null; sleep 1; "
               "rm -f /var/lib/dhcpcd/*.lease; dhcpcd")
        log_info("dhcpcd restarted")

# ============================================================
# 主循环
# ============================================================
should_exit = False

def signal_handler(sig, frame):
    global should_exit
    log_info("received signal %d, shutting down...", sig)
    should_exit = True

def cleanup_all(known_tunnels):
    """清理所有受管理的隧道"""
    for originator, tun_info in list(known_tunnels.items()):
        remove_tunnel(tun_info)
        del known_tunnels[originator]

def main_loop():
    global should_exit

    # === 初始化 ===
    local_originator = get_local_originator()
    if not local_originator:
        log_error("cannot determine local originator, exiting")
        sys.exit(1)
    log_info("gre-meshd starting, local originator: %s", local_originator)

    # 配置 TCP CC
    setup_tcp_cc()

    # 修复 dhcpcd.conf
    fix_dhcpcd_config()

    # 配置下行口
    setup_downlink()

    # 启动恢复
    known_tunnels = scan_existing_tunnels(local_originator)
    log_info("startup recovery: %d tunnel(s) found", len(known_tunnels))

    # 注册信号处理
    signal.signal(signal.SIGTERM, signal_handler)
    signal.signal(signal.SIGINT, signal_handler)

    # === 主循环 ===
    poll_count = 0
    while not should_exit:
        try:
            # 周期性复检 originator (每 10 个周期 ≈ 20s)
            # 处理 olsrd2 冷启动滞后于 gre-meshd 的场景
            if poll_count % 10 == 0:
                olsrv2_originator = _get_originator_from_olsrv2()
                if olsrv2_originator and olsrv2_originator != local_originator:
                    log_info("originator corrected: %s -> %s",
                             local_originator, olsrv2_originator)
                    local_originator = olsrv2_originator
                    _write_originator_cache(local_originator)

            nhdp_data = query_nhdp_json()
            if nhdp_data is None:
                time.sleep(POLL_INTERVAL)
                poll_count += 1
                continue

            active = filter_neighbors(nhdp_data)

            # 处理新增/已有邻居
            for originator, info in active.items():
                if originator in known_tunnels:
                    # 已有隧道: 重置丢失计数, 检查 IP 变化
                    tun = known_tunnels[originator]
                    tun = tun._replace(miss_count=0)
                    if tun.peer_physical_ip != info["link_bindto"]:
                        log_info("peer %s IP changed: %s -> %s",
                                 originator, tun.peer_physical_ip, info["link_bindto"])
                        remove_tunnel(tun)
                        del known_tunnels[originator]
                        new_tun = create_tunnel(originator, info, local_originator)
                        if new_tun:
                            known_tunnels[originator] = new_tun
                    else:
                        known_tunnels[originator] = tun
                else:
                    # 新邻居
                    new_tun = create_tunnel(originator, info, local_originator)
                    if new_tun:
                        known_tunnels[originator] = new_tun

            # 处理丢失邻居
            for originator in list(known_tunnels.keys()):
                if originator not in active:
                    tun = known_tunnels[originator]
                    new_miss = tun.miss_count + 1
                    if new_miss >= MISS_COUNT_LIMIT:
                        remove_tunnel(tun)
                        del known_tunnels[originator]
                    else:
                        known_tunnels[originator] = tun._replace(miss_count=new_miss)

        except Exception as e:
            log_error("poll cycle error: %s", e, exc_info=True)

        # 等待下一轮 (可中断)
        for _ in range(int(POLL_INTERVAL * 10)):
            if should_exit:
                break
            time.sleep(0.1)
        poll_count += 1

    # === 退出清理 ===
    log_info("cleaning up %d tunnel(s)...", len(known_tunnels))
    cleanup_all(known_tunnels)
    log_info("gre-meshd stopped")

# ============================================================
# CLI
# ============================================================
def main():
    import argparse
    parser = argparse.ArgumentParser(description="GRE Tunnel Manager for OLSRv2 Mesh")
    parser.add_argument("--debug", action="store_true", help="also log to stderr")
    parser.add_argument("--once", action="store_true",
                        help="run one poll cycle and exit (for testing)")
    args = parser.parse_args()

    if args.debug:
        # 同时输出到 stderr
        import logging
        logging.basicConfig(
            level=logging.DEBUG,
            format="gre-meshd: %(message)s",
            stream=sys.stderr,
        )
        # 覆盖 syslog 函数, 同时输出到 stderr
        global log_info, log_warn, log_error
        _info, _warn, _err = log_info, log_warn, log_error
        def _dual_info(msg, *a):
            _info(msg, *a)
            print(f"INFO: {msg % a if a else msg}", file=sys.stderr)
        def _dual_warn(msg, *a):
            _warn(msg, *a)
            print(f"WARN: {msg % a if a else msg}", file=sys.stderr)
        def _dual_err(msg, *a):
            _err(msg, *a)
            print(f"ERROR: {msg % a if a else msg}", file=sys.stderr)
        log_info, log_warn, log_error = _dual_info, _dual_warn, _dual_err

    if args.once:
        # 单次运行模式
        local_originator = get_local_originator()
        if not local_originator:
            print("ERROR: cannot determine local originator", file=sys.stderr)
            sys.exit(1)
        nhdp_data = query_nhdp_json()
        if nhdp_data:
            active = filter_neighbors(nhdp_data)
            print(f"Active symmetric neighbors: {len(active)}")
            for originator, info in active.items():
                print(f"  {originator} on {info['if']} ({info['link_bindto']})")
                local_tun, peer_tun, subnet = get_tunnel_ips(
                    local_originator, originator)
                print(f"    tunnel IP: {local_tun}/31 <-> {peer_tun}")
        else:
            print("NHDP not available", file=sys.stderr)
            sys.exit(1)
        return

    main_loop()

if __name__ == "__main__":
    main()
