# Cuesta

**Personal Hands-Free Control Layer & Neural Accessibility Instrument for Windows**

Cuesta is a local-first Windows desktop accessibility instrument that transforms an ordinary webcam, microphone, and keyboard into a high-precision, hands-free computer control layer. Designed for individuals with motor impairments, RSI, ALS, cerebral palsy, or anyone requiring ergonomic, hands-free computer operation, Cuesta bridges the gap between assistive switch technology and modern neural productivity tools.

Instead of forcing users into rigid pre-programmed gestures ("open mouth wide to click"), Cuesta learns what change from neutral looks like for each individual person through few-shot calibration. Paired with a dedicated local neural Whisper speech engine and Windows UI Automation, Cuesta enables full computer control, fluid dictation, and application navigation without touching a mouse or keyboard.

---

## Key Capabilities

### 1. Offline Neural Whisper Dictation
- **State-of-the-Art Local ASR:** Powered by `faster-whisper` (`small.en`, quantized `int8` on CPU) with zero cloud dependencies.
- **Graceful Engine Fallback:** If Python or `faster-whisper` is unavailable, Cuesta automatically switches to the built-in Windows Speech engine instead of failing. The live engine is shown in the top bar and in Settings.
- **Hold-to-Talk Capture:** Hold `Ctrl + Win` for the whole phrase, then release. Cuesta remembers the window you were typing in on key-down and shows a floating, click-through dictation pill while you speak.
- **Continuous Fluid Dictation:** Captures uncompressed 16 kHz mono audio via `sounddevice`, with an adaptive noise-floor gate, a 200 ms pre-roll ring buffer, and peak normalization toward 0.85 so quiet microphones still feed a healthy signal to Whisper.
- **Natural Spoken Punctuation:** Automatically formats spoken punctuation commands (`"period"`, `"comma"`, `"question mark"`, `"new line"`, `"new paragraph"`), strips hesitation fillers (`"um"`, `"uh"`), and enforces sentence capitalization.
- **Foreground Paste:** Pastes the finished transcript into the window you were typing in via `Ctrl+V`. The transcript replaces the clipboard contents; Cuesta does not restore the previous clipboard value.
- **One Dictation Surface:** A phrase is only ever printed once. The floating dictation pill owns the transcript for the utterance, while the compact HUD pill mirrors transport state and points at it.
- **Optional Local LLM Post-Processing:** Optionally routes utterances through a local Ollama instance (`qwen2.5:3b`) for context-aware grammar refinement and punctuation without internet access.

### 2. Device Control & Windows UI Automation
- **Spoken Window Management:** Hands-free window snapping (`"snap left"`, `"snap right"`), task switching (`"switch window"`), minimizing, maximizing, closing, and desktop toggling.
- **UI Element Targeting:** Connects to Windows `UIAutomationClient` to query visible interactive controls (buttons, links, text fields) on the foreground window. Speak `"click Submit"`, `"click Save"`, or `"click Cancel"` to trigger controls by visible text.
- **Strictly Allowlisted App Launcher:** Safely launch approved Windows executables (`"open edge"`, `"launch notepad"`, `"open calculator"`, `"open code"`, `"open spotify"`) or verified custom local `.exe` paths without arbitrary shell text execution.
- **Dictation vs. Control Separation:** Clear mode isolation prevents dictating words (such as `"calculator"`) from accidentally launching applications. `Alt + Win` temporarily forces Control for one utterance without touching your saved mode, so the next `Ctrl + Win` is plain dictation again.

### 3. Personalized Facial Switch Studio
- **Local In-Memory Vision:** Self-hosted MediaPipe Face Landmarker WebAssembly executes in volatile memory. No video frames are ever recorded, cached, or transmitted over the network.
- **55-Feature Neutral Normalization:** Calibrates a 3-second neutral resting face, calculating baseline mean and standard deviation across 55 facial blendshapes and head pose coordinates (yaw, pitch, roll).
- **Few-Shot Movement Teaching:** Record 3 comfortable repetitions of any voluntary movement (brow raise, brow furrow, cheek puff, smile, mouth open, wink, or head tilt) to generate a personalized prototype vector.
- **Bilateral Symmetry & Hysteresis:** Isolated left/right wink detection, noise floor gating, and configurable hold/cooldown timers eliminate accidental triggers from breathing or involuntary micro-expressions.

### 4. Head Cursor Pilot
- **Explicit Opt-In:** The pilot is off by default and only starts when you turn it on in Settings. Saved settings from older builds that never opted in are migrated to off, so it never steers the cursor by surprise.
- **Proportional Head Tracking:** Smooth nose-tip coordinate tracking with exponential smoothing (EMA) and configurable deadzones for stable, jitter-free cursor steering.
- **Dwell Clicking:** Trigger clicks automatically by holding the cursor over a target, featuring an obsidian progress ring.
- **Instant Recenter:** Recenter cursor instantly via hotkey (`Alt+C`) or spoken command (`"recenter cursor"`).

### 5. Obsidian Tactile HUD & Studio Workbench
- **Ward / Impeccable Aesthetic:** Minimalist obsidian dark theme, hairline glassmorphic borders, electric emerald telemetry, and responsive audio volume meters.
- **Dual-View Design:** Seamlessly toggle between the 5-step Switch Studio calibration workbench and an ultra-compact, floating on-screen HUD pill (`Shift+Win`) that hovers unobtrusively over your work.

---

## Global Hotkeys

| Hotkey | Action | Scope |
|---|---|---|
| `Ctrl + Win` | Hold to talk: start on key-down, transcribe and paste on release | Global (modifier-only hook, desktop only) |
| `Alt + Win` | Hold to command: forces Device Control for that utterance ("open calculator", "snap left") without changing your saved mode | Global (modifier-only hook, desktop only) |
| `Shift + Win` | Toggle Compact Floating HUD / Studio Workbench | Global (modifier-only low-level hook) |
| `Alt + C` | Recenter the enabled Head Cursor Pilot | Global desktop shortcut |
| `Alt + P` | Pause / Resume all facial gesture switches | Global desktop shortcut |

`Ctrl + Win` is hold-to-talk, not a latch. Keep both keys held through the full sentence and a short trailing pause, then release; a quick tap can capture only part of the phrase. `Alt + Win` is its command twin: it runs the phrase instead of typing it, then hands the next `Ctrl + Win` back to plain dictation. In browser preview mode, use the on-screen microphone button instead.

---

## System Architecture

```
[ Web Camera ]                         [ Microphone ]
      │                                       │
      ▼                                       ▼
MediaPipe Face Landmarker (Local WASM)   sounddevice (16kHz Mono float32)
      │                                       │
55 Blendshapes + Head Pose (Pitch/Yaw/Roll)   Energy VAD + 200ms Pre-roll Ring Buffer
      │                                       │
Baseline Normalizer (3s Neutral)              faster-whisper (small.en, int8 CPU)
      │                                       │  ↳ Windows Speech fallback
Cosine Prototype Matcher + Symmetry Gate      Deterministic Punctuation & Formatting
      │                                       │ (Optional: Ollama qwen2.5:3b)
      ▼                                       ▼
Action Worker (desktop/action-worker.ps1) ───► Active Window Paste (Ctrl+V)
      ├─ Windows SendKeys / Mouse Input
      ├─ UI Automation (click elements by name)
      └─ Window Snap & Hotkey Orchestration
```

---

## Prerequisites & Installation

### Requirements
- **Operating System:** Windows 10 or Windows 11 (64-bit)
- **Node.js:** v20.19.0 or v22.12.0+ (Vite and Electron require a current supported Node release)
- **Python (optional):** v3.10 to v3.14 (64-bit) — only for the neural Whisper engine. Without it, Cuesta uses Windows Speech.
- **Hardware:** Standard webcam and microphone

### 1. Install Node Dependencies
```powershell
npm install
```

### 2. Optional: Install the Neural Speech Dependencies
```powershell
npm run speech:setup
```
This installs `faster-whisper`, `sounddevice`, and `numpy`, then downloads and warms the `small.en` model (about 460 MB, cached once for offline use). If you skip this step, Cuesta still dictates through the built-in Windows Speech engine and says so in Settings.

To override the model or language:
```powershell
$env:CUESTA_WHISPER_MODEL="medium.en"
$env:CUESTA_WHISPER_LANGUAGE="en"
```
`small.en` is the speed/accuracy default. `medium.en` is more accurate on quiet or noisy input but noticeably slower on CPU; `base.en` is faster but less accurate.

### 3. Run the Desktop Application
```powershell
npm run desktop:run
```

### 4. Build Standalone Portable Binary
To build a standalone, single-executable portable installer:
```powershell
npm run desktop:win
```
The output executable will be created in `dist/Cuesta-0.1.0-Windows.exe`.

---

## Running in the Browser (Preview Mode)
You can also run the web interface directly for browser testing:
```bash
npm run dev
```
Open `http://localhost:5173/?demo` in Chrome or Edge (Web Speech API will be used in place of the native Windows workers).

---

## Demo Capture (Maintainers)
The walkthrough video used for judging is generated locally rather than screen-recorded by hand. Generator sources live in `.demo/`; output lands in the gitignored `release/demo/` folder (`cuesta-demo.mp4`, `.srt`/`.vtt` captions, `thumbnail.jpg`):

```powershell
npm run dev         # in one shell
npm run demo:video  # in another shell
```

Narration uses Windows SAPI (Microsoft Zira Desktop). The capture is a timed Chrome DevTools Protocol run with a fake camera; global hotkeys and native paste are represented with on-screen status pills and the browser scratchpad path rather than a live microphone recording.

---

## Dictation Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Quiet speech is inaccurate, drops words, or only works when you speak loudly | The adaptive energy gate and Whisper's VAD can reject low-level consonants before normalization | Set the correct mic as the Windows default, raise input level to ~80–100%, disable microphone enhancements/noise suppression, and speak at a normal-to-loud level with a brief pause before releasing `Ctrl+Win` |
| Only part of a sentence is transcribed | The hold-to-talk chord was released before the worker flushed its audio buffer | Hold `Ctrl+Win` through the full sentence plus a short pause, then release and wait for “Transcribing…” to finish |
| Accuracy is still lower than expected | Default `small.en` int8 favours CPU speed | Set `$env:CUESTA_WHISPER_MODEL="medium.en"` before `npm run desktop:run` (slower, more accurate) |
| Clipboard contents changed after dictation | The transcript is written to the clipboard for the paste | Expected; Cuesta does not restore the previous clipboard value |
| `Windows Speech` shows as the active engine | Python or `faster-whisper` not installed | Run `npm run speech:setup`, then press **Retry Whisper** in Settings |
| First `Ctrl+Win` shows “Loading Whisper model…” for several seconds | First-run model download | Wait once; later launches load from the local cache |
| Nothing is transcribed and the meter stays at zero | Windows default microphone is muted or wrong | Set the correct input device in Windows Sound settings, then restart Cuesta |
| Text lands in the wrong place | The target window lost focus | Click the target field before speaking; Cuesta captures and refocuses that window on key-down |
| Commands like “open notepad” do nothing | Voice Mode is set to Dictation | Switch to **Control** mode in the top bar or the HUD, or hold `Alt + Win` for that one utterance |
| While dictating, keystrokes behave like `Win` shortcuts or the Start menu opens | A legacy hook hid the Win key-up without hiding the key-down, leaving Windows convinced Win is held | Update to the current build, which hides and restores each key as a matched pair; if Win is already stuck, tap physical `Win` once |

## Testing & Quality Assurance
The codebase includes a comprehensive Vitest unit test suite covering signal detection, head pointer mathematics, app registry intent parsing, dictation formatting, and settings migration:

```powershell
npm test
```

Type checking and production bundle verification:
```powershell
npx tsc --noEmit
npm run build
```

## Privacy & Security

- **Zero Cloud Video/Audio Ingestion:** All video frames are processed exclusively inside local WebAssembly memory and discarded immediately after blendshape extraction. Audio is processed locally by the resident Python Whisper process, or by Windows Speech when the neural engine is unavailable.
- **No Keystroke Logging:** The low-level keyboard hook monitors specifically for modifier chords (`Ctrl+Win`, `Alt+Win`, and `Shift+Win`) without intercepting or capturing standard alphanumeric typing, and hands every hidden key back to Windows in matched down/up pairs so no modifier is left stuck.
- **Sandboxed Execution:** Application launching is restricted to approved, validated Windows binaries or user-selected local paths with strict path sanitization. Arbitrary shell command strings are prohibited.
- **Portability:** Profiles and switch weights are saved locally in the browser's `localStorage` and can be exported/imported as standard JSON.

---

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.
