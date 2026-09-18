#!/usr/bin/env python3
"""Discover the gateway management IPv4 address through its serial console."""

from __future__ import annotations

import argparse
import fcntl
import glob
import ipaddress
import os
import queue
import re
import select
import sys
import termios
import threading
import time
from pathlib import Path


BEGIN_MARKER = "__OLSRD2_GW_IP_BEGIN__"
END_MARKER = "__OLSRD2_GW_IP_END__"
IP_LINE_RE = re.compile(r"\binet\s+(\d{1,3}(?:\.\d{1,3}){3})/\d+\b")
IFACE_RE = re.compile(r"^[A-Za-z0-9_.:-]+$")


def extract_ip(transcript: str, network: ipaddress.IPv4Network | None) -> str | None:
    """Extract a valid IPv4 address from a completed marked command block."""
    start = 0
    while True:
        begin = transcript.find(BEGIN_MARKER, start)
        if begin < 0:
            return None
        end = transcript.find(END_MARKER, begin + len(BEGIN_MARKER))
        if end < 0:
            return None
        block = transcript[begin + len(BEGIN_MARKER) : end]
        for match in IP_LINE_RE.finditer(block):
            try:
                address = ipaddress.IPv4Address(match.group(1))
            except ipaddress.AddressValueError:
                continue
            if address.is_loopback or address.is_link_local or address.is_multicast or address.is_unspecified:
                continue
            if network is None or address in network:
                return str(address)
        start = end + len(END_MARKER)


def serial_candidates(spec: str) -> list[str]:
    if spec != "auto":
        return [spec]

    paths: list[str] = []
    for pattern in ("/dev/serial/by-id/*", "/dev/ttyUSB*", "/dev/ttyACM*"):
        paths.extend(sorted(glob.glob(pattern)))

    unique: list[str] = []
    real_paths: set[str] = set()
    for path in paths:
        real = os.path.realpath(path)
        if real in real_paths:
            continue
        real_paths.add(real)
        unique.append(path)
    return unique


def configure_serial(fd: int, baud: int) -> None:
    baud_attr = getattr(termios, f"B{baud}", None)
    if baud_attr is None:
        raise ValueError(f"unsupported baud rate: {baud}")

    attrs = termios.tcgetattr(fd)
    attrs[0] = termios.IGNPAR
    attrs[1] = 0
    attrs[2] = baud_attr | termios.CS8 | termios.CLOCAL | termios.CREAD
    attrs[2] &= ~(termios.PARENB | termios.CSTOPB)
    if hasattr(termios, "CRTSCTS"):
        attrs[2] &= ~termios.CRTSCTS
    attrs[3] = 0
    attrs[4] = baud_attr
    attrs[5] = baud_attr
    attrs[6][termios.VMIN] = 0
    attrs[6][termios.VTIME] = 0
    termios.tcsetattr(fd, termios.TCSANOW, attrs)
    termios.tcflush(fd, termios.TCIOFLUSH)


def write_line(fd: int, value: str) -> None:
    os.write(fd, value.encode("utf-8") + b"\r")


def query_command(interface: str) -> str:
    if not IFACE_RE.fullmatch(interface):
        raise ValueError(f"invalid interface name: {interface!r}")
    return (
        f"printf '{BEGIN_MARKER}\\n'; "
        f"ip -4 -o addr show dev {interface} scope global 2>/dev/null; "
        f"printf '{END_MARKER}\\n'"
    )


def discover_on_port(
    port: str,
    *,
    baud: int,
    timeout: float,
    interval: float,
    interface: str,
    username: str,
    password: str,
    network: ipaddress.IPv4Network | None,
    stop: threading.Event,
) -> str | None:
    fd = os.open(port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        configure_serial(fd, baud)
        command = query_command(interface)
        deadline = time.monotonic() + timeout
        next_query = 0.0
        last_login = 0.0
        last_password = 0.0
        transcript = ""
        os.write(fd, b"\r")

        while time.monotonic() < deadline and not stop.is_set():
            readable, _, _ = select.select([fd], [], [], 0.25)
            if readable:
                try:
                    chunk = os.read(fd, 4096)
                except BlockingIOError:
                    chunk = b""
                if chunk:
                    transcript = (transcript + chunk.decode("utf-8", "ignore"))[-65536:]
                    address = extract_ip(transcript, network)
                    if address:
                        return address

            now = time.monotonic()
            tail = transcript[-512:].lower()
            if re.search(r"(?:^|[\r\n])[^\r\n]*login:\s*$", tail) and now - last_login >= 1.0:
                write_line(fd, username)
                last_login = now
                continue
            if re.search(r"password:\s*$", tail) and now - last_password >= 1.0:
                write_line(fd, password)
                last_password = now
                continue
            if now >= next_query:
                write_line(fd, command)
                next_query = now + interval
        return None
    finally:
        os.close(fd)


def discover(args: argparse.Namespace) -> tuple[str, str]:
    network = ipaddress.ip_network(args.network, strict=False) if args.network else None
    if network is not None and not isinstance(network, ipaddress.IPv4Network):
        raise ValueError("management network must be IPv4")

    stop = threading.Event()
    results: queue.Queue[tuple[str, str | None, Exception | None]] = queue.Queue()
    deadline = time.monotonic() + args.timeout
    started_ports: set[str] = set()
    active_workers = 0
    errors: list[str] = []

    def worker(port: str, worker_timeout: float) -> None:
        try:
            address = discover_on_port(
                port,
                baud=args.baud,
                timeout=worker_timeout,
                interval=args.interval,
                interface=args.interface,
                username=args.username,
                password=args.password,
                network=network,
                stop=stop,
            )
            results.put((port, address, None))
        except Exception as exc:  # report each unavailable candidate, then continue
            results.put((port, None, exc))

    # USB serial adapters enumerate one by one after a hub or the whole system
    # powers up. Keep rescanning during the complete timeout instead of taking
    # a one-time snapshot when the first ttyUSB add event starts this helper.
    while time.monotonic() < deadline:
        now = time.monotonic()
        for port in serial_candidates(args.port):
            real_port = os.path.realpath(port)
            if real_port in started_ports:
                continue
            started_ports.add(real_port)
            worker_timeout = max(0.1, deadline - now)
            thread = threading.Thread(
                target=worker,
                args=(port, worker_timeout),
                daemon=True,
            )
            thread.start()
            active_workers += 1

        try:
            port, address, error = results.get(
                timeout=min(0.5, max(0.01, deadline - time.monotonic()))
            )
        except queue.Empty:
            continue
        active_workers -= 1
        if address:
            stop.set()
            return address, port
        if error:
            errors.append(f"{port}: {error}")

        # An explicit port cannot appear under another path. If its only
        # worker has finished, return its error without waiting pointlessly.
        if args.port != "auto" and active_workers == 0:
            break

    stop.set()
    detail = "; ".join(errors)
    suffix = f" ({detail})" if detail else ""
    if not started_ports:
        raise RuntimeError(
            "no serial ports found before timeout "
            "(expected /dev/ttyUSB* or /dev/ttyACM*)"
        )
    raise RuntimeError(f"gateway IP was not found before timeout{suffix}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default="auto", help="serial device or 'auto' (default: auto)")
    parser.add_argument("--baud", type=int, default=1500000, help="serial baud rate (default: 1500000 for RK3568)")
    parser.add_argument("--timeout", type=float, default=90, help="total polling time in seconds")
    parser.add_argument("--interval", type=float, default=2, help="query interval in seconds")
    parser.add_argument("--interface", default="eth1", help="GW management interface (default: eth1)")
    parser.add_argument("--network", default="172.30.154.0/24", help="accepted management subnet; empty accepts any")
    parser.add_argument("--username", default=os.environ.get("GW_SERIAL_USER", "cat"))
    parser.add_argument("--password", default=os.environ.get("GW_SERIAL_PASS", ""))
    args = parser.parse_args()
    if args.timeout <= 0 or args.interval <= 0:
        parser.error("timeout and interval must be positive")
    return args


def main() -> int:
    try:
        address, port = discover(parse_args())
    except (OSError, RuntimeError, ValueError) as exc:
        print(f"discover-gw-ip: {exc}", file=sys.stderr)
        return 1
    print(f"discover-gw-ip: found {address} via {port}", file=sys.stderr)
    print(address)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
