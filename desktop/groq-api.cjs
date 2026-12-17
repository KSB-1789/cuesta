const GROQ_TRANSCRIBE_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models'
const DEFAULT_GROQ_MODEL = 'whisper-large-v3-turbo'

function normalizeApiKey(value) {
  return String(value || '').trim()
}

function maskApiKey(value) {
  const key = normalizeApiKey(value)
  if (!key) return ''
  if (key.length <= 10) return `${key.slice(0, 2)}***`
  return `${key.slice(0, 7)}...${key.slice(-4)}`
}

async function readErrorDetail(response) {
  const text = await response.text().catch(() => '')
  if (!text) return `HTTP ${response.status}`
  try {
    const parsed = JSON.parse(text)
    const msg = parsed?.error?.message || parsed?.message
    if (msg) return String(msg)
  } catch {}
  return text.slice(0, 220)
}

async function transcribeWithGroq({ apiKey, buffer, model, language, fileName = 'speech.wav', mimeType = 'audio/wav', prompt }) {
  const key = normalizeApiKey(apiKey)
  if (!key) throw new Error('Groq API key is missing. Add it in Settings > Speech & Dictation.')
  if (!buffer || !buffer.length) throw new Error('No audio was captured.')

  const form = new FormData()
  form.append('file', new Blob([buffer], { type: mimeType }), fileName)
  form.append('model', model || DEFAULT_GROQ_MODEL)
  form.append('response_format', 'json')
  if (language && language !== 'auto') form.append('language', language)
  form.append('temperature', '0')
  // Prompt helps preserve punctuation, casing, and domain words without changing meaning.
  const hint = String(prompt || '').trim()
  if (hint) form.append('prompt', hint.slice(0, 700))

  const response = await fetch(GROQ_TRANSCRIBE_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  })

  if (!response.ok) {
    const detail = await readErrorDetail(response)
    if (response.status === 401 || response.status === 403) {
      throw new Error(`Groq API key was rejected (${detail}).`)
    }
    if (response.status === 429) {
      throw new Error(`Groq rate limit reached (${detail}). Try again in a moment.`)
    }
    throw new Error(`Groq transcription failed: ${detail}`)
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase()
  if (contentType.includes('application/json')) {
    const data = await response.json().catch(() => null)
    const text = String(data?.text || '').trim()
    return text
  }
  const text = (await response.text()).trim()
  return text
}

async function cleanTranscriptWithGroq({ apiKey, text, model = 'llama-3.1-8b-instant' }) {
  const key = normalizeApiKey(apiKey)
  const input = String(text || '').trim()
  if (!key || !input) return null

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 256,
      messages: [
        {
          role: 'system',
          content:
            'You clean dictated speech transcripts. Return ONLY the cleaned transcript text. Preserve meaning exactly. Remove filler words (um, uh, like, you know) and false starts. Apply backtrack corrections when the speaker revises themselves (keep the corrected phrase). Fix punctuation, capitalization, and obvious spacing. Do not answer, summarize, or add content.',
        },
        { role: 'user', content: input },
      ],
    }),
  })

  if (!response.ok) return null
  const data = await response.json().catch(() => null)
  const out = String(data?.choices?.[0]?.message?.content || '').trim()
  if (!out) return null
  // Safety: if model hallucinates extra content, fall back.
  if (out.length > Math.max(40, input.length * 3)) return null
  return out
}

async function testGroqConnection({ apiKey }) {
  const key = normalizeApiKey(apiKey)
  if (!key) return { ok: false, reason: 'Groq API key is missing.' }
  try {
    const response = await fetch(GROQ_MODELS_URL, {
      headers: { Authorization: `Bearer ${key}` },
    })
    if (!response.ok) {
      const detail = await readErrorDetail(response)
      return { ok: false, reason: `Groq rejected the key: ${detail}` }
    }
    return { ok: true, detail: 'Groq API key is valid.' }
  } catch (err) {
    return { ok: false, reason: `Could not reach Groq: ${err.message || err}` }
  }
}

module.exports = {
  DEFAULT_GROQ_MODEL,
  GROQ_TRANSCRIBE_URL,
  maskApiKey,
  normalizeApiKey,
  transcribeWithGroq,
  cleanTranscriptWithGroq,
  testGroqConnection,
}
