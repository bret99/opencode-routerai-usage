const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

/**
 * RouterAI balance and spend for OpenCode Desktop (Rune / Psychoscript).
 *
 * The server part owns the RouterAI HTTP calls and exposes them through the
 * `routerai-usage` RPC, so this window only renders what the server reports:
 * the composer pill, the session panel, `/routerai`, `/balance` and the
 * settings page all read the same snapshot.
 */

const EMPTY = {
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
};

const DEFAULT_PREFS = { showSpend: true, showContext: true };

// ------------------------------------------------------------------ formatting

function formatTokens(n) {
    if (!Number.isFinite(n) || n <= 0) return "0";
    if (n < 1000) return String(Math.round(n));
    if (n < 1000000) return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`;
    return `${(n / 1000000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

function formatMoney(n) {
    if (n === undefined || n === null || !Number.isFinite(n) || n < 0) return "—";
    const abs = Math.abs(n);
    if (abs >= 1) return n.toFixed(2);
    if (abs >= 0.01) return n.toFixed(3);
    return n.toFixed(4);
}

function money(n) {
    return `₽ ${formatMoney(n)}`;
}

function colorForError() {
    return "status-danger";
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Models = ctx.GetService("Models");
    const Store = ctx.GetService("Store");
    const Toast = ctx.GetService("Toast");
    const Dialog = ctx.GetService("Dialog");
    const Layout = ctx.GetService("Layout");
    const I18n = ctx.GetService("I18n");
    const App = ctx.GetService("App");

    const prefs = Store.Value("prefs", DEFAULT_PREFS);
    const changed = ctx.CreateSignal();
    const busy = ctx.CreateSignal();

    let snapshot = EMPTY;
    let busyNow = false;

    function setSnapshot(next) {
        if (next === null || typeof next !== "object") return;
        snapshot = {
            ...EMPTY,
            ...next,
            sessions: next.sessions && typeof next.sessions === "object" ? next.sessions : {},
        };
        changed.Fire();
    }

    function setBusy(value) {
        if (busyNow === value) return;
        busyNow = value;
        busy.Fire();
    }

    // Session token usage lives in the app's session store, which updates on
    // its own; bump the redraw signal when the routed session or its messages
    // change so the panel, menu and dialog show fresh token counts.
    const offSession = Sessions.Changed.Connect(() => changed.Fire());
    const offRouted = Sessions.RoutedChanged.Connect(() => changed.Fire());
    const offPrefs = prefs.Changed.Connect(() => changed.Fire());
    const offLocale = I18n.Changed.Connect(() => changed.Fire());
    ctx.Disposing.Connect(() => {
        offSession.Disconnect();
        offRouted.Disconnect();
        offPrefs.Disconnect();
        offLocale.Disconnect();
    });

    async function callRpc(method) {
        const res = await Server.RpcAsync("routerai-usage", method, {});
        if (res.ok && res.json !== null && typeof res.json === "object") {
            const out = Object.prototype.hasOwnProperty.call(res.json, "output") ? res.json.output : res.json;
            if (out !== null && typeof out === "object") return out;
        }
        throw new Error(res.error || res.text || `HTTP ${res.status}`);
    }

    async function load() {
        try {
            setSnapshot(await callRpc("snapshot"));
        } catch {
            // The server part is loading or restarted; the next tick retries.
        }
    }

    async function refresh() {
        setBusy(true);
        try {
            const next = await callRpc("refresh");
            setSnapshot(next);
            return next;
        } finally {
            setBusy(false);
        }
    }

    void load();

    // The server pushes every refresh, so the window updates without polling.
    const offUpdated = Server.OnEvent("rpc.routerai-usage.updated").Connect((event) => {
        const data = event && event.data !== undefined ? event.data : null;
        if (data !== null && typeof data === "object") setSnapshot(data);
    });
    const offConnected = Server.Connected.Connect((up) => {
        if (up) void load();
    });
    ctx.Disposing.Connect(() => {
        offUpdated.Disconnect();
        offConnected.Disconnect();
    });
    // A cheap safety net for a reconnect where the event stream restarted.
    const timer = setInterval(() => void load(), 30000);
    ctx.Disposing.Connect(() => clearInterval(timer));

    // ------------------------------------------------------ session figures

    function sessionSpend(sessionId) {
        if (!sessionId) return 0;
        const sessions = snapshot.sessions || {};
        return sessions[sessionId] || 0;
    }

    function sessionUsage(sessionId) {
        const session = sessionId ? Sessions.Get(sessionId) : null;
        return session && session.usage ? session.usage : null;
    }

    function tokensOf(sessionId) {
        const usage = sessionUsage(sessionId);
        if (!usage) return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
        return {
            input: usage.input || 0,
            output: usage.output || 0,
            reasoning: usage.reasoning || 0,
            cacheRead: usage.cacheRead || 0,
            cacheWrite: usage.cacheWrite || 0,
        };
    }

    function contextUsage(sessionId) {
        const session = sessionId ? Sessions.Get(sessionId) : null;
        if (!session || !session.usage) return null;
        const usage = session.usage;
        const used = (usage.input || 0) + (usage.output || 0) + (usage.reasoning || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0);
        if (used <= 0) return null;
        const providerId = session.usageProviderId || session.providerId;
        const modelId = session.usageModelId || session.modelId;
        let limit;
        if (providerId && modelId) {
            const info = Models.Get(providerId, modelId);
            if (info && typeof info.contextLimit === "number" && info.contextLimit > 0) limit = info.contextLimit;
        }
        if (!limit) return { used };
        return { used, limit, percent: Math.round((used / limit) * 100) };
    }

    // -------------------------------------------------------------- text

    function T(key, args) {
        return I18n.T(key, args);
    }

    function pillLabel(sessionId) {
        const current = snapshot;
        const parts = [money(current.balance)];
        if (prefs.Get().showSpend) {
            const spent = sessionSpend(sessionId);
            if (spent > 0) parts.push(`−${formatMoney(spent)}`);
        }
        return parts.join(" · ");
    }

    function pillDetail(sessionId) {
        if (!prefs.Get().showContext) return null;
        const ctxUsage = contextUsage(sessionId);
        if (!ctxUsage || !ctxUsage.percent) return null;
        return `${ctxUsage.percent}%`;
    }

    function currentSessionId() {
        const routed = Sessions.Routed();
        return routed ? routed.id : null;
    }

    // -------------------------------------------------------------- views

    function detailsNode(view, sessionId) {
        const current = snapshot;
        const tokens = tokensOf(sessionId);
        const spend = sessionSpend(sessionId);
        const rows = [];

        function row(id, label, value, color) {
            rows.push(
                ui.settingsRow(
                    { key: `row-${id}`, id: `routerai-${id}`, title: label },
                    ui.text(String(value), color ? { color } : { color: "text-base" })
                )
            );
        }

        row("balance", T("dialog.balance"), current.error ? current.error : money(current.balance), current.error ? colorForError() : "status-success");
        if (current.keyUsageMonthly >= 0) row("month", T("dialog.month"), money(current.keyUsageMonthly));
        if (current.keyUsage >= 0) row("total", T("dialog.total"), money(current.keyUsage));
        if (current.lastCharge >= 0) row("charge", T("dialog.charge"), money(current.lastCharge));
        if (spend > 0) row("session", T("dialog.session"), `− ${money(spend)}`, "status-warning");
        if (current.spentTotal > 0) row("since", T("dialog.since"), `− ${money(current.spentTotal)}`, "status-warning");
        row("tokens", T("dialog.tokens"), `${formatTokens(tokens.input)} / ${formatTokens(tokens.output + tokens.reasoning)}`);
        if (tokens.cacheRead > 0) row("cache", T("dialog.cacheRead"), formatTokens(tokens.cacheRead));
        if (current.updatedAt > 0) {
            row("updated", T("dialog.updated"), I18n.Date(current.updatedAt, "time"));
        }

        return ui.col({ key: "details", w: "full", gap: 8 }, [ui.settingsList({ key: "details-list", w: "full" }, rows)]);
    }

    function refreshButtonNode(view, key) {
        return ui.button({
            key,
            text: T("pill.refresh"),
            size: "small",
            variant: "neutral",
            loading: busyNow,
            onPress: () => {
                task.spawn(async () => {
                    try {
                        const current = await refresh();
                        Toast.Success(T("toast.balance", { balance: formatMoney(current.balance) }));
                    } catch (error) {
                        Toast.Error(T("toast.error", { error: error instanceof Error ? error.message : String(error) }));
                    }
                });
            },
        });
    }

    // ------------------------------------------------------------- dialog

    ctx.AddDialog({
        id: "balance",
        title: T("dialog.title"),
        size: "normal",
        render: (view, props) => {
            const sessionId = props && props.data ? props.data.sessionId : null;
            return view.Memo("routerai-dialog", `${changed.Version()}:${busy.Version()}:${I18n.Locale().id}:${sessionId || ""}`, () =>
                ui.col({ key: "routerai-dialog-body", w: "full", pad: 16, gap: 12 }, [
                    detailsNode(view, sessionId),
                    ui.row({ key: "routerai-dialog-actions", w: "full", gap: 8, justify: "end" }, [
                        ui.button({
                            key: "close",
                            text: T("dialog.close"),
                            variant: "contrast",
                            size: "small",
                            onPress: () => Dialog.Close(),
                        }),
                        refreshButtonNode(view, "dialog-refresh"),
                    ]),
                ])
            );
        },
    });

    function openDetails(sessionId) {
        Dialog.Open("balance", { sessionId: sessionId || currentSessionId() });
        task.spawn(async () => {
            try {
                await refresh();
            } catch {
                // Keep showing the cached snapshot.
            }
        });
    }

    // ------------------------------------------------------------- contributions

    ctx.AddComposerPill({
        id: "balance",
        order: 20,
        show: (props) => {
            const current = snapshot;
            if (!current.providerID && !current.error) return null;
            const detail = pillDetail(props.sessionId);
            return {
                icon: "providers",
                label: detail ? `${pillLabel(props.sessionId)} · ctx ${detail}` : pillLabel(props.sessionId),
                title: T("pill.label"),
                tone: current.error ? "danger" : undefined,
            };
        },
        renderMenu: (view, props) =>
            view.Memo(
                `routerai-menu-${props.sessionId}`,
                `${changed.Version()}:${busy.Version()}:${I18n.Locale().id}:${props.sessionId}`,
                () =>
                    ui.col({ key: "routerai-menu", w: "full", gap: 8, pad: 4 }, [
                        detailsNode(view, props.sessionId),
                        ui.row({ key: "routerai-menu-actions", w: "full", gap: 8 }, [refreshButtonNode(view, "menu-refresh")]),
                    ])
            ),
    });

    ctx.AddMenuItem({
        menu: "session.panel",
        id: "usage",
        title: T("panel.title"),
        icon: "providers",
        order: 46,
        run: (sessionId) => {
            Layout.OpenPanel("usage", sessionId ? { sessionId } : undefined);
        },
    });

    ctx.AddCommand({
        id: "balance",
        title: T("command.balance"),
        group: T("group"),
        section: "session",
        slash: { name: "routerai" },
        run: () => openDetails(),
    });

    ctx.AddCommand({
        id: "refresh",
        title: T("command.refresh"),
        group: T("group"),
        slash: { name: "balance" },
        run: async () => {
            try {
                const current = await refresh();
                Toast.Success(T("toast.balance", { balance: formatMoney(current.balance) }));
            } catch (error) {
                Toast.Error(T("toast.error", { error: error instanceof Error ? error.message : String(error) }));
            }
        },
    });

    ctx.AddPanel({
        id: "usage",
        title: T("panel.title"),
        icon: "providers",
        order: 46,
        width: 320,
        mobile: {
            title: T("panel.title"),
            order: 46,
            kind: "menu",
            icon: "providers",
        },
        render: (view, props) =>
            view.Memo(
                `routerai-panel-${props.sessionId}`,
                `${changed.Version()}:${busy.Version()}:${I18n.Locale().id}:${props.sessionId}`,
                () =>
                    ui.col({ key: "routerai-panel", w: "full", gap: 12, pad: 12, scrollY: true }, [
                        ui.text(T("panel.title"), { key: "panel-title", size: 13, weight: 600, color: "text-strong" }),
                        detailsNode(view, props.sessionId),
                        ui.row({ key: "panel-actions", w: "full", gap: 8 }, [refreshButtonNode(view, "panel-refresh")]),
                    ])
            ),
    });

    ctx.AddSettingsPage({
        id: "routerai",
        icon: "providers",
        title: T("settings.title"),
        description: T("settings.description"),
        entries: [
            { id: "routerai-provider", title: T("settings.provider"), description: T("settings.provider.description") },
            { id: "routerai-spend", title: T("settings.showSpend"), description: T("settings.showSpend.description") },
            { id: "routerai-context", title: T("settings.showContext"), description: T("settings.showContext.description") },
        ],
        render: (view) =>
            view.Memo("routerai-settings", `${changed.Version()}:${busy.Version()}:${I18n.Locale().id}`, () => {
                const current = snapshot;
                const prefsNow = prefs.Get();
                return ui.col({ key: "routerai-settings", w: "full", gap: 16, pad: 16, scrollY: true }, [
                    ui.text(T("settings.title"), { key: "settings-title", size: 18, weight: "semibold", color: "text-strong" }),
                    ui.text(T("settings.description"), { key: "settings-desc", size: 13, color: "text-weak", wrap: true }),
                    ui.settingsList({ key: "settings-list", w: "full" }, [
                        ui.settingsRow(
                            { key: "provider", id: "routerai-provider", title: T("settings.provider"), description: T("settings.provider.description") },
                            ui.text(current.providerID || "—", { key: "provider-value", color: "text-base" })
                        ),
                        ui.settingsRow(
                            { key: "balance", id: "routerai-balance", title: T("dialog.balance") },
                            ui.text(current.error ? current.error : money(current.balance), {
                                key: "balance-value",
                                color: current.error ? colorForError() : "status-success",
                            })
                        ),
                        ui.settingsRow(
                            { key: "spend", id: "routerai-spend", title: T("settings.showSpend"), description: T("settings.showSpend.description") },
                            ui.switch({
                                key: "spend-switch",
                                checked: prefsNow.showSpend !== false,
                                onChange: (ev) => prefs.Set({ ...prefs.Get(), showSpend: ev.checked !== false }),
                            })
                        ),
                        ui.settingsRow(
                            { key: "context", id: "routerai-context", title: T("settings.showContext"), description: T("settings.showContext.description") },
                            ui.switch({
                                key: "context-switch",
                                checked: prefsNow.showContext !== false,
                                onChange: (ev) => prefs.Set({ ...prefs.Get(), showContext: ev.checked !== false }),
                            })
                        ),
                        ui.settingsRow(
                            { key: "refresh", id: "routerai-refresh", title: T("settings.refresh") },
                            refreshButtonNode(view, "settings-refresh")
                        ),
                    ]),
                ]);
            }),
    });
});
