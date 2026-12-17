import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { DictationService } from './dictation'
import { formatDictatedTranscript } from './dictation-format'
import { loadSettings } from './storage'

describe('dictation service', () => {
  let originalDocument: any
  let originalWindow: any

  beforeEach(() => {
    originalDocument = (globalThis as any).document
    originalWindow = (globalThis as any).window
  })

  afterEach(() => {
    ;(globalThis as any).document = originalDocument
    ;(globalThis as any).window = originalWindow
  })

  it('subscribes and receives state payload notifications', () => {
    const service = new DictationService()
    const received: string[] = []

    const unsub = service.subscribe((payload) => {
      received.push(payload.state)
    })

    service.syncDesktopStatus({ state: 'listening', text: 'Testing' })
    expect(received).toEqual(['listening'])

    unsub()
    service.syncDesktopStatus({ state: 'off', text: '' })
    expect(received).toEqual(['listening']) // Unsubscribed, no new calls
  })

  it('inserts transcribed text into active input element', () => {
    const mockInput = {
      value: 'hello',
      selectionStart: 5,
      selectionEnd: 5,
      dispatchEvent: vi.fn(),
    }

    // Set mock DOM globals
    ;(globalThis as any).HTMLInputElement = function () {}
    Object.setPrototypeOf(mockInput, (globalThis as any).HTMLInputElement.prototype)
    ;(globalThis as any).document = {
      activeElement: mockInput,
    }
    ;(globalThis as any).window = {
      dispatchEvent: vi.fn(),
    }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }
    ;(globalThis as any).Event = function (name: string) {
      return { name }
    }

    const service = new DictationService()
    service.insertTranscribedText('world')

    expect(mockInput.value).toBe('hello world')
    expect(mockInput.selectionStart).toBe(11)
    expect(mockInput.dispatchEvent).toHaveBeenCalledTimes(2) // input and change
  })

  it('handles inputs where selectionStart throws DOMException without crashing', () => {
    const mockInput = {
      value: 'data',
      get selectionStart(): number {
        throw new Error('Selection not supported')
      },
      dispatchEvent: vi.fn(),
    }

    ;(globalThis as any).HTMLInputElement = function () {}
    Object.setPrototypeOf(mockInput, (globalThis as any).HTMLInputElement.prototype)
    ;(globalThis as any).document = {
      activeElement: mockInput,
    }
    ;(globalThis as any).window = {
      dispatchEvent: vi.fn(),
    }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }
    ;(globalThis as any).Event = function (name: string) {
      return { name }
    }

    const service = new DictationService()
    expect(() => {
      service.insertTranscribedText('appended')
    }).not.toThrow()
  })

  it('ignores empty whitespace text insertion', () => {
    const dispatchMock = vi.fn()
    ;(globalThis as any).window = {
      dispatchEvent: dispatchMock,
    }
    ;(globalThis as any).document = {
      activeElement: null,
    }

    const service = new DictationService()
    service.insertTranscribedText('   ')
    expect(dispatchMock).not.toHaveBeenCalled()

    service.insertTranscribedText('actual command')
    expect(dispatchMock).toHaveBeenCalled()
  })

  it('routes spoken voice commands to custom actionHandler without inserting into text fields', () => {
    const mockInput = {
      value: 'notes: ',
      selectionStart: 7,
      selectionEnd: 7,
      dispatchEvent: vi.fn(),
    }
    ;(globalThis as any).HTMLInputElement = function () {}
    Object.setPrototypeOf(mockInput, (globalThis as any).HTMLInputElement.prototype)
    ;(globalThis as any).document = { activeElement: mockInput }
    ;(globalThis as any).window = { dispatchEvent: vi.fn() }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }

    const handled: string[] = []
    const service = new DictationService()
    service.setActionHandler((action) => handled.push(action))

    service.insertTranscribedText('left click')
    expect(handled).toEqual(['click'])
    expect(mockInput.value).toBe('notes: ')
  })

  it('formats spoken punctuation, strips filler words, and keeps Dictation Mode free of accidental commands', async () => {
    expect(formatDictatedTranscript('uh hello comma world new line how are you question mark')).toBe(
      'Hello, world\nHow are you?'
    )

    const mockInput = {
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      dispatchEvent: vi.fn(),
    }
    ;(globalThis as any).HTMLInputElement = function () {}
    Object.setPrototypeOf(mockInput, (globalThis as any).HTMLInputElement.prototype)
    ;(globalThis as any).document = { activeElement: mockInput }
    ;(globalThis as any).window = { dispatchEvent: vi.fn() }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }
    ;(globalThis as any).Event = function (name: string) {
      return { name }
    }

    const service = new DictationService()
    service.setAiConfig(false, '')
    service.setVoiceMode('dictation')

    await service.processFinalSpeech('open calculator period')
    expect(mockInput.value).toBe('Open calculator.')
  })

  it('inserts dictated text with correct spacing, newlines, and punctuation', async () => {
    const mockInput = {
      value: 'Header\n',
      selectionStart: 7,
      selectionEnd: 7,
      dispatchEvent: vi.fn(),
    }
    ;(globalThis as any).HTMLInputElement = function () {}
    Object.setPrototypeOf(mockInput, (globalThis as any).HTMLInputElement.prototype)
    ;(globalThis as any).document = { activeElement: mockInput }
    ;(globalThis as any).window = { dispatchEvent: vi.fn() }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }
    ;(globalThis as any).Event = function (name: string) {
      return { name }
    }

    const service = new DictationService()
    service.setAiConfig(false, '')
    service.setVoiceMode('dictation')

    await service.processFinalSpeech('second paragraph')
    expect(mockInput.value).toBe('Header\nSecond paragraph')

    // Appending after plain text adds exactly one separating space.
    mockInput.value = 'Hello'
    mockInput.selectionStart = 5
    mockInput.selectionEnd = 5
    service.insertTranscribedText('world')
    expect(mockInput.value).toBe('Hello world')

    // Punctuation is appended without an extra space.
    service.insertTranscribedText('.')
    expect(mockInput.value).toBe('Hello world.')
  })

  it('ignores a duplicate delivery of the same final utterance', async () => {
    const mockInput = {
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      dispatchEvent: vi.fn(),
    }
    ;(globalThis as any).HTMLInputElement = function () {}
    Object.setPrototypeOf(mockInput, (globalThis as any).HTMLInputElement.prototype)
    ;(globalThis as any).document = { activeElement: mockInput }
    ;(globalThis as any).window = { dispatchEvent: vi.fn() }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }
    ;(globalThis as any).Event = function (name: string) {
      return { name }
    }

    const service = new DictationService()
    service.setAiConfig(false, '')
    service.setVoiceMode('dictation')

    const final = { state: 'listening', text: 'Hello there', rawText: 'Hello there', isFinal: true }
    service.syncDesktopStatus(final)
    service.syncDesktopStatus(final)

    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(mockInput.value).toBe('Hello there')
  })

  it('exposes the starting state and active fallback engine', () => {
    const service = new DictationService()
    const seen: Array<{ state: string; engine?: string }> = []
    service.subscribe((payload) => seen.push({ state: payload.state, engine: payload.engine }))

    service.syncDesktopStatus({
      state: 'starting',
      text: 'Loading speech engine…',
      engine: 'windows-speech',
    })

    expect(seen[0]).toEqual({ state: 'starting', engine: 'windows-speech' })
  })

  it('defaults to whisper neural speech provider and migrates legacy windows-speech in settings', () => {
    const service = new DictationService()
    // Service provider defaults to whisper
    expect((service as any).provider).toBe('whisper')

    // Storage migrates legacy windows-speech to whisper
    const originalLocalStorage = globalThis.localStorage
    const store: Record<string, string> = {
      'cuesta:settings:v1': JSON.stringify({ speechProvider: 'windows-speech' }),
    }
    ;(globalThis as any).localStorage = {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, val: string) => {
        store[key] = val
      },
    }

    try {
      const settings = loadSettings()
      expect(settings.speechProvider).toBe('whisper')
    } finally {
      ;(globalThis as any).localStorage = originalLocalStorage
    }
  })

  it('accumulates speech during hold-to-talk and pastes after STATUS:off flush', async () => {
    const pasteExternalText = vi.fn().mockResolvedValue({ ok: true })
    const toggleDictation = vi.fn().mockResolvedValue({ ok: true, state: 'listening' })
    ;(globalThis as any).document = { activeElement: null }
    ;(globalThis as any).window = {
      dispatchEvent: vi.fn(),
      cuestaDesktop: {
        isDesktop: true,
        pasteExternalText,
        toggleDictation,
      },
    }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }

    const service = new DictationService()
    service.setAiConfig(false, '')
    service.setVoiceMode('dictation')

    // 1. Ctrl+Win held down -> starts hold-to-talk without double-toggling toggleDictation
    service.startHoldToTalk()
    expect(toggleDictation).not.toHaveBeenCalled()
    expect(service.isHoldToTalkActive()).toBe(true)

    // 2. Utterance arrives mid-hold -> accumulated, not pasted yet
    service.syncDesktopStatus({ state: 'listening', text: 'hello world', rawText: 'hello world', isFinal: true })
    await new Promise((r) => setTimeout(r, 10))
    expect(pasteExternalText).not.toHaveBeenCalled()

    // 3. Ctrl+Win released -> waits for worker flush
    service.stopHoldToTalk()
    expect(toggleDictation).not.toHaveBeenCalled()
    expect(pasteExternalText).not.toHaveBeenCalled()

    // 4. Flushed utterance arrives right before STATUS:off
    service.syncDesktopStatus({ state: 'listening', text: 'testing dictation', rawText: 'testing dictation', isFinal: true })
    await new Promise((r) => setTimeout(r, 10))
    expect(pasteExternalText).not.toHaveBeenCalled()

    // 5. Worker emits STATUS:off -> formats and pastes full accumulated text
    service.syncDesktopStatus({ state: 'off', text: '' })
    await new Promise((r) => setTimeout(r, 10))
    expect(pasteExternalText).toHaveBeenCalledWith('Hello world testing dictation. ')
    expect(service.isHoldToTalkActive()).toBe(false)
  })

  it('never dumps a dictation into a focused non-text control such as a slider', () => {
    const pasteExternalText = vi.fn().mockResolvedValue({ ok: true })
    const mockRange = {
      value: '50',
      type: 'range',
      selectionStart: 0,
      selectionEnd: 0,
      dispatchEvent: vi.fn(),
    }
    ;(globalThis as any).HTMLInputElement = function () {}
    Object.setPrototypeOf(mockRange, (globalThis as any).HTMLInputElement.prototype)
    ;(globalThis as any).document = { activeElement: mockRange, hasFocus: () => true }
    ;(globalThis as any).window = {
      dispatchEvent: vi.fn(),
      cuestaDesktop: { isDesktop: true, pasteExternalText },
    }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }

    const service = new DictationService()
    service.insertTranscribedText('hello world', true)

    expect(mockRange.value).toBe('50')
    expect(pasteExternalText).toHaveBeenCalledWith('hello world ')
  })

  it('runs Win+Alt utterances as commands without changing the saved mode', async () => {
    ;(globalThis as any).document = { activeElement: null }
    ;(globalThis as any).window = {
      dispatchEvent: vi.fn(),
      cuestaDesktop: { isDesktop: true },
    }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }

    const service = new DictationService()
    service.setAiConfig(false, '')
    service.setVoiceMode('dictation')
    const actions: string[] = []
    service.setActionHandler((action) => actions.push(action))

    service.setModeOverride('control')
    expect(service.getModeOverride()).toBe('control')
    // The saved preference is untouched, so Ctrl+Win stays plain dictation.
    expect(service.getVoiceMode()).toBe('dictation')

    await service.processFinalSpeech('scroll down', false)
    expect(actions).toEqual(['scroll-down'])

    service.setModeOverride(null)
    expect(service.getModeOverride()).toBe(null)
    expect(service.getVoiceMode()).toBe('dictation')
  })

  it('never echoes an override back as the saved desktop mode', () => {
    const setDictationMode = vi.fn()
    ;(globalThis as any).window = {
      dispatchEvent: vi.fn(),
      cuestaDesktop: { isDesktop: true, setDictationMode },
    }

    const service = new DictationService()
    service.setModeOverride('control')
    // main.cjs already owns the worker mode for the hold. Echoing it back is what
    // left the engine in Control and made the next dictation come back as a command.
    expect(setDictationMode).not.toHaveBeenCalled()

    service.setModeOverride(null)
    expect(setDictationMode).not.toHaveBeenCalled()
  })

  it('pastes the next utterance after a Win+Alt control hold ends', async () => {
    const pasteExternalText = vi.fn().mockResolvedValue({ ok: true })
    ;(globalThis as any).document = { activeElement: null }
    ;(globalThis as any).window = {
      dispatchEvent: vi.fn(),
      cuestaDesktop: { isDesktop: true, pasteExternalText },
    }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }

    const service = new DictationService()
    service.setAiConfig(false, '')
    service.setVoiceMode('dictation')
    const actions: string[] = []
    service.setActionHandler((action) => actions.push(action))

    // Control hold: the worker flags the phrase as a command.
    service.setModeOverride('control')
    service.syncDesktopStatus({
      state: 'listening',
      text: 'scroll down',
      rawText: 'scroll down',
      isFinal: true,
      isCommand: true,
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(actions).toEqual(['scroll-down'])
    expect(pasteExternalText).not.toHaveBeenCalled()

    // Hold released: main.cjs clears the override.
    service.setModeOverride(null)
    service.syncDesktopStatus({ state: 'off', text: '' })

    // Next Ctrl+Win utterance must be typed, not parsed as a command.
    service.syncDesktopStatus({
      state: 'listening',
      text: 'hello there',
      rawText: 'hello there',
      isFinal: true,
    })
    await new Promise((r) => setTimeout(r, 10))

    expect(pasteExternalText).toHaveBeenCalledWith('Hello there ')
    expect(actions).toEqual(['scroll-down'])
  })

  it('keeps a late command flagged by the engine as a command after the hold ends', async () => {
    const pasteExternalText = vi.fn().mockResolvedValue({ ok: true })
    ;(globalThis as any).document = { activeElement: null }
    ;(globalThis as any).window = {
      dispatchEvent: vi.fn(),
      cuestaDesktop: { isDesktop: true, pasteExternalText },
    }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }

    const service = new DictationService()
    service.setAiConfig(false, '')
    service.setVoiceMode('dictation')
    const actions: string[] = []
    service.setActionHandler((action) => actions.push(action))

    // Whisper outlives the 2s STOP join, so the CMD transcript can land after the
    // engine already reported 'off' and cleared the override. The engine's own
    // isCommand flag must still win over the now-dictation renderer mode.
    service.setModeOverride('control')
    service.setModeOverride(null)
    service.syncDesktopStatus({
      state: 'listening',
      text: 'scroll down',
      rawText: 'scroll down',
      isFinal: true,
      isCommand: true,
    })
    await new Promise((r) => setTimeout(r, 10))

    expect(actions).toEqual(['scroll-down'])
    expect(pasteExternalText).not.toHaveBeenCalled()
  })

  it('ignores command phrases in Dictation Mode when no override is active', async () => {
    ;(globalThis as any).document = { activeElement: null }
    ;(globalThis as any).window = {
      dispatchEvent: vi.fn(),
      cuestaDesktop: { isDesktop: true, pasteExternalText: vi.fn().mockResolvedValue({ ok: true }) },
    }
    ;(globalThis as any).CustomEvent = function (name: string, detail: any) {
      return { name, detail }
    }

    const service = new DictationService()
    service.setAiConfig(false, '')
    service.setVoiceMode('dictation')
    const actions: string[] = []
    service.setActionHandler((action) => actions.push(action))

    await service.processFinalSpeech('scroll down', false)
    expect(actions).toEqual([])
  })
})
