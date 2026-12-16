import { Plugin } from "@opencode/plugin/tui"
import type { RGBA } from "@opentui/core"
import { For, Show, createSignal } from "solid-js"
import { EMPTY_SNAPSHOT, RouterAIUsage, type Snapshot } from "./rpc.js"

/**
 * RouterAI usage / balance widget for OpenCode.
 *
 * Live footer line:
 *   routerai ⇡ 43.7k ⇣ 618k ⇄ 529.8M · ctx 26% · ₽ 574.25 · −0.42
 *
 * The numbers come from the plugin's own server part through the
 * `routerai-usage` RPC, so the terminal and the desktop app show the same
 * balance, the same per-session spend and the same token counts.
 */

type Usage = {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}

function emptyUsage(): Usage {
  return { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
}

function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0"
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`
}

function formatMoney(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n) || n < 0) return "—"
  const abs = Math.abs(n)
  if (abs >= 1) return n.toFixed(2)
  if (abs >= 0.01) return n.toFixed(3)
  return n.toFixed(4)
}

function usageTotal(usage: Usage): number {
  return usage.input + usage.output + usage.reasoning + usage.cache.read + usage.cache.write
}

export default Plugin.define({
  id: "routerai.usage",
  async setup(context) {
    const options = context.options ?? {}
    const pollActive = typeof options.pollMs === "number" && options.pollMs > 0 ? options.pollMs : 5_000
    const pollIdle = typeof options.pollIdleMs === "number" && options.pollIdleMs > 0 ? options.pollIdleMs : 60_000
    const showSpend = options.showSpend !== false
    const showContext = options.showContext !== false
    // "footer" (default) appends to the composer footer, "app" adds a status
    // line under the composer.
    const placement: "footer" | "app" = options.placement === "app" ? "app" : "footer"

    const theme = context.theme
    const colorText = () => theme.text.base
    const colorMuted = () => theme.text.muted
    const colorError = () => theme.text.feedback.error.base
    const colorWarning = () => theme.text.feedback.warning.base
    const colorSuccess = () => theme.text.feedback.success.base
    const colorPrimary = () => theme.text.action.primary.base

    // ----------------------------------------------------------------- state

    const [snapshot, setSnapshot] = createSignal<Snapshot>(EMPTY_SNAPSHOT)
    const rpc = () => context.client.rpc(RouterAIUsage)

    const load = async () => {
      try {
        setSnapshot((await rpc().snapshot({})) as Snapshot)
      } catch {
        // The server part is loading or the server restarted; the next tick retries.
      }
    }

    const refresh = async () => {
      try {
        setSnapshot((await rpc().refresh({})) as Snapshot)
      } catch (error) {
        setSnapshot((current) => ({
          ...current,
          error: error instanceof Error ? error.message : String(error),
        }))
      }
    }

    // --------------------------------------------------------------- events

    const stops: Array<() => void> = []

    const offUpdated = rpc().events.on("updated", (event) => {
      setSnapshot(event.data as Snapshot)
    })
    stops.push(() => offUpdated())

    const currentSessionID = (): string | undefined => {
      const route = context.ui.router.current()
      return route?.type === "session" ? route.sessionID : undefined
    }

    const runningSession = (): string | undefined => {
      const current = currentSessionID()
      if (current && context.data.session.status(current) === "running") return current
      return undefined
    }

    // ------------------------------------------------------------ poll loop

    let pollTimer: ReturnType<typeof setTimeout> | undefined
    let pending: ReturnType<typeof setTimeout> | undefined
    let disposed = false

    const schedule = () => {
      if (disposed) return
      if (pollTimer) clearTimeout(pollTimer)
      const delay = runningSession() ? pollActive : pollIdle
      pollTimer = setTimeout(async () => {
        await load()
        schedule()
      }, delay)
    }

    const refreshSoon = (delay = 1_200) => {
      if (disposed) return
      if (pending) clearTimeout(pending)
      pending = setTimeout(() => {
        pending = undefined
        void load()
      }, delay)
    }

    void load()
    schedule()

    const stopUsage = context.data.on("session.usage.updated", () => refreshSoon())
    const stopRunning = context.data.on("session.execution.started", () => schedule())
    const stopDone = context.data.on("session.execution.succeeded", () => refreshSoon(2_500))
    const stopFailed = context.data.on("session.execution.failed", () => refreshSoon(2_500))
    const stopIdle = context.data.on("session.idle", () => schedule())
    stops.push(stopUsage, stopRunning, stopDone, stopFailed, stopIdle)

    // -------------------------------------------------------- model context

    const modelList = () => {
      const location = context.location ?? context.data.location.default()
      return context.data.location.model.list(location) ?? []
    }

    const contextLimitFor = (providerID?: string, modelID?: string): number | undefined => {
      if (!providerID || !modelID) return undefined
      for (const model of modelList()) {
        if (model.providerID !== providerID) continue
        if (model.id !== modelID && (model as any).modelID !== modelID) continue
        const limit = (model as any).limit?.context
        if (typeof limit === "number" && limit > 0) return limit
      }
      return undefined
    }

    const lastAssistant = (sessionID: string) => {
      const messages = context.data.session.message.list(sessionID) ?? []
      for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index] as any
        if (message?.type !== "assistant") continue
        if (!message.tokens) continue
        return message
      }
      return undefined
    }

    const contextUsage = (sessionID: string | undefined): { used: number; limit?: number; percent?: number } | undefined => {
      if (!sessionID) return undefined
      const message = lastAssistant(sessionID)
      if (!message) return undefined
      const usage = message.tokens as Usage
      const used = usageTotal(usage)
      if (used <= 0) return undefined
      const limit = contextLimitFor(
        message.model?.providerID ?? (message as any).providerID,
        message.model?.id ?? (message as any).modelID,
      )
      if (!limit) return { used }
      return { used, limit, percent: Math.round((used / limit) * 100) }
    }

    const sessionTokens = (sessionID: string | undefined): Usage => {
      if (!sessionID) return emptyUsage()
      const info = context.data.session.get(sessionID) as any
      const usage = info?.tokens as Usage | undefined
      if (!usage) return emptyUsage()
      return {
        input: usage.input ?? 0,
        output: usage.output ?? 0,
        reasoning: usage.reasoning ?? 0,
        cache: { read: usage.cache?.read ?? 0, write: usage.cache?.write ?? 0 },
      }
    }

    const sessionSpend = (sessionID: string | undefined): number => {
      if (!sessionID) return 0
      return snapshot().sessions[sessionID] ?? 0
    }

    const contextColor = (percent?: number) => {
      if (percent === undefined) return colorMuted()
      if (percent < 60) return colorSuccess()
      if (percent < 85) return colorWarning()
      return colorError()
    }

    // -------------------------------------------------------------- display

    type Segment = { text: string; color: () => RGBA }

    // A single `<text>` node holds the whole line; colored parts are `<span>`
    // children. Several sibling `<text>` nodes get shrunk independently by the
    // footer layout, which mangles the line when other status items appear.
    const Line = (props: { sessionID?: string; padded?: boolean }) => {
      const tokens = () => sessionTokens(props.sessionID)
      const ctx = () => (showContext ? contextUsage(props.sessionID) : undefined)
      const current = () => snapshot()

      const segments = (): Segment[] => {
        const out: Segment[] = [
          { text: "routerai ", color: colorPrimary },
          { text: `⇡ ${formatTokens(tokens().input)} `, color: colorText },
          { text: `⇣ ${formatTokens(tokens().output + tokens().reasoning)} `, color: colorText },
        ]
        if (tokens().cache.read > 0) out.push({ text: `⇄ ${formatTokens(tokens().cache.read)} `, color: colorText })
        if (ctx()?.percent !== undefined) out.push({ text: `· ctx ${ctx()?.percent}%`, color: () => contextColor(ctx()?.percent) })
        out.push({ text: " · ₽ ", color: colorMuted })
        if (current().error) out.push({ text: current().error, color: colorError })
        else out.push({ text: formatMoney(current().balance), color: colorSuccess })
        if (showSpend && sessionSpend(props.sessionID) > 0)
          out.push({ text: ` · −${formatMoney(sessionSpend(props.sessionID))}`, color: colorWarning })
        return out
      }

      return (
        <Show when={props.sessionID}>
          <box flexDirection="row" flexShrink={0} paddingLeft={props.padded ? 1 : 0} paddingRight={props.padded ? 1 : 0}>
            <text flexShrink={0}>
              <For each={segments()}>{(segment) => <span style={{ fg: segment.color() }}>{segment.text}</span>}</For>
            </text>
          </box>
        </Show>
      )
    }

    const stopSlots: Array<() => void> = []

    if (placement === "app") {
      // Own line under the composer, like a status line.
      stopSlots.push(
        context.ui.slot({
          append: "app",
          render: () => <Line sessionID={currentSessionID()} padded />,
        }),
      )
    } else {
      stopSlots.push(
        context.ui.slot({
          append: "prompt.footer.status",
          render: (input) => <Line sessionID={input.sessionID} />,
        }),
      )
    }

    if (options.sidebar === true) {
      stopSlots.push(
        context.ui.slot({
          append: "sidebar.content",
          render: (input) => (
            <box flexDirection="column" paddingTop={1}>
              <text fg={colorPrimary()}>RouterAI</text>
              <Line sessionID={input.sessionID} />
            </box>
          ),
        }),
      )
    }

    // --------------------------------------------------------------- dialog

    const Row = (props: { label: string; value: string; color?: RGBA }) => (
      <box flexDirection="row" gap={1}>
        <text fg={colorMuted()}>{props.label}</text>
        <text fg={props.color ?? colorText()}>{props.value}</text>
      </box>
    )

    const showDetails = async () => {
      await refresh()
      const sessionID = currentSessionID()

      context.ui.dialog.set({ size: "medium", centered: true })
      context.ui.dialog.show(() => {
        // Read inside the render closure so a late balance response still
        // lands in the open dialog.
        const tokens = sessionTokens(sessionID)
        const ctx = contextUsage(sessionID)
        const current = snapshot()
        const spend = sessionSpend(sessionID)
        return (
          <box flexDirection="column" gap={0} paddingLeft={1} paddingRight={1}>
            <text fg={colorPrimary()}>RouterAI</text>
            <text fg={colorMuted()}>{current.baseURL}</text>
            <box flexDirection="column" paddingTop={1}>
              <Row
                label="Баланс:"
                value={current.error ? current.error : `₽ ${formatMoney(current.balance)}`}
                color={current.error ? colorError() : colorSuccess()}
              />
              <Show when={current.keyUsageMonthly >= 0}>
                <Row label="Расход за месяц:" value={`₽ ${formatMoney(current.keyUsageMonthly)}`} />
              </Show>
              <Show when={current.keyUsage >= 0}>
                <Row label="Расход всего:" value={`₽ ${formatMoney(current.keyUsage)}`} />
              </Show>
              <Show when={current.lastCharge >= 0}>
                <Row label="Последнее списание:" value={`₽ ${formatMoney(current.lastCharge)}`} />
              </Show>
              <Show when={spend > 0}>
                <Row label="Эта сессия:" value={`− ₽ ${formatMoney(spend)}`} color={colorWarning()} />
              </Show>
              <Show when={current.spentTotal > 0}>
                <Row label="С запуска TUI:" value={`− ₽ ${formatMoney(current.spentTotal)}`} color={colorWarning()} />
              </Show>
            </box>
            <box flexDirection="column" paddingTop={1}>
              <Row label="Токены сессии:" value=" " />
              <Row label="  вход" value={formatTokens(tokens.input)} />
              <Row label="  выход" value={formatTokens(tokens.output + tokens.reasoning)} />
              <Row label="  кэш чтение" value={formatTokens(tokens.cache.read)} />
              <Row label="  кэш запись" value={formatTokens(tokens.cache.write)} />
              <Show when={ctx}>
                <Row
                  label="  контекст"
                  value={
                    ctx?.percent !== undefined
                      ? `${ctx?.percent}% из ${formatTokens(ctx?.limit ?? 0)}`
                      : formatTokens(ctx?.used ?? 0)
                  }
                  color={contextColor(ctx?.percent)}
                />
              </Show>
            </box>
            <box flexDirection="column" paddingTop={1}>
              <Show when={current.updatedAt > 0}>
                <text fg={colorMuted()}>Обновлено: {new Date(current.updatedAt).toLocaleTimeString()}</text>
              </Show>
              <text fg={colorMuted()}>Tab/Enter — закрыть</text>
            </box>
          </box>
        )
      })
    }

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "routerai.balance",
          title: "RouterAI: баланс и расход токенов",
          group: "RouterAI",
          palette: true,
          slash: { name: "balance", aliases: ["routerai", "credits"] },
          run: () => void showDetails(),
        },
        {
          id: "routerai.refresh",
          title: "RouterAI: обновить баланс",
          group: "RouterAI",
          palette: true,
          run: async () => {
            await refresh()
            const current = snapshot()
            context.ui.toast.show({
              title: "RouterAI",
              message: current.error ? `Ошибка: ${current.error}` : `Баланс: ₽ ${formatMoney(current.balance)}`,
              variant: current.error ? "error" : "success",
            })
          },
        },
      ],
    }))

    return () => {
      disposed = true
      if (pollTimer) clearTimeout(pollTimer)
      if (pending) clearTimeout(pending)
      for (const stop of stops) stop()
      for (const stop of stopSlots) stop()
    }
  },
})
