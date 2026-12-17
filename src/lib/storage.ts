import type { ActionKind, Settings, SignalKind, SwitchProfile } from './types'
import { clamp, computeFeatureWeights } from './signal'

const PROFILE_KEY = 'cuesta:profiles:v1'
const SETTINGS_KEY = 'cuesta:settings:v1'
// Bumped whenever persistence semantics change. Version 1 had the head cursor
// forced on by the default, so installs that never opted in kept steering the
// OS cursor even after every trained switch was deleted. Loading a version 1
// payload now requires a fresh, explicit opt-in.
// Bumped when settings semantics change. Version 3 adds Groq cloud dictation prefs
// (key itself is stored in the desktop main process, never in localStorage).
const SETTINGS_VERSION = 3
const FEATURE_COUNT = 55

const VALID_SIGNALS: SignalKind[] = [
  'eyebrow',
  'brow-furrow',
  'head-tilt',
  'head-turn',
  'nod',
  'mouth-open',
  'mouth-pucker',
  'smile',
  'jaw',
  'blink-hold',
  'wink-left',
  'wink-right',
  'squint',
  'cheek-puff',
  'finger-snap',
]

const VALID_ACTIONS: ActionKind[] = [
  'click',
  'double-click',
  'right-click',
  'select',
  'scroll-down',
  'scroll-up',
  'next',
  'previous',
  'back',
  'key',
  'dictation',
  'toggle-pointer',
  'recenter-pointer',
  'pause-gestures',
  'launch-app',
]

const demoBaseline = Array(FEATURE_COUNT).fill(0.02)
const demoPrototype = Array(FEATURE_COUNT).fill(0.02)
demoPrototype[2] = 0.65 // browInnerUp
demoPrototype[3] = 0.55 // browOuterUpLeft
demoPrototype[4] = 0.55 // browOuterUpRight
const demoWeights = computeFeatureWeights(demoPrototype, demoBaseline, 'eyebrow')

// Head cursor is a deliberate opt-in: it moves the real OS pointer, so it must
// never be armed by a default or by a leftover stored setting.
export const DEFAULT_HEAD_POINTER: import('./types').HeadPointerConfig = {
  enabled: false,
  sensitivity: 1.4,
  deadzone: 0.008,
  smoothing: 0.55,
  invertX: false,
  invertY: false,
  dwellClick: false,
  dwellMs: 900,
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isValidVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.length >= FEATURE_COUNT && value.every(isFiniteNumber)
}

/**
 * Rebuilds a profile from persisted JSON, dropping anything that could not have
 * come from this build (ghost records from renames, partial imports, stale
 * vectors). A profile that fails validation is removed from storage on load so
 * it can never fire an action again.
 */
function normalizeProfile(input: unknown): SwitchProfile | null {
  if (!input || typeof input !== 'object') return null
  const profile = input as Partial<SwitchProfile>
  if (typeof profile.id !== 'string' || !profile.id) return null
  if (typeof profile.name !== 'string') return null
  if (!VALID_SIGNALS.includes(profile.signal as SignalKind)) return null
  if (!VALID_ACTIONS.includes(profile.action as ActionKind)) return null
  if (!isValidVector(profile.prototype)) return null

  const mean = profile.baseline?.mean
  if (!isValidVector(mean)) return null
  const std = isValidVector(profile.baseline?.std) ? profile.baseline!.std : mean.map(() => 0.05)
  if (!isFiniteNumber(profile.sensitivity) || !isFiniteNumber(profile.holdMs) || !isFiniteNumber(profile.cooldownMs)) {
    return null
  }

  const weights = isValidVector(profile.weights) ? profile.weights : undefined
  return {
    id: profile.id,
    name: profile.name,
    signal: profile.signal as SignalKind,
    action: profile.action as ActionKind,
    key: typeof profile.key === 'string' ? profile.key : undefined,
    targetAppId: typeof profile.targetAppId === 'string' ? profile.targetAppId : undefined,
    sensitivity: clamp(profile.sensitivity),
    holdMs: Math.max(0, Math.round(profile.holdMs)),
    cooldownMs: Math.max(0, Math.round(profile.cooldownMs)),
    prototype: profile.prototype,
    baseline: { mean, std },
    weights,
    repetitions: isFiniteNumber(profile.repetitions) ? Math.max(1, Math.round(profile.repetitions)) : 3,
    trainedAt: typeof profile.trainedAt === 'string' ? profile.trainedAt : new Date(0).toISOString(),
    demo: profile.demo === true,
    enabled: profile.enabled !== false,
  }
}

export const demoProfile: SwitchProfile = {
  id: 'demo-eyebrow',
  name: 'Eyebrow raise → Click',
  signal: 'eyebrow',
  action: 'click',
  sensitivity: 0.54,
  holdMs: 160,
  cooldownMs: 650,
  prototype: demoPrototype,
  baseline: { mean: demoBaseline, std: Array(55).fill(0.04) },
  weights: demoWeights,
  repetitions: 3,
  trainedAt: '2026-11-06T17:00:00.000Z',
  demo: true,
  enabled: true,
}

export function loadProfiles(includeDemo = false): SwitchProfile[] {
  let parsed: unknown = []
  try {
    parsed = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? '[]')
  } catch {
    // Recover to the empty local state if a previous import was incomplete.
  }

  const cleaned: SwitchProfile[] = []
  const seen = new Set<string>()
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      const profile = normalizeProfile(entry)
      if (!profile || seen.has(profile.id)) continue
      seen.add(profile.id)
      cleaned.push(profile)
    }
  }

  const result = cleaned.length ? cleaned : includeDemo ? [demoProfile] : []
  // Write the healed list back so a deleted or corrupt record cannot be
  // resurrected by the next launch (or by a second window).
  saveProfiles(result)
  return result
}

export function saveProfiles(profiles: SwitchProfile[]): void {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profiles))
  } catch {
    // Quota or privacy-mode failures must not break live switch detection.
  }
}

export function loadSettings(): Settings {
  try {
    const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as
      | (Partial<Settings> & { version?: number })
      | null
    const legacyPointer = (parsed?.version ?? 1) < 2
    const rawProvider = parsed?.speechProvider as string | undefined
    const speechProvider: Settings['speechProvider'] =
      rawProvider === 'whisper' ||
      rawProvider === 'groq' ||
      rawProvider === 'windows-voice-typing' ||
      rawProvider === 'windows-speech' ||
      rawProvider === 'browser-speech'
        ? rawProvider === 'windows-speech'
          ? 'whisper'
          : rawProvider
        : 'whisper'
    return {
      activeProfileId: parsed?.activeProfileId ?? null,
      scanIntervalMs: parsed?.scanIntervalMs ?? 2400,
      browserSpeechFallback: parsed?.browserSpeechFallback ?? false,
      reducedMotion: parsed?.reducedMotion ?? false,
      hudMode: parsed?.hudMode ?? 'studio',
      speechProvider,
      voiceMode: parsed?.voiceMode === 'control' ? 'control' : 'dictation',
      ollamaEnabled: parsed?.ollamaEnabled ?? true,
      ollamaModel: parsed?.ollamaModel || 'qwen2.5:3b',
      groqModel: parsed?.groqModel || 'whisper-large-v3-turbo',
      groqLanguage: parsed?.groqLanguage || 'en',
      headPointer: {
        ...DEFAULT_HEAD_POINTER,
        ...(parsed?.headPointer ?? {}),
        // Version 1 wrote `enabled: true` from the default even when the user
        // never turned the cursor on. Ignore that inherited value once; a real
        // opt-in is written with version 2 and is honored from then on.
        ...(legacyPointer ? { enabled: false } : {}),
      },
      gesturesPaused: false,
      fingerSnapEnabled: parsed?.fingerSnapEnabled ?? false,
    }
  } catch {
    return {
      activeProfileId: null,
      scanIntervalMs: 2400,
      browserSpeechFallback: false,
      reducedMotion: false,
      hudMode: 'studio',
      speechProvider: 'whisper',
      voiceMode: 'dictation',
      ollamaEnabled: true,
      ollamaModel: 'qwen2.5:3b',
      groqModel: 'whisper-large-v3-turbo',
      groqLanguage: 'en',
      headPointer: { ...DEFAULT_HEAD_POINTER },
      gesturesPaused: false,
      fingerSnapEnabled: false,
    }
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...settings, version: SETTINGS_VERSION }))
  } catch {
    // Settings persistence is best-effort; live control must keep working.
  }
}

export function exportProfiles(profiles: SwitchProfile[]): void {
  const payload = JSON.stringify({ app: 'cuesta', version: 1, exportedAt: new Date().toISOString(), profiles }, null, 2)
  const blob = new Blob([payload], { type: 'application/json' })
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = `cuesta-profiles-${new Date().toISOString().slice(0, 10)}.json`
  link.click()
  URL.revokeObjectURL(href)
}

export async function importProfiles(file: File): Promise<SwitchProfile[]> {
  const text = await file.text()
  const parsed = JSON.parse(text) as { profiles?: SwitchProfile[] } | SwitchProfile[]
  const profiles = Array.isArray(parsed) ? parsed : parsed.profiles
  if (!Array.isArray(profiles) || profiles.some((profile) => !profile.id || !profile.name || !profile.signal || !profile.action)) {
    throw new Error('That file does not look like a Cuesta profile export.')
  }
  return profiles
}
