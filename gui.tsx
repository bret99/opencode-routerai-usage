import { Command, ComposerPill, MenuItem, Panel, Plugin, SettingsPage, Store } from "@opencode/plugin/gui"
import type { MountedSession, PanelTab, PanelProps } from "@opencode/plugin/gui"
import { Show, createSignal, onCleanup } from "solid-js"
import { Schema } from "effect"
import { lastAssistantWithUsage } from "@opencode/client/solid"
import { EMPTY_SNAPSHOT, RouterAIUsage, type Snapshot } from "./rpc.js"

/**
 * RouterAI balance and spend for OpenCode Desktop.
 *
 * The server part owns the RouterAI calls and exposes them through the
 * `routerai-usage` RPC, so this window only renders what the server reports:
 * the composer pill, the session panel, `/routerai` and the settings page all
 * read the same snapshot.
 */

const definition = Plugin.define({
  stores: {
    prefs: Store.global(
      Schema.Struct({
        showSpend: Schema.Boolean,
        showContext: Schema.Boolean,
      }),
      { showSpend: true, showContext: true },
    ),
  },
  i18n: {
    en: {
      "command.balance": "RouterAI: balance and usage",
      "command.refresh": "RouterAI: refresh balance",
      "group": "RouterAI",
      "pill.label": "RouterAI balance",
      "pill.refresh": "Refresh",
      "dialog.title": "RouterAI",
      "dialog.balance": "Balance",
      "dialog.month": "This month",
      "dialog.total": "All time",
      "dialog.charge": "Last charge",
      "dialog.session": "This session",
      "dialog.since": "Since start",
      "dialog.tokens": "Session tokens",
      "dialog.input": "input",
      "dialog.output": "output",
      "dialog.cacheRead": "cache read",
      "dialog.cacheWrite": "cache write",
      "dialog.context": "context",
      "dialog.updated": "Updated",
      "dialog.close": "Close",
      "panel.title": "RouterAI",
      "settings.title": "RouterAI",
      "settings.description": "Balance, spend and session tokens of the RouterAI provider.",
      "settings.provider": "Provider",
      "settings.provider.description": "The provider whose balance is tracked.",
      "settings.showSpend": "Show session spend",
      "settings.showSpend.description": "Append the amount charged this session to the composer pill.",
      "settings.showContext": "Show context fill",
      "settings.showContext.description": "Append the share of the context window used by the latest step.",
      "settings.refresh": "Refresh now",
      "toast.error": "RouterAI: {error}",
      "toast.balance": "RouterAI: ₽ {balance}",
      "error.nokey": "API key not found",
    },
    ru: {
      "command.balance": "RouterAI: баланс и расход токенов",
      "command.refresh": "RouterAI: обновить баланс",
      "group": "RouterAI",
      "pill.label": "Баланс RouterAI",
      "pill.refresh": "Обновить",
      "dialog.title": "RouterAI",
      "dialog.balance": "Баланс",
      "dialog.month": "За месяц",
      "dialog.total": "За всё время",
      "dialog.charge": "Последнее списание",
      "dialog.session": "Эта сессия",
      "dialog.since": "С запуска",
      "dialog.tokens": "Токены сессии",
      "dialog.input": "вход",
      "dialog.output": "выход",
      "dialog.cacheRead": "кэш чтение",
      "dialog.cacheWrite": "кэш запись",
      "dialog.context": "контекст",
      "dialog.updated": "Обновлено",
      "dialog.close": "Закрыть",
      "panel.title": "RouterAI",
      "settings.title": "RouterAI",
      "settings.description": "Баланс, расход и токены сессии провайдера RouterAI.",
      "settings.provider": "Провайдер",
      "settings.provider.description": "Провайдер, чей баланс отслеживается.",
      "settings.showSpend": "Показывать расход сессии",
      "settings.showSpend.description": "Добавлять в пилюлю композера сумму, списанную за эту сессию.",
      "settings.showContext": "Показывать заполнение контекста",
      "settings.showContext.description": "Добавлять долю контекстного окна, занятую последним шагом.",
      "settings.refresh": "Обновить сейчас",
      "toast.error": "RouterAI: {error}",
      "toast.balance": "RouterAI: ₽ {balance}",
      "error.nokey": "API-ключ не найден",
    },
  },
})

// ------------------------------------------------------------------ formatting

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

type Tokens = { input: number; output: number; reasoning: number; cache: { read: number; write: number } }

const ZERO_TOKENS: Tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

// --------------------------------------------------------------------- setup

export default Plugin.define({
  ...definition,
  setup(ctx) {
    const ui = ctx.ui
    const prefs = ctx.stores.prefs

    const [snapshot, setSnapshot] = createSignal<Snapshot>(EMPTY_SNAPSHOT)
    const [busy, setBusy] = createSignal(false)

    const rpc = () => ctx.client.rpc(RouterAIUsage)

    const load = async () => {
      try {
        setSnapshot((await rpc().snapshot({})) as Snapshot)
      } catch {
        // The server part is loading or the server restarted; the next tick retries.
      }
    }

    const refresh = async () => {
      setBusy(true)
      try {
        setSnapshot((await rpc().refresh({})) as Snapshot)
      } catch (error) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("toast.error", { error: error instanceof Error ? error.message : String(error) }),
        })
      } finally {
        setBusy(false)
      }
    }

    void load()

    // The server pushes every refresh, so the window updates without polling.
    const subscribe = () => {
      const client = ctx.client.rpc(RouterAIUsage)
      const off = client.events.on("updated", (event) => {
        setSnapshot(event.data as Snapshot)
      })
      return off
    }
    const offEvents = subscribe()
    onCleanup(() => offEvents())
    // A cheap safety net for a reconnect where the event stream restarted.
    const timer = setInterval(() => void load(), 30_000)
    onCleanup(() => clearInterval(timer))

    const sessionSpend = (sessionID: string | undefined) => {
      if (!sessionID) return 0
      return snapshot().sessions[sessionID] ?? 0
    }

    const color = (tone: "success" | "warning" | "danger" | undefined) =>
      tone === "danger" ? "var(--color-text-error, #e5484d)" : tone === "warning" ? "var(--color-text-warning, #f5a623)" : undefined

    // ------------------------------------------------------ session figures

    const sessionTokens = (session: MountedSession | undefined, sessionID: string | undefined): Tokens => {
      if (!sessionID) return ZERO_TOKENS
      const data = session?.server.data ?? ctx.servers.get("sidecar")?.data
      const tokens = data?.session.get(sessionID)?.tokens
      if (!tokens) return ZERO_TOKENS
      return {
        input: tokens.input ?? 0,
        output: tokens.output ?? 0,
        reasoning: tokens.reasoning ?? 0,
        cache: { read: tokens.cache?.read ?? 0, write: tokens.cache?.write ?? 0 },
      }
    }

    const contextUsage = (session: MountedSession | undefined) => {
      if (!session) return undefined
      const data = session.server.data
      const info = data.session.get(session.id)
      const step = lastAssistantWithUsage(data.session.message.list(session.id), info?.revert?.messageID)
      if (!step) return undefined
      const used =
        (step.tokens.input ?? 0) +
        (step.tokens.output ?? 0) +
        (step.tokens.reasoning ?? 0) +
        (step.tokens.cache?.read ?? 0) +
        (step.tokens.cache?.write ?? 0)
      if (used <= 0) return undefined
      const models = data.location.model.list(session.location) ?? []
      const model = models.find(
        (item) => item.providerID === step.model?.providerID && (item.id === step.model?.id || item.modelID === step.model?.id),
      )
      const limit = model?.limit?.context
      if (typeof limit !== "number" || limit <= 0) return { used }
      return { used, limit, percent: Math.round((used / limit) * 100) }
    }

    // -------------------------------------------------------------- pill content

    const pillLabel = (session: { id: string } | undefined) => {
      const current = snapshot()
      const parts = [`₽ ${formatMoney(current.balance)}`]
      if (prefs.value.showSpend) {
        const spent = sessionSpend(session?.id)
        if (spent > 0) parts.push(`−${formatMoney(spent)}`)
      }
      return parts.join(" · ")
    }

    const pillDetail = (session: MountedSession | undefined) => {
      if (!prefs.value.showContext) return undefined
      const usage = contextUsage(session)
      if (!usage?.percent) return undefined
      return `${usage.percent}%`
    }

    const Details = (props: { sessionID?: string; session?: MountedSession }) => {
      const current = () => snapshot()
      const tokens = () => sessionTokens(props.session, props.sessionID)
      return (
        <div style={{ display: "grid", "grid-template-columns": "auto 1fr", gap: "4px 16px", "font-size": "12px" }}>
          <span style={{ opacity: 0.65 }}>{ctx.t("dialog.balance")}</span>
          <span style={{ color: current().error ? color("danger") : undefined }}>
            {current().error ? current().error : `₽ ${formatMoney(current().balance)}`}
          </span>
          <Show when={current().keyUsageMonthly >= 0}>
            <span style={{ opacity: 0.65 }}>{ctx.t("dialog.month")}</span>
            <span>₽ {formatMoney(current().keyUsageMonthly)}</span>
          </Show>
          <Show when={current().keyUsage >= 0}>
            <span style={{ opacity: 0.65 }}>{ctx.t("dialog.total")}</span>
            <span>₽ {formatMoney(current().keyUsage)}</span>
          </Show>
          <Show when={current().lastCharge >= 0}>
            <span style={{ opacity: 0.65 }}>{ctx.t("dialog.charge")}</span>
            <span>₽ {formatMoney(current().lastCharge)}</span>
          </Show>
          <Show when={sessionSpend(props.sessionID) > 0}>
            <span style={{ opacity: 0.65 }}>{ctx.t("dialog.session")}</span>
            <span>− ₽ {formatMoney(sessionSpend(props.sessionID))}</span>
          </Show>
          <Show when={current().spentTotal > 0}>
            <span style={{ opacity: 0.65 }}>{ctx.t("dialog.since")}</span>
            <span>− ₽ {formatMoney(current().spentTotal)}</span>
          </Show>
          <span style={{ opacity: 0.65 }}>{ctx.t("dialog.tokens")}</span>
          <span>
            {formatTokens(tokens().input)} / {formatTokens(tokens().output + tokens().reasoning)}
            {tokens().cache.read > 0 ? ` · ⇄ ${formatTokens(tokens().cache.read)}` : ""}
          </span>
          <Show when={current().updatedAt > 0}>
            <span style={{ opacity: 0.65 }}>{ctx.t("dialog.updated")}</span>
            <span>{new Date(current().updatedAt).toLocaleTimeString(ctx.locale.locale())}</span>
          </Show>
        </div>
      )
    }

    const openDetails = (session?: MountedSession) => {
      void refresh()
      ctx.dialogs.open((dialog) => (
        <ui.Dialog
          title={ctx.t("dialog.title")}
          footer={
            <ui.Button variant="contrast" onClick={dialog.close}>
              {ctx.t("dialog.close")}
            </ui.Button>
          }
        >
          <Details sessionID={session?.id} session={session} />
        </ui.Dialog>
      ))
    }

    // ------------------------------------------------------------- contributions

    ctx.add(ComposerPill, {
      id: "balance",
      order: 20,
      show: (input) => {
        const current = snapshot()
        if (!current.providerID && !current.error) return undefined
        const detail = pillDetail(input.session)
        return {
          icon: "credit-card",
          label: detail ? `${pillLabel(input.session)} · ctx ${detail}` : pillLabel(input.session),
          title: ctx.t("pill.label"),
          tone: current.error ? "danger" : undefined,
        }
      },
      menu: (menu) => (
        <div style={{ display: "grid", gap: "8px", padding: "4px 2px", "min-width": "240px" }}>
          <Details sessionID={menu.session.id} session={menu.session} />
          <div style={{ display: "flex", gap: "8px" }}>
            <ui.Button size="small" variant="neutral" busy={busy()} onClick={() => void refresh()}>
              {ctx.t("pill.refresh")}
            </ui.Button>
          </div>
        </div>
      ),
    })

    ctx.add(MenuItem, (): MenuItem => ({
      menu: "session.panel",
      id: "usage",
      title: ctx.t("panel.title"),
      icon: "credit-card",
      order: 46,
      run: () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(`${ctx.id}:usage`, session)
      },
    }))

    ctx.add(Command, (): Command => ({
      id: "balance",
      title: ctx.t("command.balance"),
      group: ctx.t("group"),
      section: "session",
      slash: { name: "routerai" },
      run: () => openDetails(ctx.sessions.current()),
    }))

    ctx.add(Command, (): Command => ({
      id: "refresh",
      title: ctx.t("command.refresh"),
      group: ctx.t("group"),
      slash: { name: "balance" },
      run: async () => {
        await refresh()
        const current = snapshot()
        ctx.toast.show({
          variant: current.error ? "error" : "success",
          title: current.error
            ? ctx.t("toast.error", { error: current.error })
            : ctx.t("toast.balance", { balance: formatMoney(current.balance) }),
        })
      },
    }))

    const panelTab: PanelTab = {
      id: "usage",
      get title() {
        return ctx.t("panel.title")
      },
      closable: "compact",
    }

    ctx.add(Panel, {
      id: "usage",
      region: "side",
      width: "narrow",
      mobile: {
        get title() {
          return ctx.t("panel.title")
        },
        order: 46,
        kind: "menu",
        icon: "credit-card",
      },
      list: (input) => (input.open.includes("usage") ? [panelTab] : []),
      render: (props: PanelProps) => (
        <div style={{ display: "grid", gap: "12px", padding: "12px" }}>
          <div style={{ "font-weight": 600 }}>{ctx.t("settings.title")}</div>
          <Details sessionID={props.session.id} session={props.session} />
          <div>
            <ui.Button size="small" variant="neutral" busy={busy()} onClick={() => void refresh()}>
              {ctx.t("pill.refresh")}
            </ui.Button>
          </div>
        </div>
      ),
    })

    ctx.add(SettingsPage, {
      id: "routerai",
      icon: "credit-card",
      get title() {
        return ctx.t("settings.title")
      },
      get entries() {
        return [
          { id: "provider", title: ctx.t("settings.provider"), description: ctx.t("settings.provider.description") },
          { id: "spend", title: ctx.t("settings.showSpend"), description: ctx.t("settings.showSpend.description") },
          { id: "context", title: ctx.t("settings.showContext"), description: ctx.t("settings.showContext.description") },
        ]
      },
      render: () => (
        <ui.SettingsLayout title={ctx.t("settings.title")} description={ctx.t("settings.description")}>
          <ui.SettingsSection>
            <ui.SettingsRow id="provider" title={ctx.t("settings.provider")} description={ctx.t("settings.provider.description")}>
              <span>{snapshot().providerID || "—"}</span>
            </ui.SettingsRow>
            <ui.SettingsRow id="balance" title={ctx.t("dialog.balance")}>
              <span style={{ color: snapshot().error ? color("danger") : undefined }}>
                {snapshot().error ? snapshot().error : `₽ ${formatMoney(snapshot().balance)}`}
              </span>
            </ui.SettingsRow>
            <ui.SettingsRow id="spend" title={ctx.t("settings.showSpend")} description={ctx.t("settings.showSpend.description")}>
              <ui.Switch
                label={ctx.t("settings.showSpend")}
                hideLabel
                checked={prefs.value.showSpend}
                onChange={(checked) => prefs.update((draft) => void (draft.showSpend = checked))}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="context"
              title={ctx.t("settings.showContext")}
              description={ctx.t("settings.showContext.description")}
            >
              <ui.Switch
                label={ctx.t("settings.showContext")}
                hideLabel
                checked={prefs.value.showContext}
                onChange={(checked) => prefs.update((draft) => void (draft.showContext = checked))}
              />
            </ui.SettingsRow>
          </ui.SettingsSection>
          <ui.SettingsSection>
            <ui.SettingsRow id="refresh" title={ctx.t("settings.refresh")}>
              <ui.Button size="small" variant="neutral" busy={busy()} onClick={() => void refresh()}>
                {ctx.t("pill.refresh")}
              </ui.Button>
            </ui.SettingsRow>
          </ui.SettingsSection>
        </ui.SettingsLayout>
      ),
    })
  },
})
