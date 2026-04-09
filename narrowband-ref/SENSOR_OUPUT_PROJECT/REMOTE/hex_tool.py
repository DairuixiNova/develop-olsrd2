import tkinter as tk
from tkinter import messagebox


def clean_hex_string(s: str) -> str:
    # 去掉非十六进制字符（保留0-9、a-f、A-F）
    return ''.join(ch for ch in s if ch in '0123456789abcdefABCDEF')


def text_to_hex(s: str) -> str:
    # 使用 UTF-8 编码，并以空格分隔的两位大写十六进制字节
    b = s.encode('utf-8')
    return ' '.join(f'{byte:02X}' for byte in b)


def hex_to_text(s: str) -> str:
    cleaned = clean_hex_string(s)
    if len(cleaned) == 0:
        return ''
    if len(cleaned) % 2 == 1:
        # 若为奇数位，前补0以便 bytes.fromhex 生效
        cleaned = '0' + cleaned
    try:
        b = bytes.fromhex(cleaned)
    except ValueError as e:
        raise ValueError(f'无效的十六进制输入: {e}')
    # 优先按 UTF-8 解码；若不是 UTF-8，再尝试常见中文编码，最终兜底替换非法字节
    for enc in ('utf-8', 'gbk', 'gb18030'):
        try:
            return b.decode(enc)
        except UnicodeDecodeError:
            pass
    return b.decode('utf-8', errors='replace')


# --- GUI ---

def make_gui():
    root = tk.Tk()
    root.title('Hex-Str 转换工具')
    root.geometry('760x420')

    frm_top = tk.Frame(root)
    frm_top.pack(fill=tk.BOTH, expand=True, padx=8, pady=8)

    lbl_in = tk.Label(frm_top, text='输入/待转换内容：')
    lbl_in.pack(anchor='w')

    txt_in = tk.Text(frm_top, height=10, wrap='word')
    txt_in.pack(fill=tk.BOTH, expand=False)

    frm_buttons = tk.Frame(frm_top)
    frm_buttons.pack(fill=tk.X, pady=6)

    status_var = tk.StringVar(value='就绪')

    def do_to_hex():
        s = txt_in.get('1.0', tk.END).rstrip('\n')
        if not s:
            status_var.set('请输入要转换的文本')
            return
        try:
            out = text_to_hex(s)
            txt_out.delete('1.0', tk.END)
            txt_out.insert(tk.END, out)
            root.clipboard_clear()
            root.clipboard_append(out)
            status_var.set('已转换为 Hex，并复制到剪贴板')
        except Exception as e:
            messagebox.showerror('错误', str(e))
            status_var.set('转换失败')

    def do_to_str():
        s = txt_in.get('1.0', tk.END).strip()
        if not s:
            status_var.set('请输入十六进制字符串进行解码')
            return
        try:
            out = hex_to_text(s)
            txt_out.delete('1.0', tk.END)
            txt_out.insert(tk.END, out)
            root.clipboard_clear()
            root.clipboard_append(out)
            status_var.set('已转换为字符串，并复制到剪贴板')
        except Exception as e:
            messagebox.showerror('错误', str(e))
            status_var.set('解析失败')

    btn_hex = tk.Button(frm_buttons, text='十六进制 (Hex)', width=15, command=do_to_hex)
    btn_hex.pack(side=tk.LEFT, padx=4)

    btn_str = tk.Button(frm_buttons, text='字符串 (Str)', width=15, command=do_to_str)
    btn_str.pack(side=tk.LEFT, padx=4)

    btn_clear = tk.Button(frm_buttons, text='清空', width=10, command=lambda: (txt_in.delete('1.0', tk.END), txt_out.delete('1.0', tk.END), status_var.set('已清空')))
    btn_clear.pack(side=tk.LEFT, padx=4)

    lbl_out = tk.Label(frm_top, text='输出/结果：')
    lbl_out.pack(anchor='w')

    txt_out = tk.Text(frm_top, height=10, wrap='word')
    txt_out.pack(fill=tk.BOTH, expand=True)

    lbl_status = tk.Label(root, textvariable=status_var, bd=1, relief=tk.SUNKEN, anchor='w')
    lbl_status.pack(fill=tk.X, side=tk.BOTTOM)

    root.mainloop()


if __name__ == '__main__':
    make_gui()
