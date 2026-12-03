import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_HEAD_POINTER, demoProfile, loadProfiles, loadSettings, saveSettings } from './storage'

function installStorage(initial: Record<string, string> = {}) {
  const store: Record<string, string> = { ...initial }
  ;(globalThis as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = value
    },
    removeItem: (key: string) => {
      delete store[key]
    },
    clear: () => {
      for (const key of Object.keys(store)) delete store[key]
    },
  }
  return store
}

afterEach(() => {
  delete (globalThis as any).localStorage
})

describe('persisted switch storage', () => {
  it('requires an explicit head cursor opt-in instead of arming it by default', () => {
    installStorage()
    expect(DEFAULT_HEAD_POINTER.enabled).toBe(false)

    const fresh = loadSettings()
    expect(fresh.headPointer.enabled).toBe(false)

    saveSettings({ ...fresh, headPointer: { ...fresh.headPointer, enabled: true } })
    expect(loadSettings().headPointer.enabled).toBe(true)
  })

  it('drops the inherited head cursor value written by version 1 settings', () => {
    installStorage({
      'cuesta:settings:v1': JSON.stringify({
        activeProfileId: 'head-tilt-1',
        headPointer: { ...DEFAULT_HEAD_POINTER, enabled: true, dwellClick: true },
      }),
    })

    const settings = loadSettings()
    expect(settings.headPointer.enabled).toBe(false)
  })

  it('keeps a version 2 opt-in after reload', () => {
    const store = installStorage()
    const settings = loadSettings()
    saveSettings({ ...settings, headPointer: { ...settings.headPointer, enabled: true } })

    expect(JSON.parse(store['cuesta:settings:v1']).version).toBe(2)
    expect(loadSettings().headPointer.enabled).toBe(true)
  })

  it('purges invalid, duplicate, and ghost profiles from storage on load', () => {
    const valid = { ...demoProfile, id: 'kept-switch', demo: false }
    const brokenVector = { ...demoProfile, id: 'broken-vector', prototype: [1, 2, 3], demo: false }
    const unknownAction = { ...demoProfile, id: 'ghost-action', action: 'levitate', demo: false }
    const duplicate = { ...demoProfile, id: 'kept-switch', demo: false }
    const store = installStorage({
      'cuesta:profiles:v1': JSON.stringify([valid, brokenVector, unknownAction, duplicate]),
    })

    const loaded = loadProfiles()
    expect(loaded.map((p) => p.id)).toEqual(['kept-switch'])
    expect(JSON.parse(store['cuesta:profiles:v1']).map((p: { id: string }) => p.id)).toEqual(['kept-switch'])
    // A second launch reads the healed list, not the original payload.
    expect(loadProfiles().map((p) => p.id)).toEqual(['kept-switch'])
  })

  it('does not resurrect a deleted switch from a corrupt payload', () => {
    const store = installStorage({ 'cuesta:profiles:v1': '{not-json' })

    expect(loadProfiles()).toEqual([])
    expect(store['cuesta:profiles:v1']).toBe('[]')
  })
})

// Keep vi imported for future storage spies without changing the suite shape.
void vi
