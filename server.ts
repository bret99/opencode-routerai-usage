import { Plugin } from "@opencode/plugin"
import { EMPTY_SNAPSHOT, RouterAIUsage, type Snapshot } from "./rpc.js"

/**
 * The server part of `routerai-usage`.
 *
 * It owns every RouterAI call and the balance tracker, and exposes the result
 * through the `routerai-usage` RPC. The terminal UI and the desktop app are
 * clients of this part, so the API key never leaves the server and both
 * interfaces read the same balance, the same per-session spend and the same
 * token figures.
 *
 * RouterAI bills a moment after the response, so spend is derived from balance
 * deltas and credited to the session that was running at that moment (plus a
 * short grace window after a turn ends).
 */

const CREDITS_PATH = "/api/v1/credits"
const KEY_PATH = "/api/v1/key"
const GRACE_MS = 20_000
// The snapshot outlives every session of the server, so the per-session spend
// map needs a cap: the oldest ids are dropped first.
const MAX_SESSIONS = 200

type Credentials = { providerID: string; apiKey: string; baseURL: string }

function originOf(baseURL: string | undefined): string {
  const fallback = "https://routerai.ru"
  if (!baseURL) return fallback
  try {
    return new URL(baseURL).origin
  } catch {
    return fallback
  }
}

export default Plugin.define({
  id: "routerai-usage",
  async setup(ctx) {
    const options = ctx.options ?? {}
    const pollActive = typeof options.pollMs === "number" && options.pollMs > 0 ? options.pollMs : 5_000
    const pollIdle = typeof options.pollIdleMs === "number" && options.pollIdleMs > 0 ? options.pollIdleMs : 60_000

    let disposed = false
    let snapshot: Snapshot = { ...EMPTY_SNAPSHOT }

    // ------------------------------------------------------------- credentials

    let credentials: Credentials | undefined

    const resolveCredentials = async (): Promise<Credentials | undefined> => {
      const envKey = process.env.ROUTERAI_API_KEY?.trim()
      const wantProvider = typeof options.provider === "string" ? options.provider : undefined
      const wantBase = typeof options.baseURL === "string" ? options.baseURL : undefined

      let found: Credentials | undefined
      try {
        const providers = (await ctx.provider.list()).data ?? []
        for (const provider of providers) {
          const settings = (provider.settings ?? {}) as Record<string, unknown>
          const baseURL = typeof settings.baseURL === "string" ? settings.baseURL : undefined
          const looksRouterAI =
            (wantProvider ? provider.id === wantProvider : false) ||
            provider.id === "routerai" ||
            (baseURL ? /routerai\.(ru|com)/i.test(baseURL) : false)
          if (!looksRouterAI) continue
          const apiKey = typeof settings.apiKey === "string" && settings.apiKey.trim() ? settings.apiKey.trim() : undefined
          found = {
            providerID: provider.id,
            apiKey: apiKey ?? envKey ?? "",
            baseURL: originOf(wantBase ?? baseURL),
          }
          break
        }
      } catch {
        // Provider listing can fail while a source is refreshing; retry next poll.
      }

      if (!found && envKey) found = { providerID: wantProvider ?? "routerai", apiKey: envKey, baseURL: originOf(wantBase) }
      if (!found?.apiKey) return undefined
      return found
    }

    const ensureCredentials = async (): Promise<Credentials | undefined> => {
      if (!credentials?.apiKey) credentials = await resolveCredentials()
      return credentials
    }

    // ------------------------------------------------------------------- state

    const running = new Set<string>()
    let recent: { id: string; at: number } | undefined
    let lastBalance: number | undefined

    const noteActive = (id: unknown) => {
      if (typeof id === "string") recent = { id, at: Date.now() }
    }

    const attributableSession = (): string | undefined => {
      if (running.size === 1) return running.values().next().value
      if (recent && Date.now() - recent.at < GRACE_MS) return recent.id
      return undefined
    }

    // Assigned once the RPC registers, so `publish` only runs after that.
    let emitUpdated: ((data: Snapshot) => Promise<void>) | undefined

    const publish = async () => {
      if (disposed || !emitUpdated) return
      try {
        await emitUpdated(snapshot)
      } catch {
        // No subscribers or a restarting server: the next read still returns the cache.
      }
    }

    // ------------------------------------------------------------------- fetch

    let inFlight: Promise<void> | undefined

    const refreshKey = async (found: Credentials) => {
      try {
        const response = await fetch(`${found.baseURL}${KEY_PATH}`, {
          headers: { Authorization: `Bearer ${found.apiKey}`, Accept: "application/json" },
        })
        if (!response.ok) return
        const payload = (await response.json()) as { data?: Record<string, unknown> }
        const data = payload?.data ?? {}
        snapshot = {
          ...snapshot,
          keyUsage: typeof data.usage === "number" ? data.usage : snapshot.keyUsage,
          keyUsageMonthly: typeof data.usage_monthly === "number" ? data.usage_monthly : snapshot.keyUsageMonthly,
        }
        await publish()
      } catch {
        // Secondary information; the balance stays authoritative.
      }
    }

    const refresh = async (): Promise<void> => {
      if (inFlight) return inFlight

      const run = (async () => {
        const found = await ensureCredentials()
        if (!found) {
          snapshot = { ...snapshot, error: "API key not found" }
          await publish()
          return
        }

        try {
          const response = await fetch(`${found.baseURL}${CREDITS_PATH}`, {
            headers: { Authorization: `Bearer ${found.apiKey}`, Accept: "application/json" },
          })
          if (!response.ok) {
            snapshot = {
              ...snapshot,
              providerID: found.providerID,
              baseURL: found.baseURL,
              error: response.status === 401 ? "unauthorized (401)" : `HTTP ${response.status}`,
            }
            await publish()
            return
          }

          const payload = (await response.json()) as { data?: { credits?: number } }
          const credits = payload?.data?.credits
          if (typeof credits !== "number" || !Number.isFinite(credits)) {
            snapshot = { ...snapshot, error: "bad response" }
            await publish()
            return
          }

          const sessions = { ...snapshot.sessions }
          let spentTotal = snapshot.spentTotal
          let lastCharge = snapshot.lastCharge

          if (lastBalance !== undefined) {
            const delta = lastBalance - credits
            if (delta > 0) {
              spentTotal += delta
              lastCharge = delta
              const target = attributableSession()
              if (target) sessions[target] = (sessions[target] ?? 0) + delta
            }
          }

          // Keep the per-session map bounded: this snapshot persists for the
          // life of the server, and old session ids are never read again.
          const entries = Object.entries(sessions)
          if (entries.length > MAX_SESSIONS) {
            for (const [id] of entries.slice(0, entries.length - MAX_SESSIONS)) delete sessions[id]
          }

          lastBalance = credits
          credentials = found
          snapshot = {
            ...snapshot,
            providerID: found.providerID,
            baseURL: found.baseURL,
            balance: credits,
            error: "",
            updatedAt: Date.now(),
            spentTotal,
            lastCharge,
            sessions,
          }
          await publish()
          await refreshKey(found)
        } catch (error) {
          snapshot = {
            ...snapshot,
            providerID: found.providerID,
            baseURL: found.baseURL,
            error: error instanceof Error ? error.message : String(error),
          }
          await publish()
        }
      })()

      inFlight = run
      try {
        await run
      } finally {
        inFlight = undefined
      }
    }

    // --------------------------------------------------------------- poll loop

    let timer: ReturnType<typeof setTimeout> | undefined

    const schedule = () => {
      if (disposed) return
      if (timer) clearTimeout(timer)
      const delay = running.size > 0 ? pollActive : pollIdle
      timer = setTimeout(() => {
        void refresh().finally(schedule)
      }, delay)
    }

    let pending: ReturnType<typeof setTimeout> | undefined
    const refreshSoon = (delay = 1_200) => {
      if (disposed) return
      if (pending) clearTimeout(pending)
      pending = setTimeout(() => {
        pending = undefined
        void refresh()
      }, delay)
    }

    // -------------------------------------------------------------------- RPC

    const registration = await ctx.rpc.register(RouterAIUsage, {
      snapshot: async () => {
        // Read-only: answer from the cache, and refresh in the background when
        // the cache went stale while no turn was running.
        const age = Date.now() - snapshot.updatedAt
        if (snapshot.updatedAt === 0 || age > pollIdle) void refresh()
        return snapshot
      },
      refresh: async () => {
        await refresh()
        return snapshot
      },
    })
    emitUpdated = (data) => registration.events.emit("updated", data)

    // ----------------------------------------------------------------- events

    const controller = new AbortController()

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          switch (event.type) {
            case "session.execution.started": {
              const id = (event.data as { sessionID?: string }).sessionID
              if (id) {
                running.add(id)
                noteActive(id)
                schedule()
              }
              break
            }
            case "session.usage.updated": {
              noteActive((event.data as { sessionID?: string }).sessionID)
              refreshSoon()
              break
            }
            case "session.execution.succeeded":
            case "session.execution.failed":
            case "session.execution.interrupted": {
              const id = (event.data as { sessionID?: string }).sessionID
              if (id) running.delete(id)
              noteActive(id)
              refreshSoon(2_500)
              break
            }
            case "provider.updated":
            case "config.updated": {
              // A key or base URL change must not wait for the next provider read.
              credentials = undefined
              break
            }
            case "session.idle": {
              const id = (event.data as { sessionID?: string }).sessionID
              if (id) running.delete(id)
              schedule()
              break
            }
          }
        }
      } catch {
        // Aborted on unload, or the stream ended with the server.
      }
    })()

    void refresh().finally(schedule)

    return async () => {
      disposed = true
      if (timer) clearTimeout(timer)
      if (pending) clearTimeout(pending)
      controller.abort()
      await registration.dispose()
    }
  },
})
