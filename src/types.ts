import type { AxiosInstance } from "axios"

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
  /** ISO-8601 string or Date. Default: now. */
  timestamp?: string | Date
  ip?: string
}

/** Event body exactly as it is sent to the API (same shape as the Flutter SDK). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DevAllEventBody = Record<string, any>

/**
 * Middleware / `onBeforeSend`. Receives the event and can:
 * - return it modified (e.g. redact data) or as-is;
 * - return `null` to block the event;
 * - return nothing (`undefined`) to keep the event, mutated in place.
 * May be async. A middleware that throws blocks the event (fail closed).
 */
export type DevAllEventMiddleware = (
  event: DevAllEventBody,
) => DevAllEventBody | null | undefined | void | Promise<DevAllEventBody | null | undefined | void>

/** Adapter for forwarding events to other services (Sentry, Firebase, Mixpanel...). */
export interface DevAllEventDestination {
  /** Name of this destination (for debug logs). */
  readonly name: string
  /** Sends an event to this destination. */
  sendEvent(event: DevAllEventBody): Promise<void> | void
}

/** Minimal key/value storage used for the offline queue and the consent flag. */
export interface DevAllStorage {
  getItem(key: string): string | null | Promise<string | null>
  setItem(key: string, value: string): void | Promise<void>
  removeItem(key: string): void | Promise<void>
}

export interface DevAllBreadcrumb {
  category: string
  message: string
  /** ISO-8601 (UTC). */
  timestamp: string
  data?: Record<string, unknown>
}

export interface AddBreadcrumbOptions {
  category: string
  message: string
  data?: Record<string, unknown>
}

export interface DevAllDebugEntry {
  type: string
  message: string
  timestamp: Date
  success: boolean
}

export interface DevAllIdentifyOptions {
  userId: string
  email?: string
  name?: string
  traits?: Record<string, unknown>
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
  /** Keep events that failed to send and retry them later. Default: true. */
  enableOffline?: boolean
  /** Interval (ms) between automatic retries of the offline queue. Default: 120000 (2 min). */
  offlineRetryInterval?: number
  /** Max events kept in the offline queue (oldest are dropped). Default: 500. */
  maxOfflineEvents?: number
  /** Fraction of events to send, 0.0-1.0. Default: 1.0. */
  samplingRate?: number
  /** Rate limit per minute (0 = disabled). Default: 0. */
  maxEventsPerMinute?: number
  /** Max breadcrumbs kept (circular buffer). Default: 50. */
  maxBreadcrumbs?: number
  /** gzip the request body and send `Content-Encoding: gzip`. Default: false. */
  enableCompression?: boolean
  /** Shortcut for `addMiddleware`: filter / modify / block events before sending. */
  onBeforeSend?: DevAllEventMiddleware | DevAllEventMiddleware[]
  /**
   * Storage for the offline queue and the consent flag.
   * Default: localStorage (browser), AsyncStorage (React Native), memory (Node).
   */
  storage?: DevAllStorage
  /** Node only: keep the offline queue and consent in this JSON file (survives restarts). */
  offlineStoragePath?: string
  /**
   * Debug mode: records the debug log (used by the overlay) and prints to the console.
   * Equivalent to Flutter's `kDebugMode`. Default: false.
   */
  debug?: boolean
}
