import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Mic, Check, AlertTriangle } from 'lucide-react'
import type { DesktopDictationEvent } from '../lib/desktop'

type Phase = 'listening' | 'transcribing' | 'done' | 'error'

interface OverlayView {
  phase: Phase
  volume: number
  committed: string
  interim: string
  error: string
  engine: string
}

const INITIAL: OverlayView = {
  phase: 'listening',
  volume: 0,
  committed: '',
  interim: '',
  error: '',
  engine: 'whisper',
}

const MAX_TRANSCRIPT_CHARS = 260

function appendTranscript(current: string, next: string): string {
  const joined = current ? `${current.replace(/\s+$/, '')} ${next.trim()}` : next.trim()
  return joined.length > MAX_TRANSCRIPT_CHARS ? `…${joined.slice(-MAX_TRANSCRIPT_CHARS)}` : joined
}

/**
 * Dedicated window renderer for the floating dictation pill.
 * Mirrors the Clicky pattern: a small always-on-top surface that shows the live
 * input level and the words as they are recognized, then fades away.
 */
export function DictationOverlay() {
  const [view, setView] = useState<OverlayView>(INITIAL)
  const [mode, setMode] = useState<'dictation' | 'control'>('dictation')
  const [bars, setBars] = useState<number[]>(() => Array(24).fill(0.08))
  const idleTimer = useRef<number | null>(null)

  const weights = useMemo(
    () =>
      Array.from({ length: 24 }, (_, i) => {
        // A stable, organic looking profile rather than a flat bar row.
        const wave = Math.abs(Math.sin(i * 0.7 + 0.4) * Math.cos(i * 0.31))
        return 0.35 + wave * 0.65
      }),
    []
  )

  useEffect(() => {
    document.documentElement.classList.add('dictation-overlay-mode')

    function armIdle() {
      if (idleTimer.current) window.clearTimeout(idleTimer.current)
      idleTimer.current = window.setTimeout(() => {
        setView((prev) => (prev.phase === 'listening' ? { ...prev, phase: 'transcribing' } : prev))
      }, 1100)
    }

    function handle(payload: DesktopDictationEvent) {
      const state = payload.state
      if (state === 'starting') {
        setView({ ...INITIAL, phase: 'listening', engine: payload.engine || 'whisper' })
        armIdle()
        return
      }
      if (state === 'error') {
        if (idleTimer.current) window.clearTimeout(idleTimer.current)
        setView((prev) => ({ ...prev, phase: 'error', error: payload.text || 'Speech engine error' }))
        return
      }
      if (payload.isVolumeOnly) {
        setView((prev) => ({
          ...prev,
          phase: prev.phase === 'error' ? 'listening' : prev.phase === 'done' ? 'listening' : prev.phase,
          volume: payload.volume ?? 0,
        }))
        armIdle()
        return
      }
      if (payload.isFinal && (payload.rawText || payload.text)) {
        const text = payload.rawText || payload.text
        setView((prev) => ({
          ...prev,
          phase: 'listening',
          committed: appendTranscript(prev.committed, text),
          interim: '',
          error: '',
        }))
        armIdle()
        return
      }
      if (payload.isInterim && payload.text) {
        setView((prev) => ({ ...prev, interim: payload.text }))
        armIdle()
        return
      }
      if (state === 'off' || state === 'done') {
        if (idleTimer.current) window.clearTimeout(idleTimer.current)
        setView((prev) => ({ ...prev, phase: 'done', volume: 0, interim: '' }))
      }
    }

    const unsub = window.cuestaDesktop?.onDictationStatus(handle)
    // Win+Alt forces Device Control for one utterance; the pill says so instead
    // of looking like plain dictation that mysteriously swallowed the words.
    const unsubMode = window.cuestaDesktop?.onDictationModeOverride?.((payload) => {
      setMode(payload?.mode === 'control' ? 'control' : 'dictation')
    })
    // The overlay window is built lazily on the first utterance, so it typically
    // mounts *after* the override broadcast for that hold. Ask once on mount.
    void window.cuestaDesktop
      ?.getDictationUiState?.()
      .then((state) => {
        if (state?.mode === 'control') setMode('control')
      })
      .catch(() => {})
    return () => {
      document.documentElement.classList.remove('dictation-overlay-mode')
      if (idleTimer.current) window.clearTimeout(idleTimer.current)
      unsub?.()
      unsubMode?.()
    }
  }, [])

  useEffect(() => {
    const level = view.phase === 'listening' ? Math.max(0.06, Math.min(1, view.volume / 72)) : 0.06
    setBars(weights.map((weight, idx) => 0.1 + level * weight * (0.85 + 0.15 * Math.sin(idx))))
  }, [view.volume, view.phase, weights])

  const engineLabel = view.engine === 'windows-speech' ? 'WINDOWS SPEECH' : 'WHISPER'
  const isControl = mode === 'control'
  const statusLabel =
    view.phase === 'error'
      ? 'Speech engine error'
      : view.phase === 'transcribing'
        ? 'Transcribing…'
        : view.phase === 'done'
          ? 'Inserted'
          : isControl
            ? 'Command mode'
            : 'Listening'

  const placeholder =
    view.phase === 'error'
      ? view.error
      : view.phase === 'transcribing'
        ? isControl
          ? 'Running your command…'
          : 'Turning your voice into text…'
        : isControl
          ? 'Say a command — "open calculator", "snap left", "click Save".'
          : 'Start speaking — your words land in the app you are typing in.'

  return (
    <div className="dictation-overlay">
      <div className={`dictation-pill is-${view.phase} ${isControl ? 'is-control' : ''}`}>
        <div className="dictation-orb" aria-hidden="true">
          {view.phase === 'error' ? (
            <AlertTriangle size={16} />
          ) : view.phase === 'transcribing' ? (
            <span className="dictation-spinner" />
          ) : view.phase === 'done' ? (
            <Check size={16} />
          ) : (
            <Mic size={16} />
          )}
          {view.phase === 'listening' && <span className="dictation-orb-ring" />}
        </div>

        <div className="dictation-body">
          <div className="dictation-meta">
            <span className="dictation-status">{statusLabel}</span>
            <span className="dictation-engine">{engineLabel}</span>
            <span className="dictation-hint">
              <kbd>Ctrl</kbd>
              <span>+</span>
              <kbd>Win</kbd>
              <span>talk</span>
              <span className="dictation-hint-dot">·</span>
              <kbd>Alt</kbd>
              <span>+</span>
              <kbd>Win</kbd>
              <span>command</span>
            </span>
          </div>

          <div className="dictation-transcript" role="status" aria-live="polite">
            {view.committed && <span className="dictation-committed">{view.committed}</span>}
            {view.interim && <span className="dictation-interim">{view.interim}</span>}
            {!view.committed && !view.interim && (
              <span className={`dictation-placeholder ${view.phase === 'error' ? 'is-error' : ''}`}>
                {placeholder}
              </span>
            )}
          </div>
        </div>

        <div className="dictation-bars" aria-hidden="true">
          {bars.map((value, idx) => (
            <span key={idx} className="dictation-bar" style={{ height: `${Math.round(12 + value * 88)}%` }} />
          ))}
        </div>
      </div>
    </div>
  )
}
