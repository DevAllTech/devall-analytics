import { debugPrint } from "./debug"
import { detectEnvironment } from "./platform"

// ─── Global error handler ───

export type DevAllErrorCallback = (error: unknown, stackTrace: string | undefined, source: string) => Promise<void>

/** Sources: `browser` (window "error"), `promise` (unhandled rejection), `process` (Node uncaughtException). */
let _onError: DevAllErrorCallback | null = null
let _errorUninstall: (() => void) | null = null

/** Max time (ms) a fatal Node error waits for the report before the default exit. */
const FATAL_REPORT_TIMEOUT_MS = 2000

export function installErrorHandler(onError: DevAllErrorCallback): void {
  if (_errorUninstall) return
  _onError = onError
  const env = detectEnvironment()
  const g = globalThis as any

  const report = (error: unknown, source: string): Promise<void> => {
    const stack = error && typeof error === "object" ? (error as { stack?: string }).stack : undefined
    try {
      const result = _onError ? _onError(error, stack, source) : Promise.resolve()
      return Promise.resolve(result).catch(() => undefined)
    } catch (_e) {
      return Promise.resolve()
    }
  }

  if (env === "browser" && typeof g.window.addEventListener === "function") {
    // addEventListener never prevents the default behavior (console error stays).
    const onWindowError = (e: any) => void report(e && e.error !== undefined && e.error !== null ? e.error : e && e.message, "browser")
    const onRejection = (e: any) => void report(e ? e.reason : undefined, "promise")
    g.window.addEventListener("error", onWindowError)
    g.window.addEventListener("unhandledrejection", onRejection)
    _errorUninstall = () => {
      g.window.removeEventListener("error", onWindowError)
      g.window.removeEventListener("unhandledrejection", onRejection)
    }
  } else if (env === "node" && g.process && typeof g.process.on === "function") {
    const proc = g.process

    // Adding a listener to these events cancels Node's default (crash with exit code 1).
    // When we are the only listener we report, then reproduce the default; when the app has
    // its own handler we just observe and leave the decision to it.
    const finish = async (event: string, error: unknown) => {
      let timer: any
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, FATAL_REPORT_TIMEOUT_MS)
      })
      await Promise.race([report(error, event === "uncaughtException" ? "process" : "promise"), timeout])
      clearTimeout(timer)
      if (proc.listenerCount(event) <= 1) {
        const text = error && typeof error === "object" && (error as { stack?: string }).stack ? (error as { stack?: string }).stack : String(error)
        if (typeof console !== "undefined") console.error(text)
        proc.exit(1)
      }
    }

    const onUncaught = (error: unknown, origin?: string) => {
      if (origin === "unhandledRejection") return // handled by the rejection listener
      void finish("uncaughtException", error)
    }
    const onUnhandledRejection = (reason: unknown) => {
      void finish("unhandledRejection", reason)
    }
    proc.on("uncaughtException", onUncaught)
    proc.on("unhandledRejection", onUnhandledRejection)
    _errorUninstall = () => {
      proc.removeListener("uncaughtException", onUncaught)
      proc.removeListener("unhandledRejection", onUnhandledRejection)
    }
  } else {
    return // unsupported runtime (e.g. React Native): nothing installed
  }

  debugPrint("Global error handlers installed.")
}

export function uninstallErrorHandler(): void {
  if (!_errorUninstall) return
  _errorUninstall()
  _errorUninstall = null
  _onError = null
}

export function isErrorHandlerInstalled(): boolean {
  return _errorUninstall !== null
}

// ─── Lifecycle ───

export type DevAllLifecycleCallback = (event: string) => void

let _lifecycleCb: DevAllLifecycleCallback | null = null
let _lifecycleUninstall: (() => void) | null = null

/**
 * Fires `app_open` right away and then `app_resumed` / `app_paused` / `app_detached`.
 * Browser: visibilitychange + pagehide. Node: process start (immediately) and `beforeExit`.
 */
export function installLifecycle(cb: DevAllLifecycleCallback): void {
  if (_lifecycleCb) return
  _lifecycleCb = cb
  const env = detectEnvironment()
  const g = globalThis as any
  const emit = (event: string) => {
    if (_lifecycleCb) _lifecycleCb(event)
  }

  if (env === "browser") {
    const doc = g.document
    const onVisibility = () => emit(doc.visibilityState === "hidden" ? "app_paused" : "app_resumed")
    const onPageHide = (e: any) => emit(e && e.persisted ? "app_paused" : "app_detached")
    if (doc && typeof doc.addEventListener === "function") doc.addEventListener("visibilitychange", onVisibility)
    if (typeof g.window.addEventListener === "function") g.window.addEventListener("pagehide", onPageHide)
    _lifecycleUninstall = () => {
      if (doc && typeof doc.removeEventListener === "function") doc.removeEventListener("visibilitychange", onVisibility)
      if (typeof g.window.removeEventListener === "function") g.window.removeEventListener("pagehide", onPageHide)
    }
  } else if (env === "node" && g.process && typeof g.process.once === "function") {
    // once: the handler schedules async work, which would re-fire beforeExit forever.
    const onBeforeExit = () => emit("app_detached")
    g.process.once("beforeExit", onBeforeExit)
    _lifecycleUninstall = () => g.process.removeListener("beforeExit", onBeforeExit)
  } else {
    // React Native: wire AppState with reportLifecycleEvent().
    _lifecycleUninstall = () => undefined
  }

  emit("app_open")
}

export function uninstallLifecycle(): void {
  if (!_lifecycleCb) return
  if (_lifecycleUninstall) _lifecycleUninstall()
  _lifecycleUninstall = null
  _lifecycleCb = null
}

export function isLifecycleInstalled(): boolean {
  return _lifecycleCb !== null
}

/** Manual entry point (React Native AppState, Electron, custom shells). No-op when not installed. */
export function reportLifecycleEvent(event: string): void {
  if (_lifecycleCb) _lifecycleCb(event)
}

// ─── Connectivity ───

/**
 * Browser: calls `onOnline` when the `online` event fires (the offline queue retries right away).
 * Node/React Native: nothing to install (the periodic offline retry timer covers it;
 * React Native apps can call `retryOfflineEvents()` from their NetInfo listener).
 */
export function installConnectivityListener(onOnline: () => void): () => void {
  const g = globalThis as any
  if (detectEnvironment() !== "browser" || typeof g.window.addEventListener !== "function") return () => undefined

  const onOffline = () => debugPrint("Connectivity lost: events will be kept offline.")
  const online = () => {
    debugPrint("Connectivity restored: retrying offline events.")
    onOnline()
  }
  g.window.addEventListener("online", online)
  g.window.addEventListener("offline", onOffline)
  return () => {
    g.window.removeEventListener("online", online)
    g.window.removeEventListener("offline", onOffline)
  }
}
