// Platform equivalents: browser (fake DOM) and Node (process events).
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  addBreadcrumb,
  captureErrors,
  clearOfflineEvents,
  currentSessionId,
  disableLifecycleTracking,
  enableLifecycleTracking,
  getDebugLog,
  hideDebugOverlay,
  init,
  isDebugOverlayVisible,
  isErrorHandlerInstalled,
  isLifecycleInstalled,
  offlinePendingCount,
  reportLifecycleEvent,
  reset,
  showDebugOverlay,
  stopCapturingErrors,
  trackEvent,
} from "../src/index"
import { type FakeBrowser, FakeElement, base, bodyJson, ev, installFakeBrowser, mockClient, sentEvents } from "./helpers"

let browser: FakeBrowser | null = null

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  reset()
  browser?.restore()
  browser = null
})

function setup(opts: Record<string, unknown> = {}, status: Parameters<typeof mockClient>[0] = 200) {
  const m = mockClient(status)
  init("test-token", { ...base, httpClient: m.client, enableOffline: false, ...opts })
  return m
}

const waitEvents = (calls: any[], n: number) => vi.waitFor(() => expect(sentEvents(calls).length).toBeGreaterThanOrEqual(n))

describe("global error capture", () => {
  it("browser: window error and unhandledrejection become crash.* events, default behavior kept", async () => {
    browser = installFakeBrowser()
    const { calls } = setup()
    addBreadcrumb({ category: "ui", message: "clicked pay" })
    captureErrors()
    expect(isErrorHandlerInstalled()).toBe(true)

    const preventDefault = vi.fn()
    const boom = new Error("boom")
    browser.window.dispatch("error", { error: boom, message: "boom", preventDefault })
    browser.window.dispatch("unhandledrejection", { reason: "plain string", preventDefault })
    await waitEvents(calls, 2)

    const byCategory = (c: string) => sentEvents(calls).find((e) => e.category === c)
    const a = byCategory("crash.browser")
    const b = byCategory("crash.promise")
    expect(a).toMatchObject({ type: "error", environment: "prod", category: "crash.browser", message: "Error: boom" })
    expect(a.payload.source).toBe("browser")
    expect(a.payload.stackTrace).toContain("boom")
    expect(a.payload.breadcrumbs[0].message).toBe("clicked pay")
    expect(a.breadcrumbs).toBeDefined() // error events also carry the top-level breadcrumbs
    expect(b).toMatchObject({ category: "crash.promise", message: "plain string" })
    expect(b.payload).not.toHaveProperty("stackTrace")
    expect(preventDefault).not.toHaveBeenCalled()
  })

  it("browser: stopCapturingErrors removes the listeners and install is idempotent", async () => {
    browser = installFakeBrowser()
    const { calls } = setup()
    captureErrors()
    captureErrors()
    expect(browser.window.count("error")).toBe(1)
    stopCapturingErrors()
    expect(isErrorHandlerInstalled()).toBe(false)
    expect(browser.window.count("error")).toBe(0)
    expect(browser.window.count("unhandledrejection")).toBe(0)
    browser.window.dispatch("error", { error: new Error("x") })
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toHaveLength(0)
  })

  describe("node", () => {
    const events = ["uncaughtException", "unhandledRejection"] as const
    const saved: Record<string, Function[]> = {}
    const isolate = () => {
      for (const e of events) {
        saved[e] = process.listeners(e) as Function[]
        process.removeAllListeners(e)
      }
    }
    const restore = () => {
      for (const e of events) {
        process.removeAllListeners(e)
        for (const l of saved[e] ?? []) process.on(e, l as any)
      }
    }

    it("reports, then reproduces Node's default exit when it is the only listener", async () => {
      isolate()
      try {
        const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)
        const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
        const { calls } = setup()
        captureErrors()

        ;(process as any).emit("uncaughtException", new Error("fatal"), "uncaughtException")
        await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
        expect(err).toHaveBeenCalled()
        const [e] = sentEvents(calls)
        expect(e).toMatchObject({ category: "crash.process", message: "Error: fatal", type: "error" })

        ;(process as any).emit("unhandledRejection", new Error("rejected"), Promise.resolve())
        await vi.waitFor(() => expect(sentEvents(calls)).toHaveLength(2))
        expect(sentEvents(calls)[1]).toMatchObject({ category: "crash.promise", message: "Error: rejected" })
        stopCapturingErrors()
        expect(process.listenerCount("uncaughtException")).toBe(0)
      } finally {
        restore()
      }
    })

    it("does not exit when the app has its own handler (only observes)", async () => {
      isolate()
      try {
        const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)
        const own = vi.fn()
        process.on("uncaughtException", own)
        const { calls } = setup()
        captureErrors()

        ;(process as any).emit("uncaughtException", new Error("handled elsewhere"), "uncaughtException")
        await waitEvents(calls, 1)
        expect(own).toHaveBeenCalled()
        expect(exit).not.toHaveBeenCalled()
        stopCapturingErrors()
      } finally {
        restore()
      }
    })

    it("ignores the uncaughtException that Node raises for a rejection (no duplicate)", async () => {
      isolate()
      try {
        vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)
        vi.spyOn(console, "error").mockImplementation(() => undefined)
        const { calls } = setup()
        captureErrors()
        ;(process as any).emit("uncaughtException", new Error("dup"), "unhandledRejection")
        await new Promise((r) => setTimeout(r, 20))
        expect(calls).toHaveLength(0)
        stopCapturingErrors()
      } finally {
        restore()
      }
    })
  })
})

describe("lifecycle", () => {
  it("browser: app_open, app_paused, app_resumed, app_detached with sessions", async () => {
    browser = installFakeBrowser()
    const { calls } = setup()
    enableLifecycleTracking()
    expect(isLifecycleInstalled()).toBe(true)

    // app_open starts a session
    await waitEvents(calls, 1)
    let [open] = sentEvents(calls)
    expect(open).toMatchObject({ type: "info", environment: "prod", category: "lifecycle", message: "app_open" })
    expect(open.payload).toEqual({ lifecycle_event: "app_open" })
    const firstSession = currentSessionId()
    expect(firstSession).toBeTruthy()
    expect(open.sessionId).toBe(firstSession)

    // background: event first, session ends (same as Flutter: the paused event has no sessionId)
    browser.document.visibilityState = "hidden"
    browser.document.dispatch("visibilitychange")
    await waitEvents(calls, 2)
    expect(sentEvents(calls)[1]).toMatchObject({ message: "app_paused", payload: { lifecycle_event: "app_paused" } })
    expect(sentEvents(calls)[1]).not.toHaveProperty("sessionId")
    expect(currentSessionId()).toBeNull()

    // foreground: new session
    browser.document.visibilityState = "visible"
    browser.document.dispatch("visibilitychange")
    await waitEvents(calls, 3)
    const resumed = sentEvents(calls)[2]
    expect(resumed.message).toBe("app_resumed")
    expect(resumed.sessionId).toBeTruthy()
    expect(resumed.sessionId).not.toBe(firstSession)

    // page closing
    browser.window.dispatch("pagehide", { persisted: false })
    await waitEvents(calls, 4)
    expect(sentEvents(calls)[3].message).toBe("app_detached")
    expect(currentSessionId()).toBeNull()
  })

  it("browser: pagehide from bfcache counts as app_paused", async () => {
    browser = installFakeBrowser()
    const { calls } = setup()
    enableLifecycleTracking()
    browser.window.dispatch("pagehide", { persisted: true })
    await waitEvents(calls, 2)
    expect(sentEvents(calls)[1].message).toBe("app_paused")
  })

  it("browser: disableLifecycleTracking removes the listeners; install is idempotent", async () => {
    browser = installFakeBrowser()
    const { calls } = setup()
    enableLifecycleTracking()
    enableLifecycleTracking()
    expect(browser.document.count("visibilitychange")).toBe(1)
    await waitEvents(calls, 1)
    disableLifecycleTracking()
    expect(isLifecycleInstalled()).toBe(false)
    expect(browser.document.count("visibilitychange")).toBe(0)
    expect(browser.window.count("pagehide")).toBe(0)
  })

  it("batch mode: flushes the queue when the app goes to background", async () => {
    browser = installFakeBrowser()
    const { calls } = setup({ enableBatch: true, batchSize: 100, flushInterval: 0 })
    enableLifecycleTracking()
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toHaveLength(0)
    browser.document.visibilityState = "hidden"
    browser.document.dispatch("visibilitychange")
    await vi.waitFor(() => expect(calls.length).toBe(1))
    expect(sentEvents(calls).map((e) => e.message)).toEqual(["app_open", "app_paused"])
  })

  it("node: app_open at start and app_detached on beforeExit (once)", async () => {
    const before = process.listeners("beforeExit")
    const { calls } = setup()
    enableLifecycleTracking()
    await waitEvents(calls, 1)
    expect(sentEvents(calls)[0].message).toBe("app_open")

    const ours = (process.listeners("beforeExit") as Function[]).filter((l) => !before.includes(l as any))
    expect(ours).toHaveLength(1)
    ours[0]()
    await waitEvents(calls, 2)
    expect(sentEvents(calls)[1].message).toBe("app_detached")

    disableLifecycleTracking()
    expect(process.listeners("beforeExit").filter((l) => !before.includes(l as any))).toHaveLength(0)
  })

  it("reportLifecycleEvent feeds the observer (React Native AppState, Electron...)", async () => {
    const { calls } = setup()
    reportLifecycleEvent("app_paused") // not installed: no-op
    enableLifecycleTracking()
    await waitEvents(calls, 1)
    reportLifecycleEvent("app_paused")
    await waitEvents(calls, 2)
    expect(sentEvents(calls)[1].message).toBe("app_paused")
  })
})

describe("connectivity", () => {
  it("browser: the online event retries the offline queue right away", async () => {
    browser = installFakeBrowser()
    const m = setup({ enableOffline: true, maxRetries: 0, offlineRetryInterval: 0 }, 500)
    await trackEvent(ev({ message: "while offline" }))
    expect(await offlinePendingCount()).toBe(1)
    expect(browser.window.count("online")).toBe(1)

    m.state.status = 200
    m.calls.length = 0
    browser.window.dispatch("online")
    await vi.waitFor(async () => expect(await offlinePendingCount()).toBe(0))
    expect(sentEvents(m.calls).map((e) => e.message)).toEqual(["while offline"])
  })

  it("browser: listeners are removed on reset; none when offline is disabled", () => {
    browser = installFakeBrowser()
    setup({ enableOffline: false })
    expect(browser.window.count("online")).toBe(0)
    setup({ enableOffline: true })
    expect(browser.window.count("online")).toBe(1)
    expect(browser.window.count("offline")).toBe(1)
    reset()
    expect(browser.window.count("online")).toBe(0)
    expect(browser.window.count("offline")).toBe(0)
  })

  it("browser: offline queue lives in localStorage", async () => {
    browser = installFakeBrowser()
    setup({ enableOffline: true, maxRetries: 0, offlineRetryInterval: 0 }, 500)
    await trackEvent(ev({ message: "persist me" }))
    const raw = (globalThis as any).localStorage.getItem("devall_offline_events")
    expect(JSON.parse(raw)[0].message).toBe("persist me")
    await clearOfflineEvents()
    expect((globalThis as any).localStorage.getItem("devall_offline_events")).toBeNull()
  })
})

describe("node offline file storage (opt-in)", () => {
  it("survives a restart when offlineStoragePath is set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "devall-"))
    const file = join(dir, "nested", "queue.json")
    try {
      setup({ enableOffline: true, maxRetries: 0, offlineRetryInterval: 0, offlineStoragePath: file }, 500)
      await trackEvent(ev({ message: "kept on disk" }))
      expect(JSON.parse(readFileSync(file, "utf8")).devall_offline_events).toContain("kept on disk")
      reset()

      const second = setup({ enableOffline: true, offlineRetryInterval: 0, offlineStoragePath: file })
      await vi.waitFor(async () => expect(await offlinePendingCount()).toBe(0))
      expect(sentEvents(second.calls).map((e) => e.message)).toEqual(["kept on disk"])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("uses memory by default (no file written)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "devall-"))
    const cwd = process.cwd()
    try {
      process.chdir(dir)
      setup({ enableOffline: true, maxRetries: 0, offlineRetryInterval: 0 }, 500)
      await trackEvent(ev())
      expect(await offlinePendingCount()).toBe(1)
      expect(existsSync(join(dir, "devall_offline_events"))).toBe(false)
    } finally {
      process.chdir(cwd)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("compression in the browser (CompressionStream)", () => {
  it("gzips with CompressionStream", async () => {
    browser = installFakeBrowser()
    const { calls } = setup({ enableCompression: true })
    await trackEvent(ev({ message: "browser zip" }))
    expect(calls[0].config.headers["Content-Encoding"]).toBe("gzip")
    expect(bodyJson(calls[0]).message).toBe("browser zip")
  })

  it("falls back to the plain body when gzip is unavailable", async () => {
    browser = installFakeBrowser()
    vi.stubGlobal("CompressionStream", undefined)
    const { calls } = setup({ enableCompression: true })
    await trackEvent(ev())
    vi.unstubAllGlobals()
    expect(typeof calls[0].body).toBe("string")
    expect(calls[0].config.headers["Content-Encoding"]).toBeUndefined()
  })
})

describe("debug overlay", () => {
  const rows = (b: FakeBrowser) => b.document.body.find((e) => "data-success" in e.attrs)

  it("browser + debug: floating panel with the live log", async () => {
    browser = installFakeBrowser()
    vi.spyOn(console, "debug").mockImplementation(() => undefined)
    setup({ debug: true })
    expect(showDebugOverlay()).toBe(true)
    expect(isDebugOverlayVisible()).toBe(true)

    const panel = browser.document.body.children[0]
    expect(panel.attrs).toHaveProperty("data-devall-debug-overlay")
    expect(panel.style.position).toBe("fixed")
    expect(panel.children[0].textContent).toContain("DevAll (0)")

    await trackEvent(ev({ category: "cat", message: "hello" }))
    expect(panel.children[0].textContent).toContain("DevAll (2)") // event + http result

    // collapsed by default; click expands (like tapping the Flutter header)
    expect(rows(browser)).toHaveLength(0)
    panel.children[0].click()
    const items = rows(browser)
    expect(items).toHaveLength(2)
    expect(items[0].textContent).toBe("✓ [http] Sent 1 event(s)")
    expect(items[1].textContent).toBe("✓ [info] cat: hello")
    expect(items[0].attrs["data-success"]).toBe("true")

    hideDebugOverlay()
    expect(isDebugOverlayVisible()).toBe(false)
    expect(browser.document.body.children).toHaveLength(0)
    expect(getDebugLog()).toHaveLength(2)
  })

  it("shows failures and the empty state", async () => {
    browser = installFakeBrowser()
    vi.spyOn(console, "debug").mockImplementation(() => undefined)
    setup({ debug: true, maxRetries: 0 }, 500)
    showDebugOverlay()
    const panel = browser.document.body.children[0]
    panel.children[0].click()
    expect((panel.children[1].children[0] as FakeElement).textContent).toBe("No events yet")
    await trackEvent(ev())
    expect(rows(browser).some((r) => r.attrs["data-success"] === "false")).toBe(true)
  })

  it("does nothing outside debug mode or outside the browser", () => {
    browser = installFakeBrowser()
    setup()
    expect(showDebugOverlay()).toBe(false)
    expect(browser.document.body.children).toHaveLength(0)
    browser.restore()
    browser = null

    vi.spyOn(console, "debug").mockImplementation(() => undefined)
    setup({ debug: true })
    expect(showDebugOverlay()).toBe(false) // Node: use the console logger
  })
})
