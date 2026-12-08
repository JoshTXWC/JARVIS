"""Windows SendInput mouse/keyboard injection (no elevated bypass)."""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
from typing import Literal

MouseButton = Literal["left", "right", "middle"]

ULONG_PTR = ctypes.c_ulonglong if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_ulong

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_MIDDLEDOWN = 0x0020
MOUSEEVENTF_MIDDLEUP = 0x0040
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_HWHEEL = 0x1000
MOUSEEVENTF_ABSOLUTE = 0x8000
MOUSEEVENTF_VIRTUALDESK = 0x4000
KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004
WHEEL_DELTA = 120

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wt.LONG),
        ("dy", wt.LONG),
        ("mouseData", wt.DWORD),
        ("dwFlags", wt.DWORD),
        ("time", wt.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wt.WORD),
        ("wScan", wt.WORD),
        ("dwFlags", wt.DWORD),
        ("time", wt.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wt.DWORD),
        ("wParamL", wt.WORD),
        ("wParamH", wt.WORD),
    ]


class INPUT_UNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wt.DWORD), ("union", INPUT_UNION)]


_user32 = ctypes.windll.user32
_SendInput = _user32.SendInput
_SendInput.argtypes = (wt.UINT, ctypes.POINTER(INPUT), ctypes.c_int)
_SendInput.restype = wt.UINT

VK = {
    "ctrl": 0x11,
    "control": 0x11,
    "shift": 0x10,
    "alt": 0x12,
    "win": 0x5B,
    "lwin": 0x5B,
    "tab": 0x09,
    "enter": 0x0D,
    "return": 0x0D,
    "esc": 0x1B,
    "escape": 0x1B,
    "page_up": 0x21,
    "page_down": 0x22,
    "left": 0x25,
    "up": 0x26,
    "right": 0x27,
    "space": 0x20,
}


def _virtual_screen() -> tuple[int, int, int, int]:
    x = int(_user32.GetSystemMetrics(SM_XVIRTUALSCREEN))
    y = int(_user32.GetSystemMetrics(SM_YVIRTUALSCREEN))
    w = int(_user32.GetSystemMetrics(SM_CXVIRTUALSCREEN)) or 1
    h = int(_user32.GetSystemMetrics(SM_CYVIRTUALSCREEN)) or 1
    return x, y, w, h


def _abs_coords(x: int, y: int) -> tuple[int, int]:
    vx, vy, vw, vh = _virtual_screen()
    # SendInput absolute range is 0..65535 across the virtual desktop when VIRTUALDESK set.
    ax = int((x - vx + 0.5) * 65536 / vw)
    ay = int((y - vy + 0.5) * 65536 / vh)
    return max(0, min(65535, ax)), max(0, min(65535, ay))


class Win32Input:
    def __init__(self) -> None:
        self._down: set[str] = set()

    def _send(self, *inputs: INPUT) -> int:
        arr = (INPUT * len(inputs))(*inputs)
        return _SendInput(len(inputs), arr, ctypes.sizeof(INPUT))

    def move_to(self, x: int, y: int) -> None:
        ax, ay = _abs_coords(int(x), int(y))
        inp = INPUT(type=INPUT_MOUSE)
        inp.union.mi = MOUSEINPUT(
            ax, ay, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0, 0
        )
        self._send(inp)

    def _btn_flags(self, button: MouseButton, down: bool) -> int:
        table = {
            ("left", True): MOUSEEVENTF_LEFTDOWN,
            ("left", False): MOUSEEVENTF_LEFTUP,
            ("right", True): MOUSEEVENTF_RIGHTDOWN,
            ("right", False): MOUSEEVENTF_RIGHTUP,
            ("middle", True): MOUSEEVENTF_MIDDLEDOWN,
            ("middle", False): MOUSEEVENTF_MIDDLEUP,
        }
        return table[(button, down)]

    def mouse_down(self, button: MouseButton = "left") -> None:
        inp = INPUT(type=INPUT_MOUSE)
        inp.union.mi = MOUSEINPUT(0, 0, 0, self._btn_flags(button, True), 0, 0)
        self._send(inp)
        self._down.add(button)

    def mouse_up(self, button: MouseButton = "left") -> None:
        inp = INPUT(type=INPUT_MOUSE)
        inp.union.mi = MOUSEINPUT(0, 0, 0, self._btn_flags(button, False), 0, 0)
        self._send(inp)
        self._down.discard(button)

    def click(self, button: MouseButton = "left") -> None:
        self.mouse_down(button)
        self.mouse_up(button)

    def scroll(self, dy: int, dx: int = 0) -> None:
        for delta, flag in ((-dy, MOUSEEVENTF_WHEEL), (dx, MOUSEEVENTF_HWHEEL)):
            if delta:
                inp = INPUT(type=INPUT_MOUSE)
                inp.union.mi = MOUSEINPUT(0, 0, (delta * WHEEL_DELTA) & 0xFFFFFFFF, flag, 0, 0)
                self._send(inp)

    def key_combo(self, *vk_or_names: str) -> None:
        codes = []
        for name in vk_or_names:
            key = str(name).lower()
            if key in VK:
                codes.append(VK[key])
            elif len(key) == 1 and key.isalpha():
                codes.append(ord(key.upper()))
            else:
                raise ValueError(f"unknown key: {name}")
        extended = {0x21, 0x22, 0x25, 0x26, 0x27, 0x5B}
        downs = []
        for code in codes:
            inp = INPUT(type=INPUT_KEYBOARD)
            inp.union.ki = KEYBDINPUT(code, 0, KEYEVENTF_EXTENDEDKEY if code in extended else 0, 0, 0)
            downs.append(inp)
        ups = []
        for code in reversed(codes):
            inp = INPUT(type=INPUT_KEYBOARD)
            flags = KEYEVENTF_KEYUP | (KEYEVENTF_EXTENDEDKEY if code in extended else 0)
            inp.union.ki = KEYBDINPUT(code, 0, flags, 0, 0)
            ups.append(inp)
        sent = self._send(*(downs + ups))
        if 0 < sent < len(downs) + len(ups):
            # Release modifiers if Windows accepted only part of the chord.
            self._send(*ups)

    def _unicode_code_units(self, ch: str) -> list[int]:
        code = ord(ch)
        if code <= 0xFFFF:
            return [code]
        code -= 0x10000
        return [0xD800 + (code >> 10), 0xDC00 + (code & 0x3FF)]

    def type_text(self, text: str, *, max_len: int = 2000) -> None:
        """Type Unicode into the focused OS control via SendInput KEYEVENTF_UNICODE."""
        if not text:
            return
        payload = text[:max_len]
        batch: list[INPUT] = []

        def flush() -> None:
            nonlocal batch
            if batch:
                self._send(*batch)
                batch = []

        for ch in payload:
            if ch == "\r":
                continue
            if ch == "\n":
                flush()
                self.key_combo("enter")
                continue
            if ch == "\t":
                flush()
                self.key_combo("tab")
                continue
            for unit in self._unicode_code_units(ch):
                down = INPUT(type=INPUT_KEYBOARD)
                down.union.ki = KEYBDINPUT(0, unit, KEYEVENTF_UNICODE, 0, 0)
                up = INPUT(type=INPUT_KEYBOARD)
                up.union.ki = KEYBDINPUT(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, 0, 0)
                batch.extend((down, up))
                if len(batch) >= 64:
                    flush()
        flush()

    def release_all(self) -> None:
        for b in list(self._down):
            self.mouse_up(b)  # type: ignore[arg-type]
