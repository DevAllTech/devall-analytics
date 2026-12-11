export type DevAllRuntime = "react-native" | "browser" | "node"

/** Detects the runtime at call time (so tests and SSR hydration behave). */
export function detectEnvironment(): DevAllRuntime {
  const g = globalThis as any
  if (g.navigator && g.navigator.product === "ReactNative") return "react-native"
  if (typeof g.window !== "undefined" && typeof g.document !== "undefined") return "browser"
  return "node"
}

/** Loads a Node built-in without breaking browser bundles. Returns null when unavailable. */
export function nodeRequire(name: string): any {
  const proc = (globalThis as any).process
  try {
    if (proc && typeof proc.getBuiltinModule === "function") {
      const mod = proc.getBuiltinModule(name)
      if (mod) return mod
    }
  } catch (_e) {
    // fall through
  }
  try {
    if (typeof require === "function") return require(name)
  } catch (_e) {
    // not available
  }
  return null
}

/** Don't keep the Node.js process alive just for an SDK timer. */
export function unrefTimer(timer: unknown): void {
  const t = timer as { unref?: () => void } | null
  if (t && typeof t === "object" && typeof t.unref === "function") t.unref()
}

/** Same keys as the Flutter SDK: platform, osVersion, locale, isPhysicalDevice. */
export function getDefaultDeviceInfo(): Record<string, unknown> {
  const g = globalThis as any
  const env = detectEnvironment()
  const nav = g.navigator

  if (env === "browser") {
    return {
      platform: "web",
      osVersion: "unknown",
      locale: (nav && nav.language) || "unknown",
      isPhysicalDevice: false,
      userAgent: (nav && nav.userAgent) || "",
    }
  }

  if (env === "react-native") {
    return {
      platform: "react-native",
      osVersion: "unknown",
      locale: (nav && nav.language) || "unknown",
      isPhysicalDevice: true,
    }
  }

  const proc = g.process
  const os = nodeRequire("os")
  const names: Record<string, string> = { win32: "windows", darwin: "macos", linux: "linux", android: "android" }
  let locale = "unknown"
  try {
    locale = Intl.DateTimeFormat().resolvedOptions().locale || "unknown"
  } catch (_e) {
    // keep unknown
  }
  return {
    platform: (proc && names[proc.platform]) || (proc && proc.platform) || "unknown",
    osVersion: os && typeof os.release === "function" ? os.release() : "unknown",
    locale,
    isPhysicalDevice: true,
  }
}
