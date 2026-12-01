import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'

const root = process.cwd()
const demoDir = join(root, '.demo')
const audioDir = join(demoDir, 'audio')
mkdirSync(audioDir, { recursive: true })

const cues = JSON.parse(readFileSync(join(demoDir, 'narration.json'), 'utf8'))
const psEscape = (value) => String(value).replace(/'/g, "''")

const items = cues
  .map((cue, i) => {
    const path = join(audioDir, `cue-${String(i + 1).padStart(2, '0')}.wav`).replace(/\\/g, '/')
    return `  @{ Path = '${psEscape(path)}'; Text = '${psEscape(cue.text)}' }`
  })
  .join(',\n')

const ps = `Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft Zira Desktop')
$s.Rate = 0
$items = @(
${items}
)
foreach ($item in $items) {
  $s.SetOutputToWaveFile($item.Path)
  $s.Speak($item.Text)
}
$s.Dispose()
Write-Output 'narration generated'
`
const psPath = join(demoDir, 'generate-narration.ps1')
writeFileSync(psPath, ps)
const tts = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
  encoding: 'utf8',
  cwd: root,
})
if (tts.status !== 0) throw new Error(tts.stderr || tts.stdout || 'TTS failed')

const silencePath = join(audioDir, 'silence.wav')
const leadPath = join(audioDir, 'lead.wav')
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=22050:cl=mono', '-t', '0.3', silencePath])
run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=22050:cl=mono', '-t', '1.0', leadPath])

const durationOf = (path) =>
  parseFloat(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path]).trim())

const list = [`file '${leadPath.replace(/\\/g, '/')}'`]
const timed = []
let cursor = 1000
for (let i = 0; i < cues.length; i++) {
  const path = join(audioDir, `cue-${String(i + 1).padStart(2, '0')}.wav`)
  const durationMs = Math.round(durationOf(path) * 1000)
  timed.push({
    index: i + 1,
    startMs: cursor,
    durationMs,
    text: cues[i].text,
    caption: cues[i].caption,
    actions: cues[i].actions || [],
  })
  list.push(`file '${path.replace(/\\/g, '/')}'`)
  cursor += durationMs
  if (i < cues.length - 1) {
    list.push(`file '${silencePath.replace(/\\/g, '/')}'`)
    cursor += 300
  }
}
const listPath = join(audioDir, 'concat.txt')
writeFileSync(listPath, list.join('\n') + '\n')
const narrationPath = join(demoDir, 'narration.wav')
run('ffmpeg', [
  '-y',
  '-f', 'concat',
  '-safe', '0',
  '-i', listPath,
  '-af', 'aresample=48000',
  '-c:a', 'pcm_s16le',
  narrationPath,
])

const totalMs = cursor + 1000
writeFileSync(
  join(demoDir, 'timing.json'),
  JSON.stringify({ fps: 10, width: 1280, height: 800, totalMs, cues: timed }, null, 2)
)
console.log(`narration: ${(totalMs / 1000).toFixed(1)}s, ${timed.length} cues`)
