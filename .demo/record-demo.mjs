import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'

const root = process.cwd()
const demoDir = join(root, '.demo')
const timing = JSON.parse(readFileSync(join(demoDir, 'timing.json'), 'utf8'))
const framesDir = join(demoDir, 'frames')
const outputDir = join(root, 'release', 'demo')
mkdirSync(framesDir, { recursive: true })
mkdirSync(outputDir, { recursive: true })

const chromePath = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
if (!existsSync(chromePath)) throw new Error(`Chrome not found: ${chromePath}`)
const port = 9227
const baseUrl = process.env.CUESTA_URL || 'http://localhost:5173'
const profileDir = join(process.env.TEMP || 'C:\\Users\\bhang\\AppData\\Local\\Temp', `cuesta-demo-${Date.now()}`)
const width = timing.width || 1280
const height = timing.height || 800
const audioPath = join(demoDir, 'narration.wav')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const pad = (value) => String(value).padStart(2, '0')
const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    '--no-sandbox',
    '--no-first-run',
    '--disable-extensions',
    '--disable-gpu',
    '--hide-scrollbars',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},${height}`,
    `${baseUrl}/?demo`,
  ],
  { stdio: 'ignore' }
)

let ws
let seq = 0
const pending = new Map()
let consoleErrors = []

function send(method, params = {}) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`CDP timeout: ${method}`))
    }, 20000)
    pending.set(id, (message) => {
      clearTimeout(timer)
      if (message.error) reject(new Error(`${method}: ${JSON.stringify(message.error)}`))
      else resolve(message.result)
    })
    ws.send(JSON.stringify({ id, method, params }))
  })
}

async function connect() {
  let target
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      target = list.find((item) => item.type === 'page')
      if (target) break
    } catch {}
    await sleep(250)
  }
  if (!target) throw new Error('Chrome CDP page target not found')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    }
    if (message.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(message.params.exceptionDetails.text || 'Runtime exception')
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      consoleErrors.push(message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '))
    }
  }
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Network.enable')
  await send('Network.setCacheDisabled', { cacheDisabled: true })
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  })
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
  }
  return result.result?.value
}

async function waitForReady() {
  for (let i = 0; i < 80; i++) {
    const ready = await evaluate(`document.readyState === 'complete' && !!document.querySelector('#root')`)
    if (ready) return
    await sleep(100)
  }
  throw new Error('App did not finish loading')
}

async function installOverlay() {
  await evaluate(`(() => {
    if (document.getElementById('cuesta-demo-overlay')) return true
    const style = document.createElement('style')
    style.textContent = [
      '#cuesta-demo-overlay { position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; font-family: Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; }',
      '#cuesta-demo-scene { position: absolute; top: 18px; left: 18px; padding: 7px 12px; border-radius: 999px; background: rgba(7, 9, 12, .86); border: 1px solid rgba(52, 211, 153, .36); color: #d7ffe9; font-size: 12px; font-weight: 650; letter-spacing: .03em; box-shadow: 0 8px 24px rgba(0,0,0,.35); }',
      '#cuesta-demo-status { position: absolute; top: 18px; right: 18px; padding: 7px 12px; border-radius: 999px; background: rgba(7, 9, 12, .86); border: 1px solid rgba(96, 165, 250, .38); color: #dbeafe; font-size: 12px; font-weight: 600; letter-spacing: .02em; opacity: 0; transition: opacity .12s ease; }',
      '#cuesta-demo-status.has-text { opacity: 1; }',
      '#cuesta-demo-caption { position: absolute; left: 50%; bottom: 24px; transform: translateX(-50%); width: max-content; max-width: min(820px, calc(100vw - 96px)); padding: 13px 22px; border-radius: 12px; background: rgba(7, 9, 12, .90); border: 1px solid rgba(52, 211, 153, .38); color: #f0fff7; font-size: 16px; line-height: 1.45; font-weight: 520; text-align: center; text-wrap: balance; box-shadow: 0 18px 50px rgba(0,0,0,.50); backdrop-filter: blur(14px); }',
      '#cuesta-demo-cursor { position: absolute; width: 22px; height: 22px; margin: -11px 0 0 -11px; border: 2px solid #34d399; border-radius: 50%; box-shadow: 0 0 0 5px rgba(52,211,153,.16), 0 6px 18px rgba(0,0,0,.45); opacity: 0; transition: left .16s ease, top .16s ease, opacity .12s ease; }',
      '#cuesta-demo-cursor.visible { opacity: 1; }',
      '#cuesta-demo-cursor.flash::after { content: ""; position: absolute; inset: -8px; border: 2px solid rgba(52,211,153,.8); border-radius: 50%; animation: cuesta-demo-pulse .34s ease-out forwards; }',
      '@keyframes cuesta-demo-pulse { from { transform: scale(.55); opacity: 1; } to { transform: scale(1.45); opacity: 0; } }',
      '@media (prefers-reduced-motion: reduce) { #cuesta-demo-cursor { transition: none; } #cuesta-demo-cursor.flash::after { animation: none; } }'
    ].join('\\n')
    document.head.appendChild(style)
    const overlay = document.createElement('div')
    overlay.id = 'cuesta-demo-overlay'
    overlay.innerHTML = '<div id="cuesta-demo-scene"></div><div id="cuesta-demo-status"></div><div id="cuesta-demo-caption"></div><div id="cuesta-demo-cursor"></div>'
    document.body.appendChild(overlay)
    return true
  })()`)
}

async function setOverlay({ caption = '', scene = '', status = '' }) {
  await evaluate(`(() => {
    const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value }
    setText('cuesta-demo-caption', ${JSON.stringify(caption)})
    setText('cuesta-demo-scene', ${JSON.stringify(scene)})
    const statusEl = document.getElementById('cuesta-demo-status')
    if (statusEl) {
      statusEl.textContent = ${JSON.stringify(status)}
      statusEl.classList.toggle('has-text', Boolean(${JSON.stringify(status)}))
    }
    return true
  })()`)
}

async function setCursor(position) {
  if (!position) return
  await evaluate(`(() => {
    const cursor = document.getElementById('cuesta-demo-cursor')
    if (!cursor) return false
    cursor.style.left = ${JSON.stringify(position.x)} + 'px'
    cursor.style.top = ${JSON.stringify(position.y)} + 'px'
    cursor.classList.add('visible', 'flash')
    window.setTimeout(() => cursor.classList.remove('flash'), 420)
    return true
  })()`)
}

async function clickButton(kind, value) {
  const safe = JSON.stringify(value)
  const predicate =
    kind === 'exact'
      ? `b.textContent.trim() === ${safe}`
      : kind === 'prefix'
        ? `b.textContent.trim().startsWith(${safe})`
        : `b.textContent.includes(${safe})`
  for (let i = 0; i < 90; i++) {
    const result = await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((b) => ${predicate})
      if (!button) return null
      button.scrollIntoView({ block: 'center', inline: 'center' })
      const rect = button.getBoundingClientRect()
      button.click()
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), text: button.textContent.trim() }
    })()`)
    if (result) {
      await setCursor(result)
      await sleep(180)
      return result
    }
    await sleep(100)
  }
  throw new Error(`Button not found (${kind}): ${value}`)
}

async function navigate(path) {
  await send('Page.navigate', { url: `${baseUrl}${path}` })
  await waitForReady()
  await installOverlay()
  await sleep(220)
}

async function executeAction(action) {
  if (action.type === 'click') return clickButton('exact', action.value)
  if (action.type === 'clickContains') return clickButton('contains', action.value)
  if (action.type === 'clickPrefix') return clickButton('prefix', action.value)
  if (action.type === 'nav') return navigate(action.value)
  if (action.type === 'focusScratchpad') {
    const result = await evaluate(`(() => {
      const el = document.querySelector('textarea.scratchpad-textarea')
      if (!el) return null
      el.scrollIntoView({ block: 'center' })
      el.focus()
      const rect = el.getBoundingClientRect()
      return { x: Math.round(rect.left + 80), y: Math.round(rect.top + 36), text: 'scratchpad' }
    })()`)
    if (result) await setCursor(result)
    return result
  }
  if (action.type === 'insertDictation') {
    const result = await evaluate(`(() => {
      const el = document.querySelector('textarea.scratchpad-textarea')
      if (!el) return null
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      if (setter) setter.call(el, ${JSON.stringify(action.value)})
      else el.value = ${JSON.stringify(action.value)}
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      return el.value
    })()`)
    await sleep(220)
    return result
  }
  if (action.type === 'scrollMainTop') {
    return evaluate(`(() => {
      const el = document.querySelector('main') || document.scrollingElement
      if (el) el.scrollTop = 0
      return true
    })()`)
  }
  if (action.type === 'dictation' || action.type === 'dictationNotice') return null
  throw new Error(`Unknown action type: ${action.type}`)
}

function sceneForCue(index) {
  if (index <= 8) return 'Scene 1 · Personal switch'
  if (index <= 11) return 'Scene 2 · Dictation'
  if (index <= 13) return 'Scene 3 · Engine status'
  return 'Scene 3 · Floating HUD'
}

function statusForCue(index, current) {
  if (index === 9) return ''
  if (index === 10) return current.includes('final') ? current : 'Dictation · listening'
  if (index === 12) return 'Engine · Whisper Neural'
  if (index === 13) return 'Formatter · deterministic fallback'
  if (index === 14) return 'Hotkey · Shift + Win'
  if (index === 15) return 'Local-first · always on device'
  return current
}

async function captureFrame(name) {
  await sleep(260)
  const result = await send('Page.captureScreenshot', {
    format: 'jpeg',
    quality: 84,
    fromSurface: true,
    captureBeyondViewport: false,
  })
  const file = join(framesDir, `${name}.jpg`)
  writeFileSync(file, Buffer.from(result.data, 'base64'))
  return file
}

function formatTime(ms, vtt) {
  const hours = Math.floor(ms / 3600000)
  const minutes = Math.floor((ms % 3600000) / 60000)
  const seconds = Math.floor((ms % 60000) / 1000)
  const millis = ms % 1000
  const base = `${pad(minutes)}:${pad(seconds)}.${String(millis).padStart(3, '0')}`
  return vtt && hours ? `${pad(hours)}:${base}` : base
}

function writeCaptions() {
  const vtt = [
    'WEBVTT',
    '',
    ...timing.cues.flatMap((cue) => [
      `${formatTime(cue.startMs, true)} --> ${formatTime(cue.startMs + cue.durationMs, true)}`,
      cue.caption,
      '',
    ]),
  ].join('\n')
  const srt = timing.cues
    .map(
      (cue, i) =>
        `${i + 1}\n${formatTime(cue.startMs, false).replace('.', ',')} --> ${formatTime(
          cue.startMs + cue.durationMs,
          false
        ).replace('.', ',')}\n${cue.caption}\n`
    )
    .join('\n')
  writeFileSync(join(outputDir, 'cuesta-demo.vtt'), vtt)
  writeFileSync(join(outputDir, 'cuesta-demo.srt'), srt)
}

function writePublishNotes(durationSeconds) {
  const text = `# Cuesta demo video

Generated locally from the README's three submission beats: personal switch, dictation, and engine fallback plus floating HUD.

- \`cuesta-demo.mp4\` — ${durationSeconds.toFixed(1)}s, 1280x800, H.264 + AAC
- \`cuesta-demo.srt\` / \`cuesta-demo.vtt\` — timed captions
- \`thumbnail.jpg\` — first frame

Narration: Windows SAPI, Microsoft Zira Desktop. App capture: headless Chrome DevTools Protocol against the Vite dev server with a fake camera. Global hotkeys and native paste require the Electron build; those beats are represented with an on-screen status pill and the browser scratchpad path.

Regenerate with the dev server running in a second shell:

\`\`\`powershell
npm run dev
# then, in another shell:
npm run demo:video
\`\`\`

Requires Chrome, PowerShell System.Speech, ffmpeg, and ffprobe.
`
  writeFileSync(join(outputDir, 'PUBLISH.md'), text)
}

async function main() {
  await connect()
  await waitForReady()
  await installOverlay()
  await setOverlay({ caption: 'Cuesta · LaunchPad Hacks 2026', scene: 'Demo', status: 'Local-first · Windows' })

  const segments = []
  let lastFile = await captureFrame('lead')
  segments.push({ file: lastFile, durationMs: timing.cues[0].startMs })

  let status = 'Local-first · Windows'
  for (const cue of timing.cues) {
    status = statusForCue(cue.index, status)
    const actions = cue.actions || []
    const actionTimes = actions.map((action) => Math.min(Math.max(action.at, 1), cue.durationMs - 1))
    const boundaries = [...new Set([0, ...actionTimes, cue.durationMs])].sort((a, b) => a - b)
    for (let i = 0; i < boundaries.length - 1; i++) {
      const at = boundaries[i]
      const due = actions.filter((action) => Math.min(Math.max(action.at, 1), cue.durationMs - 1) === at)
      for (const action of due) {
        await executeAction(action)
        if (action.type === 'dictation') {
          const labels = {
            starting: 'Dictation · starting',
            listening: 'Dictation · listening',
            done: 'Dictation · final text',
          }
          status = labels[action.value] || 'Dictation'
        } else if (action.type === 'dictationNotice') {
          status = action.value
        }
      }
      await setOverlay({ caption: cue.caption, scene: sceneForCue(cue.index), status })
      const file = await captureFrame(`${pad(cue.index)}-${pad(i)}`)
      segments.push({ file, durationMs: boundaries[i + 1] - at })
      lastFile = file
    }
  }
  segments.push({ file: lastFile, durationMs: 1000 })

  const listPath = join(demoDir, 'frames', 'concat.txt')
  const list = segments.flatMap((segment) => [
    `file '${segment.file.replace(/\\/g, '/')}'`,
    `duration ${(segment.durationMs / 1000).toFixed(3)}`,
  ])
  list.push(`file '${lastFile.replace(/\\/g, '/')}'`)
  writeFileSync(listPath, list.join('\n') + '\n')

  const output = join(outputDir, 'cuesta-demo.mp4')
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-i',
      audioPath,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-vf',
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
      '-r',
      String(timing.fps || 10),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      output,
    ],
    { stdio: 'inherit' }
  )

  copyFileSync(segments[0].file, join(outputDir, 'thumbnail.jpg'))
  writeCaptions()
  const durationSeconds = parseFloat(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', output], {
      encoding: 'utf8',
    }).trim()
  )
  writePublishNotes(durationSeconds)
  console.log(`video: ${output}`)
  console.log(`duration: ${durationSeconds.toFixed(1)}s`)
  console.log(`console errors: ${consoleErrors.length ? JSON.stringify(consoleErrors.slice(0, 4)) : 'none'}`)
}

try {
  await main()
} finally {
  try {
    ws?.close()
  } catch {}
  chrome.kill()
}
