import { afterEach, describe, expect, it } from "vitest"
import type { AxiosInstance } from "axios"
import {
  DevAllEnvironment,
  DevAllEventType,
  flush,
  init,
  queueLength,
  reset,
  trackEvent,
} from "../src/index"

interface Call {
  url: string
  body: string
  config: { headers: Record<string, string> }
}

function mockClient(statuses: number[] = [200]) {
  const calls: Call[] = []
  let i = 0
  const client = {
    post: async (url: string, body: string, config: Call["config"]) => {
      calls.push({ url, body, config })
      const status = statuses[Math.min(i, statuses.length - 1)]
      i++
      return { status, data: {} }
    },
  } as unknown as AxiosInstance
  return { client, calls }
}

const base = { baseUrl: "https://example.test/api/v1" }

afterEach(() => reset())

describe("trackEvent", () => {
  it("posts a single event to /events with the expected shape", async () => {
    const { client, calls } = mockClient()
    init("tok-123", { ...base, httpClient: client })

    await trackEvent({
      type: DevAllEventType.ERROR,
      environment: DevAllEnvironment.PROD,
      category: "cat",
      message: "hello",
      payload: { a: 1 },
    })

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe("https://example.test/api/v1/events")
    expect(calls[0].config.headers["Content-Type"]).toBe("application/json")
    expect(calls[0].config.headers["x-project-token"]).toBe("tok-123")
    const parsed = JSON.parse(calls[0].body)
    expect(parsed.type).toBe("error")
    expect(parsed.environment).toBe("prod")
  })

  it("awaits deviceId (regression: must be a string, not a Promise)", async () => {
    const { client, calls } = mockClient()
    init("tok", { ...base, httpClient: client })

    await trackEvent({
      type: DevAllEventType.INFO,
      environment: DevAllEnvironment.DEV,
      category: "c",
      message: "m",
      payload: {},
    })

    const parsed = JSON.parse(calls[0].body)
    expect(typeof parsed.deviceId).toBe("string")
    expect(parsed.deviceId.length).toBeGreaterThan(0)
    expect(parsed.deviceId).not.toBe("[object Promise]")
  })

  it("truncates message to 500 chars", async () => {
    const { client, calls } = mockClient()
    init("tok", { ...base, httpClient: client })

    await trackEvent({
      type: DevAllEventType.INFO,
      environment: DevAllEnvironment.DEV,
      category: "c",
      message: "x".repeat(800),
      payload: {},
    })

    const parsed = JSON.parse(calls[0].body)
    expect(parsed.message).toHaveLength(500)
  })

  it("omits ip when not provided and includes it when set", async () => {
    const a = mockClient()
    init("tok", { ...base, httpClient: a.client })
    await trackEvent({
      type: DevAllEventType.INFO,
      environment: DevAllEnvironment.DEV,
      category: "c",
      message: "m",
      payload: {},
    })
    expect(JSON.parse(a.calls[0].body).ip).toBeUndefined()
    reset()

    const b = mockClient()
    init("tok", { ...base, httpClient: b.client })
    await trackEvent({
      type: DevAllEventType.INFO,
      environment: DevAllEnvironment.DEV,
      category: "c",
      message: "m",
      payload: {},
      ip: "1.2.3.4",
    })
    expect(JSON.parse(b.calls[0].body).ip).toBe("1.2.3.4")
  })

  it("serializes default deviceInfo in camelCase", async () => {
    const { client, calls } = mockClient()
    init("tok", { ...base, httpClient: client })

    await trackEvent({
      type: DevAllEventType.INFO,
      environment: DevAllEnvironment.DEV,
      category: "c",
      message: "m",
      payload: {},
    })

    const info = JSON.parse(calls[0].body).deviceInfo
    expect(info).toHaveProperty("platform")
    expect(info).toHaveProperty("isPhysicalDevice")
  })

  it("throws when not initialized", async () => {
    await expect(
      trackEvent({
        type: DevAllEventType.INFO,
        environment: DevAllEnvironment.DEV,
        category: "c",
        message: "m",
        payload: {},
      }),
    ).rejects.toThrow(/not initialized/i)
  })
})

describe("init", () => {
  it("throws on empty token", () => {
    expect(() => init("   ")).toThrow()
  })
})

describe("batching", () => {
  it("queues until batchSize then flushes to /events/batch", async () => {
    const { client, calls } = mockClient()
    init("tok", { ...base, httpClient: client, enableBatch: true, batchSize: 3, flushInterval: 0 })

    const ev = {
      type: DevAllEventType.LOG,
      environment: DevAllEnvironment.DEV,
      category: "c",
      message: "m",
      payload: {},
    }
    await trackEvent(ev)
    await trackEvent(ev)
    expect(queueLength()).toBe(2)
    expect(calls).toHaveLength(0)

    await trackEvent(ev)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe("https://example.test/api/v1/events/batch")
    expect(JSON.parse(calls[0].body)).toHaveProperty("events")
    expect(queueLength()).toBe(0)
  })

  it("flush() sends pending queued events", async () => {
    const { client, calls } = mockClient()
    init("tok", { ...base, httpClient: client, enableBatch: true, batchSize: 100, flushInterval: 0 })

    await trackEvent({
      type: DevAllEventType.LOG,
      environment: DevAllEnvironment.DEV,
      category: "c",
      message: "m",
      payload: {},
    })
    expect(calls).toHaveLength(0)

    await flush()
    expect(calls).toHaveLength(1)
    expect(queueLength()).toBe(0)
  })
})

describe("retry", () => {
  it("retries on 500 then succeeds", async () => {
    const { client, calls } = mockClient([500, 200])
    init("tok", { ...base, httpClient: client, maxRetries: 3 })

    await trackEvent({
      type: DevAllEventType.INFO,
      environment: DevAllEnvironment.DEV,
      category: "c",
      message: "m",
      payload: {},
    })

    expect(calls).toHaveLength(2)
  })

  it("does not retry on 4xx", async () => {
    const { client, calls } = mockClient([400])
    init("tok", { ...base, httpClient: client, maxRetries: 3 })

    await trackEvent({
      type: DevAllEventType.INFO,
      environment: DevAllEnvironment.DEV,
      category: "c",
      message: "m",
      payload: {},
    })

    expect(calls).toHaveLength(1)
  })
})
