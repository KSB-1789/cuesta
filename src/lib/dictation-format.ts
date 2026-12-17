import { DEFAULT_APPS, loadCustomApps, type ParsedIntent } from './app-registry'
import type { DeviceCommand } from './types'

const SPOKEN_PUNCTUATION: Array<[RegExp, string]> = [
  [/\bnew paragraph\b/gi, '\n\n'],
  [/\b(new line|next line)\b/gi, '\n'],
  [/\bquestion mark\b/gi, '?'],
  [/\b(exclamation mark|exclamation point)\b/gi, '!'],
  [/\b(period|full stop)\b/gi, '.'],
  [/\bcomma\b/gi, ','],
  [/\bcolon\b/gi, ':'],
  [/\bsemicolon\b/gi, ';'],
  [/\b(open paren|open parenthesis)\b/gi, '('],
  [/\b(close paren|close parenthesis)\b/gi, ')'],
  [/\bhyphen\b/gi, '-'],
  [/\bdash\b/gi, ' - '],
]

const BACKTRACK_MARKERS =
  /\b(?:actually|i mean|i meant|sorry|no wait|no sorry|rather|wait no|correction)\b/gi

const VALID_DEVICE_COMMANDS: Set<DeviceCommand> = new Set([
  'switch-window',
  'close-window',
  'minimize-window',
  'maximize-window',
  'snap-left',
  'snap-right',
  'show-desktop',
  'scroll-left',
  'scroll-right',
  'zoom-in',
  'zoom-out',
  'volume-up',
  'volume-down',
  'volume-mute',
  'undo',
  'copy',
  'paste',
  'escape',
])

function applyBacktrackCleanup(text: string): string {
  // Voxa-style backtrack: keep the correction after markers like "actually", "I mean", "sorry".
  let out = text
  for (let i = 0; i < 3; i += 1) {
    BACKTRACK_MARKERS.lastIndex = 0
    let match: RegExpExecArray | null
    let last: RegExpExecArray | null = null
    while ((match = BACKTRACK_MARKERS.exec(out)) !== null) last = match
    if (!last) break
    const before = out.slice(0, last.index).trim()
    const after = out.slice(last.index + last[0].length).trim()
    if (before && after) out = after
    else break
  }
  return out
}

function normalizeSpokenLists(text: string): string {
  // Simple "one ... two ... three ..." -> numbered list.
  const m = text.match(/\b(?:one|1)\b\s+(.+)/i)
  if (!m) return text
  const hasTwo = /\b(?:two|2)\b/i.test(text)
  const hasThree = /\b(?:three|3)\b/i.test(text)
  if (!hasTwo) return text
  const parts = text
    .split(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|1|2|3|4|5|6|7|8|9|10)\b/gi)
    .map((p) => p.replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '').trim())
    .filter(Boolean)
  if (parts.length < 2 || parts.length > 10) return text
  // Avoid converting normal sentences with incidental numbers.
  if (!hasThree && parts.length < 2) return text
  return parts.map((p, i) => `${i + 1}. ${p}`).join('\n')
}

/**
 * Deterministic low-latency cleanup for continuous speech transcripts:
 * applies spoken punctuation, removes filler disfluencies, tightens spacing,
 * and ensures sentence-start capitalization.
 */
export function formatDictatedTranscript(raw: string): string {
  let text = String(raw || '').replace(/\s+/g, ' ').trim()
  if (!text) return ''

  // Remove common hesitation/filler disfluencies.
  text = text.replace(/\b(?:uh+|um+|erm+|hmm+|mm+)\b[\s,]*/gi, ' ')
  text = text.replace(/\b(?:like,?|you know,?|i guess,?|sort of,?|kind of)\b\s*/gi, (m) => {
    // Keep "kind of/sort of" only when it is likely meaningful by requiring following word? Safer to drop as filler in dictation.
    return /^(like|you know|i guess)/i.test(m) ? ' ' : ' '
  })
  text = text.replace(/\b(i\s+mean|you\s+know)\b/gi, ' ')
  text = text.replace(/\s{2,}/g, ' ').trim()

  text = applyBacktrackCleanup(text)

  for (const [pattern, symbol] of SPOKEN_PUNCTUATION) {
    text = text.replace(pattern, symbol)
  }

  // Collapse runs of spaces/tabs while preserving explicit newlines
  text = text.replace(/[ \t]{2,}/g, ' ')
  text = text.replace(/\s+([.,?!:;\)\]])/g, '$1')
  text = text.replace(/([\(\[])\s+/g, '$1')
  text = text.replace(/([.,?!:;])([^\s\n.,?!:;\)\]'"0-9])/g, '$1 $2')
  text = text.replace(/\s*-\s*/g, '-')
  text = text.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n')
  text = text.trim()

  if (!text) return ''

  const listed = normalizeSpokenLists(text)
  text = listed

  // Capitalize first letter and characters after sentence-ending punctuation/newlines
  text = text.charAt(0).toUpperCase() + text.slice(1)
  text = text.replace(/([.?!\n]\s*)([a-z])/g, (_, prefix: string, ch: string) => `${prefix}${ch.toUpperCase()}`)
  text = text.replace(/\b(i)\b/g, 'I')
  text = text.replace(/\b(i')/g, "I'")

  // Ensure terminal punctuation for short/medium dictated statements.
  if (!/[.?!\n]$/.test(text) && !/\n/.test(text) && text.split(/\s+/).length >= 3) {
    text += '.'
  }

  return text.trim()
}

/**
 * Optionally refines a dictated utterance using local Ollama (when enabled and reachable)
 * before falling back to deterministic formatting. Never drops user content on timeout.
 */
export async function refineTranscriptWithAi(
  raw: string,
  options: { enabled: boolean; model: string }
): Promise<string> {
  const baseline = formatDictatedTranscript(raw)
  if (!baseline) return ''
  if (!options.enabled || baseline.split(/\s+/).length < 3) return baseline

  try {
    const clean = await window.cuestaDesktop?.cleanTranscriptWithAi?.(baseline, options.model)
    if (clean && clean.trim()) {
      return clean.trim()
    }
  } catch {
    // Silent fallback to deterministic formatter when Ollama is offline
  }
  return baseline
}

export async function resolveControlIntentWithAi(
  phrase: string,
  options: { enabled: boolean; model: string; appNames: string[] }
): Promise<ParsedIntent | null> {
  if (!options.enabled || !phrase.trim()) return null
  try {
    const res = await window.cuestaDesktop?.parseControlIntentWithAi?.(
      phrase,
      options.model,
      options.appNames
    )
    if (!res || typeof res !== 'object') return null

    if (res.type === 'device-cmd' && VALID_DEVICE_COMMANDS.has(res.command as DeviceCommand)) {
      return {
        type: 'device-cmd',
        command: res.command as DeviceCommand,
        label: res.label || res.command,
      }
    }
    if (res.type === 'click-element' && typeof res.targetName === 'string' && res.targetName.trim()) {
      return { type: 'click-element', targetName: res.targetName.trim() }
    }
    if (res.type === 'open-app') {
      const allApps = [...DEFAULT_APPS, ...loadCustomApps()]
      const matched = allApps.find(
        (a) =>
          a.id === res.appId ||
          a.name.toLowerCase() === String(res.appName || '').toLowerCase() ||
          a.voiceTriggers.includes(String(res.appName || '').toLowerCase())
      )
      if (matched) {
        return { type: 'open-app', appId: matched.id, appName: matched.name }
      }
    }
    if (res.type === 'action' && typeof res.action === 'string') {
      return { type: 'action', action: res.action as any }
    }
  } catch {
    // Fallback gracefully
  }
  return null
}
