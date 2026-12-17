const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { DEFAULT_GROQ_MODEL, transcribeWithGroq, cleanTranscriptWithGroq } = require('./groq-api.cjs')

// Resolved once per launch so the worker and the status probe agree.
const DEFAULT_WHISPER_MODEL = process.env.CUESTA_WHISPER_MODEL || 'small.en'
const DEFAULT_WHISPER_LANGUAGE = process.env.CUESTA_WHISPER_LANGUAGE || 'en'

/**
 * Owns the resident speech worker lifecycle: Whisper first, Windows Speech as
 * the automatic fallback. Exposes status so the renderer can explain what is
 * actually running instead of guessing.
 */
function createSpeechHost({ isWindows, powershell, getWorkerPath, broadcast, log, sendToWorker, onDictationStatus, getGroqConfig }) {
  // Every dictation event goes through here so the host can also drive the
  // floating overlay, not just the renderer windows.
  function pushDictation(payload) {
    broadcast('cuesta:dictation:status', payload)
    if (onDictationStatus) {
      try { onDictationStatus(payload) } catch {}
    }
  }

  let speechWorkerProcess = null
  let currentSpeechEngine = null
  let isSpeechListening = false
  let speechReady = false
  let speechWorkerReplacing = false
  let pendingSpeechStart = false
  let speechFallbackAttempted = false
  let speechFallbackReason = ''
  let speechProbeCache = null
  let currentVoiceMode = 'dictation'
  let groqConfig = { apiKey: '', model: DEFAULT_GROQ_MODEL, language: DEFAULT_WHISPER_LANGUAGE }
  let groqRecordPath = ''
  let groqPending = 0
  let pendingSpeechStop = false
  let speechStatus = {
    engine: 'whisper',
    state: 'idle',
    model: DEFAULT_WHISPER_MODEL,
    language: DEFAULT_WHISPER_LANGUAGE,
    fallback: false,
    detail: '',
  }

function setSpeechStatus(patch) {
  speechStatus = { ...speechStatus, ...patch }
  broadcast('cuesta:speech:status', speechStatus)
}

function safeWrite(child, line) {
  if (!child || !child.stdin || child.killed || child.stdin.destroyed) return false
  try {
    child.stdin.write(line)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve a usable Python 3 interpreter. Windows installs vary between `python`,
 * `python3` and the `py` launcher, so try each in order before giving up.
 */
function spawnPythonWorker(args, onSpawned, onFailed) {
  const candidates = [...new Set([process.env.PYTHON, 'python', 'python3', 'py'].filter(Boolean))]
  let index = 0

  const attempt = () => {
    if (index >= candidates.length) {
      onFailed(new Error('Python 3 was not found on PATH. Install Python 3.10+ and run `npm run speech:setup`.'))
      return
    }
    const command = candidates[index++]
    let child
    try {
      child = spawn(command, args, { windowsHide: true })
    } catch (err) {
      attempt()
      return
    }
    let spawned = false
    child.once('spawn', () => {
      if (spawned) return
      spawned = true
      onSpawned(child, command)
    })
    child.once('error', (err) => {
      if (spawned) return
      if (err.code === 'ENOENT') {
        attempt()
        return
      }
      onFailed(err)
    })
  }

  attempt()
}

function fallbackToWindowsSpeech(reason) {
  if (speechFallbackAttempted) {
    setSpeechStatus({ state: 'error', detail: reason })
    pushDictation({ state: 'error', text: reason })
    return
  }
  speechFallbackAttempted = true
  speechFallbackReason = reason
  const shouldStart = pendingSpeechStart || isSpeechListening
  log(`speech fallback to Windows Speech: ${reason}`)
  isSpeechListening = false
  startSpeechWorker('windows-speech', shouldStart)
  setSpeechStatus({
    fallback: true,
    detail: `Windows Speech is active. Previous engine unavailable: ${reason}`,
  })
}

async function resolveGroqConfig() {
  try {
    const cfg = getGroqConfig ? await getGroqConfig() : {}
    groqConfig = {
      apiKey: String(cfg?.apiKey || '').trim(),
      model: String(cfg?.model || DEFAULT_GROQ_MODEL).trim() || DEFAULT_GROQ_MODEL,
      language: String(cfg?.language || DEFAULT_WHISPER_LANGUAGE).trim() || DEFAULT_WHISPER_LANGUAGE,
    }
  } catch {
    groqConfig = { apiKey: '', model: DEFAULT_GROQ_MODEL, language: DEFAULT_WHISPER_LANGUAGE }
  }
  return groqConfig
}

function startSpeechWorker(provider = 'whisper', autoStart = false) {
  if (!isWindows) return
  const isLegacySapi = provider === 'windows-speech'
  const isGroq = provider === 'groq'
  const targetEngine = isGroq ? 'groq' : isLegacySapi ? 'windows-speech' : 'whisper'

  if (speechWorkerProcess && currentSpeechEngine === targetEngine && !speechWorkerProcess.killed) {
    pendingSpeechStart = pendingSpeechStart || Boolean(autoStart)
    return
  }

  if (speechWorkerProcess) {
    const oldWorker = speechWorkerProcess
    speechWorkerReplacing = true
    safeWrite(oldWorker, 'QUIT\n')
    try { oldWorker.kill() } catch {}
    speechWorkerProcess = null
  }

  currentSpeechEngine = targetEngine
  speechReady = false
  pendingSpeechStart = Boolean(autoStart)
  pendingSpeechStop = false
  setSpeechStatus({
    engine: targetEngine,
    state: 'loading',
    fallback: targetEngine === 'windows-speech' && speechFallbackAttempted,
    detail:
      targetEngine === 'groq'
        ? `Groq ${groqConfig.model || DEFAULT_GROQ_MODEL} ready (cloud transcription).`
        : targetEngine === 'whisper'
        ? `Loading Whisper ${DEFAULT_WHISPER_MODEL} (first run downloads the model)...`
        : 'Starting the built-in Windows Speech engine...',
  })

  const scriptPath = getWorkerPath(isGroq ? 'groq-record-worker.ps1' : isLegacySapi ? 'speech-worker.ps1' : 'whisper-worker.py')

  const wireWorker = (child) => {
    speechWorkerProcess = child
    speechWorkerReplacing = false
    let lineBuffer = ''

    if (child.stdin) {
      child.stdin.on('error', (err) => {
        if (err?.code !== 'EPIPE' && err?.code !== 'ERR_STREAM_DESTROYED') {
          log(`speech worker stdin error (${targetEngine}): ${err.message}`)
        }
      })
    }

    child.stdout.on('data', (chunk) => {
      lineBuffer += chunk.toString('utf8')
      const lines = lineBuffer.split(/\r?\n/)
      lineBuffer = lines.pop() ?? ''
      for (const raw of lines) {
        const line = raw.trim()
        if (!line) continue
        if (line === 'READY') {
          speechReady = true
          log(`speech worker ready (${targetEngine})`)
          setSpeechStatus({
            state: 'ready',
            detail:
              targetEngine === 'groq'
                ? `Groq ${groqConfig.model || DEFAULT_GROQ_MODEL} ready (cloud transcription).`
                : targetEngine === 'whisper'
                ? `${DEFAULT_WHISPER_MODEL} model ready`
                : speechFallbackAttempted
                ? `Windows Speech ready. Neural engine unavailable: ${speechFallbackReason}`
                : 'Windows Speech ready',
          })
          if (targetEngine !== 'groq') setSpeechWorkerMode(currentVoiceMode)
          if (pendingSpeechStart) {
            pendingSpeechStart = false
            if (!safeWrite(child, 'START\n')) log(`failed to send START to ${targetEngine} worker`)
          } else if (pendingSpeechStop) {
            pendingSpeechStop = false
            pushDictation({ state: 'off', text: '' })
          }
          continue
        }
        if (line === 'SAVED' && targetEngine === 'groq') {
          isSpeechListening = false
          const wavPath = groqRecordPath
          let buffer = null
          try {
            if (wavPath && fs.existsSync(wavPath)) {
              buffer = fs.readFileSync(wavPath)
              fs.unlinkSync(wavPath)
            }
          } catch (err) {
            log(`groq wav read error: ${err?.message || err}`)
          }
          if (!buffer || buffer.length < 1200) {
            log(`groq recorder produced no usable audio (${buffer ? buffer.length : 0} bytes)`)
            setSpeechStatus({ state: 'ready', detail: `Groq ${groqConfig.model || DEFAULT_GROQ_MODEL} ready.` })
            pushDictation({ state: 'off', text: '' })
            continue
          }
          groqPending += 1
          log(`groq captured ${buffer.length} bytes of audio`)
          setSpeechStatus({ state: 'loading', detail: `Groq ${groqConfig.model || DEFAULT_GROQ_MODEL} transcribing...` })
          pushDictation({ state: 'transcribing', text: 'Transcribing with Groq...', isInterim: true })
          ;(async () => {
            try {
              const cfg = await resolveGroqConfig()
              if (!cfg.apiKey) throw new Error('Groq API key is missing. Add it in Settings > Speech & Dictation.')
              const text = await transcribeWithGroq({
                apiKey: cfg.apiKey,
                buffer,
                model: cfg.model,
                language: cfg.language,
                fileName: 'cuesta-dictation.wav',
                prompt: 'Cuesta dictation. Use punctuation and capitalization. Keep names and technical terms accurate.',
              })
              let spoken = String(text || '').trim()
              if (spoken && currentVoiceMode !== 'control') {
                const cleaned = await cleanTranscriptWithGroq({ apiKey: cfg.apiKey, text: spoken })
                if (cleaned && cleaned.trim()) spoken = cleaned.trim()
              }
              if (spoken) {
                log(`groq transcript (${spoken.length} chars): ${spoken.slice(0, 120)}`)
                pushDictation({
                  state: 'done',
                  text: spoken,
                  rawText: spoken,
                  isFinal: true,
                  isCommand: currentVoiceMode === 'control',
                })
              } else {
                log('groq transcription returned no speech')
              }
              setSpeechStatus({ state: 'ready', detail: `Groq ${cfg.model || DEFAULT_GROQ_MODEL} ready.` })
              pushDictation({ state: 'off', text: '' })
            } catch (err) {
              const msg = err?.message || 'Groq transcription failed.'
              log(`groq transcription error: ${msg}`)
              setSpeechStatus({ state: 'error', detail: msg })
              pushDictation({ state: 'error', text: msg })
            } finally {
              groqPending = Math.max(0, groqPending - 1)
            }
          })()
          continue
        }
        if (line === 'STATUS:listening') {
          speechReady = true
          isSpeechListening = true
          setSpeechStatus({ state: 'listening' })
          pushDictation({ state: 'listening', text: 'Listening... speak now.' })
          if (pendingSpeechStop) {
            pendingSpeechStop = false
            safeWrite(child, 'STOP\n')
          }
          continue
        }
        if (line === 'STATUS:off') {
          isSpeechListening = false
          setSpeechStatus({ state: speechReady ? 'ready' : 'idle' })
          pushDictation({ state: 'off', text: '' })
          continue
        }
        if (line.startsWith('LEVEL:')) {
          const level = parseInt(line.slice(6), 10) || 0
          pushDictation({ state: 'listening', text: '', volume: level, isVolumeOnly: true })
          continue
        }
        if (line.startsWith('INTERIM_B64:')) {
          const spoken = Buffer.from(line.slice(12), 'base64').toString('utf8')
          pushDictation({ state: 'listening', text: spoken, isInterim: true })
          continue
        }
        if (line.startsWith('CMD_B64:')) {
          const spoken = Buffer.from(line.slice(8), 'base64').toString('utf8').trim()
          if (spoken) {
            pushDictation({
              state: isSpeechListening ? 'listening' : 'done',
              text: spoken,
              rawText: spoken,
              isFinal: true,
              isCommand: true,
            })
          }
          continue
        }
        if (line.startsWith('FINAL_B64:')) {
          const spoken = Buffer.from(line.slice(10), 'base64').toString('utf8').trim()
          if (spoken) {
            pushDictation({
              state: isSpeechListening ? 'listening' : 'done',
              text: spoken,
              rawText: spoken,
              isFinal: true,
              isCommand: false,
            })
          }
          continue
        }
        if (line.startsWith('ERR_B64:')) {
          const errMsg = Buffer.from(line.slice(8), 'base64').toString('utf8')
          isSpeechListening = false
          log(`speech worker err (${targetEngine}): ${errMsg}`)
          if (targetEngine === 'whisper') {
            fallbackToWindowsSpeech(errMsg)
          } else {
            setSpeechStatus({ state: 'error', detail: errMsg })
            pushDictation({ state: 'error', text: errMsg })
          }
        }
      }
    })

    child.stderr.on('data', (d) => log(`speech-worker stderr: ${d.toString().trim()}`))

    child.on('error', (err) => {
      if (speechWorkerProcess !== child) return
      log(`speech-worker process error (${targetEngine}): ${err.message}`)
      if (targetEngine === 'whisper') {
        fallbackToWindowsSpeech(err.message)
      } else {
        const label = targetEngine === 'groq' ? 'Groq recorder' : 'Windows Speech'
        setSpeechStatus({ state: 'error', detail: err.message })
        pushDictation({ state: 'error', text: `${label} failed: ${err.message}` })
      }
    })

    child.on('close', (code) => {
      // Ignore exits from a worker that has already been replaced.
      if (speechWorkerProcess !== child) return
      speechWorkerProcess = null
      currentSpeechEngine = null
      const replacing = speechWorkerReplacing
      speechWorkerReplacing = false
      speechReady = false
      pendingSpeechStart = false
      pendingSpeechStop = false
      const wasListening = isSpeechListening
      if (isSpeechListening) {
        isSpeechListening = false
        if (targetEngine === 'groq' && code) {
          pushDictation({ state: 'error', text: `Groq recorder stopped (exit ${code}).` })
        } else {
          pushDictation({ state: 'off', text: '' })
        }
      }
      if (replacing) return
      if (targetEngine === 'groq') {
        if (!groqPending && speechStatus.state !== 'error' && speechStatus.state !== 'loading') {
          setSpeechStatus({
            state: code ? 'error' : 'idle',
            detail: code
              ? `Groq recorder stopped (exit ${code}).`
              : `Groq ${groqConfig.model || DEFAULT_GROQ_MODEL} ready.`,
          })
        }
        if (code) log(`groq recorder exited with code ${code}`)
        return
      }
      if (targetEngine === 'whisper' && !speechFallbackAttempted) {
        fallbackToWindowsSpeech(
          code ? `Whisper worker exited with code ${code}.` : 'Whisper worker stopped before it was ready.'
        )
      } else {
        setSpeechStatus({
          state: 'idle',
          detail: targetEngine === 'whisper' ? 'Whisper worker stopped.' : 'Windows Speech worker stopped.',
        })
      }
    })

    log(`speech worker process spawned (${targetEngine})`)
  }

  if (isLegacySapi || isGroq) {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
    if (isGroq) {
      groqRecordPath = path.join(os.tmpdir(), `cuesta-groq-${Date.now()}.wav`)
      args.push('-OutPath', groqRecordPath)
    }
    const child = spawn(powershell, args, { windowsHide: true })
    wireWorker(child)
    return
  }

  spawnPythonWorker(
    ['-u', scriptPath],
    (child) => wireWorker(child),
    (error) => fallbackToWindowsSpeech(error.message)
  )
}

function setSpeechWorkerMode(mode) {
  currentVoiceMode = mode === 'control' ? 'control' : 'dictation'
  if (speechWorkerProcess && speechWorkerProcess.stdin && !speechWorkerProcess.killed) {
    safeWrite(speechWorkerProcess, currentVoiceMode === 'control' ? 'MODE:CONTROL\n' : 'MODE:DICTATION\n')
  }
}

function probePythonSpeechRuntime(force = false) {
  const now = Date.now()
  if (!force && speechProbeCache && now - speechProbeCache.at < 60000) {
    return Promise.resolve(speechProbeCache)
  }

  return new Promise((resolve) => {
    let settled = false
    const finish = (payload) => {
      if (settled) return
      settled = true
      speechProbeCache = { at: Date.now(), ...payload }
      resolve(speechProbeCache)
    }

    spawnPythonWorker(
      ['-c', 'import faster_whisper, sounddevice, numpy; print("ok")'],
      (child) => {
        let out = ''
        let err = ''
        const timer = setTimeout(() => {
          try { child.kill() } catch {}
          finish({ python: child.spawnfile || 'python', depsReady: false, detail: 'Dependency check timed out.' })
        }, 10000)

        child.stdout.on('data', (d) => { out += d.toString('utf8') })
        child.stderr.on('data', (d) => { err += d.toString('utf8') })
        child.on('error', () => {
          clearTimeout(timer)
          finish({ python: child.spawnfile || 'python', depsReady: false, detail: 'Python could not be started.' })
        })
        child.on('close', (code) => {
          clearTimeout(timer)
          const ok = code === 0 && /\bok\b/i.test(out)
          const lastErr = err.trim().split(/\r?\n/).pop() || ''
          finish({
            python: child.spawnfile || 'python',
            depsReady: ok,
            detail: ok
              ? 'Python speech dependencies are installed.'
              : lastErr || 'faster-whisper or sounddevice could not be imported.',
          })
        })
      },
      (error) => finish({ python: null, depsReady: false, detail: error.message })
    )
  })
}

async function toggleDictation(provider) {
  const activeProvider = provider || currentSpeechEngine || 'whisper'
  if (!isWindows) return Promise.resolve({ ok: false, reason: 'Dictation is available in the Windows desktop build.' })
  if (activeProvider === 'windows-voice-typing') {
    return sendToWorker('VOICE_TYPING') || Promise.resolve({ ok: false, reason: 'Action worker offline.' })
  }

  if (activeProvider === 'groq') {
    const cfg = await resolveGroqConfig()
    if (!cfg.apiKey) {
      const reason = 'Groq API key is missing. Add it in Settings > Speech & Dictation.'
      setSpeechStatus({ engine: 'groq', state: 'error', detail: reason, model: cfg.model, language: cfg.language, fallback: false })
      pushDictation({ state: 'error', text: reason })
      return { ok: false, reason }
    }
  }

  let targetEngine = activeProvider === 'groq' ? 'groq' : activeProvider === 'windows-speech' ? 'windows-speech' : 'whisper'
  // Once Whisper has been ruled out for this session, stay on the working fallback (but never override explicit Groq).
  if (targetEngine === 'whisper' && speechFallbackAttempted) targetEngine = 'windows-speech'

  if (!speechWorkerProcess || !speechWorkerProcess.stdin || speechWorkerProcess.killed || currentSpeechEngine !== targetEngine) {
    startSpeechWorker(targetEngine, true)
    return Promise.resolve({ ok: true, state: 'starting' })
  }

  if (!speechReady) {
    pendingSpeechStart = true
    return Promise.resolve({ ok: true, state: 'starting' })
  }

  try {
    if (isSpeechListening) {
      safeWrite(speechWorkerProcess, 'STOP\n')
      return Promise.resolve({ ok: true, state: 'off' })
    }
    pendingSpeechStop = false
    setSpeechWorkerMode(currentVoiceMode)
    if (!safeWrite(speechWorkerProcess, 'START\n')) {
      return Promise.resolve({ ok: false, reason: 'Speech worker input closed.' })
    }
    return Promise.resolve({ ok: true, state: 'listening' })
  } catch (err) {
    return Promise.resolve({ ok: false, reason: err.message })
  }
}

function restartSpeechEngine() {
  if (!isWindows) return { ok: false, reason: 'Dictation is available in the Windows desktop build.' }
  speechFallbackAttempted = false
  speechProbeCache = null
  const shouldStart = isSpeechListening
  const engine = currentSpeechEngine || speechStatus.engine || 'whisper'
  if (speechWorkerProcess) {
    speechWorkerReplacing = true
    safeWrite(speechWorkerProcess, 'QUIT\n')
    try { speechWorkerProcess.kill() } catch {}
    speechWorkerProcess = null
  }
  pendingSpeechStart = false
  pendingSpeechStop = false
  currentSpeechEngine = null
  if (engine === 'groq') {
    resolveGroqConfig().then(() => startSpeechWorker('groq', shouldStart)).catch(() => startSpeechWorker('groq', shouldStart))
  } else {
    startSpeechWorker('whisper', shouldStart)
  }
  return { ok: true }
}

  let holdToTalkActive = false
  let holdToTalkTranscript = ''

  return {
    prepare: async (provider = 'whisper') => {
      const requested = provider === 'groq' ? 'groq' : provider === 'windows-speech' ? 'windows-speech' : 'whisper'
      const target = requested === 'whisper' && speechFallbackAttempted ? 'windows-speech' : requested
      if (target === 'groq') await resolveGroqConfig()
      if (isSpeechListening || holdToTalkActive) return
      if (speechWorkerProcess && currentSpeechEngine === target && !speechWorkerProcess.killed) return
      startSpeechWorker(target, false)
    },
    start: async (provider = 'whisper', autoStart = false) => {
      if (provider === 'groq') await resolveGroqConfig()
      return startSpeechWorker(provider, autoStart)
    },
    toggle: (provider) => toggleDictation(provider),
    setMode: (mode) => setSpeechWorkerMode(mode),
    restart: () => restartSpeechEngine(),
    getEngine: () => currentSpeechEngine,
    isListening: () => isSpeechListening,
    /**
     * Hold-to-talk: start listening immediately (Ctrl+Win held down).
     * Accumulates transcript fragments until stopHoldToTalk is called.
     */
    startHoldToTalk: async (provider) => {
      holdToTalkActive = true
      holdToTalkTranscript = ''
      pendingSpeechStop = false
      const requested = provider || currentSpeechEngine || 'whisper'
      let target = requested === 'groq' ? 'groq' : requested === 'windows-speech' ? 'windows-speech' : 'whisper'
      if (target === 'whisper' && speechFallbackAttempted) target = 'windows-speech'
      if (target === 'groq') {
        const cfg = await resolveGroqConfig()
        if (!holdToTalkActive) return
        if (!cfg.apiKey) {
          holdToTalkActive = false
          const reason = 'Groq API key is missing. Add it in Settings > Speech & Dictation.'
          setSpeechStatus({ engine: 'groq', state: 'error', detail: reason, model: cfg.model, language: cfg.language, fallback: false })
          pushDictation({ state: 'error', text: reason })
          return
        }
      }
      if (isSpeechListening) return
      if (!speechWorkerProcess || !speechWorkerProcess.stdin || speechWorkerProcess.killed || currentSpeechEngine !== target) {
        startSpeechWorker(target, true)
      } else if (!speechReady) {
        pendingSpeechStart = true
      } else {
        if (target !== 'groq') setSpeechWorkerMode(currentVoiceMode)
        safeWrite(speechWorkerProcess, 'START\n')
      }
    },
    /**
     * Hold-to-talk: stop listening (Ctrl+Win released).
     * Flushes any buffered speech in the worker, which emits FINAL_B64 before STATUS:off.
     */
    stopHoldToTalk: () => {
      if (!holdToTalkActive) return
      holdToTalkActive = false
      pendingSpeechStart = false
      if (speechWorkerProcess && speechWorkerProcess.stdin && !speechWorkerProcess.killed) {
        if (isSpeechListening) {
          safeWrite(speechWorkerProcess, 'STOP\n')
        } else {
          pendingSpeechStop = true
        }
      } else {
        pushDictation({ state: 'off', text: '' })
      }
    },
    isHoldToTalkActive: () => holdToTalkActive,
    appendHoldTranscript: (text) => {
      if (holdToTalkActive && text) {
        holdToTalkTranscript += (holdToTalkTranscript ? ' ' : '') + text.trim()
      }
    },
    getHoldTranscript: () => holdToTalkTranscript,
    status: async (force = false) => {
      const cfg = await resolveGroqConfig()
      const isGroq = speechStatus.engine === 'groq' || currentSpeechEngine === 'groq'
      if (isGroq) {
        return {
          ...speechStatus,
          engine: 'groq',
          model: cfg.model || DEFAULT_GROQ_MODEL,
          language: cfg.language || DEFAULT_WHISPER_LANGUAGE,
          groqKeyConfigured: Boolean(cfg.apiKey),
          python: null,
          depsReady: true,
          probeDetail: cfg.apiKey ? 'Groq API key configured.' : 'Groq API key missing.',
          listening: isSpeechListening,
        }
      }
      const probe = await probePythonSpeechRuntime(force)
      return {
        ...speechStatus,
        model: DEFAULT_WHISPER_MODEL,
        language: DEFAULT_WHISPER_LANGUAGE,
        groqKeyConfigured: Boolean(cfg.apiKey),
        python: probe.python,
        depsReady: probe.depsReady,
        probeDetail: probe.detail,
        listening: isSpeechListening,
      }
    },
    setGroqConfig: (cfg = {}) => {
      groqConfig = {
        apiKey: String(cfg.apiKey ?? groqConfig.apiKey ?? '').trim(),
        model: String(cfg.model || groqConfig.model || DEFAULT_GROQ_MODEL).trim() || DEFAULT_GROQ_MODEL,
        language: String(cfg.language || groqConfig.language || DEFAULT_WHISPER_LANGUAGE).trim() || DEFAULT_WHISPER_LANGUAGE,
      }
      if (speechStatus.engine === 'groq') {
        setSpeechStatus({ model: groqConfig.model, language: groqConfig.language, groqKeyConfigured: Boolean(groqConfig.apiKey) })
      }
    },
    getGroqConfig: () => ({ ...groqConfig, apiKeyConfigured: Boolean(groqConfig.apiKey) }),
    shutdown: () => {
      if (!speechWorkerProcess) return
      speechWorkerReplacing = true
      safeWrite(speechWorkerProcess, 'QUIT\n')
      const child = speechWorkerProcess
      speechWorkerProcess = null
      try {
        if (process.platform === 'win32' && child.pid) {
          const tk = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          tk.on('error', () => {})
          return
        }
        child.kill()
      } catch {}
    },
  }
}

module.exports = { createSpeechHost, DEFAULT_WHISPER_MODEL, DEFAULT_WHISPER_LANGUAGE }
