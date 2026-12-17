# Cuesta for Windows

Cuesta for Windows is the primary product path. It is an Electron desktop app, not a localhost site and not an extension.

## What it does

- Runs the self-hosted MediaPipe Face Landmarker locally from the webcam.
- Learns a neutral baseline, then a personal signal from three repetitions.
- Runs the trained detector continuously after a profile is saved.
- Uses hold time, sensitivity, hysteresis, and cooldown before triggering.
- Sends actions to the foreground Windows application through a native PowerShell/user-input bridge:
  - select: Enter
  - next/previous: Tab / Shift+Tab
  - scroll up/down: Page Up / Page Down
  - back: Alt+Left
  - key press: the configured key
- Dictates with the exact **Ctrl+Win** hold chord, then pastes the recognized text into the foreground app.
- Runs a single utterance in Device Control with **Alt+Win**; the override never edits the saved mode, so the next **Ctrl+Win** dictates again.
- Shows the transcript on exactly one dictation surface: the floating dictation pill owns the text, while the compact HUD pill only reports transport state and points at it.
- Hides modifier keys from Windows only as matched down/up pairs, so pressing **Win** before `Ctrl`, `Alt`, or `Shift` cannot leave Windows believing **Win** is still held. Every hidden key is handed back to the OS, and a chord action fires once even when the keys are released in any order.

## Hotkeys

| Chord | Action |
|---|---|
| `Ctrl+Win` (hold) | Dictate the utterance and paste it into the captured window |
| `Alt+Win` (hold) | Run the utterance as a Device Control command for this hold only |
| `Shift+Win` | Toggle the Compact HUD / Studio Workbench |
| `Alt+C` | Recenter the Head Cursor Pilot (only while it is enabled) |
| `Alt+P` | Pause / resume all facial gesture switches |

The Head Cursor Pilot is opt-in: it stays off until it is enabled in Settings, and compiled profiles keep that choice across launches.

## Build a Windows app

On a Windows machine with Node.js installed:

```powershell
npm install
npm run desktop:win
```

The portable executable is written to `release/Cuesta-0.1.0-Windows.exe`. It can be run without VS Code and without a local web server.

For development:

```powershell
npm install
npm run desktop:run
```

## Windows permissions and speech

The first run needs camera permission. Dictation supports these providers in **Settings > Speech & Dictation**: local neural `faster-whisper` (`small.en`, int8 CPU), Groq cloud `whisper-large-v3-turbo` with Voxa-style LLM cleanup using a user-supplied API key, Windows Voice Typing (Win+H), and the built-in Windows `System.Speech` recognizer as a fallback when Python or `faster-whisper` is missing. The live engine is reported through `cuesta:speech:status`. Run `npm run speech:setup` to install the neural engine. Groq keys are stored in the Electron main process under `userData` (encrypted with `safeStorage` when available) and are never persisted in renderer `localStorage`.

Cuesta uses a native Windows keyboard hook because Electron’s normal global shortcut API cannot bind a modifier-only chord. The hook tracks which key-downs it swallowed and only swallows the matching key-ups, so the Win key is never left in a stuck-down state and ordinary `Win` shortcuts keep working after dictation. If neither speech engine can start, the error is surfaced in the UI with an actionable reason instead of silently pretending dictation worked.

The Windows bridge is intentionally explicit: ordinary browser pages cannot control arbitrary foreground applications. Cuesta’s desktop build is what provides that capability. The OS may still block elevated/admin windows or secure surfaces; those are Windows security boundaries, not Cuesta failures.
