import { gunzipSync } from "node:zlib"
import type { AxiosInstance } from "axios"
import { DevAllEnvironment, DevAllEventType } from "../src/index"

export interface Call {
  url: string
  body: string | Uint8Array
  config: { headers: Record<string, string> }
}

/** Mock axios. `status` can be a number, a list (one per call) or a function. */
export function mockClient(status: number | number[] | (() => number | Error) = 200) {
  const calls: Call[] = []
  const state = { status }
  let i = 0
  const client = {
    post: async (url: string, body: string | Uint8Array, config: Call["config"]) => {
      calls.push({ url, body, config })
      const s = state.status
      const value = typeof s === "function" ? s() : Array.isArray(s) ? s[Math.min(i, s.length - 1)] : s
      i++
      if (value instanceof Error) throw value
      return { status: value, data: {} }
    },
  } as unknown as AxiosInstance
  return { client, calls, state }
}

/** Decoded JSON body of a call (gunzips when the call was compressed). */
export function bodyJson(call: Call): any {
  if (typeof call.body === "string") return JSON.parse(call.body)
  return JSON.parse(gunzipSync(Buffer.from(call.body)).toString("utf8"))
}

/** Every event sent, flattening batches. */
export function sentEvents(calls: Call[]): any[] {
  return calls.flatMap((c) => {
    const b = bodyJson(c)
    return b.events ?? [b]
  })
}

export const base = { baseUrl: "https://example.test/api/v1" }

export function ev(over: Record<string, unknown> = {}) {
  return {
    type: DevAllEventType.INFO,
    environment: DevAllEnvironment.DEV,
    category: "test",
    message: "m",
    payload: {},
    deviceInfo: { platform: "test" },
    ...over,
  } as any
}

export const tick = () => new Promise<void>((r) => setTimeout(r, 0))

// ─── Minimal fake DOM (no jsdom dependency) ───

class FakeTarget {
  listeners: Record<string, Array<(e: any) => void>> = {}
  addEventListener(type: string, fn: (e: any) => void) {
    ;(this.listeners[type] ||= []).push(fn)
  }
  removeEventListener(type: string, fn: (e: any) => void) {
    this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn)
  }
  dispatch(type: string, event: any = {}) {
    for (const fn of (this.listeners[type] || []).slice()) fn(event)
  }
  count(type: string) {
    return (this.listeners[type] || []).length
  }
}

export class FakeElement extends FakeTarget {
  children: FakeElement[] = []
  parent: FakeElement | null = null
  style: Record<string, string> & { cssText?: string } = {}
  attrs: Record<string, string> = {}
  textContent = ""
  constructor(public tag: string) {
    super()
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v
  }
  appendChild(c: FakeElement) {
    c.parent = this
    this.children.push(c)
    return c
  }
  removeChild(c: FakeElement) {
    this.children = this.children.filter((x) => x !== c)
    c.parent = null
  }
  get firstChild() {
    return this.children[0] ?? null
  }
  remove() {
    if (this.parent) this.parent.removeChild(this)
  }
  click() {
    this.dispatch("click", {})
  }
  find(pred: (e: FakeElement) => boolean): FakeElement[] {
    return this.children.flatMap((c) => (pred(c) ? [c] : []).concat(c.find(pred)))
  }
}

export interface FakeBrowser {
  window: FakeTarget
  document: FakeTarget & { visibilityState: string; body: FakeElement; createElement(tag: string): FakeElement }
  restore(): void
}

/** Installs window/document/localStorage/navigator globals; call `restore()` afterwards. */
export function installFakeBrowser(): FakeBrowser {
  const g = globalThis as any
  const keys = ["window", "document", "localStorage", "navigator"]
  const saved = keys.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const)

  const win = new FakeTarget()
  const doc: any = new FakeTarget()
  doc.visibilityState = "visible"
  doc.body = new FakeElement("body")
  doc.createElement = (tag: string) => new FakeElement(tag)

  const store = new Map<string, string>()
  const define = (k: string, value: unknown) => Object.defineProperty(g, k, { value, configurable: true, writable: true })
  define("window", win)
  define("document", doc)
  define("localStorage", {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
  define("navigator", { language: "pt-BR", userAgent: "FakeBrowser/1.0", platform: "FakeOS" })

  return {
    window: win,
    document: doc,
    restore() {
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(g, k, d)
        else delete g[k]
      }
    },
  }
}
