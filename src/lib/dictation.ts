import { desktopAvailable, sendDesktopAction, launchDesktopApp, type DesktopDictationEvent } from './desktop'
import { DEFAULT_APPS, loadCustomApps, parseVoiceCommand, type ParsedIntent } from './app-registry'
import { formatDictatedTranscript, refineTranscriptWithAi, resolveControlIntentWithAi } from './dictation-format'
import type { ActionKind, Settings, VoiceMode } from './types'

export type DictationState = 'off' | 'starting' | 'listening' | 'transcribing' | 'done' | 'error'

export interface DictationPayload {
  state: DictationState
  text: string
  isInterim?: boolean
  isFinal?: boolean
  volume?: number
  engine?: string
}

type DictationCallback = (payload: DictationPayload) => void
type VoiceActionHandler = (action: ActionKind) => void
type VoiceModeHandler = (mode: VoiceMode) => void

// Controls that hold text. Ranges, checkboxes and buttons must never be treated
// as insertion targets, or a focused slider would swallow a whole dictation.
const NON_TEXT_INPUT_TYPES = new Set([
  'range',
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'file',
  'color',
  'image',
  'hidden',
])

function isTextControl(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false
  if (typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement) return true
  if (typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement) {
    const type = String((el as HTMLInputElement).type || 'text').toLowerCase()
    return !NON_TEXT_INPUT_TYPES.has(type)
  }
  return false
}

/**
 * Write text into an input/textarea through the prototype setter.
 * React tracks the value on the element instance, so assigning `el.value`
 * directly makes React drop the change and re-render the old state. Calling the
 * native setter keeps the tracker stale, so the dispatched `input` event is
 * accepted and controlled components (and any framework with the same guard)
 * actually receive the dictated text.
 */
function writeTextValue(el: HTMLInputElement | HTMLTextAreaElement, nextValue: string): void {
  const proto =
    typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue)
  } else {
    ;(el as any).value = nextValue
  }
}

export class DictationService {
  private recognition: any = null
  private isListening = false
  private togglePending = false
  private audioContext: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private micStream: MediaStream | null = null
  private animFrameId: number | null = null
  private callbacks: Set<DictationCallback> = new Set()
  private actionHandler: VoiceActionHandler | null = null
  private voiceModeHandler: VoiceModeHandler | null = null
  private provider: Settings['speechProvider'] = 'whisper'
  private voiceMode: VoiceMode = 'dictation'
  private modeOverride: VoiceMode | null = null
  private aiConfig = { enabled: true, model: 'qwen2.5:3b' }
  private currentVolume = 0
  private lastText = ''
  private pendingAnalysis = false
  private engine = 'whisper'
  private lastState: DictationState = 'off'
  private lastFinal = { text: '', at: 0 }
  private holdToTalk = false
  private holdPendingFlush = false
  private holdTranscript = ''
  private holdFlushTimer: ReturnType<typeof setTimeout> | null = null

  constructor() {
    this.initRecognition()
  }

  public setProvider(provider: Settings['speechProvider']): void {
    this.provider = provider
    if (typeof window !== 'undefined') {
      window.cuestaDesktop?.setDictationMode?.(this.activeMode, provider)
    }
  }

  public setVoiceMode(mode: VoiceMode): void {
    this.voiceMode = mode
    if (typeof window !== 'undefined') {
      window.cuestaDesktop?.setDictationMode?.(mode, this.provider)
    }
  }

  public getVoiceMode(): VoiceMode {
    return this.voiceMode
  }

  /**
   * Temporary mode owned by the Win+Alt hold chord. It never touches the user's
   * saved preference, so the next Ctrl+Win utterance is dictation again as soon
   * as the control hold finishes.
   */
  public setModeOverride(mode: VoiceMode | null): void {
    this.modeOverride = mode
    // Deliberately does NOT call setDictationMode(): main.cjs already switched the
    // worker for this hold. Echoing it back would be recorded as the user's saved
    // mode, leaving the worker in Control after the hold and making the next
    // Ctrl+Win utterance come back as a command (recognised, but never typed).
  }

  public getModeOverride(): VoiceMode | null {
    return this.modeOverride
  }

  private get activeMode(): VoiceMode {
    return this.modeOverride ?? this.voiceMode
  }

  public setAiConfig(enabled: boolean, model: string): void {
    this.aiConfig = { enabled, model: model || 'qwen2.5:3b' }
  }

  public setActionHandler(handler: VoiceActionHandler | null): void {
    this.actionHandler = handler
  }

  public setVoiceModeHandler(handler: VoiceModeHandler | null): void {
    this.voiceModeHandler = handler
  }

  private initRecognition() {
    if (typeof window === 'undefined') return
    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    if (!SpeechRecognition) return

    try {
      this.recognition = new SpeechRecognition()
      this.recognition.continuous = true
      this.recognition.interimResults = true
      this.recognition.lang = 'en-US'

      this.recognition.onstart = () => {
        this.isListening = true
        this.notify({ state: 'listening', text: 'Listening… speak now.', isFinal: false, volume: 0 })
      }

      this.recognition.onresult = (event: any) => {
        let interim = ''
        let final = ''

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          if (event.results[i].isFinal) {
            final += event.results[i][0].transcript
          } else {
            interim += event.results[i][0].transcript
          }
        }

        const transcript = (final || interim).trim()
        if (transcript) {
          this.lastText = transcript
          this.notify({
            state: 'listening',
            text: transcript,
            isInterim: !final,
            isFinal: Boolean(final),
            volume: this.currentVolume,
          })
          if (final) {
            void this.processFinalSpeech(final, true)
          }
        }
      }

      this.recognition.onerror = (event: any) => {
        this.notify({ state: 'error', text: `Speech notice: ${event.error}` })
        this.stop()
      }

      this.recognition.onend = () => {
        this.isListening = false
        this.stopAudioAnalysis()
        this.notify({ state: 'off', text: '' })
      }
    } catch {
      this.recognition = null
    }
  }

  private startAudioAnalysis() {
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) return
    this.pendingAnalysis = true
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        if (!this.isListening || !this.pendingAnalysis) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        this.micStream = stream
        this.audioContext = new (window.AudioContext || (window as any).webkitAudioContext)()
        const source = this.audioContext.createMediaStreamSource(stream)
        this.analyser = this.audioContext.createAnalyser()
        this.analyser.fftSize = 256
        source.connect(this.analyser)

        const dataArray = new Uint8Array(this.analyser.frequencyBinCount)
        const checkVolume = () => {
          if (!this.analyser) return
          this.analyser.getByteFrequencyData(dataArray)
          const avg = dataArray.reduce((acc, v) => acc + v, 0) / dataArray.length
          this.currentVolume = Math.min(100, Math.round((avg / 128) * 100))
          this.animFrameId = requestAnimationFrame(checkVolume)
        }
        checkVolume()
      })
      .catch(() => {
        this.pendingAnalysis = false
      })
  }

  private stopAudioAnalysis() {
    this.pendingAnalysis = false
    if (this.animFrameId) cancelAnimationFrame(this.animFrameId)
    this.animFrameId = null
    this.micStream?.getTracks().forEach((track) => track.stop())
    this.micStream = null
    this.audioContext?.close().catch(() => undefined)
    this.audioContext = null
    this.analyser = null
    this.currentVolume = 0
  }

  public subscribe(callback: DictationCallback): () => void {
    this.callbacks.add(callback)
    return () => this.callbacks.delete(callback)
  }

  private notify(payload: DictationPayload) {
    this.lastState = payload.state
    const full = payload.engine ? payload : { ...payload, engine: this.engine }
    this.callbacks.forEach((cb) => cb(full))
  }

  public getEngine(): string {
    return this.engine
  }

  public async toggle(): Promise<{ ok: boolean; state: DictationState }> {
    if (this.togglePending) return { ok: true, state: this.lastState }
    if (this.isListening) {
      this.stop()
      return { ok: true, state: 'off' }
    }
    this.togglePending = true
    try {
      const res = await this.start()
      return { ok: res, state: res ? 'listening' : 'error' }
    } finally {
      this.togglePending = false
    }
  }

  public syncDesktopStatus(payload: DesktopDictationEvent, handleRawText = true) {
    if (payload.engine) this.engine = payload.engine

    // Keep listening active across finalized utterances in continuous mode; only
    // 'off' and 'error' end the active session.
    if (payload.state === 'off' || payload.state === 'error') {
      this.isListening = false
    }
    if (payload.state === 'error') {
      // A failed hold must not leave a pending flush timer that would later
      // transcribe/paste stale partial text.
      this.holdToTalk = false
      this.holdPendingFlush = false
      this.holdTranscript = ''
      if (this.holdFlushTimer) {
        clearTimeout(this.holdFlushTimer)
        this.holdFlushTimer = null
      }
    }
    if (payload.state === 'listening' || payload.state === 'starting') {
      this.isListening = true
    }

    if (payload.isVolumeOnly) {
      this.currentVolume = payload.volume ?? 0
      this.notify({
        state: this.lastState === 'starting' ? 'starting' : 'listening',
        text: this.lastText,
        isInterim: true,
        volume: this.currentVolume,
      })
      return
    }

    if (payload.isFinal && payload.rawText && handleRawText) {
      const key = payload.rawText.toLowerCase()
      const now = Date.now()
      // Guard against a duplicated delivery of the same utterance.
      if (key === this.lastFinal.text && now - this.lastFinal.at < 500) return
      this.lastFinal = { text: key, at: now }
      this.lastText = payload.rawText
      void this.processFinalSpeech(payload.rawText, true, Boolean(payload.isCommand))
      return
    }

    this.lastText = payload.text || ''
    this.notify({
      state: payload.state as DictationState,
      text: this.lastText,
      isInterim: payload.isInterim,
      isFinal: payload.isFinal,
      volume: payload.volume ?? this.currentVolume,
    })

    // When the desktop speech worker finishes flushing on Ctrl+Win release, it emits STATUS:off
    // right after any final FINAL_B64 transcript. Flush the accumulated text now.
    if (payload.state === 'off' && this.holdPendingFlush) {
      void this.flushHoldTranscript()
    }
  }

  public async start(): Promise<boolean> {
    if (desktopAvailable() && window.cuestaDesktop && this.provider !== 'browser-speech') {
      window.cuestaDesktop.setDictationMode?.(this.activeMode, this.provider)
      const res = await window.cuestaDesktop.toggleDictation(this.provider)
      if (res.ok) {
        if (res.state === 'starting') {
          this.isListening = true
          this.lastText = 'Loading speech engine…'
          this.notify({ state: 'starting', text: this.lastText, volume: 0 })
        } else if (res.state === 'listening') {
          this.isListening = true
          this.lastText = this.activeMode === 'control' ? 'Control Mode listening…' : 'Dictation listening…'
          this.notify({ state: 'listening', text: this.lastText, volume: 0 })
        }
      } else if (res.reason) {
        this.notify({ state: 'error', text: res.reason })
      }
      return res.ok
    }

    if (!this.recognition) {
      this.notify({
        state: 'error',
        text: 'Use Windows Desktop app (Ctrl+Win) or Chromium/Edge for live speech recognition.',
      })
      return false
    }

    try {
      this.isListening = true
      this.recognition.start()
      this.startAudioAnalysis()
      return true
    } catch {
      this.isListening = false
      this.notify({
        state: 'error',
        text: 'Microphone or speech engine could not start. Check browser permissions.',
      })
      return false
    }
  }

  public stop(): void {
    if (desktopAvailable() && window.cuestaDesktop && this.provider !== 'browser-speech') {
      if (this.isListening) {
        void window.cuestaDesktop.toggleDictation(this.provider)
      }
    }
    try {
      this.recognition?.stop()
    } catch {}
    this.stopAudioAnalysis()
    this.isListening = false
    this.lastText = ''
    this.notify({ state: 'off', text: '' })
  }

  public handleEngineStatus(status: { engine?: string }): void {
    if (status?.engine) this.engine = status.engine
  }

  /**
   * Hold-to-talk: called when Ctrl+Win is pressed down.
   * On desktop, main.cjs already starts speechHost.startHoldToTalk() — do NOT call toggleDictation() here.
   */
  public startHoldToTalk(): void {
    if (this.holdFlushTimer) {
      clearTimeout(this.holdFlushTimer)
      this.holdFlushTimer = null
    }
    this.holdToTalk = true
    this.holdPendingFlush = false
    this.holdTranscript = ''
    this.isListening = true

    if (!desktopAvailable() || this.provider === 'browser-speech') {
      void this.start()
    }
    this.notify({ state: 'listening', text: 'Hold to talk… speak now.', isFinal: false, volume: 0 })
  }

  /**
   * Hold-to-talk: called when Ctrl+Win is released.
   * On desktop, main.cjs already sent STOP to the speech worker; wait for the worker to flush
   * any buffered audio (FINAL_B64 -> STATUS:off) before pasting/copying the accumulated transcript.
   */
  public stopHoldToTalk(): void {
    if (!this.holdToTalk) return
    this.holdToTalk = false
    this.holdPendingFlush = true

    if (!desktopAvailable() || this.provider === 'browser-speech') {
      try {
        this.recognition?.stop()
      } catch {}
      this.stopAudioAnalysis()
      this.isListening = false
      void this.flushHoldTranscript()
      return
    }

    this.notify({
      state: 'transcribing',
      text: this.holdTranscript || 'Transcribing…',
      isInterim: true,
      volume: 0,
    })

    // Safety fallback in case STATUS:off never arrives. Whisper transcribes the
    // whole held buffer after release, which routinely needs several seconds on
    // CPU, so this must stay well above the normal round trip.
    if (this.holdFlushTimer) clearTimeout(this.holdFlushTimer)
    this.holdFlushTimer = setTimeout(() => {
      if (this.holdPendingFlush) {
        void this.flushHoldTranscript()
      }
    }, 12000)
  }

  private async flushHoldTranscript(): Promise<void> {
    if (this.holdFlushTimer) {
      clearTimeout(this.holdFlushTimer)
      this.holdFlushTimer = null
    }
    this.holdPendingFlush = false
    const raw = this.holdTranscript.trim()
    this.holdTranscript = ''
    this.isListening = false

    if (!raw) {
      this.notify({ state: 'off', text: '' })
      return
    }

    try {
      const refined = await refineTranscriptWithAi(raw, this.aiConfig)
      this.insertPlainText(refined || formatDictatedTranscript(raw), true)
    } catch {
      this.insertPlainText(formatDictatedTranscript(raw), true)
    }
  }

  /** Whether hold-to-talk mode is currently active */
  public isHoldToTalkActive(): boolean {
    return this.holdToTalk || this.holdPendingFlush
  }

  private executeIntent(intent: ParsedIntent, rawPhrase: string): void {
    const customApps = loadCustomApps()

    if (intent.type === 'voice-mode') {
      this.setVoiceMode(intent.mode)
      this.voiceModeHandler?.(intent.mode)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('cuesta:voice:command', { detail: { text: rawPhrase, intent } }))
      }
      this.notify({
        state: this.isListening ? 'listening' : 'done',
        text: intent.mode === 'control' ? 'Switched to Device Control Mode' : 'Switched to Dictation Mode',
        isFinal: true,
      })
      return
    }

    if (intent.type === 'action') {
      if (this.actionHandler) {
        this.actionHandler(intent.action)
      } else {
        void sendDesktopAction(intent.action)
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('cuesta:action:triggered', { detail: { action: intent.action, source: 'voice' } })
          )
        }
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('cuesta:voice:command', { detail: { text: rawPhrase, intent } }))
      }
      this.notify({
        state: this.isListening ? 'listening' : 'done',
        text: `Command: ${rawPhrase}`,
        isFinal: true,
      })
      return
    }

    if (intent.type === 'device-cmd') {
      void window.cuestaDesktop?.runDeviceCommand?.(intent.command)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('cuesta:voice:command', { detail: { text: rawPhrase, intent } }))
        window.dispatchEvent(
          new CustomEvent('cuesta:action:triggered', { detail: { action: intent.label, source: 'voice' } })
        )
      }
      this.notify({
        state: this.isListening ? 'listening' : 'done',
        text: `Device: ${intent.label}`,
        isFinal: true,
      })
      return
    }

    if (intent.type === 'click-element') {
      void window.cuestaDesktop?.clickUiElement?.(intent.targetName).then((res) => {
        const msg = res?.ok
          ? `Clicked "${res.matchedName || intent.targetName}"`
          : res?.reason || `Target "${intent.targetName}" not visible`
        this.notify({
          state: this.isListening ? 'listening' : 'done',
          text: msg,
          isFinal: true,
        })
      })
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('cuesta:voice:command', { detail: { text: rawPhrase, intent } }))
      }
      return
    }

    if (intent.type === 'open-app') {
      const custom = customApps.find((a) => a.id === intent.appId)
      void launchDesktopApp(intent.appId, custom?.category === 'custom' ? custom.command : undefined)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('cuesta:voice:command', { detail: { text: rawPhrase, intent } }))
      }
      this.notify({
        state: this.isListening ? 'listening' : 'done',
        text: `Launched: ${intent.appName}`,
        isFinal: true,
      })
    }
  }

  /**
   * Async speech processing pipeline for live speech results:
   * handles Dictation Mode vs Device Control Mode separation + optional local Ollama refinement.
   */
  public async processFinalSpeech(
    text: string,
    allowExternalPaste = false,
    forceCommandCheck = false
  ): Promise<void> {
    const trimmed = text.trim()
    if (!trimmed) return

    // During hold-to-talk (including while waiting for the final audio flush after key-up),
    // accumulate dictation text without pasting yet.
    // Commands are still processed immediately so "switch to control mode" works.
    if ((this.holdToTalk || this.holdPendingFlush) && !forceCommandCheck) {
      const effectiveMode: VoiceMode = this.activeMode
      if (effectiveMode === 'dictation') {
        this.holdTranscript += (this.holdTranscript ? ' ' : '') + trimmed
        this.notify({
          state: this.holdToTalk ? 'listening' : 'transcribing',
          text: this.holdTranscript,
          isInterim: true,
          isFinal: false,
          volume: this.currentVolume,
        })
        return
      }
    }

    const effectiveMode: VoiceMode = forceCommandCheck ? 'control' : this.activeMode
    try {
      const customApps = loadCustomApps()
      const intent = parseVoiceCommand(trimmed, customApps, effectiveMode)
      if (intent) {
        this.executeIntent(intent, trimmed)
        return
      }

      if (effectiveMode === 'control') {
        if (this.aiConfig.enabled) {
          const allNames = [...DEFAULT_APPS, ...customApps].map((a) => a.name)
          const aiIntent = await resolveControlIntentWithAi(trimmed, {
            enabled: this.aiConfig.enabled,
            model: this.aiConfig.model,
            appNames: allNames,
          })
          if (aiIntent) {
            this.executeIntent(aiIntent, trimmed)
            return
          }
        }
        this.notify({
          state: this.isListening ? 'listening' : 'done',
          text: `Control heard: "${trimmed}"`,
          isFinal: true,
        })
        return
      }

      if (/^(scratch that|undo that|delete last)$/i.test(trimmed)) {
        void window.cuestaDesktop?.runDeviceCommand?.('undo')
        this.notify({
          state: this.isListening ? 'listening' : 'done',
          text: 'Undid last phrase',
          isFinal: true,
        })
        return
      }

      const refined = await refineTranscriptWithAi(trimmed, this.aiConfig)
      this.insertPlainText(refined || formatDictatedTranscript(trimmed), allowExternalPaste)
    } catch {
      this.insertPlainText(formatDictatedTranscript(trimmed), allowExternalPaste)
    }
  }

  /**
   * Synchronous insertion entrypoint preserved for direct programmatic/test calls.
   */
  public insertTranscribedText(text: string, allowExternalPaste = false): void {
    const trimmed = text.trim()
    if (!trimmed) return

    try {
      const customApps = loadCustomApps()
      const intent = parseVoiceCommand(trimmed, customApps, 'control')
      if (intent) {
        this.executeIntent(intent, trimmed)
        return
      }
    } catch {
      // Fallback to text insertion
    }

    this.insertPlainText(trimmed, allowExternalPaste)
  }

  private insertPlainText(trimmed: string, allowExternalPaste: boolean): void {
    if (!trimmed) return
    const active = typeof document !== 'undefined' ? document.activeElement : null
    // Only edit an in-app field when this window really owns the keyboard focus.
    // Otherwise the text belongs to whatever app the user was actually typing in.
    const windowFocused =
      typeof document === 'undefined' || typeof document.hasFocus !== 'function'
        ? true
        : document.hasFocus()
    const isTextInput = windowFocused && isTextControl(active)

    if (isTextInput && active) {
      const val = String((active as any).value ?? '')
      let start = val.length
      let end = val.length
      try {
        start = (active as any).selectionStart ?? val.length
        end = (active as any).selectionEnd ?? val.length
      } catch {}

      const before = val.slice(0, start)
      // Never glue words together, and never add a space before punctuation or a new line.
      const needsSpace = start > 0 && !/\s$/.test(before) && !/^[\s.,!?;:]/.test(trimmed)
      const insert = needsSpace ? ` ${trimmed}` : trimmed
      writeTextValue(active as HTMLInputElement | HTMLTextAreaElement, before + insert + val.slice(end))
      try {
        ;(active as any).selectionStart = (active as any).selectionEnd = start + insert.length
      } catch {}
      active.dispatchEvent(new Event('input', { bubbles: true }))
      active.dispatchEvent(new Event('change', { bubbles: true }))
      this.notify({ state: this.isListening ? 'listening' : 'done', text: trimmed, isFinal: true })
    } else if (allowExternalPaste && typeof window !== 'undefined' && desktopAvailable() && window.cuestaDesktop) {
      const payload = /[\s\n]$/.test(trimmed) ? trimmed : `${trimmed} `
      void window.cuestaDesktop.pasteExternalText(payload)
      this.notify({ state: this.isListening ? 'listening' : 'done', text: trimmed, isFinal: true })
    } else if (!isTextInput && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      const payload = /[\s\n]$/.test(trimmed) ? trimmed : `${trimmed} `
      void navigator.clipboard.writeText(payload).then(() => {
        this.notify({ state: this.isListening ? 'listening' : 'done', text: 'Copied to clipboard (no focused text field).', isFinal: true })
      }).catch(() => {
        this.notify({ state: this.isListening ? 'listening' : 'done', text: trimmed, isFinal: true })
      })
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('cuesta:dictation:inserted', { detail: { text: trimmed } })
      )
    }
  }
}

export const dictationService = new DictationService()
