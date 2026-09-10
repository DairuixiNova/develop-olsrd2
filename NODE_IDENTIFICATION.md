# Fixed Topology Node Identification

Use the MAC-address suffix as the authoritative identity before deploying or
running commands. USB port, ADB transport ID, and IP addresses are auxiliary
signals only and may change after reconnection or network reconfiguration.

| Role | Authoritative MAC suffix | Current ADB selector | Current eth0 IPv4 |
| --- | --- | --- | --- |
| L2A | `09:a3` | `usb:3-4.2` | `10.0.0.1` |
| L2B | `9f:2f` | `usb:3-4.3` | `10.0.1.1` |
| L3 | `d1:8f` | `usb:3-4.1` | `10.0.2.1` |

## Fixed AP and STA Relationships

| Node | Interface | Required AP SSID |
| --- | --- | --- |
| GW | eth0 | `B0851G-5G` AP (wired uplink) |
| L2A | eth1 | `B0851G-5G` |
| L2B | eth1 | `B0851G-5G` |
| L3 | eth1 | `WAPI-AP_7151_5G` (L2A AP) |
| L3 | eth2 | `TP-LINK_3106_5G` (L2B AP) |

L3's own AP SSID is `TP-LINK_3107_5G`. Before deployment verification,
confirm each STA is associated with the AP in this table. Do not treat a
carrier-up Ethernet/CPE port as proof of the required wireless association.

## Pre-deployment verification

For each selected ADB device, verify the suffix before making changes:

```sh
adb -s usb:3-4.2 shell "ip link show eth0 | awk '/link\\/ether/ {print \\$2}'"
```

The complete MAC addresses observed on 2026-09-10 were:

| Role | eth0 MAC | eth1 MAC |
| --- | --- | --- |
| L2A | `02:00:66:7c:09:a3` | `12:00:66:7c:09:a3` |
| L2B | `02:00:2d:33:9f:2f` | `12:00:2d:33:9f:2f` |
| L3 | `02:00:ff:90:d1:8f` | `12:00:ff:90:d1:8f` |
