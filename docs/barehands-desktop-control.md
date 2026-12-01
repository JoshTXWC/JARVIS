# BareHands desktop control

Start JARVIS with `run-app.bat` on Windows 10 or 11. Select **Desktop** under **Settings → BareHands**, use the monitor button in the top bar, or press **Ctrl + Shift + Alt + M**. Desktop mode follows you when you switch apps, minimize JARVIS, or close it to the tray. Choose **JARVIS** in settings for gestures inside the HUD.

| To do this | Gesture |
| --- | --- |
| Move the cursor | Point with your index finger |
| Click or double-click | Pinch thumb and index, then release. Repeat quickly for a double-click |
| Right-click | Keep your index finger pointed while pinching thumb and middle finger |
| Drag, select text, or resize | Hold an index pinch until the ring fills, then move your hand. Release to drop |
| Scroll vertically or horizontally | Hold an index-and-middle-finger V, then move your hand along the direction you want to scroll |
| Move a window | Point at the window. Hold a fist briefly, then move your hand and open it to drop |
| Open desktop actions | Hold an open palm still. Point at a tile and pinch to select it |

The action menu includes copy, cut, paste, undo, select all, Task View, snapping, maximize, Show desktop, navigation, find, page up/down, and the Windows on-screen keyboard. Editing and navigation shortcuts go to the app that currently has focus. Use the on-screen keyboard to type in that app. The menu sits on the monitor where you opened it.

**Ctrl + Shift + Alt + P** pauses or resumes desktop input. **Ctrl + Shift + Alt + Esc** stops tracking and releases held input. Both controls are available from the Windows tray. Desktop control starts off each time JARVIS launches. Windows secure screens and apps running at a higher privilege level are outside the scope of the desktop controller.

Under **Tracking and calibration**, try the **Precision** preset for a longer pinch confirmation or **Fast** for quicker response. You can also tune scroll speed and pointer sensitivity, turn the fist gesture off, and calibrate pointer reach for the primary display or all displays. **Desktop overlay** controls what appears over other apps. Keep the overlay visible to use the action menu.

The Electron renderer owns webcam tracking. It sends gesture events to a single Win32 input worker and renders feedback in a click-through overlay. The authenticated FastAPI desktop-control endpoints are available separately for existing local integrations.

[Windows manual acceptance checklist](barehands-desktop-acceptance.md)
