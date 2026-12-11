import type { DevAllEventBody } from "./types"
import { debugPrint } from "./debug"
import { getStorage } from "./storage"

const STORAGE_KEY = "devall_offline_events"
const DEFAULT_MAX_OFFLINE_EVENTS = 500

let _maxOfflineEvents = DEFAULT_MAX_OFFLINE_EVENTS
// Serializes read-modify-write so concurrent saves/retries never lose events.
let _chain: Promise<unknown> = Promise.resolve()

function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = _chain.then(fn, fn)
  _chain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

export function setMaxOfflineEvents(max: number): void {
  _maxOfflineEvents = max
}

async function load(): Promise<DevAllEventBody[]> {
  const storage = getStorage()
  let raw: string | null = null
  try {
    raw = await storage.getItem(STORAGE_KEY)
  } catch (_e) {
    return []
  }
  if (!raw) return []
  try {
    const decoded = JSON.parse(raw)
    if (!Array.isArray(decoded)) throw new Error("not an array")
    return decoded
  } catch (err) {
    debugPrint(`Failed to decode offline events: ${String(err)}`)
    try {
      await storage.removeItem(STORAGE_KEY) // corrupted data: clear it
    } catch (_e) {
      // ignore
    }
    return []
  }
}

async function store(events: DevAllEventBody[]): Promise<void> {
  try {
    const storage = getStorage()
    if (events.length === 0) await storage.removeItem(STORAGE_KEY)
    else await storage.setItem(STORAGE_KEY, JSON.stringify(events))
  } catch (err) {
    debugPrint(`Failed to persist offline events: ${String(err)}`)
  }
}

/** Appends failed events, dropping the oldest when over the limit. */
export function saveOfflineEvents(events: DevAllEventBody[]): Promise<void> {
  if (events.length === 0) return Promise.resolve()
  return locked(async () => {
    const existing = await load()
    existing.push(...events)
    while (existing.length > _maxOfflineEvents) existing.shift()
    await store(existing)
    debugPrint(`${events.length} event(s) saved offline. Total queued: ${existing.length}`)
  })
}

export function loadOfflineEvents(): Promise<DevAllEventBody[]> {
  return locked(load)
}

export async function offlinePendingCountInternal(): Promise<number> {
  return (await loadOfflineEvents()).length
}

export function clearOfflineEventsInternal(): Promise<void> {
  return locked(() => store([]))
}

/**
 * After a retry run: drops the first `consumed` events (the snapshot that was retried)
 * and keeps `failed` + anything saved while the retry was in flight.
 */
export function settleOfflineEvents(consumed: number, failed: DevAllEventBody[]): Promise<void> {
  return locked(async () => {
    const current = await load()
    const added = current.slice(consumed)
    const next = failed.concat(added)
    while (next.length > _maxOfflineEvents) next.shift()
    await store(next)
  })
}

export function resetOffline(): void {
  _maxOfflineEvents = DEFAULT_MAX_OFFLINE_EVENTS
}
