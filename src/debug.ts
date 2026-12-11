import type { DevAllDebugEntry } from "./types"
import { detectEnvironment } from "./platform"

let _debug = false
let _maxEntries = 100
let _entries: DevAllDebugEntry[] = []
const _listeners: Array<() => void> = []

/** Debug mode switch (equivalent of Flutter's `kDebugMode`). */
export function setDebug(enabled: boolean): void {
  _debug = enabled
  if (!enabled) hideDebugOverlay()
}

export function isDebug(): boolean {
  return _debug
}

/** Console line, only in debug mode (the "debug logger" for Node). */
export function debugPrint(message: string): void {
  if (!_debug) return
  if (typeof console !== "undefined" && typeof console.debug === "function") {
    console.debug(`DevAllAnalytics: ${message}`)
  }
}

/** Adds an entry to the debug log (only recorded in debug mode). */
export function debugAdd(type: string, message: string, success = true): void {
  if (!_debug) return
  _entries.push({ type, message, timestamp: new Date(), success })
  while (_entries.length > _maxEntries) _entries.shift()
  debugPrint(`[${type}] ${message}`)
  notify()
}

/** Entries, newest first (same order as the Flutter overlay). */
export function getDebugLog(): DevAllDebugEntry[] {
  return _entries.slice().reverse()
}

export function debugLogLength(): number {
  return _entries.length
}

export function clearDebugLog(): void {
  _entries = []
  notify()
}

export function setDebugMaxEntries(max: number): void {
  _maxEntries = max
  while (_entries.length > _maxEntries) _entries.shift()
}

/** Subscribes to log changes. Returns the unsubscribe function. */
export function addDebugListener(listener: () => void): () => void {
  _listeners.push(listener)
  return () => {
    const i = _listeners.indexOf(listener)
    if (i >= 0) _listeners.splice(i, 1)
  }
}

function notify(): void {
  for (const l of _listeners.slice()) {
    try {
      l()
    } catch (_e) {
      // a broken listener must not break tracking
    }
  }
}

export function resetDebug(): void {
  hideDebugOverlay()
  _debug = false
  _maxEntries = 100
  _entries = []
  _listeners.length = 0
}

// ─── Overlay (browser only) ───

let _overlayRoot: any = null
let _overlayUnsub: (() => void) | null = null
let _expanded = false

/**
 * Shows a floating panel (bottom-right) with the live debug log.
 * Browser + debug mode only; on Node/React Native it is a no-op and returns false
 * (use the console logger instead).
 */
export function showDebugOverlay(): boolean {
  if (!_debug || detectEnvironment() !== "browser") return false
  const doc = (globalThis as any).document
  if (!doc || !doc.body) return false
  if (_overlayRoot) return true

  _overlayRoot = doc.createElement("div")
  _overlayRoot.setAttribute("data-devall-debug-overlay", "")
  const s = _overlayRoot.style
  s.position = "fixed"
  s.bottom = "16px"
  s.right = "16px"
  s.zIndex = "2147483647"
  s.fontFamily = "monospace"
  s.background = "#212121"
  s.borderRadius = "8px"
  s.boxShadow = "0 4px 16px rgba(0,0,0,0.4)"
  doc.body.appendChild(_overlayRoot)

  _overlayUnsub = addDebugListener(renderOverlay)
  renderOverlay()
  return true
}

export function hideDebugOverlay(): void {
  if (_overlayUnsub) _overlayUnsub()
  _overlayUnsub = null
  if (_overlayRoot && typeof _overlayRoot.remove === "function") _overlayRoot.remove()
  _overlayRoot = null
  _expanded = false
}

export function isDebugOverlayVisible(): boolean {
  return _overlayRoot !== null
}

function renderOverlay(): void {
  if (!_overlayRoot) return
  const doc = (globalThis as any).document
  const root = _overlayRoot
  while (root.firstChild) root.removeChild(root.firstChild)

  const entries = getDebugLog()

  const header = doc.createElement("div")
  header.textContent = `DevAll (${entries.length}) ${_expanded ? "▾" : "▴"}`
  header.style.cssText =
    "cursor:pointer;padding:8px 12px;background:#37474f;color:#fff;font-size:12px;font-weight:bold;border-radius:8px;text-align:right"
  header.addEventListener("click", () => {
    _expanded = !_expanded
    renderOverlay()
  })
  root.appendChild(header)

  if (!_expanded) return

  const list = doc.createElement("div")
  list.style.cssText = "width:300px;max-height:250px;overflow:auto;padding:4px 8px"
  if (entries.length === 0) {
    const empty = doc.createElement("div")
    empty.textContent = "No events yet"
    empty.style.cssText = "color:rgba(255,255,255,0.54);font-size:11px;padding:8px 0"
    list.appendChild(empty)
  }
  for (const entry of entries) {
    const row = doc.createElement("div")
    row.textContent = `${entry.success ? "✓" : "✗"} [${entry.type}] ${entry.message}`
    row.setAttribute("data-success", String(entry.success))
    row.style.cssText = `color:${entry.success ? "#69f0ae" : "#ff5252"};font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:2px 0`
    list.appendChild(row)
  }
  root.appendChild(list)
}
