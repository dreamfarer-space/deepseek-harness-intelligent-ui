// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deletePersistentUiState,
  getPersistentUiState,
  getUiState,
  MAX_STATE_CHARS,
  resetUiStateMemory,
  setPersistentUiState,
  setUiState,
  useUiState,
  useUiStateRevision,
} from '../client-src/state.ts'

beforeEach(() => {
  localStorage.clear()
  resetUiStateMemory()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('ui state store', () => {
  it('keeps values per call and restores them from storage after a reload', () => {
    expect(setUiState('call-1', 'form:values', { n: 3 })).toBe(true)
    setUiState('call-1', 'tabs:tab', 2)
    setUiState('call-2', 'tabs:tab', 1)
    expect(getUiState('call-1', 'form:values')).toEqual({ n: 3 })
    resetUiStateMemory() // simulates a page reload
    expect(getUiState('call-1', 'tabs:tab')).toBe(2)
    expect(getUiState('call-2', 'tabs:tab')).toBe(1)
    expect(getUiState('call-3', 'tabs:tab')).toBeUndefined()
  })

  it('refuses oversized or unserializable state and survives corrupt storage', () => {
    expect(setUiState('c', 'big', 'x'.repeat(MAX_STATE_CHARS))).toBe(false)
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(setUiState('c', 'cyclic', cyclic)).toBe(false)
    expect(getUiState('c', 'big')).toBeUndefined()
    localStorage.setItem('diui:v1:bad', '{not json')
    expect(getUiState('bad', 'k')).toBeUndefined()
  })

  it('preserves the previous recovery value on write failure while ordinary UI state still works', () => {
    expect(setPersistentUiState('call', 'launch', { accepted: false })).toBe(true)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    expect(setPersistentUiState('call', 'launch', { accepted: true })).toBe(false)
    expect(getUiState('call', 'launch')).toEqual({ accepted: false })
    expect(setPersistentUiState('call', 'newLaunch', { id: 'two' })).toBe(false)
    expect(getUiState('call', 'newLaunch')).toBeUndefined()
    expect(setUiState('call', 'form:values', { n: 3 })).toBe(true)
    expect(getUiState('call', 'form:values')).toEqual({ n: 3 })
    resetUiStateMemory()
    expect(getUiState('call', 'launch')).toEqual({ accepted: false })
    expect(getUiState('call', 'form:values')).toBeUndefined()
  })

  it('refuses unavailable storage without publishing a recovery value in memory', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(setPersistentUiState('call', 'launch', { id: 'one' })).toBe(false)
    expect(getUiState('call', 'launch')).toBeUndefined()
    expect(setUiState('call', 'selection', 'sqlite')).toBe(true)
    expect(getUiState('call', 'selection')).toBe('sqlite')
  })

  it.each(['discarded write', 'unreadable write'])('refuses a %s', mode => {
    if (mode === 'discarded write') vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {})
    else vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage blocked') })
    expect(setPersistentUiState('call', 'launch', { id: 'one' })).toBe(false)
    expect(getUiState('call', 'launch')).toBeUndefined()
  })

  it('does not report a confirmed write as failed when eviction is unavailable', () => {
    vi.spyOn(Storage.prototype, 'key').mockImplementation(() => { throw new Error('cleanup failed') })
    expect(setPersistentUiState('call', 'launch', { id: 'one' })).toBe(true)
    resetUiStateMemory()
    expect(getUiState('call', 'launch')).toEqual({ id: 'one' })
  })

  it('preserves durable keys written by another tab when a warm tab writes ephemeral UI state', () => {
    // Warm up this tab's in-memory cache for session s1, call ui-1.
    expect(setUiState('ui-1', 'tabs:tab', 0, { sessionId: 's1' })).toBe(true)

    // Another tab writes durable recovery state directly to localStorage.
    localStorage.setItem(
      'diui:v2:durable:s_s1:ui-1',
      JSON.stringify({ t: Date.now(), v: { 'btn:launchPrompt': { text: 'Ship it', nodeId: 'btn' } } }),
    )

    // This warm tab performs a non-durable UI write on the same callId/sessionId.
    expect(setUiState('ui-1', 'tabs:tab', 2, { sessionId: 's1' })).toBe(true)

    // Durable key written by the other tab is intact in localStorage and readable.
    expect(getPersistentUiState('ui-1', 'btn:launchPrompt', 's1')).toEqual({ text: 'Ship it', nodeId: 'btn' })
    expect(getUiState('ui-1', 'tabs:tab', 's1')).toBe(2)
    expect(localStorage.getItem('diui:v2:durable:s_s1:ui-1')).toContain('Ship it')
    expect(localStorage.getItem('diui:v2:ui:s_s1:ui-1')).not.toContain('Ship it')
  })

  it('merges durable keys at key level so a warm tab preserves sibling durable keys written by another tab', () => {
    // Warm up durable cache with keyA.
    expect(setPersistentUiState('ui-1', 'a:launch', { sessionId: 'child-a', accepted: false }, 's1')).toBe(true)

    // Another tab updates keyA and adds sibling keyB directly in localStorage.
    localStorage.setItem(
      'diui:v2:durable:s_s1:ui-1',
      JSON.stringify({
        t: Date.now(),
        v: {
          'a:launch': { sessionId: 'child-a', accepted: true },
          'b:launch': { sessionId: 'child-b', accepted: true },
        },
      }),
    )

    // Warm tab writes a third durable key keyC without seeing the storage event yet.
    expect(setPersistentUiState('ui-1', 'c:launch', { sessionId: 'child-c', accepted: false }, 's1')).toBe(true)

    // Sibling durable keys from the other tab must not be clobbered.
    expect(getPersistentUiState('ui-1', 'a:launch', 's1')).toEqual({ sessionId: 'child-a', accepted: true })
    expect(getPersistentUiState('ui-1', 'b:launch', 's1')).toEqual({ sessionId: 'child-b', accepted: true })
    expect(getPersistentUiState('ui-1', 'c:launch', 's1')).toEqual({ sessionId: 'child-c', accepted: false })
  })

  it('updates in-memory state and notifies useUiState and useUiStateRevision subscribers on window storage events', () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const observed: Array<{ tab: number; budget: number; rev: number; sharedRev: number }> = []

    function Probe() {
      const [tab] = useUiState('ui-sync', 'tabs:tab', 0, 's-sync')
      const [budget] = useUiState('ui-sync', 'budget', 10, 's-sync')
      const rev = useUiStateRevision('ui-sync', { sessionId: 's-sync' })
      const sharedRev = useUiStateRevision('ui-sync', { sharedOnly: true, sessionId: 's-sync' })
      observed.push({ tab, budget, rev, sharedRev })
      return createElement('div', null, `${tab}:${budget}:${rev}:${sharedRev}`)
    }

    try {
      act(() => root.render(createElement(Probe)))
      expect(observed.at(-1)).toMatchObject({ tab: 0, budget: 10 })
      const revBefore = observed.at(-1)!.rev
      const sharedRevBefore = observed.at(-1)!.sharedRev

      const newValue = JSON.stringify({ t: Date.now(), v: { 'tabs:tab': 3, budget: 42 } })
      localStorage.setItem('diui:v2:ui:s_s-sync:ui-sync', newValue)
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', {
          key: 'diui:v2:ui:s_s-sync:ui-sync',
          newValue,
          storageArea: localStorage,
        }))
      })

      expect(getUiState('ui-sync', 'tabs:tab', 's-sync')).toBe(3)
      expect(getUiState('ui-sync', 'budget', 's-sync')).toBe(42)
      expect(observed.at(-1)!.tab).toBe(3)
      expect(observed.at(-1)!.budget).toBe(42)
      expect(observed.at(-1)!.rev).toBeGreaterThan(revBefore)
      expect(observed.at(-1)!.sharedRev).toBeGreaterThan(sharedRevBefore)
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })

  it('evicts oldest ephemeral entries on QuotaExceededError and succeeds without deleting durable keys', () => {
    // Seed a durable recovery entry and > MAX_ENTRIES (205) ephemeral entries with ascending timestamps.
    expect(setPersistentUiState('durable-call', 'launch:state', { sessionId: 'child-1', accepted: true }, 's1')).toBe(true)
    for (let i = 0; i < 205; i++) {
      localStorage.setItem(
        `diui:v2:ui:s_s1:ephemeral-${i}`,
        JSON.stringify({ t: 1000 + i, v: { 'k:v': i } }),
      )
    }

    const originalSet = Storage.prototype.setItem
    let failedOnce = false
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === 'diui:v2:durable:s_s1:new-durable' && !failedOnce) {
        failedOnce = true
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      }
      originalSet.call(this, k, v)
    })

    expect(setPersistentUiState('new-durable', 'launch:state', { sessionId: 'child-2', accepted: false }, 's1')).toBe(true)
    expect(failedOnce).toBe(true)
    // Oldest ephemeral entries were evicted, while both durable entries remain intact.
    expect(localStorage.getItem('diui:v2:ui:s_s1:ephemeral-0')).toBeNull()
    expect(getPersistentUiState('durable-call', 'launch:state', 's1')).toEqual({ sessionId: 'child-1', accepted: true })
    expect(getPersistentUiState('new-durable', 'launch:state', 's1')).toEqual({ sessionId: 'child-2', accepted: false })
  })

  it('isolates identical callIds across different sessions in memory and localStorage', () => {
    expect(setUiState('shared-call', 'tabs:tab', 1, { sessionId: 'session-A' })).toBe(true)
    expect(setUiState('shared-call', 'tabs:tab', 4, { sessionId: 'session-B' })).toBe(true)
    expect(setPersistentUiState('shared-call', 'btn:launch', { target: 'A' }, 'session-A')).toBe(true)
    expect(setPersistentUiState('shared-call', 'btn:launch', { target: 'B' }, 'session-B')).toBe(true)

    expect(getUiState('shared-call', 'tabs:tab', 'session-A')).toBe(1)
    expect(getUiState('shared-call', 'tabs:tab', 'session-B')).toBe(4)
    expect(getPersistentUiState('shared-call', 'btn:launch', 'session-A')).toEqual({ target: 'A' })
    expect(getPersistentUiState('shared-call', 'btn:launch', 'session-B')).toEqual({ target: 'B' })

    resetUiStateMemory()
    expect(getUiState('shared-call', 'tabs:tab', 'session-A')).toBe(1)
    expect(getUiState('shared-call', 'tabs:tab', 'session-B')).toBe(4)
    expect(getPersistentUiState('shared-call', 'btn:launch', 'session-A')).toEqual({ target: 'A' })
    expect(getPersistentUiState('shared-call', 'btn:launch', 'session-B')).toEqual({ target: 'B' })
  })

  it('does not leak or promote diui:v1 keys into named sessions and survives corrupt v1 JSON', () => {
    const keyA = `newSession:${JSON.stringify(['session-A', 'btn'])}`
    const keyB = `newSession:${JSON.stringify(['session-B', 'btn'])}`
    localStorage.setItem(
      'diui:v1:ui-shared',
      JSON.stringify({
        t: 100,
        v: {
          'tabs:tab': 3,
          [keyA]: { sessionId: 'child-A', accepted: true },
          [keyB]: { sessionId: 'child-B', accepted: false },
        },
      }),
    )

    // Targeted v1 read only returns the exact newSession key belonging to session-B.
    expect(getPersistentUiState('ui-shared', keyB, 'session-B')).toEqual({ sessionId: 'child-B', accepted: false })
    expect(getPersistentUiState('ui-shared', keyA, 'session-B')).toBeUndefined()
    expect(getPersistentUiState('ui-shared', 'tabs:tab', 'session-B')).toBeUndefined()

    // Writing a durable key for session-B must NOT promote unrelated v1 keys into session-B's durable bag.
    expect(setPersistentUiState('ui-shared', 'own:key', { ok: true }, 'session-B')).toBe(true)
    const rawB = JSON.parse(localStorage.getItem('diui:v2:durable:s_session-B:ui-shared') ?? '{}').v as Record<string, unknown>
    expect(Object.keys(rawB)).toEqual(['own:key'])

    // Even after session-B has a v2 durable bag, its matching legacy newSession key remains readable for migration.
    expect(getPersistentUiState('ui-shared', keyB, 'session-B')).toEqual({ sessionId: 'child-B', accepted: false })

    // Corrupt diui:v1 JSON must NOT DoS named sessions.
    localStorage.setItem('diui:v1:ui-corrupt', '{not-json')
    expect(getPersistentUiState('ui-corrupt', 'any:key', 'session-B')).toBeUndefined()
    expect(setPersistentUiState('ui-corrupt', 'any:key', { safe: true }, 'session-B')).toBe(true)
  })

  it('protects the newly written UI entry during post-write eviction even on identical timestamps', () => {
    const fixedNow = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow)
    for (let i = 0; i < 205; i++) {
      localStorage.setItem(
        `diui:v2:ui:s_s1:old-${i}`,
        JSON.stringify({ t: fixedNow, v: { 'k:v': i } }),
      )
    }
    expect(setUiState('fresh-call', 'k:v', 'keep-me', { sessionId: 's1' })).toBe(true)
    expect(localStorage.getItem('diui:v2:ui:s_s1:fresh-call')).toContain('keep-me')
    const ephemeralKeys = Object.keys(localStorage).filter(k => k.startsWith('diui:v2:ui:'))
    expect(ephemeralKeys.length).toBeLessThanOrEqual(200)
  })

  it('removes empty ephemeral shadow bags and deletes durable keys directly via deletePersistentUiState', () => {
    expect(setUiState('ui-shadow', 'k:v', 'ephemeral', { sessionId: 's1' })).toBe(true)
    expect(localStorage.getItem('diui:v2:ui:s_s1:ui-shadow')).not.toBeNull()

    // Durable write clears the single shadowed key and removes the now-empty ephemeral entry.
    expect(setPersistentUiState('ui-shadow', 'k:v', 'durable', 's1')).toBe(true)
    expect(localStorage.getItem('diui:v2:ui:s_s1:ui-shadow')).toBeNull()
    expect(getUiState('ui-shadow', 'k:v', 's1')).toBe('durable')

    // Deleting the last durable key removes the durable entry cleanly.
    expect(deletePersistentUiState('ui-shadow', 'k:v', 's1')).toBe(true)
    expect(localStorage.getItem('diui:v2:durable:s_s1:ui-shadow')).toBeNull()
    resetUiStateMemory()
    expect(getUiState('ui-shadow', 'k:v', 's1')).toBeUndefined()
  })

  it('does not collide sessionId "_" with anonymous DEFAULT_SESSION', () => {
    expect(setUiState('ui-1', 'tabs:tab', 1)).toBe(true)
    expect(setUiState('ui-1', 'tabs:tab', 2, { sessionId: '_' })).toBe(true)
    expect(getUiState('ui-1', 'tabs:tab')).toBe(1)
    expect(getUiState('ui-1', 'tabs:tab', '_')).toBe(2)
    expect(localStorage.getItem('diui:v2:ui:_:ui-1')).not.toBeNull()
    expect(localStorage.getItem('diui:v2:ui:s__:ui-1')).not.toBeNull()
  })
})
