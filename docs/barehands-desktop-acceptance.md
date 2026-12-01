# BareHands Windows acceptance checklist

Run `run-app.bat` on Windows 10 or 11. Test against a regular browser, File Explorer, and an editor such as VS Code. For display tests, use a second monitor at a different scale and positioned left of or above the primary.

- [ ] Desktop control starts off. Start it via Settings → BareHands → Desktop, the monitor button, or Ctrl + Shift + Alt + M.
- [ ] Switch apps and hide JARVIS to the tray. The overlay stays visible and input lands in the foreground app.
- [ ] A brief false pinch does nothing. A deliberate index pinch clicks the item aimed at before closing the fingers. Two quick pinches open a folder.
- [ ] A middle-finger pinch opens the context menu. Hold an index pinch and move to select text, drag a file, or resize a window.
- [ ] A held V scrolls horizontally or vertically without moving the mouse away from the pane. A held fist moves the window under the previous pointing target.
- [ ] Hold an open palm still. Pick Edit → Copy or Paste and verify it affects the focused editor. Open Task View, snap a window, and open the on-screen keyboard. Select Close and check for click-through.
- [ ] Pausing releases a held drag, preserves the underlying app's focus, and resumes only when requested. Stopping turns off the camera. Cover or disconnect the camera mid-drag and verify Windows releases the button.
- [ ] Move between monitors at different Windows display scales. Verify the overlay and native cursor agree, including with primary-only calibration. Open the action menu on the secondary display.
- [ ] Use the Cursor, Hand, Status, and Hide overlay settings. The real mouse stays visible in each mode.
- [ ] JARVIS-only HUD gestures and the Barehands stage still open and use the camera in turn.
