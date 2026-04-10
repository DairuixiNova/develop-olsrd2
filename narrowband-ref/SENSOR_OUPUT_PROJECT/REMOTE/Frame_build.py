#!/usr/bin/env python3
# -*- coding: utf-8 -*-

import tkinter as tk
from tkinter import ttk, messagebox, scrolledtext
import json
import os
import string

#20260318新增：网关WAPI数据段最大长度（不含20字节保留区）
WAPI_MAX_DATA_LEN = 280

class ProtocolFrameBuilder:
    def __init__(self, root):
        self.root = root
        self.root.title("协议帧构建工具 V1.0")
        self.root.geometry("600x700")
        
        # 配置文件路径
        #20260320新增：使用脚本目录定位配置文件，避免从不同cwd启动时读写错位
        self.config_file = os.path.join(os.path.dirname(__file__), 'frame_builder_config.json')
        
        # 存储上次的参数
        self.last_func_byte = None
        self.last_node_byte = None
        self.last_high_byte = None
        self.last_low_byte = None
        
        # 存储当前输入框的值（用于恢复）
        self.func_value = ""
        self.node_value = ""
        self.service_value = "DATA"
        self.wapi_reserved_value = '00 ' * 20
        
        # 设置样式
        self.setup_styles()
        
        # 加载上次的配置
        self.load_config()
        
        # 创建界面
        self.create_widgets()
        
        # 默认使用重构模式
        self.mode_var.set("rebuild")
        
        # 恢复输入框的值
        if self.func_value:
            self.func_entry.insert(0, self.func_value)
        if self.node_value:
            self.node_entry.insert(0, self.node_value)
        
        # 绑定窗口关闭事件
        self.root.protocol("WM_DELETE_WINDOW", self.on_closing)
    
    def setup_styles(self):
        """设置样式"""
        style = ttk.Style()
        style.theme_use('clam')
        
        # 配置样式
        style.configure('Title.TLabel', font=('Microsoft YaHei', 14, 'bold'))
        style.configure('Subtitle.TLabel', font=('Microsoft YaHei', 11, 'bold'))
        style.configure('Info.TLabel', font=('Microsoft YaHei', 9))
        
    def load_config(self):
        """加载上次的配置"""
        try:
            if os.path.exists(self.config_file):
                with open(self.config_file, 'r', encoding='utf-8') as f:
                    config = json.load(f)
                    
                # 加载functioncode和node_addr
                self.func_value = config.get('functioncode', '')
                self.node_value = config.get('node_addr', '')
                #20260318新增：保存/恢复服务类型与WAPI保留区
                self.service_value = config.get('service', 'DATA')
                self.wapi_reserved_value = config.get('wapi_reserved', '00 ' * 20)
                
                # 尝试解析并保存字节数据
                if self.func_value:
                    try:
                        if self.func_value.isdigit():
                            func_value = int(self.func_value)
                            if 0 <= func_value <= 255:
                                self.last_func_byte = bytes([func_value])
                        else:
                            func_str = self.func_value.replace('0x', '').replace(' ', '')
                            self.last_func_byte = bytes.fromhex(func_str)
                    except:
                        self.last_func_byte = None
                
                if self.node_value:
                    try:
                        if '.' in self.node_value:
                            parts = self.node_value.split('.')
                            if len(parts) == 2:
                                high_byte = int(parts[0].strip()) & 0xFF
                                low_byte = int(parts[1].strip()) & 0xFF
                                self.last_node_byte = bytes([high_byte, low_byte])
                                self.last_high_byte = high_byte
                                self.last_low_byte = low_byte
                        else:
                            value = int(self.node_value)
                            high_byte = (value >> 8) & 0xFF
                            low_byte = value & 0xFF
                            self.last_node_byte = bytes([high_byte, low_byte])
                            self.last_high_byte = high_byte
                            self.last_low_byte = low_byte
                    except:
                        self.last_node_byte = None
                
                print(f"已加载上次配置: functioncode={self.func_value}, node_addr={self.node_value}")
        except Exception as e:
            print(f"加载配置失败: {e}")
    
    def save_config(self):
        """保存当前配置"""
        try:
            config = {
                'functioncode': self.func_value,
                'node_addr': self.node_value,
                #20260318新增：保存服务类型与WAPI保留区
                'service': self.service_var.get() if hasattr(self, 'service_var') else self.service_value,
                'wapi_reserved': self.wapi_reserved_entry.get() if hasattr(self, 'wapi_reserved_entry') else self.wapi_reserved_value,
            }
            
            with open(self.config_file, 'w', encoding='utf-8') as f:
                json.dump(config, f, ensure_ascii=False, indent=2)
            
            print(f"配置已保存: {config}")
        except Exception as e:
            print(f"保存配置失败: {e}")
    
    def create_widgets(self):
        """创建界面组件"""
        # 主框架
        main_frame = ttk.Frame(self.root, padding="10")
        main_frame.grid(row=0, column=0, sticky=(tk.W, tk.E, tk.N, tk.S))
        
        # 标题
        title_label = ttk.Label(main_frame, text="协议帧构建工具", style='Title.TLabel')
        title_label.grid(row=0, column=0, columnspan=2, pady=(0, 20))
        
        # 模式选择
        mode_frame = ttk.LabelFrame(main_frame, text="构建模式", padding="10")
        mode_frame.grid(row=1, column=0, columnspan=2, sticky=(tk.W, tk.E), pady=(0, 15))
        
        self.mode_var = tk.StringVar(value="rebuild")
        ttk.Radiobutton(mode_frame, text="重构新的协议帧", variable=self.mode_var, 
                       value="rebuild", command=self.on_mode_change).grid(row=0, column=0, padx=10)
        ttk.Radiobutton(mode_frame, text="继续使用相同帧头构建", variable=self.mode_var, 
                       value="continue", command=self.on_mode_change).grid(row=0, column=1, padx=10)
        
        #20260318新增：服务类型选择
        input_frame = ttk.LabelFrame(main_frame, text="协议参数", padding="10")
        input_frame.grid(row=2, column=0, columnspan=2, sticky=(tk.W, tk.E), pady=(0, 15))
        
        ttk.Label(input_frame, text="服务类型:", style='Subtitle.TLabel').grid(row=0, column=0, sticky=tk.W, pady=5)
        self.service_var = tk.StringVar(value="DATA")
        self.service_cb = ttk.Combobox(input_frame, textvariable=self.service_var, values=["DATA", "WAPI"], state='readonly', width=10)
        self.service_cb.grid(row=0, column=1, sticky=tk.W, pady=5, padx=(0, 20))
        self.service_cb.bind('<<ComboboxSelected>>', self.on_service_change)
        ttk.Label(input_frame, text="(DATA/WAPI)", style='Info.TLabel').grid(row=0, column=2, sticky=tk.W, pady=5)
        if self.service_value in ("DATA", "WAPI"):
            self.service_var.set(self.service_value)
        
        # Function Code
        ttk.Label(input_frame, text="Function Code:", style='Subtitle.TLabel').grid(row=1, column=0, sticky=tk.W, pady=5)
        self.func_entry = ttk.Entry(input_frame, width=15)
        self.func_entry.grid(row=1, column=1, sticky=tk.W, pady=5, padx=(0, 20))
        ttk.Label(input_frame, text="(十进制或十六进制，如 1, 99, 0x1F)", style='Info.TLabel').grid(row=1, column=2, sticky=tk.W, pady=5)
        self.func_entry.bind('<KeyRelease>', self.on_func_changed)
        
        # Node Address
        ttk.Label(input_frame, text="Node Address:", style='Subtitle.TLabel').grid(row=2, column=0, sticky=tk.W, pady=5)
        self.node_entry = ttk.Entry(input_frame, width=15)
        self.node_entry.grid(row=2, column=1, sticky=tk.W, pady=5, padx=(0, 20))
        ttk.Label(input_frame, text="(格式: 高字节.低字节，如 71.48)", style='Info.TLabel').grid(row=2, column=2, sticky=tk.W, pady=5)
        self.node_entry.bind('<KeyRelease>', self.on_node_changed)
        
        #20260318新增：WAPI保留区输入
        self.wapi_reserved_label = ttk.Label(input_frame, text="WAPI保留区(20字节):", style='Subtitle.TLabel')
        self.wapi_reserved_entry = ttk.Entry(input_frame, width=40)
        self.wapi_reserved_label.grid(row=3, column=0, sticky=tk.W, pady=5)
        self.wapi_reserved_entry.grid(row=3, column=1, columnspan=2, sticky=tk.W, pady=5)
        self.wapi_reserved_entry.insert(0, self.wapi_reserved_value)
        self.wapi_reserved_label.grid_remove()
        self.wapi_reserved_entry.grid_remove()
        
        # Buffer Data
        ttk.Label(input_frame, text="Buffer 数据:", style='Subtitle.TLabel').grid(row=4, column=0, sticky=tk.W, pady=5)
        self.buffer_entry = ttk.Entry(input_frame, width=30)
        self.buffer_entry.grid(row=4, column=1, columnspan=2, sticky=tk.W, pady=5)
        ttk.Label(input_frame, text="(字符串格式，如 '123'、'ABC' 或 '\\r\\n' 转义)", style='Info.TLabel').grid(row=5, column=1, columnspan=2, sticky=tk.W, pady=(0, 10))
        
        # 构建按钮
        button_frame = ttk.Frame(main_frame)
        button_frame.grid(row=3, column=0, columnspan=2, pady=(0, 15))
        self.build_btn = ttk.Button(button_frame, text="构建协议帧", command=self.build_frame, width=20)
        self.build_btn.grid(row=0, column=0, padx=5)
        self.clear_btn = ttk.Button(button_frame, text="清空所有", command=self.clear_all, width=20)
        self.clear_btn.grid(row=0, column=1, padx=5)
        
        # 结果显示框架
        result_frame = ttk.LabelFrame(main_frame, text="构建结果", padding="10")
        result_frame.grid(row=4, column=0, columnspan=2, sticky=(tk.W, tk.E, tk.N, tk.S), pady=(0, 15))
        
        # 结果文本框
        self.result_text = scrolledtext.ScrolledText(result_frame, height=15, width=70, font=('Consolas', 10))
        self.result_text.grid(row=0, column=0, sticky=(tk.W, tk.E, tk.N, tk.S))
        
        # 复制按钮
        copy_frame = ttk.Frame(main_frame)
        copy_frame.grid(row=5, column=0, columnspan=2, pady=(0, 10))
        
        ttk.Button(copy_frame, text="复制协议帧", command=self.copy_frame, width=20).grid(row=0, column=0, padx=5)
        ttk.Button(copy_frame, text="复制详细解析", command=self.copy_details, width=20).grid(row=0, column=1, padx=5)
        
        # 状态栏
        self.status_var = tk.StringVar(value="就绪")
        status_bar = ttk.Label(main_frame, textvariable=self.status_var, relief=tk.SUNKEN, anchor=tk.W)
        status_bar.grid(row=6, column=0, columnspan=2, sticky=(tk.W, tk.E), pady=(10, 0))
        
        # 配置网格权重
        main_frame.columnconfigure(0, weight=1)
        main_frame.rowconfigure(4, weight=1)
        result_frame.columnconfigure(0, weight=1)
        result_frame.rowconfigure(0, weight=1)
        
        # 初始化模式状态
        self.on_mode_change()
        self.on_service_change()

    def on_service_change(self, event=None):
        #20260318新增：切换服务类型时显示/隐藏WAPI保留区输入
        svc = self.service_var.get()
        if svc == "WAPI":
            self.wapi_reserved_label.grid()
            self.wapi_reserved_entry.grid()
        else:
            self.wapi_reserved_label.grid_remove()
            self.wapi_reserved_entry.grid_remove()
    
    def on_func_changed(self, event=None):
        """functioncode输入变化时更新"""
        self.func_value = self.func_entry.get().strip()
    
    def on_node_changed(self, event=None):
        """node_addr输入变化时更新"""
        self.node_value = self.node_entry.get().strip()
    
    def on_mode_change(self):
        """模式改变时的处理"""
        mode = self.mode_var.get()
        
        if mode == "continue":
            # 如果是继续模式，禁用functioncode和node_addr输入
            self.func_entry.config(state='disabled')
            self.node_entry.config(state='disabled')
            
            # 如果之前有保存的参数，显示在状态栏
            if self.last_func_byte:
                func_value = int.from_bytes(self.last_func_byte, byteorder='big')
                self.status_var.set(f"继续模式: functioncode={func_value}, node_addr={self.last_high_byte}.{self.last_low_byte}")
        else:
            # 如果是重构模式，启用所有输入
            self.func_entry.config(state='normal')
            self.node_entry.config(state='normal')
            self.status_var.set("重构模式: 请输入所有参数")
    
    def parse_functioncode(self, func_str):
        """解析functioncode"""
        func_str = func_str.strip()
        if not func_str:
            raise ValueError("functioncode不能为空")
        
        try:
            if func_str.isdigit():
                value = int(func_str)
                if value < 0 or value > 255:
                    raise ValueError("functioncode必须在0-255之间")
                return bytes([value])
            else:
                # 尝试作为十六进制解析
                func_str = func_str.replace('0x', '').replace(' ', '')
                raw = bytes.fromhex(func_str)
                #20260320新增：functioncode必须严格为1字节，避免误输入多字节导致帧头错位
                if len(raw) != 1:
                    raise ValueError("functioncode必须恰好为1字节")
                return raw
        except:
            raise ValueError("functioncode格式错误")
    
    def parse_node_addr(self, node_str):
        """解析node_addr"""
        node_str = node_str.strip()
        if not node_str:
            raise ValueError("node_addr不能为空")
        
        try:
            if '.' in node_str:
                parts = node_str.split('.')
                if len(parts) != 2:
                    raise ValueError("格式错误，应为: 高字节.低字节")
                
                high_byte = int(parts[0].strip(), 0) & 0xFF
                low_byte = int(parts[1].strip(), 0) & 0xFF
            else:
                # 如果输入的是单个十进制数
                value = int(node_str, 0)
                high_byte = (value >> 8) & 0xFF
                low_byte = value & 0xFF
            
            return bytes([high_byte, low_byte]), high_byte, low_byte
        except:
            raise ValueError("node_addr格式错误")

    def parse_byte_sequence(self, s):
        """解析字节序列，支持: 01 02 0x03,4。"""
        tokens = [x for x in (s or '').replace(',', ' ').split() if x]
        out = bytearray()
        for tk in tokens:
            try:
                val = int(tk, 0)
            except Exception:
                if len(tk) <= 2 and all(c in string.hexdigits for c in tk):
                    val = int(tk, 16)
                else:
                    raise ValueError(f"无效字节标记: {tk}")
            #20260320新增：拒绝超范围字节，避免被 &0xFF 静默截断
            if val < 0 or val > 0xFF:
                raise ValueError(f"字节超范围(0-255): {tk}")
            out.append(val)
        return bytes(out)

    def looks_like_byte_tokens(self, s):
        """启发式识别字节输入格式，如: 01 02 0x03,4。"""
        t = (s or '').strip()
        if t == '' or ((' ' not in t) and (',' not in t)):
            return False
        tokens = [x for x in t.replace(',', ' ').split() if x]
        if not tokens:
            return False
        for tk in tokens:
            try:
                int(tk, 0)
                continue
            except Exception:
                pass
            if len(tk) <= 2 and all(c in string.hexdigits for c in tk):
                continue
            return False
        return True

    def parse_payload_flexible(self, s):
        """自动解析buffer：字节序列模式或转义文本模式。"""
        t = (s or '').strip()
        if t == '':
            return b''
        if self.looks_like_byte_tokens(t):
            return self.parse_byte_sequence(t)
        return self.parse_buffer_string(t)
    
    def parse_buffer_string(self, s):
        """解析 buffer 输入中的转义序列，返回 bytes
        支持: \\r, \\n, \\t, \\\\, \\0, \\xHH 以及普通字符（使用 UTF-8 编码）
        """
        ba = bytearray()
        i = 0
        L = len(s)
        while i < L:
            ch = s[i]
            if ch == '\\' and i + 1 < L:
                nxt = s[i+1]
                if nxt == 'r':
                    ba.append(0x0D)
                    i += 2
                elif nxt == 'n':
                    ba.append(0x0A)
                    i += 2
                elif nxt == 't':
                    ba.append(0x09)
                    i += 2
                elif nxt == '\\':
                    ba.append(ord('\\'))
                    i += 2
                elif nxt == '0':
                    ba.append(0)
                    i += 2
                elif nxt == 'x':
                    # 尝试解析两个十六进制字符
                    if i + 3 < L and all(c in string.hexdigits for c in s[i+2:i+4]):
                        byte = int(s[i+2:i+4], 16)
                        ba.append(byte)
                        i += 4
                    else:
                        # 无效的 \\x 转义，按字面处理 'x'
                        ba.append(ord('x'))
                        i += 2
                else:
                    # 未知转义，按字面把后面的字符加入（允许 Unicode）
                    ba.extend(nxt.encode('utf-8'))
                    i += 2
            else:
                # 普通字符使用 UTF-8 编码
                ba.extend(ch.encode('utf-8'))
                i += 1
        return bytes(ba)

    def parse_wapi_reserved_20(self, s):
        #20260318新增：解析WAPI 20字节保留区，支持 00 / 0x00 两种输入
        tokens = [x for x in (s or '').replace(',', ' ').strip().split() if x]
        if len(tokens) != 20:
            raise ValueError("WAPI保留区必须为20字节")
        out = bytearray()
        for tk in tokens:
            if tk.lower().startswith('0x'):
                val = int(tk, 16)
            elif len(tk) <= 2 and all(c in string.hexdigits for c in tk):
                val = int(tk, 16)
            else:
                val = int(tk, 10)
            #20260320新增：保留区严格按字节范围校验
            if val < 0 or val > 0xFF:
                raise ValueError(f"WAPI保留区字节超范围(0-255): {tk}")
            out.append(val)
        return bytes(out)
    
    def build_frame(self):
        """构建协议帧，支持WAPI新格式"""
        try:
            mode = self.mode_var.get()
            svc = self.service_var.get()
            # functioncode
            if mode == "rebuild" or self.last_func_byte is None:
                func_str = self.func_entry.get().strip()
                func_byte = self.parse_functioncode(func_str)
                self.last_func_byte = func_byte
            else:
                func_byte = self.last_func_byte
            # node_addr
            if mode == "rebuild" or self.last_node_byte is None:
                node_str = self.node_entry.get().strip()
                node_byte, high_byte, low_byte = self.parse_node_addr(node_str)
                self.last_node_byte = node_byte
                self.last_high_byte = high_byte
                self.last_low_byte = low_byte
            else:
                node_byte = self.last_node_byte
                high_byte = self.last_high_byte
                low_byte = self.last_low_byte
            # buffer数据
            buffer_str = self.buffer_entry.get().strip()
            if not buffer_str:
                raise ValueError("buffer数据不能为空")
            #20260320新增：兼容 "01 02 03" 字节输入，避免被当作文本导致长度与内容偏差
            buffer_bytes = self.parse_payload_flexible(buffer_str)
            #20260318新增：WAPI模式下插入20字节保留区，len为data长度
            if svc == "WAPI":
                reserved_str = self.wapi_reserved_entry.get().strip()
                reserved_bytes = self.parse_wapi_reserved_20(reserved_str)
                wapi_message = reserved_bytes + buffer_bytes
                wapi_len = len(buffer_bytes)
                #20260318新增：WAPI data支持到280B，len使用2字节存储
                if wapi_len > WAPI_MAX_DATA_LEN:
                    raise ValueError(f"WAPI data部分最大{WAPI_MAX_DATA_LEN}字节")
                root_addr = bytes.fromhex("0130")
                len_bytes = bytes([wapi_len & 0xFF, (wapi_len >> 8) & 0xFF]) # 只指示data长度
                tail = bytes.fromhex("0A0D")
                frame = func_byte + root_addr + node_byte + len_bytes + wapi_message + tail
                hex_str = frame.hex().upper()
                frame_str = ' '.join(hex_str[i:i+2] for i in range(0, len(hex_str), 2))
                func_value = int.from_bytes(func_byte, byteorder='big')
                details = f"=== WAPI帧构建成功（20260318新增）===\n\n"
                details += f"1. functioncode: {func_byte.hex().upper()} (十进制: {func_value})\n"
                details += f"2. root_addr: {root_addr.hex().upper()} (固定值: 01 30)\n"
                details += f"3. node_addr: {node_byte.hex().upper()} (高字节: {high_byte:02X}=十进制{high_byte}, 低字节: {low_byte:02X}=十进制{low_byte})\n"
                details += f"4. len: {len_bytes.hex().upper()} (data长度: {wapi_len})\n"
                details += f"5. 保留区: {reserved_bytes.hex().upper()}\n"
                details += f"6. data: {buffer_bytes.hex().upper()} (字符串: '{buffer_str}')\n"
                details += f"7. tail: {tail.hex().upper()} (固定值: 0A 0D)\n\n"
                details += f"=== WAPI帧内容 ===\n{frame_str}\n\n"
                details += f"帧总长度: {len(frame)} 字节"
            else:
                # DATA等原有模式
                buffer_len = len(buffer_bytes)
                if buffer_len > 65535:
                    raise ValueError("buffer数据过长")
                root_addr = bytes.fromhex("0130")
                len_bytes = bytes([buffer_len & 0xFF, (buffer_len >> 8) & 0xFF])
                tail = bytes.fromhex("0A0D")
                frame = func_byte + root_addr + node_byte + len_bytes + buffer_bytes + tail
                hex_str = frame.hex().upper()
                frame_str = ' '.join(hex_str[i:i+2] for i in range(0, len(hex_str), 2))
                func_value = int.from_bytes(func_byte, byteorder='big')
                details = f"=== 协议帧构建成功 ===\n\n"
                details += f"1. functioncode: {func_byte.hex().upper()} (十进制: {func_value})\n"
                details += f"2. root_addr: {root_addr.hex().upper()} (固定值: 01 30)\n"
                details += f"3. node_addr: {node_byte.hex().upper()} (高字节: {high_byte:02X}=十进制{high_byte}, 低字节: {low_byte:02X}=十进制{low_byte})\n"
                details += f"4. len: {len_bytes.hex().upper()} (十进制: {buffer_len})\n"
                details += f"5. buffer: {buffer_bytes.hex().upper()} (字符串: '{buffer_str}')\n"
                details += f"6. tail: {tail.hex().upper()} (固定值: 0A 0D)\n\n"
                details += f"=== 协议帧内容 ===\n{frame_str}\n\n"
                details += f"帧总长度: {len(frame)} 字节"
            self.result_text.delete(1.0, tk.END)
            self.result_text.insert(1.0, details)
            self.last_frame = frame_str
            self.status_var.set(f"构建成功！帧长度: {len(frame)} 字节")
            if mode == "rebuild":
                self.func_value = str(func_value)
                self.node_value = f"{high_byte}.{low_byte}"
                self.save_config()
        except Exception as e:
            messagebox.showerror("错误", f"构建协议帧时出错:\n{str(e)}")
            self.status_var.set(f"错误: {str(e)}")
    
    def copy_frame(self):
        """复制协议帧"""
        if hasattr(self, 'last_frame'):
            self.root.clipboard_clear()
            self.root.clipboard_append(self.last_frame)
            self.status_var.set("协议帧已复制到剪贴板")
        else:
            self.status_var.set("没有可复制的协议帧")
    
    def copy_details(self):
        """复制详细解析"""
        content = self.result_text.get(1.0, tk.END)
        if content.strip():
            self.root.clipboard_clear()
            self.root.clipboard_append(content)
            self.status_var.set("详细解析已复制到剪贴板")
        else:
            self.status_var.set("没有可复制的内容")
    
    def clear_all(self):
        """清空所有"""
        self.func_entry.delete(0, tk.END)
        self.node_entry.delete(0, tk.END)
        self.buffer_entry.delete(0, tk.END)
        if hasattr(self, 'wapi_reserved_entry'):
            self.wapi_reserved_entry.delete(0, tk.END)
            self.wapi_reserved_entry.insert(0, '00 ' * 20)
        self.result_text.delete(1.0, tk.END)
        
        # 清空本地变量
        self.func_value = ""
        self.node_value = ""
        
        self.status_var.set("已清空所有输入和结果")
        
        # 保存空配置
        self.save_config()
    
    def on_closing(self):
        """窗口关闭时的处理"""
        # 保存当前配置
        self.save_config()
        
        # 关闭窗口
        self.root.destroy()

def main():
    """主函数"""
    root = tk.Tk()
    app = ProtocolFrameBuilder(root)
    
    # 设置窗口图标（如果有）
    try:
        root.iconbitmap('frame_builder.ico')
    except:
        pass
    
    # 绑定快捷键
    root.bind('<Control-c>', lambda e: app.copy_frame())
    root.bind('<Control-r>', lambda e: app.clear_all())
    root.bind('<Return>', lambda e: app.build_frame())
    
    # 运行主循环
    root.mainloop()

if __name__ == "__main__":
    main()
