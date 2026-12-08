"""stdin JSON-lines → Win32 mouse + window drag. Used by Electron.

Protocol (one JSON object per line):
  {"op":"move","x":100,"y":200}
  {"op":"down","button":"left"}
  {"op":"up","button":"left"}
  {"op":"click","button":"left"}
  {"op":"scroll","dy":1,"dx":0}
  {"op":"shortcut","action":"copy"}
  {"op":"type_text","text":"hello"}
  {"op":"release"}
  {"op":"win_grab","x":..,"y":..,"overlay_hwnd":".."}
  {"op":"win_drag","x":..,"y":..}
  {"op":"win_drop"}
  {"op":"ping"}
"""
from __future__ import annotations

import json
import sys

from .input_backend import create_input_backend
from .windows_win import create_window_backend


SHORTCUTS = {
    "copy": ("ctrl", "c"),
    "paste": ("ctrl", "v"),
    "cut": ("ctrl", "x"),
    "undo": ("ctrl", "z"),
    "select_all": ("ctrl", "a"),
    "task_view": ("win", "tab"),
    "snap_left": ("win", "left"),
    "snap_right": ("win", "right"),
    "maximize": ("win", "up"),
    "show_desktop": ("win", "d"),
    "go_back": ("alt", "left"),
    "go_forward": ("alt", "right"),
    "find": ("ctrl", "f"),
    "page_up": ("page_up",),
    "page_down": ("page_down",),
    "keyboard": ("win", "ctrl", "o"),
}


def _uv_to_px(u: float, v: float) -> tuple[int, int]:
    """Map a 0–1 desktop fraction into this process's virtual-screen pixels."""
    uu = 0.0 if u < 0 else 1.0 if u > 1 else float(u)
    vv = 0.0 if v < 0 else 1.0 if v > 1 else float(v)
    if sys.platform != "win32":
        return int(uu * 1919), int(vv * 1079)
    from .input_win import _virtual_screen

    x, y, w, h = _virtual_screen()
    return int(x + uu * max(1, w - 1)), int(y + vv * max(1, h - 1))


def _enable_per_monitor_dpi() -> None:
    if sys.platform != "win32":
        return
    import ctypes

    user32 = ctypes.windll.user32
    if hasattr(user32, "SetProcessDpiAwarenessContext"):
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    else:
        user32.SetProcessDPIAware()


def main() -> int:
    _enable_per_monitor_dpi()
    backend = create_input_backend()
    windows = create_window_backend()
    grab_hwnd: int | None = None
    grab_off_x = 0
    grab_off_y = 0
    grab_w = 0
    grab_h = 0

    try:
        sys.stdout.reconfigure(line_buffering=True)  # type: ignore[attr-defined]
    except Exception:
        pass
    print(json.dumps({"ok": True, "backend": type(backend).__name__}), flush=True)

    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(msg, dict):
            continue
        op = msg.get("op")
        try:
            if op == "move_norm":
                x, y = _uv_to_px(float(msg.get("u") or 0), float(msg.get("v") or 0))
                backend.move_to(x, y)
            elif op == "move":
                backend.move_to(int(msg["x"]), int(msg["y"]))
            elif op == "down":
                backend.mouse_down(msg.get("button") or "left")
            elif op == "up":
                backend.mouse_up(msg.get("button") or "left")
            elif op == "click":
                backend.click(msg.get("button") or "left")
            elif op == "scroll":
                backend.scroll(int(msg.get("dy") or 0), int(msg.get("dx") or 0))
            elif op == "shortcut":
                keys = SHORTCUTS.get(msg.get("action"))
                if keys:
                    backend.key_combo(*keys)
            elif op == "type_text":
                text = msg.get("text")
                if isinstance(text, str) and text:
                    backend.type_text(text, max_len=2000)
            elif op == "release":
                backend.release_all()
                grab_hwnd = None
            elif op == "win_grab" or op == "win_grab_norm":
                if op == "win_grab_norm":
                    x, y = _uv_to_px(float(msg.get("u") or 0), float(msg.get("v") or 0))
                else:
                    x, y = int(msg["x"]), int(msg["y"])
                backend.move_to(x, y)
                hit = windows.window_from_point(x, y, ignore_hwnd=int(msg.get("overlay_hwnd") or 0))
                if hit and hit.title:
                    grab_hwnd = hit.hwnd
                    grab_off_x = x - hit.rect.x
                    grab_off_y = y - hit.rect.y
                    grab_w = hit.rect.width
                    grab_h = hit.rect.height
                else:
                    grab_hwnd = None
            elif op == "win_drag" or op == "win_drag_norm":
                if grab_hwnd is not None:
                    if op == "win_drag_norm":
                        x, y = _uv_to_px(float(msg.get("u") or 0), float(msg.get("v") or 0))
                    else:
                        x, y = int(msg["x"]), int(msg["y"])
                    backend.move_to(x, y)
                    windows.move_resize(
                        grab_hwnd,
                        x - grab_off_x,
                        y - grab_off_y,
                        max(1, grab_w),
                        max(1, grab_h),
                    )
            elif op == "win_drop":
                grab_hwnd = None
            elif op == "ping":
                print(json.dumps({"ok": True, "pong": True}), flush=True)
        except Exception as e:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": str(e)}), flush=True)

    backend.release_all()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
