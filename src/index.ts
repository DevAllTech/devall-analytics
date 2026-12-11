import axios, { type AxiosInstance } from "axios"
import { getDeviceId } from "./utils/getDeviceId"
import { gzipEncode } from "./compression"
import { debugAdd, debugPrint, resetDebug, setDebug } from "./debug"
import {
  clearOfflineEventsInternal,
  loadOfflineEvents,
  offlinePendingCountInternal,
  resetOffline,
  saveOfflineEvents,
  setMaxOfflineEvents,
  settleOfflineEvents,
} from "./offline"
import { getDefaultDeviceInfo, unrefTimer } from "./platform"
import {
  installConnectivityListener,
  installErrorHandler,
  installLifecycle,
  reportLifecycleEvent,
  uninstallErrorHandler,
  uninstallLifecycle,
} from "./runtime"
import {
  addBreadcrumbInternal,
  addDestinationInternal,
  addMiddlewareInternal,
  allowEvent,
  clearBreadcrumbs as clearBreadcrumbsInternal,
  clearMiddlewareInternal,
  clearUserIdentity,
  endScreenInternal,
  endSessionInternal,
  ensureConsentLoaded,
  getBreadcrumbs,
  getConsent,
  getCurrentScreen,
  getSessionId,
  getUserId,
  identifyUser,
  isTrackingAllowed,
  forwardToDestinations,
  processMiddleware,
  removeDestinationInternal,
  removeMiddlewareInternal,
  resetState,
  screenEventData,
  sessionEventData,
  setConsentInternal,
  setMaxBreadcrumbs,
  setMaxEventsPerMinute,
  setOnScreenEnd,
  startSessionInternal,
  trackScreenInternal,
  userEventData,
} from "./state"
import { configureStorage, resetStorage } from "./storage"
import {
  DevAllEnvironment,
  DevAllEventType,
  type AddBreadcrumbOptions,
  type DevAllEventBody,
  type DevAllEventDestination,
  type DevAllEventMiddleware,
  type DevAllIdentifyOptions,
  type DevAllInitOptions,
  type TrackEventOptions,
} from "./types"

export * from "./types"
export {
  addDebugListener,
  clearDebugLog,
  getDebugLog,
  hideDebugOverlay,
  isDebugOverlayVisible,
  setDebugMaxEntries,
  showDebugOverlay,
} from "./debug"
export { FileStorage, MemoryStorage } from "./storage"
export { getBreadcrumbs, getSessionId as currentSessionId, getUserId as currentUserId, getCurrentScreen as currentScreen }
export { isErrorHandlerInstalled, isLifecycleInstalled, reportLifecycleEvent } from "./runtime"

const DEFAULT_BASE_URL = "https://api-analytics.devalltech.dev/api/v1"
const DEFAULT_BATCH_SIZE = 10
const DEFAULT_FLUSH_INTERVAL = 30_000
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_OFFLINE_RETRY_INTERVAL = 120_000
const OFFLINE_CHUNK_SIZE = 25
const MAX_MESSAGE_LENGTH = 500

let _projectToken: string | null = null
let _baseUrl = DEFAULT_BASE_URL
let _client: AxiosInstance = axios
let _batchEnabled = false
let _batchSize = DEFAULT_BATCH_SIZE
let _flushInterval = DEFAULT_FLUSH_INTERVAL
let _maxRetries = DEFAULT_MAX_RETRIES
let _flushTimer: ReturnType<typeof setInterval> | null = null
let _queue: DevAllEventBody[] = []

let _offlineEnabled = true
let _offlineRetryTimer: ReturnType<typeof setInterval> | null = null
let _isRetryingOffline = false
let _stopConnectivity: (() => void) | null = null

let _samplingRate = 1
let _compressionEnabled = false
let _initMiddlewares: DevAllEventMiddleware[] = []

const noop = () => undefined

/**
 * Initializes the SDK with the project token and optional configuration.
 */
export function init(projectToken: string, options: DevAllInitOptions = {}): void {
  if (!projectToken || !projectToken.trim()) {
    throw new Error("projectToken must not be empty.")
  }

  stopTimers()

  _projectToken = projectToken
  _baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "")
  _client = options.httpClient ?? axios
  _batchEnabled = options.enableBatch ?? false
  _batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE)
  _flushInterval = options.flushInterval ?? DEFAULT_FLUSH_INTERVAL
  _maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES)
  _offlineEnabled = options.enableOffline ?? true
  const offlineRetryInterval = options.offlineRetryInterval ?? DEFAULT_OFFLINE_RETRY_INTERVAL
  const rate = options.samplingRate ?? 1
  _samplingRate = Math.min(1, Math.max(0, Number.isNaN(rate) ? 1 : rate))
  _compressionEnabled = options.enableCompression ?? false

  setDebug(options.debug ?? false)
  configureStorage({ storage: options.storage, filePath: options.offlineStoragePath })
  setMaxOfflineEvents(options.maxOfflineEvents ?? 500)
  setMaxEventsPerMinute(options.maxEventsPerMinute ?? 0)
  setMaxBreadcrumbs(options.maxBreadcrumbs ?? 50)

  for (const mw of _initMiddlewares) removeMiddlewareInternal(mw)
  _initMiddlewares = options.onBeforeSend
    ? Array.isArray(options.onBeforeSend)
      ? options.onBeforeSend.slice()
      : [options.onBeforeSend]
    : []
  for (const mw of _initMiddlewares) addMiddlewareInternal(mw)

  if (_batchEnabled && _flushInterval > 0) {
    _flushTimer = setInterval(() => {
      void flush()
    }, _flushInterval)
    unrefTimer(_flushTimer)
  }

  if (_offlineEnabled) {
    if (offlineRetryInterval > 0) {
      _offlineRetryTimer = setInterval(() => {
        void retryOfflineEvents().catch(noop)
      }, offlineRetryInterval)
      unrefTimer(_offlineRetryTimer)
    }
    // Browser: the "online" event drains the queue right away.
    _stopConnectivity = installConnectivityListener(() => {
      void retryOfflineEvents().catch(noop)
    })
    // Try to drain the offline queue on init.
    void retryOfflineEvents().catch(noop)
  }
}

function stopTimers(): void {
  if (_flushTimer) clearInterval(_flushTimer)
  _flushTimer = null
  if (_offlineRetryTimer) clearInterval(_offlineRetryTimer)
  _offlineRetryTimer = null
  if (_stopConnectivity) _stopConnectivity()
  _stopConnectivity = null
}

/** Resets all SDK state. Useful for testing. */
export function reset(): void {
  stopTimers()
  uninstallErrorHandler()
  uninstallLifecycle()
  _projectToken = null
  _baseUrl = DEFAULT_BASE_URL
  _client = axios
  _batchEnabled = false
  _batchSize = DEFAULT_BATCH_SIZE
  _flushInterval = DEFAULT_FLUSH_INTERVAL
  _maxRetries = DEFAULT_MAX_RETRIES
  _offlineEnabled = true
  _isRetryingOffline = false
  _samplingRate = 1
  _compressionEnabled = false
  _initMiddlewares = []
  _queue = []
  resetOffline()
  resetState()
  resetDebug()
  resetStorage()
}

/** Number of events currently queued for batching (inspection/testing). */
export function queueLength(): number {
  return _queue.length
}

// ─── User identity ───

/**
 * Identifies the current user. All subsequent events carry `userId` (and `userTraits`).
 *
 * ```ts
 * identify("u-1", { email: "a@b.com", name: "Ana" })
 * identify({ userId: "u-1", email: "a@b.com", name: "Ana" })
 * ```
 */
export function identify(userId: string, traits?: Record<string, unknown>): void
export function identify(options: DevAllIdentifyOptions): void
export function identify(arg: string | DevAllIdentifyOptions, traits?: Record<string, unknown>): void {
  if (typeof arg === "string") {
    identifyUser(arg, traits)
    return
  }
  const merged: Record<string, unknown> = { ...(arg.traits ?? {}) }
  if (arg.email != null) merged.email = arg.email
  if (arg.name != null) merged.name = arg.name
  identifyUser(arg.userId, merged)
}

/** Clears the current user identity (e.g. on logout). */
export function clearIdentity(): void {
  clearUserIdentity()
}

// ─── Sessions ───

/** Starts a new session. Returns the sessionId. */
export function startSession(): string {
  return startSessionInternal()
}

/** Ends the current session. */
export function endSession(): void {
  endSessionInternal()
}

// ─── Breadcrumbs ───

/** Adds a breadcrumb (sent with error events). */
export function addBreadcrumb(options: AddBreadcrumbOptions): void {
  addBreadcrumbInternal(options)
}

/** Clears all breadcrumbs. */
export function clearBreadcrumbs(): void {
  clearBreadcrumbsInternal()
}

// ─── Global error capture ───

/**
 * Installs global error handlers that auto-track uncaught errors as
 * `crash.<source>` events (`browser`, `promise`, `process`). Default behavior is kept:
 * the browser console still logs and Node still exits on a fatal error.
 */
export function captureErrors(): void {
  installErrorHandler(async (error, stackTrace, source) => {
    if (!_projectToken) return
    const payload: Record<string, unknown> = { source }
    if (stackTrace) payload.stackTrace = stackTrace
    payload.breadcrumbs = getBreadcrumbs()
    await trackEvent({
      type: DevAllEventType.ERROR,
      environment: DevAllEnvironment.PROD,
      category: `crash.${source}`,
      message: errorToString(error),
      payload,
    })
    if (_batchEnabled) await flush()
  })
}

/** Uninstalls the global error handlers. */
export function stopCapturingErrors(): void {
  uninstallErrorHandler()
}

function errorToString(error: unknown): string {
  try {
    return String(error)
  } catch (_e) {
    return "Unknown error"
  }
}

// ─── Lifecycle ───

/**
 * Auto-tracks `app_open`, `app_resumed`, `app_paused` and `app_detached` (category `lifecycle`)
 * and starts/ends sessions accordingly. Browser: visibilitychange/pagehide. Node: start/beforeExit.
 */
export function enableLifecycleTracking(): void {
  installLifecycle((event) => {
    if (!_projectToken) return

    // Start/end sessions based on lifecycle
    if (event === "app_open" || event === "app_resumed") {
      if (getSessionId() == null) startSessionInternal()
    } else if (event === "app_paused" || event === "app_detached") {
      endSessionInternal()
    }

    const leaving = event === "app_paused" || event === "app_detached"
    trackEvent({
      type: DevAllEventType.INFO,
      environment: DevAllEnvironment.PROD,
      category: "lifecycle",
      message: event,
      payload: { lifecycle_event: event },
    })
      .then(() => (leaving && _batchEnabled ? flush() : undefined))
      .catch(noop)
  })
}

/** Disables lifecycle tracking. */
export function disableLifecycleTracking(): void {
  uninstallLifecycle()
}

// ─── Screens ───

/** Tracks a screen view. Automatically ends the previous screen (metric `screen_view` with `durationMs`). */
export function trackScreen(screenName: string): void {
  setOnScreenEnd((name, durationMs) => {
    if (!_projectToken) return
    trackEvent({
      type: DevAllEventType.METRIC,
      environment: DevAllEnvironment.PROD,
      category: "screen_view",
      message: `Screen ended: ${name}`,
      payload: { screen: name, durationMs },
    }).catch(noop)
  })

  trackScreenInternal(screenName)

  addBreadcrumbInternal({ category: "navigation", message: `Screen: ${screenName}` })
}

/** Ends tracking of the current screen. */
export function endScreen(): void {
  endScreenInternal()
}

// ─── Middleware / onBeforeSend ───

/** Adds an event middleware (same as the `onBeforeSend` option): modify, filter or block (return `null`). */
export function addMiddleware(middleware: DevAllEventMiddleware): void {
  addMiddlewareInternal(middleware)
}

export function removeMiddleware(middleware: DevAllEventMiddleware): void {
  removeMiddlewareInternal(middleware)
}

export function clearMiddleware(): void {
  clearMiddlewareInternal()
}

// ─── Consent / GDPR ───

/** Sets (and persists) the user's consent. While revoked, nothing is tracked. */
export function setConsent(granted: boolean): Promise<void> {
  return setConsentInternal(granted)
}

/** `true`/`false` once decided, `null` while the user has not decided (tracking stays on: opt-out model). */
export function isConsentGranted(): Promise<boolean | null> {
  return getConsent()
}

// ─── Destinations ───

/** Forwards every tracked event to another service (Sentry, Firebase, Mixpanel...). */
export function addDestination(destination: DevAllEventDestination): void {
  addDestinationInternal(destination)
}

export function removeDestination(destination: DevAllEventDestination): void {
  removeDestinationInternal(destination)
}

// ─── Core tracking ───

/**
 * Tracks an analytics event. When batching is enabled the event is queued and
 * sent with the next flush; otherwise it is sent immediately.
 */
export async function trackEvent(options: TrackEventOptions): Promise<void> {
  if (!_projectToken || !_projectToken.trim()) {
    throw new Error("DevAllAnalytics not initialized. Call init() first.")
  }

  const { type, environment, category, message, payload, deviceInfo, timestamp, ip } = options

  // Identity, session and screen as they were when the call was made.
  const context: DevAllEventBody = { ...userEventData(), ...sessionEventData(), ...screenEventData() }

  // Consent check
  await ensureConsentLoaded()
  if (!isTrackingAllowed()) {
    debugPrint("Event blocked (consent not granted).")
    return
  }

  // Sampling
  if (_samplingRate < 1 && Math.random() >= _samplingRate) {
    debugPrint("Event sampled out.")
    return
  }

  // Rate limiting
  if (!allowEvent()) return

  const deviceId = await getDeviceId()

  let body: DevAllEventBody = {
    deviceId,
    timestamp: timestamp instanceof Date ? timestamp.toISOString() : timestamp || new Date().toISOString(),
    type,
    environment,
    category,
    message: message.length > MAX_MESSAGE_LENGTH ? message.slice(0, MAX_MESSAGE_LENGTH) : message,
    payload,
    deviceInfo: deviceInfo || getDefaultDeviceInfo(),
  }

  // Only include ip when explicitly provided (never send a placeholder).
  if (ip != null) body.ip = ip

  Object.assign(body, context)

  // Include breadcrumbs in error events
  if (type === DevAllEventType.ERROR) body.breadcrumbs = getBreadcrumbs()

  // Run through middleware (onBeforeSend)
  const processed = await processMiddleware(body)
  if (processed === null) return
  body = processed

  // Add breadcrumb for this event
  addBreadcrumbInternal({ category, message })

  debugAdd(String(type), `${category}: ${message}`)

  // Forward to external destinations (never blocks or breaks the main send)
  forwardToDestinations(body)

  if (_batchEnabled) {
    _queue.push(body)
    if (_queue.length >= _batchSize) await flush()
  } else {
    await sendEvents([body])
  }
}

/** Sends all queued events immediately. No-op when the queue is empty. */
export async function flush(): Promise<void> {
  if (_queue.length === 0) return
  const events = _queue.splice(0, _queue.length)
  await sendEvents(events)
}

// ─── Offline queue ───

/**
 * Retries every event kept offline. Called on init, periodically, and on the browser `online`
 * event; call it yourself from a connectivity listener (e.g. React Native NetInfo).
 */
export async function retryOfflineEvents(): Promise<void> {
  if (_isRetryingOffline) return
  if (!_projectToken) return

  _isRetryingOffline = true
  try {
    const offlineEvents = await loadOfflineEvents()
    if (offlineEvents.length === 0) return

    debugPrint(`Retrying ${offlineEvents.length} offline event(s)...`)

    // Send in chunks to avoid oversized payloads
    let failedEvents: DevAllEventBody[] = []
    for (let i = 0; i < offlineEvents.length; i += OFFLINE_CHUNK_SIZE) {
      const chunk = offlineEvents.slice(i, i + OFFLINE_CHUNK_SIZE)
      const success = await sendEventsRaw(chunk)
      if (!success) {
        // First failure means we are still offline: keep the remaining events
        failedEvents = offlineEvents.slice(i)
        break
      }
    }

    await settleOfflineEvents(offlineEvents.length, failedEvents)
    if (failedEvents.length === 0) debugPrint("All offline events sent successfully.")
  } finally {
    _isRetryingOffline = false
  }
}

/** Number of events currently stored offline. */
export function offlinePendingCount(): Promise<number> {
  return offlinePendingCountInternal()
}

/** Clears all offline events from storage. */
export function clearOfflineEvents(): Promise<void> {
  return clearOfflineEventsInternal()
}

/**
 * Sends events with retry and exponential backoff.
 * On final failure, saves them offline (when enabled).
 */
async function sendEvents(events: DevAllEventBody[]): Promise<void> {
  if (events.length === 0) return

  const success = await sendEventsRaw(events)

  debugAdd(
    "http",
    success ? `Sent ${events.length} event(s)` : `Failed to send ${events.length} event(s)`,
    success,
  )

  if (!success && _offlineEnabled) {
    await saveOfflineEvents(events)
  }
}

/**
 * Sends events; true on success (or a 4xx, where the data is bad and retrying won't help),
 * false on transient failure. Does not touch the offline storage.
 */
async function sendEventsRaw(events: DevAllEventBody[]): Promise<boolean> {
  const isBatch = events.length > 1
  const url = isBatch ? `${_baseUrl}/events/batch` : `${_baseUrl}/events`
  // Pre-stringify and send an explicit "application/json" (no charset) header.
  // Some servers reject "application/json; charset=utf-8" during validation.
  const jsonBody = JSON.stringify(isBatch ? { events } : events[0])

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-project-token": _projectToken as string,
  }

  let data: string | Uint8Array = jsonBody
  if (_compressionEnabled) {
    try {
      data = await gzipEncode(jsonBody)
      headers["Content-Encoding"] = "gzip"
    } catch (_err) {
      // Fallback to uncompressed
      data = jsonBody
    }
  }

  const config = {
    headers,
    // We handle non-2xx ourselves for retry decisions.
    validateStatus: () => true,
  }

  for (let attempt = 0; attempt <= _maxRetries; attempt++) {
    try {
      const response = await _client.post(url, data, config)
      const status = response?.status ?? 0

      if (status >= 200 && status < 400) return true // success

      if (status >= 500 && attempt < _maxRetries) {
        await delay(backoffMs(attempt))
        continue
      }

      // 4xx: bad data - retrying won't help and it must not go to the offline queue.
      if (status >= 400 && status < 500) {
        debugPrint(`API error: ${status}`)
        return true
      }

      debugPrint(`API error: ${status}`)
      return false
    } catch (err) {
      // Network / unexpected error.
      if (attempt < _maxRetries) {
        await delay(backoffMs(attempt))
        continue
      }
      debugPrint(`Failed to send event: ${String(err)}`)
      return false
    }
  }
  return false
}

// Exponential backoff (1s, 2s, 4s, ...), capped at 64s.
function backoffMs(attempt: number): number {
  const exponent = Math.min(attempt, 6)
  return (1 << exponent) * 1000
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Namespace with the whole API (mirrors the Flutter `DevAllAnalytics` class). */
export const DevAllAnalytics = {
  init,
  reset,
  trackEvent,
  flush,
  queueLength,
  identify,
  clearIdentity,
  currentUserId: getUserId,
  startSession,
  endSession,
  currentSessionId: getSessionId,
  addBreadcrumb,
  clearBreadcrumbs,
  captureErrors,
  stopCapturingErrors,
  enableLifecycleTracking,
  disableLifecycleTracking,
  trackScreen,
  endScreen,
  currentScreen: getCurrentScreen,
  addMiddleware,
  removeMiddleware,
  clearMiddleware,
  setConsent,
  isConsentGranted,
  addDestination,
  removeDestination,
  retryOfflineEvents,
  offlinePendingCount,
  clearOfflineEvents,
}
