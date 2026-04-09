#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import tkinter as tk
from tkinter import ttk, messagebox, filedialog
import string
import os
import json

# ---------- 常量（把宏替换为具体值） ----------
WIFI_FRAME_START = 0xFF

CONTROL_SERVICE = 0x01
CHAT_SERVICE = 0x02
DATA_SERVICE = 0x03
WAPI_SERVICE = 0x04

CONTROL_REQUEST = 0x01
CONTROL_RESPONSE = 0x02

CHAT_SEND = 0x01
CHAT_RECEIVE = 0x02

DATA_UPLOAD = 0x01
DATA_UPLOAD_EMG = 0x02

WAPI_SEND = 0x01
WAPI_RECEIVE = 0x02

#20260318新增：WAPI保留字段长度定义（8+8+4）
WAPI_LINUX_RESERVED_LEN = 8
WAPI_STM32_RESERVED_LEN = 8
WAPI_CHECK_RESERVED_LEN = 4
WAPI_RESERVED_TOTAL_LEN = WAPI_LINUX_RESERVED_LEN + WAPI_STM32_RESERVED_LEN + WAPI_CHECK_RESERVED_LEN
WAPI_MAX_DATA_LEN = 280


# 映射表
SERVICE_MAP = {
    'CONTROL': CONTROL_SERVICE,
    'CHAT': CHAT_SERVICE,
    'DATA': DATA_SERVICE,
    'WAPI': WAPI_SERVICE,
}

MSG_MAP = {
    CONTROL_SERVICE: {'REQUEST': CONTROL_REQUEST, 'RESPONSE': CONTROL_RESPONSE},
    CHAT_SERVICE:    {'SEND': CHAT_SEND, 'RECEIVE': CHAT_RECEIVE},
    DATA_SERVICE:    {'UPLOAD': DATA_UPLOAD, 'UPLOAD_EMG' : DATA_UPLOAD_EMG},
    #20260318新增：WAPI新协议已移除msg_type，UI中仅保留占位项
    WAPI_SERVICE:    {'DATA': 0x00},
}

# ---------- 帮助函数 ----------
def parse_buffer_string(s: str) -> bytes:
    ba = bytearray()
    i = 0
    L = len(s)
    while i < L:
        ch = s[i]
        if ch == '\\' and i + 1 < L:
            nxt = s[i+1]
            if nxt == 'r':
                ba.append(0x0D); i += 2
            elif nxt == 'n':
                ba.append(0x0A); i += 2
            elif nxt == 't':
                ba.append(0x09); i += 2
            elif nxt == '\\':
                ba.append(ord('\\')); i += 2
            elif nxt == '0':
                ba.append(0); i += 2
            elif nxt == 'x':
                if i + 3 < L and all(c in string.hexdigits for c in s[i+2:i+4]):
                    byte = int(s[i+2:i+4], 16)
                    ba.append(byte)
                    i += 4
                else:
                    ba.append(ord('x'))
                    i += 2
            else:
                # 未知转义，按字面插入后续字符（UTF-8）
                ba.extend(nxt.encode('utf-8'))
                i += 2
        else:
            ba.extend(ch.encode('utf-8'))
            i += 1
    return bytes(ba)

def bytes_to_hex_spaced(b: bytes) -> str:
    return ' '.join(f"{x:02X}" for x in b)


def parse_ap_address(s: str):
    """Parse an AP address in the form 'A.B' or a single integer.
    Return (low_byte, high_byte) where each is 0-255.
    Example: '71.48' -> (0x47, 0x30) because 71 decimal = 0x47, 48 decimal = 0x30.
    """
    s = (s or '').strip()
    if not s:
        return (0, 0)
    parts = s.split('.')
    try:
        if len(parts) == 2:
            low = int(parts[0], 0) & 0xFF
            high = int(parts[1], 0) & 0xFF
        else:
            low = int(parts[0], 0) & 0xFF
            high = 0
        return (low, high)
    except Exception:
        raise ValueError(f"Invalid AP address format: '{s}'")


# Settings file path
SETTINGS_FILE = os.path.join(os.path.dirname(__file__), 'wifi_frame_settings.json')


def parse_sta_field(s: str) -> int:
    """Parse STA ID field.
    Rules:
    - empty -> 0
    - hex starting with 0x -> parse hex
    - single digit '0'-'9' -> use ASCII code (e.g. '1' -> 0x31)
    - multi-digit all digits -> parse as integer
    - otherwise take first character's ASCII code
    """
    t = (s or '').strip()
    if t == '':
        return 0
    # hex
    if t.lower().startswith('0x'):
        try:
            return int(t, 16) & 0xFF
        except Exception:
            raise ValueError(f"Invalid hex STA ID: '{s}'")
    # all digits
    if t.isdigit():
        if len(t) == 1:
            return ord(t) & 0xFF
        try:
            return int(t, 10) & 0xFF
        except Exception:
            raise ValueError(f"Invalid numeric STA ID: '{s}'")
    # fallback: use first character's ASCII
    return ord(t[0]) & 0xFF


def parse_byte_sequence(s: str) -> bytes:
    """Parse bytes from either escaped text (\\xHH etc.) or token list like '01 02,0x03'."""
    t = (s or '').strip()
    if t == '':
        return b''
    if (' ' in t) or (',' in t):
        tokens = [x for x in t.replace(',', ' ').split(' ') if x]
        out = bytearray()
        for tk in tokens:
            try:
                val = int(tk, 0)
            except Exception:
                if len(tk) <= 2 and all(c in string.hexdigits for c in tk):
                    val = int(tk, 16)
                else:
                    raise ValueError(f"Invalid byte token: '{tk}'")
            #20260320新增：拒绝超出1字节范围的输入，避免静默截断
            if val < 0 or val > 0xFF:
                raise ValueError(f"Byte token out of range (0-255): '{tk}'")
            out.append(val)
        return bytes(out)
    return parse_buffer_string(t)


def looks_like_byte_tokens(s: str) -> bool:
    """Heuristically detect tokenized byte input like '01 02 0x03,4'."""
    t = (s or '').strip()
    if t == '':
        return False
    if (' ' not in t) and (',' not in t):
        return False
    tokens = [x for x in t.replace(',', ' ').split(' ') if x]
    if not tokens:
        return False
    for tk in tokens:
        # accept decimal / 0xNN / plain hex NN
        try:
            int(tk, 0)
            continue
        except Exception:
            pass
        if len(tk) <= 2 and all(c in string.hexdigits for c in tk):
            continue
        return False
    return True


def parse_payload_flexible(s: str) -> bytes:
    """Parse payload by auto mode:
    - token-like input -> bytes tokens
    - otherwise -> escaped/plain text parser
    """
    t = (s or '').strip()
    if t == '':
        return b''
    if looks_like_byte_tokens(t):
        return parse_byte_sequence(t)
    return parse_buffer_string(t)


def parse_sta_numeric_byte(s: str, default_val: int = 0) -> int:
    """Parse STA ID as numeric byte only (for WAPI RECEIVE source STA)."""
    t = (s or '').strip()
    if t == '':
        return default_val & 0xFF
    if t.lower().startswith('0x'):
        return int(t, 16) & 0xFF
    return int(t, 10) & 0xFF


def parse_reserved_20(s: str) -> bytes:
    """Parse reserved field, must be exactly 20 bytes. Empty input defaults to all zeros."""
    if (s or '').strip() == '':
        return bytes([0] * WAPI_RESERVED_TOTAL_LEN)
    b = parse_byte_sequence(s)
    if len(b) != WAPI_RESERVED_TOTAL_LEN:
        raise ValueError(f"Reserved field must be exactly {WAPI_RESERVED_TOTAL_LEN} bytes, got {len(b)}")
    return b

# ---------- GUI ----------
class WifiFrameBuilderApp:
    def __init__(self, root):
        self.root = root
        root.title('WiFi 帧构建器')
        root.geometry('640x420')

        main = ttk.Frame(root, padding=10)
        main.pack(fill='both', expand=True)

        # Service 选择
        ttk.Label(main, text='Service:').grid(row=0, column=0, sticky='w')
        self.service_cb = ttk.Combobox(main, values=list(SERVICE_MAP.keys()), state='readonly')
        self.service_cb.current(2)  # 默认 DATA
        self.service_cb.grid(row=0, column=1, sticky='w')
        self.service_cb.bind('<<ComboboxSelected>>', self.on_service_change)

        # Msg 选择
        ttk.Label(main, text='Msg Type:').grid(row=0, column=2, sticky='w', padx=(10,0))
        self.msg_cb = ttk.Combobox(main, state='readonly')
        self.msg_cb.grid(row=0, column=3, sticky='w')
        self.msg_cb.bind('<<ComboboxSelected>>', self.on_msg_change)

        # Chat-specific address fields (hidden unless CHAT selected)
        self.chat_frame = ttk.Frame(main)
        ttk.Label(self.chat_frame, text='Sender AP (A.B):').grid(row=0, column=0, sticky='w')
        self.sender_ap_entry = ttk.Entry(self.chat_frame, width=12)
        self.sender_ap_entry.grid(row=0, column=1, sticky='w', padx=(4,10))
        ttk.Label(self.chat_frame, text='Sender STA ID:').grid(row=0, column=2, sticky='w')
        self.sender_sta_entry = ttk.Entry(self.chat_frame, width=6)
        self.sender_sta_entry.grid(row=0, column=3, sticky='w', padx=(4,10))
        ttk.Label(self.chat_frame, text='Recv AP (A.B):').grid(row=1, column=0, sticky='w', pady=(4,0))
        self.recv_ap_entry = ttk.Entry(self.chat_frame, width=12)
        self.recv_ap_entry.grid(row=1, column=1, sticky='w', padx=(4,10), pady=(4,0))
        ttk.Label(self.chat_frame, text='Recv STA ID:').grid(row=1, column=2, sticky='w', pady=(4,0))
        self.recv_sta_entry = ttk.Entry(self.chat_frame, width=6)
        self.recv_sta_entry.grid(row=1, column=3, sticky='w', padx=(4,10), pady=(4,0))

        # WAPI-specific fields (hidden unless WAPI selected)
        self.wapi_frame = ttk.Frame(main)
        ttk.Label(self.wapi_frame, text='Reserved 20B:').grid(row=0, column=0, sticky='w')
        self.wapi_reserved_entry = ttk.Entry(self.wapi_frame, width=32)
        self.wapi_reserved_entry.grid(row=0, column=1, sticky='w', padx=(4,10))
        self.wapi_reserved_entry.insert(0, '00 ' * WAPI_RESERVED_TOTAL_LEN)

        ttk.Label(main, text='Payload (支持转义 \\r \\n \\xHH):').grid(row=3, column=0, columnspan=4, sticky='w', pady=(10,0))
        self.payload_entry = tk.Text(main, height=8, width=70)
        self.payload_entry.grid(row=4, column=0, columnspan=4, pady=(4,8))

        # 构建按钮和结果
        btn_frame = ttk.Frame(main)
        btn_frame.grid(row=5, column=0, columnspan=4, sticky='w')
        ttk.Button(btn_frame, text='构建帧', command=self.build_frame).grid(row=0, column=0, padx=4)
        ttk.Button(btn_frame, text='复制十六进制', command=self.copy_hex).grid(row=0, column=1, padx=4)
        ttk.Button(btn_frame, text='保存为二进制', command=self.save_bin).grid(row=0, column=2, padx=4)
        ttk.Button(btn_frame, text='保存设置', command=self.save_settings).grid(row=0, column=3, padx=4)

        ttk.Label(main, text='构建结果（HEX）:').grid(row=6, column=0, columnspan=4, sticky='w', pady=(10,0))
        self.result_text = tk.Text(main, height=4, width=70, state='normal')
        self.result_text.grid(row=7, column=0, columnspan=4, pady=(4,0))

        self.on_service_change()
        self.last_frame_bytes = b''
        # load saved settings (if any)
        try:
            self.load_settings()
        except Exception:
            pass
        # ensure settings saved on close
        try:
            self.root.protocol('WM_DELETE_WINDOW', self.on_close)
        except Exception:
            pass

    def on_service_change(self, event=None):
        svc_name = self.service_cb.get()
        svc_val = SERVICE_MAP.get(svc_name, DATA_SERVICE)
        options = list(MSG_MAP.get(svc_val, {}).keys())
        if not options:
            options = ['UNKNOWN']
        self.msg_cb['values'] = options
        self.msg_cb.current(0)
        # show/hide chat-specific inputs
        if svc_val == CHAT_SERVICE:
            self.chat_frame.grid(row=1, column=0, columnspan=4, sticky='w', pady=(4,0))
        else:
            try:
                self.chat_frame.grid_remove()
            except Exception:
                pass
        if svc_val == WAPI_SERVICE:
            self.wapi_frame.grid(row=1, column=0, columnspan=4, sticky='w', pady=(4,0))
        else:
            try:
                self.wapi_frame.grid_remove()
            except Exception:
                pass
        self.on_msg_change()

    def on_msg_change(self, event=None):
        svc_name = self.service_cb.get()
        svc_val = SERVICE_MAP.get(svc_name, DATA_SERVICE)
        msg_name = self.msg_cb.get()
        if svc_val == WAPI_SERVICE:
            return

    def load_settings(self):
        if not os.path.exists(SETTINGS_FILE):
            return
        try:
            with open(SETTINGS_FILE, 'r', encoding='utf-8') as f:
                data = json.load(f)
        except Exception:
            return
        # apply settings if present
        svc = data.get('service')
        if svc and svc in SERVICE_MAP:
            try:
                self.service_cb.set(svc)
            except Exception:
                pass
        # update msg options
        self.on_service_change()
        msg = data.get('msg')
        if msg:
            try:
                self.msg_cb.set(msg)
            except Exception:
                pass
        # chat fields
        self.sender_ap_entry.delete(0, 'end')
        self.sender_ap_entry.insert(0, data.get('sender_ap', ''))
        self.sender_sta_entry.delete(0, 'end')
        self.sender_sta_entry.insert(0, data.get('sender_sta', ''))
        self.recv_ap_entry.delete(0, 'end')
        self.recv_ap_entry.insert(0, data.get('recv_ap', ''))
        self.recv_sta_entry.delete(0, 'end')
        self.recv_sta_entry.insert(0, data.get('recv_sta', ''))
        # wapi fields
        self.wapi_reserved_entry.delete(0, 'end')
        self.wapi_reserved_entry.insert(0, data.get('wapi_reserved', '00 ' * WAPI_RESERVED_TOTAL_LEN))
        # payload
        pl = data.get('payload')
        if pl is not None:
            self.payload_entry.delete('1.0', 'end')
            self.payload_entry.insert('1.0', pl)

    def save_settings(self):
        data = {
            'service': self.service_cb.get(),
            'msg': self.msg_cb.get(),
            'sender_ap': self.sender_ap_entry.get(),
            'sender_sta': self.sender_sta_entry.get(),
            'recv_ap': self.recv_ap_entry.get(),
            'recv_sta': self.recv_sta_entry.get(),
            'wapi_reserved': self.wapi_reserved_entry.get(),
            'payload': self.payload_entry.get('1.0', 'end'),
        }
        try:
            with open(SETTINGS_FILE, 'w', encoding='utf-8') as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            messagebox.showinfo('已保存', f'设置已保存到 {SETTINGS_FILE}')
        except Exception as e:
            messagebox.showerror('错误', f'保存设置失败: {e}')

    def on_close(self):
        try:
            # auto-save without showing dialogs
            data = {
                'service': self.service_cb.get(),
                'msg': self.msg_cb.get(),
                'sender_ap': self.sender_ap_entry.get(),
                'sender_sta': self.sender_sta_entry.get(),
                'recv_ap': self.recv_ap_entry.get(),
                'recv_sta': self.recv_sta_entry.get(),
                'wapi_reserved': self.wapi_reserved_entry.get(),
                'payload': self.payload_entry.get('1.0', 'end'),
            }
            with open(SETTINGS_FILE, 'w', encoding='utf-8') as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
        except Exception:
            pass
        try:
            self.root.destroy()
        except Exception:
            pass

    def build_frame(self):
        svc_name = self.service_cb.get()
        svc = SERVICE_MAP.get(svc_name)
        if svc is None:
            messagebox.showerror('错误', '请选择有效的 Service')
            return
        msg_name = self.msg_cb.get()
        msg_map = MSG_MAP.get(svc, {})
        msg = msg_map.get(msg_name)
        if msg is None:
            messagebox.showerror('错误', '请选择有效的 Msg Type')
            return

        payload_str = self.payload_entry.get('1.0', 'end').rstrip('\n')
        try:
            #20260316新增：自动识别 payload 输入模式，避免 "01 02 03" 被误当文本导致 len 异常
            payload_bytes = parse_payload_flexible(payload_str)
        except Exception as e:
            messagebox.showerror('错误', f'解析 payload 失败: {e}')
            return

        # For CHAT service, prepend address fields: sender AP(2 bytes), sender STA(1), recv AP(2), recv STA(1)
        if svc == CHAT_SERVICE:
            try:
                sap_low, sap_high = parse_ap_address(self.sender_ap_entry.get())
                s_sta = parse_sta_field(self.sender_sta_entry.get())
                rap_low, rap_high = parse_ap_address(self.recv_ap_entry.get())
                r_sta = parse_sta_field(self.recv_sta_entry.get())
            except Exception as e:
                messagebox.showerror('错误', f'解析 chat 地址/ID 失败: {e}')
                return
            chat_prefix = bytes([sap_low, sap_high, s_sta, rap_low, rap_high, r_sta])
            payload_bytes = chat_prefix + payload_bytes
        elif svc == WAPI_SERVICE:
            #20260318新增：WAPI新格式为 reserved20 + data，len仅表示data长度
            try:
                reserved20 = parse_reserved_20(self.wapi_reserved_entry.get())
            except Exception as e:
                messagebox.showerror('错误', f'解析 WAPI 字段失败: {e}')
                return
            if len(payload_bytes) > WAPI_MAX_DATA_LEN:
                messagebox.showerror('错误', f'WAPI data 太长（最大 {WAPI_MAX_DATA_LEN} 字节）')
                return
            payload_bytes = reserved20 + payload_bytes

        if svc != WAPI_SERVICE and len(payload_bytes) > 255:
            messagebox.showerror('错误', 'payload 太长（最大 255 字节）')
            return

        frame = bytearray()
        frame.append(WIFI_FRAME_START)
        frame.append(svc & 0xFF)
        #20260318新增：WAPI新帧头=[start][service][len_lo][len_hi]，无msg_type
        if svc == WAPI_SERVICE:
            data_len = (len(payload_bytes) - WAPI_RESERVED_TOTAL_LEN)
            frame.append(data_len & 0xFF)
            frame.append((data_len >> 8) & 0xFF)
        else:
            frame.append(msg & 0xFF)
            frame.append(len(payload_bytes) & 0xFF)
        if payload_bytes:
            frame.extend(payload_bytes)

        self.last_frame_bytes = bytes(frame)
        hex_str = bytes_to_hex_spaced(self.last_frame_bytes)
        self.result_text.delete('1.0', 'end')
        self.result_text.insert('1.0', hex_str)

    def copy_hex(self):
        if not self.last_frame_bytes:
            messagebox.showinfo('提示', '请先构建帧')
            return
        hex_str = bytes_to_hex_spaced(self.last_frame_bytes)
        self.root.clipboard_clear()
        self.root.clipboard_append(hex_str)
        messagebox.showinfo('已复制', '十六进制字符串已复制到剪贴板')

    def save_bin(self):
        if not self.last_frame_bytes:
            messagebox.showinfo('提示', '请先构建帧')
            return
        path = filedialog.asksaveasfilename(defaultextension='.bin', filetypes=[('Binary','*.bin'),('All','*.*')])
        if not path:
            return
        try:
            with open(path, 'wb') as f:
                f.write(self.last_frame_bytes)
            messagebox.showinfo('已保存', f'二进制已保存到 {path}')
        except Exception as e:
            messagebox.showerror('错误', f'保存失败: {e}')


def main():
    root = tk.Tk()
    app = WifiFrameBuilderApp(root)
    root.mainloop()

if __name__ == '__main__':
    main()
