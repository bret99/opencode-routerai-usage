import { Rpc } from "@opencode/plugin/rpc"

/**
 * The contract between the plugin's server part and its clients.
 *
 * The server part owns the RouterAI HTTP calls and the balance tracker, so the
 * API key never leaves the server and every window (the terminal UI, the
 * desktop app, any future client) reads the same numbers.
 */

export type Snapshot = {
  /** The provider whose balance is tracked. */
  providerID: string
  /** API origin, e.g. `https://routerai.ru`. */
  baseURL: string
  /** Credits left, or -1 before the first successful read. */
  balance: number
  /** Last error, or "" when the last read succeeded. */
  error: string
  /** When the last successful read landed, or 0. */
  updatedAt: number
  /** Total spend of the key, from `GET /key`. -1 when unknown. */
  keyUsage: number
  /** Spend this month, from `GET /key`. -1 when unknown. */
  keyUsageMonthly: number
  /** Spend since the plugin started, measured by balance deltas. */
  spentTotal: number
  /** The most recent charge, or -1. */
  lastCharge: number
  /** Spend per session, measured by balance deltas. */
  sessions: Record<string, number>
}

export const EMPTY_SNAPSHOT: Snapshot = {
  providerID: "",
  baseURL: "https://routerai.ru",
  balance: -1,
  error: "",
  updatedAt: 0,
  keyUsage: -1,
  keyUsageMonthly: -1,
  spentTotal: 0,
  lastCharge: -1,
  sessions: {},
}

const snapshotSchema = {
  type: "object",
  properties: {
    providerID: { type: "string" },
    baseURL: { type: "string" },
    balance: { type: "number" },
    error: { type: "string" },
    updatedAt: { type: "number" },
    keyUsage: { type: "number" },
    keyUsageMonthly: { type: "number" },
    spentTotal: { type: "number" },
    lastCharge: { type: "number" },
    sessions: { type: "object", additionalProperties: { type: "number" } },
  },
  required: [
    "providerID",
    "baseURL",
    "balance",
    "error",
    "updatedAt",
    "keyUsage",
    "keyUsageMonthly",
    "spentTotal",
    "lastCharge",
    "sessions",
  ],
  additionalProperties: false,
} as const

const emptySchema = { type: "object", additionalProperties: false } as const

export const RouterAIUsage = Rpc.define({
  id: "routerai-usage",
  methods: {
    /** The cached snapshot. */
    snapshot: { input: emptySchema, output: snapshotSchema },
    /** Forces a refresh and returns the fresh snapshot. */
    refresh: { input: emptySchema, output: snapshotSchema },
  },
  events: {
    /** Emitted after every refresh. */
    updated: { schema: snapshotSchema },
  },
})
