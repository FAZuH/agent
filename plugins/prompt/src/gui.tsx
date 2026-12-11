import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { MenuItem, Panel, Plugin, Style } from "@opencode/plugin/gui"
import { setupSettleGui, settleDefinition } from "../settle/plugin/src/gui.tsx"
import { createPromptView, emptyTextOf, tabOf, type PromptTab, type PromptViewState } from "./gui-controller.ts"
import { Contract, DEFAULT_SETTINGS, type SettingKey } from "./rpc.ts"
import {
  ago,
  groupBySession,
  kindLabel,
  kindOf,
  markdownOf,
  matchesKindFilter,
  needsAnswer,
  OUTCOME_CHOICES,
  statusLabel,
  statusOf,
  titleOf,
  type OutcomeChoice,
  type Prompt,
  type PromptKind,
  type PromptKindFilter,
  type PromptOutcome,
} from "./shared.ts"

const TAB = { id: "prompt-view-v2", title: "Prompts", closable: "compact" as const }
const TABS: { key: PromptTab; label: string }[] = [
  { key: "awaiting", label: "Awaiting" },
  { key: "answered", label: "Responses" },
  { key: "dismissed", label: "Dismissed" },
  { key: "settings", label: "Settings" },
]
const KIND_FILTERS: { key: PromptKindFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "question", label: "Questions" },
  { key: "procedure", label: "Procedures" },
]
const SETTING_ROWS: { key: SettingKey; label: string; note: string }[] = [
  { key: "sidebar", label: "Sidebar", note: "Master visibility toggle" },
  { key: "showPrompts", label: "Prompts", note: "Prompts section" },
]
const CSS = `
.fazuh-prompts {
  --state-await: var(--v2-state-warning-fg, var(--text-base));
  --state-answered: var(--v2-state-success-fg, var(--text-base));
  --state-unconfirmed: var(--v2-state-danger-fg, var(--text-base));
  --state-dismissed: var(--text-weak);
  display: flex; flex-direction: column; gap: 10px; height: 100%; min-height: 0; min-width: 0; padding: 12px; overflow-wrap: anywhere; font-size: 13px;
}
.fazuh-prompts button { cursor: pointer; }
.fazuh-prompts button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.fazuh-prompts button:disabled { cursor: not-allowed; }
.fazuh-prompts-alert { display: flex; gap: 8px; align-items: center; }
.fazuh-prompts-loading { display: flex; align-items: center; }
.fazuh-prompts-head { display: flex; flex-direction: column; gap: 2px; flex-shrink: 0; }
.fazuh-prompts-head strong { font-size: 14px; font-weight: 600; }
.fazuh-prompts-head span { opacity: .7; font-size: 13px; }
.fazuh-prompts-sessions { display: flex; gap: 6px; flex-wrap: wrap; flex-shrink: 0; }
.fazuh-prompts-chip { display: flex; align-items: center; gap: 6px; padding: 4px 9px; border: 1px solid var(--border-weak-base); border-radius: 999px; background: transparent; color: inherit; font-size: 13px; flex-shrink: 0; max-width: 100%; }
.fazuh-prompts-chip[aria-pressed=true] { border-color: currentColor; background: var(--surface-base-hover); }
.fazuh-prompts-chip i { font-style: normal; opacity: .7; font-size: 13px; }
.fazuh-prompts-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; background: var(--state-dismissed); }
.fazuh-prompts-dot[data-state=awaiting] { background: var(--state-await); }
.fazuh-prompts-dot[data-state=answered] { background: var(--state-answered); }
.fazuh-prompts-dot[data-state=dismissed] { background: var(--state-dismissed); }
.fazuh-prompts-tabs { display: flex; flex-wrap: wrap; gap: 2px; border-bottom: 1px solid var(--border-weak-base); flex-shrink: 0; }
.fazuh-prompts-tab { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--text-weak); font-size: 13px; flex-shrink: 0; max-width: 100%; }
.fazuh-prompts-tab[aria-pressed=true] { color: var(--text-strong); border-bottom-color: var(--state-await); }
.fazuh-prompts-tab i { font-style: normal; opacity: .7; font-size: 13px; }
.fazuh-prompts-bulk { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--border-weak-base); border-radius: 6px; flex-shrink: 0; }
.fazuh-prompts-bulk > span { margin-right: auto; color: var(--state-await); font-weight: 600; font-size: 13px; }
.fazuh-prompts-bulk > :not(span) { flex-shrink: 0; max-width: 100%; }
.fazuh-prompts-list { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; overflow-y: auto; border: 1px solid var(--border-weak-base); border-radius: 6px; padding: 8px; }
.fazuh-prompts-card { display: flex; flex-direction: column; gap: 5px; padding: 10px; border: 1px solid var(--border-weak-base); border-radius: 6px; background: var(--surface-base); }
.fazuh-prompts-card-title { font-size: 13px; font-weight: 600; }
.fazuh-prompts-card-preview { font-size: 13px; opacity: .8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fazuh-prompts-card-meta { font-size: 13px; opacity: .65; }
.fazuh-prompts-actions { display: flex; flex-wrap: wrap; gap: 7px; justify-content: flex-end; flex-shrink: 0; }
.fazuh-prompts-actions > * { flex-shrink: 0; max-width: 100%; }
.fazuh-prompts-detail { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 10px; }
.fazuh-prompts-detail-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; flex-shrink: 0; }
.fazuh-prompts-detail-head > div { display: flex; flex-direction: column; gap: 4px; }
.fazuh-prompts-detail-head strong { font-size: 14px; font-weight: 600; }
.fazuh-prompts-detail-head strong:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.fazuh-prompts-badge { font-size: 13px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border-weak-base); white-space: nowrap; flex-shrink: 0; }
.fazuh-prompts-badge[data-state=pending] { color: var(--state-await); border-color: var(--state-await); }
.fazuh-prompts-badge[data-state=answered] { color: var(--state-answered); border-color: var(--state-answered); }
.fazuh-prompts-badge[data-state=reported] { color: var(--state-answered); border-color: var(--state-answered); }
.fazuh-prompts-badge[data-state=unconfirmed] { color: var(--state-unconfirmed); border-color: var(--state-unconfirmed); }
.fazuh-prompts-badge[data-state=dismissed] { color: var(--state-dismissed); border-color: var(--state-dismissed); }
.fazuh-prompts-session-line { font-size: 13px; opacity: .7; flex-shrink: 0; }
.fazuh-prompts-content { flex: 1; min-height: 0; overflow: auto; border: 1px solid var(--border-weak-base); border-radius: 6px; padding: 8px 10px; }
.fazuh-prompts-settings { display: flex; flex-direction: column; gap: 32px; flex: 1; min-height: 0; overflow-y: auto; }
.fazuh-prompts-settings-header { position: sticky; top: 0; z-index: 1; display: flex; flex-direction: column; gap: 6px; padding-block: 8px; background: var(--v2-background-bg-base, var(--surface-base)); }
.fazuh-prompts-settings-title { font-size: 15px; font-weight: 640; color: var(--v2-text-text-base, var(--text-strong)); }
.fazuh-prompts-settings-subtitle { font-size: 13px; font-weight: 440; line-height: 20px; color: var(--v2-text-text-muted, var(--text-weak)); }
.fazuh-prompts-settings-section { display: flex; flex-direction: column; gap: 16px; }
.fazuh-prompts-settings-section-title { font-size: 13px; font-weight: 530; color: var(--v2-text-text-base, var(--text-strong)); }
.fazuh-prompts-settings [data-component="settings-list"] { background: var(--v2-background-bg-layer-01, var(--surface-base)); box-shadow: inset 0 0 0 .5px var(--v2-border-border-muted, var(--border-weak-base)); border-radius: 8px; padding-inline: 20px; }
.fazuh-prompts-settings [data-component="settings-row"] { display: flex; align-items: center; gap: 16px; width: 100%; padding-block: 20px; border: 0; border-bottom: .5px solid var(--v2-border-border-base, var(--border-weak-base)); background: transparent; color: inherit; text-align: left; font-size: 13px; }
.fazuh-prompts-settings [data-component="settings-row"]:last-child { border-bottom: 0; }
.fazuh-prompts-setting-text { display: flex; flex-direction: column; flex: 1; gap: 8px; min-width: 0; }
.fazuh-prompts-setting-text strong { font-size: 13px; font-weight: 530; color: var(--v2-text-text-base, var(--text-strong)); }
.fazuh-prompts-setting-text small { font-size: 13px; font-weight: 440; line-height: 20px; color: var(--v2-text-text-muted, var(--text-weak)); }
.fazuh-prompts-settings [data-slot="settings-row-control"] { display: flex; flex-shrink: 0; justify-content: flex-end; }
.fazuh-prompts-switch { width: 30px; height: 16px; border-radius: 999px; border: 1px solid var(--border-weak-base); background: var(--surface-base-hover); position: relative; flex-shrink: 0; }
.fazuh-prompts-switch > span { position: absolute; top: 1px; left: 1px; width: 12px; height: 12px; border-radius: 50%; background: var(--text-weak); transition: transform .12s ease; }
.fazuh-prompts-setting[data-on=true] .fazuh-prompts-switch { border-color: var(--state-await); background: var(--state-await); }
.fazuh-prompts-setting[data-on=true] .fazuh-prompts-switch > span { transform: translateX(14px); background: var(--surface-base); }
.fazuh-prompts-filters { display: flex; gap: 6px; flex-wrap: wrap; flex-shrink: 0; }
.fazuh-prompts-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.fazuh-prompts-kind { display: inline-flex; align-items: center; gap: 5px; font-size: 13px; font-weight: 600; }
.fazuh-prompts-kind[data-kind=mixed] { font-weight: 500; }
.fazuh-prompts-status { font-size: 13px; opacity: .75; white-space: nowrap; }
.fazuh-prompts-status[data-status=answered] { color: var(--state-answered); }
.fazuh-prompts-status[data-status=reported] { color: var(--state-answered); }
.fazuh-prompts-status[data-status=unconfirmed] { color: var(--state-unconfirmed); }
.fazuh-prompts-status[data-status=deferred] { color: var(--state-await); }
.fazuh-prompts-badge[data-state=deferred] { color: var(--state-await); border-color: var(--state-await); }
.fazuh-prompts-head-link { font-size: 14px; font-weight: 600; }
.fazuh-prompts-session-link { border: 0; background: transparent; color: inherit; font: inherit; padding: 0; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
.fazuh-prompts-session-link:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.fazuh-prompts-report-choices { display: flex; gap: 6px; flex-wrap: wrap; }
.fazuh-prompts-report-body, .fazuh-prompts-report-footer { display: contents; }
.fazuh-prompts-report-field { display: flex; flex-direction: column; gap: 6px; }
.fazuh-prompts-report-field span { font-size: 13px; font-weight: 600; }
.fazuh-prompts-report-field textarea { min-height: 120px; resize: vertical; font: inherit; font-size: 13px; padding: 8px; border: 1px solid var(--border-weak-base); border-radius: 6px; background: var(--surface-base); color: inherit; }
.fazuh-prompts-report-field textarea:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.fazuh-prompts-report-error { font-size: 13px; color: var(--v2-state-danger-fg, var(--text-base)); }
.fazuh-prompts-webhook-status { font-size: 13px; opacity: .8; }
.fazuh-prompts-webhook-field { display: flex; flex-direction: column; gap: 6px; max-width: 560px; }
.fazuh-prompts-webhook-field span { font-size: 13px; font-weight: 600; }
.fazuh-prompts-webhook-field input { font: inherit; font-size: 13px; padding: 8px 10px; border: 1px solid var(--border-weak-base); border-radius: 6px; background: var(--surface-base); color: inherit; width: 100%; box-sizing: border-box; }
.fazuh-prompts-webhook-field input:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.fazuh-prompts-webhook-actions { display: flex; flex-wrap: wrap; gap: 7px; }
.fazuh-prompts-webhook-actions > * { flex-shrink: 0; max-width: 100%; }
`

function shortTitle(value: string): string {
  return value.length > 28 ? `${value.slice(0, 27)}…` : value
}

function labelOf(key: PromptTab): string | undefined {
  return TABS.find((item) => item.key === key)?.label
}

function previewOf(prompt: Prompt): string {
  const question = prompt.prompts?.questions?.[0]?.body
  if (question?.trim()) return question.trim()
  const procedures = prompt.prompts?.procedures ?? []
  if (procedures.length) {
    const steps = procedures.reduce((count, procedure) => count + procedure.steps.length, 0)
    return `${steps} step${steps === 1 ? "" : "s"}`
  }
  return (prompt.description || titleOf(prompt)).trim()
}

function kindIcon(kind: PromptKind): "help" | "checklist" | "task" {
  if (kind === "procedure") return "checklist"
  if (kind === "mixed") return "task"
  return "help"
}

function ReportDialog(props: {
  ctx: any
  dialog: { close(): void }
  prompt: Prompt
  initial?: PromptOutcome
  report: (
    sessionID: string,
    promptID: string,
    comment: string,
    choice?: OutcomeChoice,
  ) => Promise<{
    ok: boolean
    reported?: boolean
    delivered?: boolean
    duplicate?: boolean
    unconfirmed?: boolean
    error?: string
  }>
  onCancel: () => void
  onSent: () => void
}) {
  const ui = props.ctx.ui
  const [comment, setComment] = createSignal(props.initial?.comment ?? "")
  const [choice, setChoice] = createSignal<OutcomeChoice | undefined>(props.initial?.choice)
  const [sending, setSending] = createSignal(false)
  const [locked, setLocked] = createSignal(false)
  const [error, setError] = createSignal<string>()
  let settled = false

  const cancel = () => {
    if (settled || sending()) return
    settled = true
    props.onCancel()
    props.dialog.close()
  }

  /** Escape closes this dialog unless a send is in flight; the host closes its own header. */
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    if (sending() || locked()) return
    cancel()
  }

  const send = async () => {
    const value = comment().trim()
    if ((!choice() && !value) || sending() || locked()) return
    setSending(true)
    setError(undefined)
    const result = await props.report(props.prompt.sessionID, props.prompt.id, value, choice())
    setSending(false)
    if (!result.ok) {
      setError(result.error || "Could not send the outcome.")
      if (result.delivered) setLocked(true)
      return
    }
    settled = true
    props.dialog.close()
    props.onSent()
  }

  return (
    <ui.Dialog
      title="Report outcome"
      description={titleOf(props.prompt)}
      size="fit"
      footer={
        <div class="fazuh-prompts-report-footer" onKeyDown={onKeyDown}>
          <ui.Button variant="ghost" onClick={cancel} disabled={sending()}>
            Cancel
          </ui.Button>
          <ui.Button
            variant="contrast"
            onClick={() => void send()}
            disabled={sending() || locked() || (!choice() && !comment().trim())}
            busy={sending()}
          >
            Send to agent
          </ui.Button>
        </div>
      }
    >
      <div class="fazuh-prompts-report-body" onKeyDown={onKeyDown}>
        <div class="fazuh-prompts-report-choices" role="group" aria-label="Quick outcome">
          <For each={OUTCOME_CHOICES}>
            {(item) => (
              <button
                type="button"
                class="fazuh-prompts-chip"
                aria-pressed={choice() === item.value}
                disabled={sending() || locked()}
                onClick={() => setChoice((current) => (current === item.value ? undefined : item.value))}
              >
                {item.label}
              </button>
            )}
          </For>
        </div>
        <label class="fazuh-prompts-report-field">
          <span>What happened?</span>
          <textarea
            ref={(element: HTMLTextAreaElement) => {
              queueMicrotask(() => element.focus())
            }}
            aria-label="What happened?"
            value={comment()}
            placeholder={choice() ? "Add notes (optional)…" : "Describe what happened…"}
            disabled={sending() || locked()}
            onInput={(event) => setComment(event.currentTarget.value)}
          />
          <Show when={error()}>
            <span class="fazuh-prompts-report-error" role="alert">
              {error()}
            </span>
          </Show>
        </label>
      </div>
    </ui.Dialog>
  )
}

function PromptsView(props: { ctx: any; session: any; server: any }) {
  const ui = props.ctx.ui
  const [state, setState] = createSignal<PromptViewState>({ prompts: [], loading: true, settings: DEFAULT_SETTINGS })
  const [active, setActive] = createSignal<string>()
  const [tab, setTab] = createSignal<PromptTab>("awaiting")
  const [kind, setKind] = createSignal<PromptKindFilter>("all")
  const [viewing, setViewing] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const [webhookUrl, setWebhookUrl] = createSignal("")
  let detailHeading: HTMLElement | undefined
  const rpc = props.server.client.rpc(Contract)
  const view = createPromptView(
    {
      list: (input) => rpc.list(input),
      reopen: (input) => rpc.reopen(input),
      dismiss: (input) => rpc.dismiss(input),
      dismissAll: (input) => rpc.dismissAll(input),
      report: (input) => rpc.report(input),
      getSettings: () => rpc.getSettings({}),
      setSetting: (input) => rpc.setSetting(input),
      setDiscordWebhook: (input) => rpc.setDiscordWebhook(input),
      testDiscordWebhook: () => rpc.testDiscordWebhook({}),
      subscribe: (listener) => rpc.events.on("changed", (event: any) => listener(event.data)),
    },
    {
      update: setState,
      error: (description) =>
        props.ctx.toast.show({ title: "Prompt", description, variant: "error" }),
    },
  )
  onCleanup(view.dispose)
  void view.loadSettings()

  const family = () => {
    const id = props.session.id
    const ids = props.server.data.session.family(id)
    return Array.isArray(ids) && ids.length ? ids : [id]
  }
  createEffect(() => {
    void view.load(family())
  })

  const groups = () =>
    groupBySession(state().prompts).sort(
      (a, b) =>
        Number(b.prompts.some((prompt) => tabOf(prompt) === "awaiting")) -
          Number(a.prompts.some((prompt) => tabOf(prompt) === "awaiting")) ||
        (b.prompts.at(-1)?.at ?? 0) - (a.prompts.at(-1)?.at ?? 0),
    )
  const group = () => groups().find((item) => item.sessionID === active()) ?? groups()[0]
  const visible = () => (group()?.prompts ?? []).filter((prompt) => matchesKindFilter(prompt, kind()))
  const counts = (): Record<PromptTab, number> => {
    const list = visible().map(tabOf)
    return {
      awaiting: list.filter((item) => item === "awaiting").length,
      answered: list.filter((item) => item === "answered").length,
      dismissed: list.filter((item) => item === "dismissed").length,
      settings: 0,
    }
  }
  const familyAwaiting = () => state().prompts.filter((prompt) => tabOf(prompt) === "awaiting").length
  const tabPrompts = () =>
    visible()
      .filter((prompt) => tabOf(prompt) === tab())
      .slice()
      .sort((a, b) => b.at - a.at)
  const viewed = () => state().prompts.find((prompt) => prompt.id === viewing())

  createEffect(() => {
    if (viewing() && !viewed()) setViewing(undefined)
  })

  const sessionInfo = (id: string) => {
    try {
      return props.server.data.session.get(id)
    } catch {
      return undefined
    }
  }
  const sessionMissing = (id: string) => {
    try {
      return props.server.data.session.missing?.(id) === true || !sessionInfo(id)
    } catch {
      return true
    }
  }
  const isMain = (id: string) => {
    const info = sessionInfo(id)
    return Boolean(info) && !info?.parentID
  }
  const sessionLabel = (id: string) => {
    const info = sessionInfo(id)
    if (!info) return "Session unavailable"
    return isMain(id) ? "Main session" : info.title || id
  }
  const openSession = (id: string) => {
    if (sessionMissing(id)) {
      props.ctx.toast.show({
        title: "Prompt",
        description: "That session is no longer available.",
        variant: "error",
      })
      return
    }
    props.ctx.tabs.open({ server: props.server.id, id }, { focus: true })
  }
  const act = async (action: () => Promise<void>) => {
    if (busy()) return
    setBusy(true)
    try {
      await action()
    } finally {
      setBusy(false)
    }
  }

  const emptyText = () => emptyTextOf(kind(), labelOf(tab()) ?? "Prompts")

  const webhookConfigured = () => state().settings?.discordWebhookConfigured === true
  const webhookStatus = () =>
    webhookConfigured()
      ? `Configured (\u2026${state().settings?.discordWebhookHint || "xxxx"})`
      : "Not set"

  const saveWebhook = async () => {
    if (await view.setDiscordWebhook(webhookUrl())) {
      setWebhookUrl("")
      props.ctx.toast.show({ title: "Prompt", description: "Discord webhook saved.", variant: "success" })
    }
  }

  const clearWebhook = async () => {
    if (await view.setDiscordWebhook("")) {
      setWebhookUrl("")
      props.ctx.toast.show({ title: "Prompt", description: "Discord webhook cleared.", variant: "success" })
    }
  }

  const testWebhook = async () => {
    if (await view.testDiscordWebhook()) {
      props.ctx.toast.show({ title: "Prompt", description: "Test notification sent.", variant: "success" })
    }
  }

  const dismissPrompt = async (prompt: Prompt) => {
    const confirmed = await props.ctx.dialogs.confirm({
      title: "Dismiss this prompt?",
      description: "The prompt is marked dismissed. The record stays.",
      confirm: "Dismiss",
      cancel: "Cancel",
      danger: true,
    })
    if (confirmed) await view.dismiss(prompt.sessionID, prompt.id)
  }

  const focusDetail = () => {
    const run = () => detailHeading?.focus()
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run)
    else queueMicrotask(run)
  }

  const openReport = (prompt: Prompt, initial?: PromptOutcome) => {
    const previous =
      typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null
    props.ctx.dialogs.open((dialog) => (
      <ReportDialog
        ctx={props.ctx}
        dialog={dialog}
        prompt={prompt}
        initial={initial ?? prompt.pendingOutcome}
        report={view.report}
        onCancel={() => queueMicrotask(() => previous?.focus?.())}
        onSent={() => {
          setTab("answered")
          setViewing(prompt.id)
          focusDetail()
        }}
      />
    ))
  }

  const resolveOutcome = async (prompt: Prompt, delivered: boolean) => {
    const confirmed = await props.ctx.dialogs.confirm({
      title: delivered ? "Mark this outcome sent?" : "Retry this outcome?",
      description: delivered
        ? "Only if the outcome appears in the session. This records it without sending again."
        : "Only after checking the session. This releases the claim so you can send the outcome again.",
      confirm: delivered ? "Mark sent" : "Retry",
      cancel: "Cancel",
      danger: !delivered,
    })
    if (!confirmed) return
    await act(async () => {
      const resolved = await view.resolveReport(
        prompt.sessionID,
        prompt.id,
        delivered,
        prompt.reportToken,
      )
      if (resolved && !delivered) openReport(prompt, prompt.pendingOutcome)
    })
  }

  return (
    <section class="fazuh-prompts" aria-label="Prompts">
      <Show when={state().loading}>
        <div class="fazuh-prompts-loading">
          <ui.Loader size="large" />
        </div>
      </Show>
      <Show when={state().error}>
        <div class="fazuh-prompts-alert" role="alert">
          <span>{state().error}</span>
          <ui.Button onClick={() => void view.load(family())}>Retry</ui.Button>
        </div>
      </Show>

      <Show when={!state().loading}>
        <Show
          when={viewed()}
          fallback={
            <>
              <Show when={groups().length > 0 && tab() !== "settings"}>
                <div class="fazuh-prompts-head">
                  <Show
                    when={!isMain(group()?.sessionID ?? "") && !sessionMissing(group()?.sessionID ?? "")}
                    fallback={<strong>{sessionLabel(group()?.sessionID ?? "")}</strong>}
                  >
                    <button
                      class="fazuh-prompts-session-link fazuh-prompts-head-link"
                      onClick={() => openSession(group()?.sessionID ?? "")}
                    >
                      {sessionLabel(group()?.sessionID ?? "")}
                    </button>
                  </Show>
                  <span>
                    {visible().length} prompts · {counts().awaiting} awaiting
                  </span>
                </div>

                <Show when={groups().length > 1}>
                  <div class="fazuh-prompts-sessions" role="group" aria-label="Sessions">
                    <For each={groups()}>
                      {(item) => (
                        <button
                          class="fazuh-prompts-chip"
                          aria-pressed={group()?.sessionID === item.sessionID}
                          onClick={() => setActive(item.sessionID)}
                        >
                          {shortTitle(sessionLabel(item.sessionID))}
                          <Show when={item.prompts.some((prompt) => tabOf(prompt) === "awaiting")}>
                            <i class="fazuh-prompts-dot" data-state="awaiting" />
                            {item.prompts.filter((prompt) => tabOf(prompt) === "awaiting").length}
                          </Show>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </Show>

              <div class="fazuh-prompts-tabs" role="group" aria-label="Prompt state">
                <For each={TABS}>
                  {(item) => (
                    <button
                      class="fazuh-prompts-tab"
                      aria-pressed={tab() === item.key}
                      onClick={() => setTab(item.key)}
                    >
                      {item.label}
                      <Show when={item.key !== "settings"}>
                        <i>{counts()[item.key]}</i>
                      </Show>
                    </button>
                  )}
                </For>
              </div>

              <Show when={tab() !== "settings"}>
                <div class="fazuh-prompts-filters" role="group" aria-label="Prompt type">
                  <For each={KIND_FILTERS}>
                    {(item) => (
                      <button
                        class="fazuh-prompts-chip"
                        aria-pressed={kind() === item.key}
                        onClick={() => setKind(item.key)}
                      >
                        {item.label}
                      </button>
                    )}
                  </For>
                </div>
              </Show>

              <Show when={tab() === "settings"}>
                <div class="fazuh-prompts-settings" role="group" aria-label="Prompt settings">
                  <div class="fazuh-prompts-settings-header">
                    <div class="fazuh-prompts-settings-title">Settings</div>
                    <div class="fazuh-prompts-settings-subtitle">Control which prompt sections appear.</div>
                  </div>
                  <div class="fazuh-prompts-settings-section">
                    <div class="fazuh-prompts-settings-section-title">Panel visibility</div>
                    <div data-component="settings-list">
                      <For each={SETTING_ROWS}>
                        {(row) => (
                          <button
                            class="fazuh-prompts-setting"
                            data-component="settings-row"
                            role="switch"
                            data-on={state().settings?.[row.key] !== false}
                            aria-checked={state().settings?.[row.key] !== false}
                            aria-label={row.label}
                            disabled={busy()}
                            onClick={() =>
                              void act(() => view.setSetting(row.key, state().settings?.[row.key] === false))
                            }
                          >
                            <span class="fazuh-prompts-setting-text" data-slot="settings-row-copy">
                              <strong data-slot="settings-row-title">{row.label}</strong>
                              <small data-slot="settings-row-description">{row.note}</small>
                            </span>
                            <span data-slot="settings-row-control">
                              <span class="fazuh-prompts-switch" aria-hidden="true">
                                <span />
                              </span>
                            </span>
                          </button>
                        )}
                      </For>
                    </div>
                  </div>
                  <div class="fazuh-prompts-settings-section">
                    <div class="fazuh-prompts-settings-section-title">Notifications</div>
                    <p class="fazuh-prompts-webhook-status">{webhookStatus()}</p>
                    <label class="fazuh-prompts-webhook-field">
                      <span>Discord webhook URL</span>
                      <input
                        type="password"
                        aria-label="Discord webhook URL"
                        autocomplete="off"
                        placeholder="https://discord.com/api/webhooks/..."
                        value={webhookUrl()}
                        disabled={busy()}
                        onInput={(event) => setWebhookUrl(event.currentTarget.value)}
                      />
                    </label>
                    <div class="fazuh-prompts-webhook-actions">
                      <ui.Button
                        variant="contrast"
                        size="small"
                        disabled={busy() || !webhookUrl().trim()}
                        busy={busy()}
                        onClick={() => void act(saveWebhook)}
                      >
                        Save
                      </ui.Button>
                      <ui.Button
                        variant="ghost"
                        size="small"
                        disabled={busy() || !webhookConfigured()}
                        onClick={() => void act(clearWebhook)}
                      >
                        Clear
                      </ui.Button>
                      <ui.Button
                        variant="ghost"
                        size="small"
                        disabled={busy() || !webhookConfigured()}
                        onClick={() => void act(testWebhook)}
                      >
                        Send test
                      </ui.Button>
                    </div>
                    <p class="fazuh-prompts-webhook-status">
                      New prompts post a short Discord message here. The URL is stored on the server and never shown
                      again.
                    </p>
                  </div>
                </div>
              </Show>

              <Show when={tab() !== "settings"}>
                <Show when={groups().length > 0} fallback={<p role="status">No prompts yet.</p>}>
                  <Show when={tab() === "awaiting"}>
                    <div class="fazuh-prompts-bulk">
                      <span>{familyAwaiting()} awaiting</span>
                      <ui.Button
                        variant="danger"
                        size="small"
                        disabled={busy() || familyAwaiting() === 0}
                        busy={busy()}
                        onClick={() =>
                          void act(async () => {
                            const confirmed = await props.ctx.dialogs.confirm({
                              title: "Dismiss all awaiting prompts?",
                              description:
                                "This is family-wide: every unresolved prompt in every session of this family is marked dismissed, including prompts the session or type filters hide. The records stay.",
                              confirm: "Dismiss all",
                              cancel: "Cancel",
                              danger: true,
                            })
                            if (confirmed) await view.dismissAll(family())
                          })
                        }
                      >
                        Dismiss all
                      </ui.Button>
                    </div>
                  </Show>

                  <div class="fazuh-prompts-list" data-scrollable aria-label="Prompts">
                    <Show when={!tabPrompts().length}>
                      <p role="status">{emptyText()}</p>
                      <Show when={kind() !== "all"}>
                        <ui.Button variant="ghost" size="small" onClick={() => setKind("all")}>
                          Show all types
                        </ui.Button>
                      </Show>
                    </Show>
                    <For each={tabPrompts()}>
                      {(prompt) => (
                        <div class="fazuh-prompts-card" data-prompt-id={prompt.id}>
                          <div class="fazuh-prompts-card-head">
                            <span class="fazuh-prompts-kind" data-kind={kindOf(prompt)}>
                              <ui.Icon name={kindIcon(kindOf(prompt))} size="small" />
                              {kindLabel(kindOf(prompt))}
                            </span>
                            <Show when={statusOf(prompt) !== "pending"}>
                              <span class="fazuh-prompts-status" data-status={statusOf(prompt)}>
                                {statusLabel(statusOf(prompt))}
                              </span>
                            </Show>
                          </div>
                          <span class="fazuh-prompts-card-title">{titleOf(prompt)}</span>
                          <span class="fazuh-prompts-card-preview">{previewOf(prompt)}</span>
                          <span class="fazuh-prompts-card-meta">
                            <Show when={!isMain(prompt.sessionID)}>
                              <Show
                                when={!sessionMissing(prompt.sessionID)}
                                fallback={<span>Session unavailable · </span>}
                              >
                                <button
                                  class="fazuh-prompts-session-link"
                                  onClick={() => openSession(prompt.sessionID)}
                                >
                                  {sessionLabel(prompt.sessionID)}
                                </button>
                                {" · "}
                              </Show>
                            </Show>
                            {ago(prompt.at)}
                          </span>
                          <div class="fazuh-prompts-actions">
                            <ui.Button variant="ghost" size="small" onClick={() => setViewing(prompt.id)}>
                              View full prompt
                            </ui.Button>
                            <Show when={needsAnswer(prompt)}>
                              <ui.Button
                                variant="contrast"
                                size="small"
                                busy={busy()}
                                onClick={() => void act(() => view.reopen(prompt.sessionID, prompt.id))}
                              >
                                Open question card
                              </ui.Button>
                            </Show>
                            <Show when={statusOf(prompt) === "unconfirmed"}>
                              <ui.Button
                                variant="contrast"
                                size="small"
                                disabled={busy()}
                                onClick={() => void resolveOutcome(prompt, true)}
                              >
                                Mark outcome sent
                              </ui.Button>
                              <ui.Button
                                variant="ghost"
                                size="small"
                                disabled={busy()}
                                onClick={() => void resolveOutcome(prompt, false)}
                              >
                                Retry outcome
                              </ui.Button>
                            </Show>
                            <Show when={statusOf(prompt) !== "unconfirmed"}>
                              <Show when={kindOf(prompt) === "procedure" && tabOf(prompt) === "awaiting"}>
                                <ui.Button
                                  variant="contrast"
                                  size="small"
                                  disabled={busy()}
                                  onClick={() => openReport(prompt)}
                                >
                                  Report outcome
                                </ui.Button>
                              </Show>
                              <Show when={tabOf(prompt) === "awaiting"}>
                                <ui.Button
                                  variant="danger"
                                  size="small"
                                  busy={busy()}
                                  onClick={() => void act(() => dismissPrompt(prompt))}
                                >
                                  Dismiss
                                </ui.Button>
                              </Show>
                            </Show>
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </Show>
            </>
          }
        >
          {(prompt) => (
            <div class="fazuh-prompts-detail">
              <ui.Button variant="ghost" size="small" onClick={() => setViewing(undefined)}>
                ← Prompts
              </ui.Button>
              <div class="fazuh-prompts-detail-head">
                <div>
                  <span class="fazuh-prompts-kind" data-kind={kindOf(prompt())}>
                    <ui.Icon name={kindIcon(kindOf(prompt()))} size="small" />
                    {kindLabel(kindOf(prompt()))}
                  </span>
                  <strong
                    tabIndex={-1}
                    ref={(element: HTMLElement) => {
                      detailHeading = element
                    }}
                  >
                    {titleOf(prompt())}
                  </strong>
                </div>
                <span class="fazuh-prompts-badge" data-state={statusOf(prompt())}>
                  {statusLabel(statusOf(prompt()))}
                </span>
              </div>
              <div class="fazuh-prompts-session-line">
                <Show when={!isMain(prompt().sessionID)}>
                  <Show
                    when={!sessionMissing(prompt().sessionID)}
                    fallback={<span>Session unavailable · </span>}
                  >
                    <button
                      class="fazuh-prompts-session-link"
                      onClick={() => openSession(prompt().sessionID)}
                    >
                      {sessionLabel(prompt().sessionID)}
                    </button>
                    {" · "}
                  </Show>
                </Show>
                {ago(prompt().at)}
              </div>
              <div class="fazuh-prompts-content" data-scrollable>
                <ui.Markdown text={markdownOf(prompt())} />
              </div>
              <Show when={tabOf(prompt()) === "awaiting"}>
                <div class="fazuh-prompts-actions">
                  <Show when={statusOf(prompt()) === "unconfirmed"}>
                    <ui.Button
                      variant="contrast"
                      size="small"
                      disabled={busy()}
                      onClick={() => void resolveOutcome(prompt(), true)}
                    >
                      Mark outcome sent
                    </ui.Button>
                    <ui.Button
                      variant="ghost"
                      size="small"
                      disabled={busy()}
                      onClick={() => void resolveOutcome(prompt(), false)}
                    >
                      Retry outcome
                    </ui.Button>
                  </Show>
                  <Show when={statusOf(prompt()) !== "unconfirmed"}>
                    <Show when={needsAnswer(prompt())}>
                      <ui.Button
                        variant="contrast"
                        size="small"
                        busy={busy()}
                        onClick={() => void act(() => view.reopen(prompt().sessionID, prompt().id))}
                      >
                        Open question card
                      </ui.Button>
                    </Show>
                    <Show when={kindOf(prompt()) === "procedure"}>
                      <ui.Button
                        variant="contrast"
                        size="small"
                        disabled={busy()}
                        onClick={() => openReport(prompt())}
                      >
                        Report outcome
                      </ui.Button>
                    </Show>
                    <ui.Button
                      variant="danger"
                      size="small"
                      busy={busy()}
                      onClick={() => void act(() => dismissPrompt(prompt()))}
                    >
                      Dismiss
                    </ui.Button>
                  </Show>
                </div>
              </Show>
            </div>
          )}
        </Show>
      </Show>
    </section>
  )
}

export default Plugin.define({
  ...settleDefinition,
  setup(ctx) {
    ctx.add(Style, CSS)
    ctx.add(Panel, {
      id: TAB.id,
      region: "side",
      mobile: { title: TAB.title, order: 52, kind: "menu", icon: "checklist" },
      list: (input) => (input.open.includes(TAB.id) ? [TAB] : []),
      render: (props) => (
        <Show
          when={ctx.servers.get(props.session.server.id)}
          keyed
          fallback={<p role="status">Connecting to prompts…</p>}
        >
          {(server) => <PromptsView ctx={ctx} session={props.session} server={server} />}
        </Show>
      ),
    })
    ctx.add(MenuItem, () => {
      const session = ctx.sessions.current()
      if (!session) return undefined
      return {
        menu: "session.panel" as const,
        id: TAB.id,
        title: TAB.title,
        icon: "checklist" as const,
        opened: ctx.layout.state(`${ctx.id}:${TAB.id}`, session) !== "closed",
        run: () => ctx.layout.open(`${ctx.id}:${TAB.id}`, session),
      }
    })
    setupSettleGui(ctx)
  },
})
