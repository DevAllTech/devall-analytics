import axios, { type AxiosInstance } from "axios"
import { getDeviceId } from "./utils/getDeviceId"

export enum DevAllEventType {
  ERROR = "error",
  WARNING = "warning",
  INFO = "info",
  LOG = "log",
  METRIC = "metric",
  CUSTOM = "custom",
}

export enum DevAllEnvironment {
  DEV = "dev",
  STAGING = "staging",
  PROD = "prod",
}

export interface TrackEventOptions {
  type: DevAllEventType
  environment: DevAllEnvironment
  category: string
  message: string
  payload: Record<string, unknown>
  deviceInfo?: Record<string, unknown>
  timestamp?: string
  ip?: string
}

export interface DevAllInitOptions {
  /** Custom API base URL (without trailing slash), for self-hosted / staging. */
  baseUrl?: string
  /** Custom axios instance (useful for testing or custom interceptors). */
  httpClient?: AxiosInstance
  /** Enable event batching (POST /events/batch). Default: false. */
  enableBatch?: boolean
  /** Number of queued events that triggers an automatic flush. Default: 10. */
  batchSize?: number
  /** Max time (ms) between automatic flushes while batching. Default: 30000. */
  flushInterval?: number
  /** Max retry attempts for transient (5xx / network) failures. Default: 3. */
  maxRetries?: number
}

const DEFAULT_BASE_URL = "https://api-analytics.devalltech.dev/api/v1"
const DEFAULT_BATCH_SIZE = 10
const DEFAULT_FLUSH_INTERVAL = 30_000
const DEFAULT_MAX_RETRIES = 3
const MAX_MESSAGE_LENGTH = 500

let _projectToken: string | null = null
let _baseUrl = DEFAULT_BASE_URL
let _client: AxiosInstance = axios
let _batchEnabled = false
let _batchSize = DEFAULT_BATCH_SIZE
let _flushInterval = DEFAULT_FLUSH_INTERVAL
let _maxRetries = DEFAULT_MAX_RETRIES
let _flushTimer: ReturnType<typeof setInterval> | null = null
const _queue: Record<string, unknown>[] = []

/**
 * Initializes the SDK with the project token and optional configuration.
 */
export function init(projectToken: string, options: DevAllInitOptions = {}): void {
  if (!projectToken || !projectToken.trim()) {
    throw new Error("projectToken must not be empty.")
  }

  _projectToken = projectToken
  _baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "")
  _client = options.httpClient ?? axios
  _batchEnabled = options.enableBatch ?? false
  _batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE)
  _flushInterval = options.flushInterval ?? DEFAULT_FLUSH_INTERVAL
  _maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES)

  if (_flushTimer) {
    clearInterval(_flushTimer)
    _flushTimer = null
  }

  if (_batchEnabled && _flushInterval > 0) {
    _flushTimer = setInterval(() => {
      void flush()
    }, _flushInterval)
    // Don't keep the Node.js process alive just for the flush timer.
    if (typeof _flushTimer === "object" && "unref" in _flushTimer) {
      ;(_flushTimer as { unref: () => void }).unref()
    }
  }
}

/** Resets all SDK state. Useful for testing. */
export function reset(): void {
  _projectToken = null
  _baseUrl = DEFAULT_BASE_URL
  _client = axios
  _batchEnabled = false
  _batchSize = DEFAULT_BATCH_SIZE
  _flushInterval = DEFAULT_FLUSH_INTERVAL
  _maxRetries = DEFAULT_MAX_RETRIES
  if (_flushTimer) {
    clearInterval(_flushTimer)
    _flushTimer = null
  }
  _queue.length = 0
}

/** Number of events currently queued for batching (inspection/testing). */
export function queueLength(): number {
  return _queue.length
}

/**
 * Tracks an analytics event. When batching is enabled the event is queued and
 * sent with the next flush; otherwise it is sent immediately.
 */
export async function trackEvent(options: TrackEventOptions): Promise<void> {
  if (!_projectToken) throw new Error("DevAllAnalytics not initialized. Call init() first.")

  const { type, environment, category, message, payload, deviceInfo, timestamp, ip } = options

  const deviceId = await getDeviceId()

  const body: Record<string, unknown> = {
    deviceId,
    timestamp: timestamp || new Date().toISOString(),
    type,
    environment,
    category,
    message: message.length > MAX_MESSAGE_LENGTH ? message.slice(0, MAX_MESSAGE_LENGTH) : message,
    payload,
    deviceInfo: deviceInfo || getDefaultDeviceInfo(),
  }

  // Only include ip when explicitly provided (never send a placeholder).
  if (ip != null) body.ip = ip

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

/**
 * Sends one or more events (single or batch endpoint) with retry and
 * exponential backoff. Failures are swallowed so analytics never breaks the app.
 */
async function sendEvents(events: Record<string, unknown>[]): Promise<void> {
  if (events.length === 0) return

  const isBatch = events.length > 1
  const url = isBatch ? `${_baseUrl}/events/batch` : `${_baseUrl}/events`
  // Pre-stringify and send an explicit "application/json" (no charset) header.
  // Some servers reject "application/json; charset=utf-8" during validation.
  const jsonBody = JSON.stringify(isBatch ? { events } : events[0])

  const config = {
    headers: {
      "Content-Type": "application/json",
      "x-project-token": _projectToken as string,
    },
    // We handle non-2xx ourselves for retry decisions.
    validateStatus: () => true,
  }

  for (let attempt = 0; attempt <= _maxRetries; attempt++) {
    try {
      const response = await _client.post(url, jsonBody, config)
      const status = response?.status ?? 0

      if (status >= 200 && status < 400) return // success

      if (status >= 500 && attempt < _maxRetries) {
        await delay(backoffMs(attempt))
        continue
      }

      // 4xx: bad data - retrying won't help.
      return
    } catch (_err) {
      // Network / unexpected error.
      if (attempt < _maxRetries) {
        await delay(backoffMs(attempt))
        continue
      }
      return
    }
  }
}

// Exponential backoff (1s, 2s, 4s, ...), capped at 64s.
function backoffMs(attempt: number): number {
  const exponent = Math.min(attempt, 6)
  return (1 << exponent) * 1000
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function getDefaultDeviceInfo(): Record<string, unknown> {
  return {
    platform: typeof navigator !== "undefined" ? navigator.platform : "",
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
    locale: typeof navigator !== "undefined" ? navigator.language : "",
    isPhysicalDevice: true,
  }
}
