// Mirrors test/devall_analytics_test.dart of the Flutter SDK (reference behavior).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  DevAllAnalytics,
  DevAllEnvironment,
  DevAllEventType,
  addBreadcrumb,
  addDestination,
  addMiddleware,
  clearBreadcrumbs,
  clearIdentity,
  clearMiddleware,
  clearOfflineEvents,
  currentScreen,
  currentSessionId,
  currentUserId,
  endScreen,
  endSession,
  flush,
  getBreadcrumbs,
  getDebugLog,
  identify,
  init,
  isConsentGranted,
  offlinePendingCount,
  queueLength,
  removeDestination,
  removeMiddleware,
  reset,
  retryOfflineEvents,
  setConsent,
  startSession,
  trackEvent,
  trackScreen,
  type DevAllEventDestination,
  type DevAllStorage,
} from "../src/index"
import { base, bodyJson, ev, mockClient, sentEvents, tick } from "./helpers"

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  reset()
})

function setup(opts: Record<string, unknown> = {}, status: Parameters<typeof mockClient>[0] = 200) {
  const m = mockClient(status)
  init("test-token", { ...base, httpClient: m.client, enableOffline: false, ...opts })
  return m
}

describe("init / trackEvent payload", () => {
  it("throws on empty or whitespace token", () => {
    expect(() => init("")).toThrow()
    expect(() => init("   ")).toThrow()
  })

  it("throws when not initialized", async () => {
    await expect(trackEvent(ev())).rejects.toThrow(/not initialized/i)
  })

  it("sends the same payload shape as the Flutter SDK", async () => {
    const { calls } = setup()
    await trackEvent(
      ev({
        type: DevAllEventType.ERROR,
        environment: DevAllEnvironment.PROD,
        category: "auth",
        message: "Login failed",
        payload: { code: 401 },
        timestamp: new Date(Date.UTC(2025, 0, 1, 12, 0, 0)),
        ip: "127.0.0.1",
      }),
    )
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe("https://example.test/api/v1/events")
    expect(calls[0].config.headers["x-project-token"]).toBe("test-token")
    expect(calls[0].config.headers["Content-Type"]).toBe("application/json")
    expect(calls[0].config.headers["Content-Encoding"]).toBeUndefined()
    const body = bodyJson(calls[0])
    expect(body).toMatchObject({
      type: "error",
      environment: "prod",
      category: "auth",
      message: "Login failed",
      payload: { code: 401 },
      deviceInfo: { platform: "test" },
      timestamp: "2025-01-01T12:00:00.000Z",
      ip: "127.0.0.1",
    })
    expect(typeof body.deviceId).toBe("string")
  })

  it("default deviceInfo has the Flutter keys", async () => {
    const { calls } = setup()
    await trackEvent({ ...ev(), deviceInfo: undefined })
    const info = bodyJson(calls[0]).deviceInfo
    for (const k of ["platform", "osVersion", "locale", "isPhysicalDevice"]) expect(info).toHaveProperty(k)
  })

  it("omits identity/session/screen/breadcrumbs when there are none", async () => {
    const { calls } = setup()
    await trackEvent(ev())
    const body = bodyJson(calls[0])
    for (const k of ["ip", "userId", "userTraits", "sessionId", "sessionStart", "screen", "breadcrumbs"]) {
      expect(body).not.toHaveProperty(k)
    }
  })

  it("exposes the whole API on the DevAllAnalytics namespace", () => {
    expect(DevAllAnalytics.trackEvent).toBe(trackEvent)
    expect(DevAllAnalytics.identify).toBe(identify)
  })
})

describe("retry", () => {
  it("retries on 5xx with backoff (3 calls)", async () => {
    vi.useFakeTimers()
    const { calls } = setup({}, [500, 500, 200])
    const p = trackEvent(ev())
    await vi.advanceTimersByTimeAsync(10_000)
    await p
    expect(calls).toHaveLength(3)
  })
})

describe("user identity", () => {
  it("identify(userId, traits) adds userId and userTraits to events", async () => {
    const { calls } = setup()
    identify("user-123", { email: "test@example.com", name: "Test User" })
    await trackEvent(ev())
    const body = bodyJson(calls[0])
    expect(body.userId).toBe("user-123")
    expect(body.userTraits).toEqual({ email: "test@example.com", name: "Test User" })
  })

  it("identify({ userId, email, name }) maps email/name into userTraits", async () => {
    const { calls } = setup()
    identify({ userId: "u9", email: "a@b.com", name: "Ana", traits: { plan: "pro" } })
    await trackEvent(ev())
    expect(bodyJson(calls[0]).userTraits).toEqual({ plan: "pro", email: "a@b.com", name: "Ana" })
  })

  it("identify without traits sends only userId", async () => {
    const { calls } = setup()
    identify("u1")
    await trackEvent(ev())
    const body = bodyJson(calls[0])
    expect(body.userId).toBe("u1")
    expect(body).not.toHaveProperty("userTraits")
  })

  it("clearIdentity removes userId from events", async () => {
    const { calls } = setup()
    identify("user-123")
    clearIdentity()
    await trackEvent(ev())
    expect(bodyJson(calls[0])).not.toHaveProperty("userId")
  })

  it("throws on empty userId", () => {
    expect(() => identify("")).toThrow()
    expect(() => identify({ userId: "  " })).toThrow()
  })

  it("currentUserId returns the value", () => {
    identify("u1")
    expect(currentUserId()).toBe("u1")
    clearIdentity()
    expect(currentUserId()).toBeNull()
  })
})

describe("session tracking", () => {
  it("startSession generates a sessionId", () => {
    const id = startSession()
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(currentSessionId()).toBe(id)
  })

  it("sessionId and sessionStart are included in events", async () => {
    const { calls } = setup()
    const id = startSession()
    await trackEvent(ev())
    const body = bodyJson(calls[0])
    expect(body.sessionId).toBe(id)
    expect(() => new Date(body.sessionStart).toISOString()).not.toThrow()
  })

  it("endSession clears the sessionId", () => {
    startSession()
    endSession()
    expect(currentSessionId()).toBeNull()
  })
})

describe("breadcrumbs", () => {
  it("addBreadcrumb stores category, message, data and ISO timestamp", () => {
    addBreadcrumb({ category: "ui", message: "Button clicked", data: { button: "submit" } })
    const [b] = getBreadcrumbs()
    expect(b.category).toBe("ui")
    expect(b.message).toBe("Button clicked")
    expect(b.data).toEqual({ button: "submit" })
    expect(new Date(b.timestamp).toISOString()).toBe(b.timestamp)
  })

  it("omits empty data", () => {
    addBreadcrumb({ category: "ui", message: "x", data: {} })
    expect(getBreadcrumbs()[0]).not.toHaveProperty("data")
  })

  it("are sent only with error events (top level and in the crash payload convention)", async () => {
    const { calls } = setup()
    addBreadcrumb({ category: "navigation", message: "Opened settings" })
    addBreadcrumb({ category: "ui", message: "Clicked save" })

    await trackEvent(ev({ type: DevAllEventType.INFO }))
    await trackEvent(ev({ type: DevAllEventType.ERROR, category: "crash", message: "Null pointer" }))

    expect(bodyJson(calls[0])).not.toHaveProperty("breadcrumbs")
    const crumbs = bodyJson(calls[1]).breadcrumbs
    expect(Array.isArray(crumbs)).toBe(true)
    expect(crumbs.length).toBeGreaterThanOrEqual(2)
    expect(crumbs[0].message).toBe("Opened settings")
  })

  it("every tracked event leaves a breadcrumb (without including itself)", async () => {
    const { calls } = setup()
    await trackEvent(ev({ type: DevAllEventType.ERROR, category: "first", message: "one" }))
    expect(bodyJson(calls[0]).breadcrumbs).toEqual([])
    expect(getBreadcrumbs().map((b) => b.message)).toEqual(["one"])
  })

  it("default limit is 50 and it is circular", () => {
    for (let i = 0; i < 60; i++) addBreadcrumb({ category: "t", message: `c${i}` })
    const all = getBreadcrumbs()
    expect(all).toHaveLength(50)
    expect(all[0].message).toBe("c10")
    expect(all[49].message).toBe("c59")
  })

  it("maxBreadcrumbs option", () => {
    setup({ maxBreadcrumbs: 3 })
    for (let i = 0; i < 5; i++) addBreadcrumb({ category: "test", message: `crumb ${i}` })
    const all = getBreadcrumbs()
    expect(all.map((b) => b.message)).toEqual(["crumb 2", "crumb 3", "crumb 4"])
  })

  it("clearBreadcrumbs removes all", () => {
    addBreadcrumb({ category: "test", message: "crumb" })
    clearBreadcrumbs()
    expect(getBreadcrumbs()).toHaveLength(0)
  })
})

describe("sampling", () => {
  it("samplingRate 0 blocks all events", async () => {
    const { calls } = setup({ samplingRate: 0 })
    for (let i = 0; i < 10; i++) await trackEvent(ev())
    expect(calls).toHaveLength(0)
  })

  it("samplingRate 1 sends all events", async () => {
    const { calls } = setup({ samplingRate: 1 })
    for (let i = 0; i < 5; i++) await trackEvent(ev())
    expect(calls).toHaveLength(5)
  })

  it("clamps samplingRate to 0..1", async () => {
    const { calls } = setup({ samplingRate: 2 })
    await trackEvent(ev())
    expect(calls).toHaveLength(1)
  })

  it("keeps a fraction of events", async () => {
    const { calls } = setup({ samplingRate: 0.5 })
    const random = vi.spyOn(Math, "random")
    random.mockReturnValueOnce(0.4).mockReturnValueOnce(0.6)
    await trackEvent(ev({ message: "kept" }))
    await trackEvent(ev({ message: "dropped" }))
    expect(sentEvents(calls).map((e) => e.message)).toEqual(["kept"])
  })
})

describe("rate limiting", () => {
  it("blocks events over the limit", async () => {
    const { calls } = setup({ maxEventsPerMinute: 3 })
    for (let i = 0; i < 5; i++) await trackEvent(ev())
    expect(calls).toHaveLength(3)
  })

  it("is disabled by default", async () => {
    const { calls } = setup()
    for (let i = 0; i < 10; i++) await trackEvent(ev())
    expect(calls).toHaveLength(10)
  })

  it("the window slides after one minute", async () => {
    vi.useFakeTimers()
    const { calls } = setup({ maxEventsPerMinute: 2 })
    await trackEvent(ev())
    await trackEvent(ev())
    await trackEvent(ev())
    expect(calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(61_000)
    await trackEvent(ev())
    expect(calls).toHaveLength(3)
  })
})

describe("middleware / onBeforeSend", () => {
  it("can modify events", async () => {
    const { calls } = setup()
    addMiddleware((event) => {
      event.custom_field = "injected"
      return event
    })
    await trackEvent(ev())
    expect(bodyJson(calls[0]).custom_field).toBe("injected")
  })

  it("can block events by returning null", async () => {
    const { calls } = setup()
    addMiddleware((event) => (event.category === "blocked" ? null : event))
    await trackEvent(ev({ category: "blocked" }))
    await trackEvent(ev({ category: "allowed" }))
    expect(calls).toHaveLength(1)
    expect(bodyJson(calls[0]).category).toBe("allowed")
  })

  it("can redact sensitive data", async () => {
    const { calls } = setup()
    addMiddleware((event) => {
      delete event.payload.password
      delete event.payload.creditCard
      return event
    })
    await trackEvent(ev({ payload: { email: "user@test.com", password: "secret123", creditCard: "4111" } }))
    expect(bodyJson(calls[0]).payload).toEqual({ email: "user@test.com" })
  })

  it("blocked events leave no breadcrumb and reach no destination", async () => {
    setup()
    const seen: unknown[] = []
    addDestination({ name: "d", sendEvent: (e) => void seen.push(e) })
    addMiddleware(() => null)
    await trackEvent(ev())
    expect(getBreadcrumbs()).toHaveLength(0)
    expect(seen).toHaveLength(0)
  })

  it("init({ onBeforeSend }) is the same chain, and accepts async", async () => {
    const { calls } = setup({
      onBeforeSend: async (event: any) => (event.category === "drop" ? null : { ...event, tagged: true }),
    })
    await trackEvent(ev({ category: "drop" }))
    await trackEvent(ev({ category: "keep" }))
    expect(calls).toHaveLength(1)
    expect(bodyJson(calls[0]).tagged).toBe(true)
  })

  it("keeps the event when a middleware returns nothing (mutated in place)", async () => {
    const { calls } = setup()
    addMiddleware((event) => {
      event.touched = true
    })
    await trackEvent(ev())
    expect(bodyJson(calls[0]).touched).toBe(true)
  })

  it("a throwing middleware blocks the event (fail closed)", async () => {
    const { calls } = setup()
    addMiddleware(() => {
      throw new Error("bug")
    })
    await trackEvent(ev())
    expect(calls).toHaveLength(0)
  })

  it("removeMiddleware / clearMiddleware", async () => {
    const { calls } = setup()
    const block = () => null
    addMiddleware(block)
    removeMiddleware(block)
    await trackEvent(ev())
    addMiddleware(block)
    clearMiddleware()
    await trackEvent(ev())
    expect(calls).toHaveLength(2)
  })
})

describe("consent / GDPR", () => {
  it("blocks events while revoked", async () => {
    const { calls } = setup()
    await setConsent(false)
    await trackEvent(ev())
    expect(calls).toHaveLength(0)
  })

  it("sends when granted and when never set (opt-out model)", async () => {
    const { calls } = setup()
    await trackEvent(ev())
    await setConsent(true)
    await trackEvent(ev())
    expect(calls).toHaveLength(2)
  })

  it("isConsentGranted is null until decided", async () => {
    setup()
    expect(await isConsentGranted()).toBeNull()
    await setConsent(false)
    expect(await isConsentGranted()).toBe(false)
  })

  it("persists across restarts (storage)", async () => {
    const data = new Map<string, string>()
    const storage: DevAllStorage = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    }
    setup({ storage })
    await setConsent(false)
    reset() // "app restart": in-memory state gone, storage kept

    const second = setup({ storage })
    await trackEvent(ev())
    expect(second.calls).toHaveLength(0)
    expect(await isConsentGranted()).toBe(false)
  })
})

describe("screen tracking", () => {
  it("adds the screen to events and a navigation breadcrumb", async () => {
    const { calls } = setup()
    trackScreen("HomePage")
    await trackEvent(ev())
    expect(bodyJson(calls[0]).screen).toBe("HomePage")
    expect(getBreadcrumbs()[0]).toMatchObject({ category: "navigation", message: "Screen: HomePage" })
  })

  it("currentScreen / endScreen", () => {
    trackScreen("ProfilePage")
    expect(currentScreen()).toBe("ProfilePage")
    endScreen()
    expect(currentScreen()).toBeNull()
  })

  it("ends the previous screen with a screen_view metric carrying durationMs", async () => {
    vi.useFakeTimers()
    const { calls } = setup()
    trackScreen("A")
    await vi.advanceTimersByTimeAsync(1500)
    trackScreen("B")
    await vi.advanceTimersByTimeAsync(10)
    endScreen()
    await vi.advanceTimersByTimeAsync(10)

    const events = sentEvents(calls)
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      type: "metric",
      environment: "prod",
      category: "screen_view",
      message: "Screen ended: A",
      screen: "A",
    })
    expect(events[0].payload).toEqual({ screen: "A", durationMs: 1500 })
    expect(events[1].payload.screen).toBe("B")
    expect(events[1].payload.durationMs).toBe(10)
  })
})

describe("destinations (adapter pattern)", () => {
  it("forwards the final event to custom destinations", async () => {
    const { calls } = setup()
    const received: any[] = []
    addDestination({ name: "Test", sendEvent: async (e) => void received.push(e) })
    await trackEvent(ev({ message: "multi-dest event" }))
    expect(calls).toHaveLength(1)
    expect(received).toHaveLength(1)
    expect(received[0].message).toBe("multi-dest event")
  })

  it("a failing destination does not block the others or the main send", async () => {
    const { calls } = setup()
    const received: any[] = []
    addDestination({ name: "Throws", sendEvent: () => { throw new Error("sync") } })
    addDestination({ name: "Rejects", sendEvent: async () => { throw new Error("async") } })
    addDestination({ name: "Ok", sendEvent: (e) => void received.push(e) })
    await trackEvent(ev())
    await tick()
    expect(calls).toHaveLength(1)
    expect(received).toHaveLength(1)
  })

  it("removeDestination", async () => {
    setup()
    const received: any[] = []
    const d: DevAllEventDestination = { name: "d", sendEvent: (e) => void received.push(e) }
    addDestination(d)
    removeDestination(d)
    await trackEvent(ev())
    expect(received).toHaveLength(0)
  })
})

describe("debug log", () => {
  it("records events and http results in debug mode (newest first)", async () => {
    setup({ debug: true })
    vi.spyOn(console, "debug").mockImplementation(() => undefined)
    await trackEvent(ev({ category: "cat", message: "debug log test" }))
    const log = getDebugLog()
    expect(log[0]).toMatchObject({ type: "http", message: "Sent 1 event(s)", success: true })
    expect(log[1]).toMatchObject({ type: "info", message: "cat: debug log test" })
  })

  it("prints to the console in debug mode (Node logger)", async () => {
    const spy = vi.spyOn(console, "debug").mockImplementation(() => undefined)
    setup({ debug: true })
    await trackEvent(ev())
    expect(spy).toHaveBeenCalled()
  })

  it("records and prints nothing when debug is off", async () => {
    const spy = vi.spyOn(console, "debug").mockImplementation(() => undefined)
    setup()
    await trackEvent(ev())
    expect(getDebugLog()).toHaveLength(0)
    expect(spy).not.toHaveBeenCalled()
  })

  it("marks failed sends", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => undefined)
    setup({ debug: true, maxRetries: 0 }, 500)
    await trackEvent(ev())
    expect(getDebugLog()[0]).toMatchObject({ type: "http", success: false })
  })
})

describe("batching", () => {
  it("queues until batchSize and posts to /events/batch", async () => {
    const { calls } = setup({ enableBatch: true, batchSize: 2, flushInterval: 0 })
    await trackEvent(ev())
    expect(calls).toHaveLength(0)
    expect(queueLength()).toBe(1)
    await trackEvent(ev())
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe("https://example.test/api/v1/events/batch")
    expect(bodyJson(calls[0]).events).toHaveLength(2)
    expect(queueLength()).toBe(0)
  })

  it("flush() sends the queue and does nothing when empty", async () => {
    const { calls } = setup({ enableBatch: true, batchSize: 100, flushInterval: 0 })
    await flush()
    expect(calls).toHaveLength(0)
    await trackEvent(ev())
    await flush()
    expect(calls).toHaveLength(1)
  })
})

describe("offline queue", () => {
  const off = (opts: Record<string, unknown> = {}, status: Parameters<typeof mockClient>[0] = 200) =>
    setup({ enableOffline: true, maxRetries: 0, offlineRetryInterval: 0, ...opts }, status)

  it("saves events on network failure", async () => {
    off({}, () => new Error("No internet"))
    await trackEvent(ev({ category: "t", message: "offline event", payload: { key: "value" } }))
    expect(await offlinePendingCount()).toBe(1)
  })

  it("saves events on 5xx after the retries", async () => {
    off({}, 500)
    await trackEvent(ev())
    expect(await offlinePendingCount()).toBe(1)
  })

  it("does NOT save on 4xx", async () => {
    off({}, 400)
    await trackEvent(ev())
    expect(await offlinePendingCount()).toBe(0)
  })

  it("does not save when enableOffline is false", async () => {
    setup({ maxRetries: 0 }, () => new Error("No internet"))
    await trackEvent(ev())
    expect(await offlinePendingCount()).toBe(0)
  })

  it("retryOfflineEvents sends the stored events as one batch and empties the queue", async () => {
    const m = off({}, () => new Error("down"))
    await trackEvent(ev({ message: "one" }))
    await trackEvent(ev({ message: "two" }))
    expect(await offlinePendingCount()).toBe(2)

    m.state.status = 200
    m.calls.length = 0
    await retryOfflineEvents()
    expect(m.calls).toHaveLength(1)
    expect(m.calls[0].url).toBe("https://example.test/api/v1/events/batch")
    expect(bodyJson(m.calls[0]).events.map((e: any) => e.message)).toEqual(["one", "two"])
    expect(await offlinePendingCount()).toBe(0)
  })

  it("drains the queue on init", async () => {
    const data = new Map<string, string>()
    const storage: DevAllStorage = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    }
    off({ storage }, 500)
    await trackEvent(ev({ message: "left behind" }))
    reset()

    const second = off({ storage })
    await vi.waitFor(async () => expect(await offlinePendingCount()).toBe(0))
    expect(sentEvents(second.calls).map((e) => e.message)).toEqual(["left behind"])
  })

  it("keeps the events while still offline", async () => {
    const m = off({}, 500)
    await trackEvent(ev())
    await trackEvent(ev())
    await retryOfflineEvents()
    expect(await offlinePendingCount()).toBe(2)
    expect(m.calls.length).toBeGreaterThan(2)
  })

  it("retries in chunks of 25 and keeps what was not sent", async () => {
    const m = off({ maxOfflineEvents: 500 }, 500)
    for (let i = 0; i < 30; i++) await trackEvent(ev({ message: `e${i}` }))
    expect(await offlinePendingCount()).toBe(30)

    m.calls.length = 0
    let n = 0
    m.state.status = () => (n++ === 0 ? 200 : 500)
    await retryOfflineEvents()
    expect(m.calls).toHaveLength(2)
    expect(bodyJson(m.calls[0]).events).toHaveLength(25)
    expect(await offlinePendingCount()).toBe(5)
  })

  it("respects maxOfflineEvents (drops the oldest)", async () => {
    const m = off({ maxOfflineEvents: 3 }, 500)
    for (let i = 1; i <= 5; i++) await trackEvent(ev({ message: `event${i}` }))
    m.state.status = 200
    m.calls.length = 0
    await retryOfflineEvents()
    expect(bodyJson(m.calls[0]).events.map((e: any) => e.message)).toEqual(["event3", "event4", "event5"])
  })

  it("clearOfflineEvents empties the queue", async () => {
    off({}, 500)
    await trackEvent(ev())
    await clearOfflineEvents()
    expect(await offlinePendingCount()).toBe(0)
  })

  it("retries periodically (timer)", async () => {
    vi.useFakeTimers()
    const m = off({ offlineRetryInterval: 1000 }, 500)
    await trackEvent(ev({ message: "later" }))
    expect(await offlinePendingCount()).toBe(1)

    m.state.status = 200
    m.calls.length = 0
    await vi.advanceTimersByTimeAsync(1100)
    expect(sentEvents(m.calls).map((e) => e.message)).toEqual(["later"])
    expect(await offlinePendingCount()).toBe(0)
  })

  it("events saved while a retry is in flight are not lost", async () => {
    const m = off({}, 500)
    await trackEvent(ev({ message: "old" }))

    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const original = (m.client as any).post
    ;(m.client as any).post = async (...args: any[]) => {
      await gate
      return original(...args)
    }
    m.state.status = 200
    const retrying = retryOfflineEvents()
    await tick()
    ;(m.client as any).post = async (url: string, body: string, config: any) => {
      m.calls.push({ url, body, config })
      return { status: 500, data: {} }
    }
    await trackEvent(ev({ message: "new" }))
    release()
    await retrying
    expect(await offlinePendingCount()).toBe(1)
  })
})

describe("compression (gzip)", () => {
  it("sends Content-Encoding gzip and a gzipped JSON body", async () => {
    const { calls } = setup({ enableCompression: true })
    await trackEvent(ev({ message: "zipped" }))
    expect(calls[0].config.headers["Content-Encoding"]).toBe("gzip")
    expect(calls[0].config.headers["Content-Type"]).toBe("application/json")
    expect(typeof calls[0].body).not.toBe("string")
    expect(bodyJson(calls[0]).message).toBe("zipped")
  })

  it("compresses batches too", async () => {
    const { calls } = setup({ enableCompression: true, enableBatch: true, batchSize: 2, flushInterval: 0 })
    await trackEvent(ev())
    await trackEvent(ev())
    expect(calls[0].url).toMatch(/\/events\/batch$/)
    expect(calls[0].config.headers["Content-Encoding"]).toBe("gzip")
    expect(bodyJson(calls[0]).events).toHaveLength(2)
  })

  it("is off by default", async () => {
    const { calls } = setup()
    await trackEvent(ev())
    expect(typeof calls[0].body).toBe("string")
    expect(calls[0].config.headers["Content-Encoding"]).toBeUndefined()
  })
})
