#!/usr/bin/env python3

import importlib.util
import ipaddress
import os
import pty
import select
import threading
import time
import unittest
from argparse import Namespace
from pathlib import Path
from unittest import mock


SCRIPT = Path(__file__).with_name("discover-gw-ip.py")
SPEC = importlib.util.spec_from_file_location("discover_gw_ip", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


class ExtractIPTests(unittest.TestCase):
    def test_extracts_management_ip_from_marked_ip_output(self):
        transcript = f"""
root@gw:~# echo command
{MODULE.BEGIN_MARKER}
3: eth1    inet 172.30.154.222/24 brd 172.30.154.255 scope global eth1
{MODULE.END_MARKER}
"""
        network = ipaddress.ip_network("172.30.154.0/24")
        self.assertEqual(MODULE.extract_ip(transcript, network), "172.30.154.222")

    def test_ignores_echoed_empty_block_and_wrong_subnet(self):
        transcript = f"""
printf '{MODULE.BEGIN_MARKER}\\n'; ip command; printf '{MODULE.END_MARKER}\\n'
{MODULE.BEGIN_MARKER}
3: eth1    inet 192.168.10.193/24 scope global eth1
{MODULE.END_MARKER}
"""
        network = ipaddress.ip_network("172.30.154.0/24")
        self.assertIsNone(MODULE.extract_ip(transcript, network))

    def test_requires_end_marker(self):
        transcript = f"{MODULE.BEGIN_MARKER}\n3: eth1 inet 172.30.154.31/24"
        self.assertIsNone(MODULE.extract_ip(transcript, None))


class SerialPollingTests(unittest.TestCase):
    def test_logs_in_and_queries_management_interface(self):
        master_fd, slave_fd = pty.openpty()
        slave_path = os.ttyname(slave_fd)
        stop = threading.Event()

        def fake_console():
            os.write(master_fd, b"LubanCat login: ")
            pending = b""
            logged_in = False
            username_ok = False
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline and not stop.is_set():
                ready, _, _ = select.select([master_fd], [], [], 0.2)
                if not ready:
                    continue
                try:
                    pending += os.read(master_fd, 4096)
                except OSError:
                    return
                while b"\r" in pending:
                    raw, pending = pending.split(b"\r", 1)
                    line = raw.replace(b"\n", b"").decode("utf-8", "ignore").strip()
                    if not line:
                        continue
                    if not logged_in:
                        if not username_ok and line == "cat":
                            username_ok = True
                            os.write(master_fd, b"Password: ")
                        elif username_ok and line == "temppwd":
                            logged_in = True
                            os.write(master_fd, b"\r\ncat@gw:~$ ")
                        else:
                            username_ok = False
                            os.write(master_fd, b"\r\nLogin incorrect\r\nLubanCat login: ")
                    elif "ip -4 -o addr show dev eth1" in line:
                        response = (
                            f"\r\n{MODULE.BEGIN_MARKER}\r\n"
                            "3: eth1    inet 172.30.154.77/24 scope global eth1\r\n"
                            f"{MODULE.END_MARKER}\r\ncat@gw:~$ "
                        )
                        os.write(master_fd, response.encode())

        thread = threading.Thread(target=fake_console, daemon=True)
        thread.start()
        try:
            address = MODULE.discover_on_port(
                slave_path,
                baud=115200,
                timeout=5,
                interval=0.25,
                interface="eth1",
                username="cat",
                password="temppwd",
                network=ipaddress.ip_network("172.30.154.0/24"),
                stop=stop,
            )
        finally:
            stop.set()
            os.close(slave_fd)
            os.close(master_fd)
            thread.join(timeout=1)
        self.assertEqual(address, "172.30.154.77")

    def test_auto_mode_detects_port_that_appears_after_start(self):
        scan_count = 0

        def candidates(_spec):
            nonlocal scan_count
            scan_count += 1
            return [] if scan_count < 3 else ["/dev/ttyUSB-late"]

        def discover_late_port(port, **_kwargs):
            self.assertEqual(port, "/dev/ttyUSB-late")
            return "172.30.154.88"

        args = Namespace(
            port="auto",
            baud=115200,
            timeout=4,
            interval=0.1,
            interface="eth1",
            username="cat",
            password="temppwd",
            network="172.30.154.0/24",
        )
        with mock.patch.object(MODULE, "serial_candidates", side_effect=candidates):
            with mock.patch.object(MODULE, "discover_on_port", side_effect=discover_late_port):
                address, port = MODULE.discover(args)
        self.assertEqual(address, "172.30.154.88")
        self.assertEqual(port, "/dev/ttyUSB-late")


if __name__ == "__main__":
    unittest.main()
