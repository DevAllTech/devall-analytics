import { v4 as uuidv4 } from "uuid"
import type {
  AddBreadcrumbOptions,
  DevAllBreadcrumb,
  DevAllEventBody,
  DevAllEventDestination,
  DevAllEventMiddleware,
} from "./types"
import { debugPrint } from "./debug"
import { getStorage } from "./storage"

// ─── User identity ───

let _userId: string | null = null
let _traits: Record<string, unknown> = {}

export function identifyUser(userId: string, traits?: Record<string, unknown>): void {
  if (typeof userId !== "string" || userId.trim() === "") {
    throw new Error("userId must not be empty.")
  }
  _userId = userId
  _traits = { ...(traits ?? {}) }
  debugPrint(`User identified as ${userId}`)
}

export function clearUserIdentity(): void {
  _userId = null
  _traits = {}
}

export function getUserId(): string | null {
  return _userId
}

/** `userId` / `userTraits` to embed in events (empty when not identified). */
export function userEventData(): DevAllEventBody {
  if (_userId == null) return {}
  const data: DevAllEventBody = { userId: _userId }
  if (Object.keys(_traits).length > 0) data.userTraits = { ..._traits }
  return data
}

// ─── Sessions ───

let _sessionId: string | null = null
let _sessionStart: Date | null = null

export function startSessionInternal(): string {
  _sessionId = uuidv4()
  _sessionStart = new Date()
  debugPrint(`Session started (${_sessionId})`)
  return _sessionId
}

export function endSessionInternal(): void {
  if (_sessionId != null && _sessionStart) {
    debugPrint(
      `Session ended (${_sessionId}) duration: ${Math.floor((Date.now() - _sessionStart.getTime()) / 1000)}s`,
    )
  }
  _sessionId = null
  _sessionStart = null
}

export function getSessionId(): string | null {
  return _sessionId
}

/** `sessionId` / `sessionStart` to embed in events (empty when no session). */
export function sessionEventData(): DevAllEventBody {
  if (_sessionId == null) return {}
  return { sessionId: _sessionId, sessionStart: _sessionStart ? _sessionStart.toISOString() : null }
}

// ─── Breadcrumbs (circular buffer) ───

let _maxBreadcrumbs = 50
let _breadcrumbs: DevAllBreadcrumb[] = []

export function setMaxBreadcrumbs(max: number): void {
  _maxBreadcrumbs = Math.max(0, Math.floor(max))
  trimBreadcrumbs()
}

export function addBreadcrumbInternal(options: AddBreadcrumbOptions): void {
  const crumb: DevAllBreadcrumb = {
    category: options.category,
    message: options.message,
    timestamp: new Date().toISOString(),
  }
  if (options.data && Object.keys(options.data).length > 0) crumb.data = options.data
  _breadcrumbs.push(crumb)
  trimBreadcrumbs()
}

export function getBreadcrumbs(): DevAllBreadcrumb[] {
  return _breadcrumbs.map((b) => ({ ...b }))
}

export function clearBreadcrumbs(): void {
  _breadcrumbs = []
}

function trimBreadcrumbs(): void {
  while (_breadcrumbs.length > _maxBreadcrumbs) _breadcrumbs.shift()
}

// ─── Rate limiter ───

let _maxEventsPerMinute = 0 // 0 = disabled
let _rateTimestamps: number[] = []

export function setMaxEventsPerMinute(max: number): void {
  _maxEventsPerMinute = max
}

/** True if the event is under the limit; false if it must be dropped. */
export function allowEvent(): boolean {
  if (_maxEventsPerMinute <= 0) return true
  const now = Date.now()
  const cutoff = now - 60_000
  _rateTimestamps = _rateTimestamps.filter((t) => t >= cutoff)
  if (_rateTimestamps.length >= _maxEventsPerMinute) {
    debugPrint(
      `Rate limit exceeded (${_rateTimestamps.length}/${_maxEventsPerMinute} per minute). Event dropped.`,
    )
    return false
  }
  _rateTimestamps.push(now)
  return true
}

// ─── Middleware (onBeforeSend) ───

let _middlewares: DevAllEventMiddleware[] = []

export function addMiddlewareInternal(mw: DevAllEventMiddleware): void {
  _middlewares.push(mw)
}

export function removeMiddlewareInternal(mw: DevAllEventMiddleware): void {
  const i = _middlewares.indexOf(mw)
  if (i >= 0) _middlewares.splice(i, 1)
}

export function clearMiddlewareInternal(): void {
  _middlewares = []
}

export function middlewareCount(): number {
  return _middlewares.length
}

/** Runs the chain on a shallow copy. Returns the (possibly modified) event, or null if blocked. */
export async function processMiddleware(event: DevAllEventBody): Promise<DevAllEventBody | null> {
  let current: DevAllEventBody = { ...event }
  for (const mw of _middlewares.slice()) {
    let result: DevAllEventBody | null | undefined | void
    try {
      result = await mw(current)
    } catch (err) {
      // Fail closed: a broken redaction middleware must not leak data.
      debugPrint(`Middleware threw, event blocked: ${String(err)}`)
      return null
    }
    if (result === null) {
      debugPrint("Event blocked by middleware.")
      return null
    }
    if (result !== undefined) current = result as DevAllEventBody
  }
  return current
}

// ─── Destinations (adapter pattern) ───

let _destinations: DevAllEventDestination[] = []

export function addDestinationInternal(destination: DevAllEventDestination): void {
  _destinations.push(destination)
  debugPrint(`Destination added: ${destination.name}`)
}

export function removeDestinationInternal(destination: DevAllEventDestination): void {
  const i = _destinations.indexOf(destination)
  if (i >= 0) _destinations.splice(i, 1)
}

export function destinationNames(): string[] {
  return _destinations.map((d) => d.name)
}

/** Forwards to every destination; one failing destination never blocks the others or the main send. */
export function forwardToDestinations(event: DevAllEventBody): void {
  for (const destination of _destinations.slice()) {
    const fail = (err: unknown) => debugPrint(`Destination "${destination.name}" failed: ${String(err)}`)
    try {
      const result = destination.sendEvent(event)
      if (result && typeof (result as Promise<void>).then === "function") {
        ;(result as Promise<void>).then(undefined, fail)
      }
    } catch (err) {
      fail(err)
    }
  }
}

// ─── Screen tracker ───

type ScreenEndCallback = (screenName: string, durationMs: number) => void

let _currentScreen: string | null = null
let _screenStart = 0
let _onScreenEnd: ScreenEndCallback | null = null

export function setOnScreenEnd(cb: ScreenEndCallback | null): void {
  _onScreenEnd = cb
}

export function trackScreenInternal(screenName: string): void {
  endCurrentScreen()
  _currentScreen = screenName
  _screenStart = Date.now()
  debugPrint(`Screen view started: ${screenName}`)
}

export function endScreenInternal(): void {
  endCurrentScreen()
  _currentScreen = null
  _screenStart = 0
}

export function getCurrentScreen(): string | null {
  return _currentScreen
}

export function screenEventData(): DevAllEventBody {
  if (_currentScreen == null) return {}
  return { screen: _currentScreen }
}

function endCurrentScreen(): void {
  if (_currentScreen != null && _onScreenEnd) {
    _onScreenEnd(_currentScreen, Date.now() - _screenStart)
  }
}

// ─── Consent / GDPR ───

const CONSENT_KEY = "devall_consent_granted"
let _consent: boolean | null = null
let _consentLoaded = false
let _consentLoading: Promise<void> | null = null

export async function setConsentInternal(granted: boolean): Promise<void> {
  _consent = granted
  _consentLoaded = true
  debugPrint(`Consent ${granted ? "granted" : "revoked"}.`)
  try {
    await getStorage().setItem(CONSENT_KEY, String(granted))
  } catch (_e) {
    // keep the in-memory value even if persisting fails
  }
}

/** Loads the persisted value once (never overrides a value set in the meantime). */
export function ensureConsentLoaded(): Promise<void> {
  if (_consentLoaded) return Promise.resolve()
  if (!_consentLoading) {
    _consentLoading = (async () => {
      try {
        const raw = await getStorage().getItem(CONSENT_KEY)
        if (_consent === null && raw !== null && raw !== undefined) _consent = raw === "true"
      } catch (_e) {
        // storage unavailable: default to opt-out model
      }
      _consentLoaded = true
    })()
  }
  return _consentLoading
}

export async function getConsent(): Promise<boolean | null> {
  await ensureConsentLoaded()
  return _consent
}

/** Opt-out model: tracking is on until the user revokes. */
export function isTrackingAllowed(): boolean {
  return _consent ?? true
}

// ─── Reset (tests) ───

export function resetState(): void {
  _userId = null
  _traits = {}
  _sessionId = null
  _sessionStart = null
  _maxBreadcrumbs = 50
  _breadcrumbs = []
  _maxEventsPerMinute = 0
  _rateTimestamps = []
  _middlewares = []
  _destinations = []
  _currentScreen = null
  _screenStart = 0
  _onScreenEnd = null
  _consent = null
  _consentLoaded = false
  _consentLoading = null
}
