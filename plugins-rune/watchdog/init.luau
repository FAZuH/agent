--!strict
local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")

return plugin.defineWindow(function(ctx)
    local Server = ctx:GetService("Server")
    local Sessions = ctx:GetService("Sessions")
    local Layout = ctx:GetService("Layout")
    local Dialog = ctx:GetService("Dialog")
    local changed = ctx:CreateSignal()
    local states: { [string]: any } = {}

    local function state(sid: string): any
        if not states[sid] then states[sid] = { generation = 0, loading = false, tab = "operations", operations = {} } end
        return states[sid]
    end

    local function rpc(method: string, input: any, directory: string): (any?, string?)
        local path = `/api/rpc/jev/{method}?location%5Bdirectory%5D={Server:EncodeUri(directory)}`
        local res = Server:RequestAsync("POST", path, { input = input })
        if not res or not res.ok then return nil, if res then (res.error or res.text or "Request failed") else "Server unavailable" end
        local json = res.json
        local output = if type(json) == "table" then (json.output or (if type(json.data) == "table" then json.data.output else nil)) else nil
        if type(output) ~= "table" then return nil, "Invalid server response" end
        return output, nil
    end

    local function load(sid: string, directory: string)
        local s = state(sid)
        s.generation += 1
        local generation = s.generation
        s.loading, s.error = true, nil
        changed:Fire()
        local status, statusError = rpc("watchdogStatus", {}, directory)
        local settings, settingsError = rpc("getWatchdogSettings", {}, directory)
        local operations, operationsError = rpc("abortOperations", {}, directory)
        local featureSettings, featureError = rpc("getSettings", {}, directory)
        if generation ~= s.generation then return end
        s.loading = false
        s.error = statusError or settingsError or operationsError or featureError
        if status then s.status = status end
        if settings then s.settings = settings end
        if featureSettings then s.featureSettings = featureSettings end
        if operations then
            s.operationsReadable = operations.ok == true
            s.deliveryReadable = operations.deliveryReadable == true
            s.operations = if operations.ok then (operations.operations or {}) else {}
            s.operationsReason = operations.reason
        else
            s.operationsReadable = false
            s.operations = {}
            s.operationsReason = operationsError
        end
        changed:Fire()
    end

    local function refresh(sid: string, directory: string)
        task.spawn(function() load(sid, directory) end)
    end

    local function act(sid: string, directory: string, method: string, input: any)
        local s = state(sid)
        if s.busy then return end
        s.busy, s.notice = true, nil
        changed:Fire()
        local result, err = rpc(method, input, directory)
        if err or not result or not result.ok then
            s.notice = err or (result and (result.reason or result.error)) or "The action could not be verified."
        elseif method == "reopenPendingReview" and not result.reopened then
            s.notice = result.reason or "The review card could not be reopened."
        elseif method == "releaseOperation" then
            local ban = result.ban or {}
            if (ban.failed or 0) > 0 or #(result.covered or {}) > 0 or #(result.incomplete or {}) > 0 or not result.durable or result.continued == "prevented" or result.continued == "unsupported" then
                s.notice = `Release has limits: {ban.failed or 0} bans failed, {#(result.covered or {})} sessions remain covered, {#(result.incomplete or {})} steps incomplete. Continuation: {result.continued or "unknown"}. Check the operation before retrying.`
            end
        end
        s.busy = false
        load(sid, directory)
    end

    Server:OnEvent("rpc.jev.changed"):Connect(function()
        local session = Sessions:Routed()
        if session then refresh(session.id, session.directory) end
    end)
    Server.Connected:Connect(function(connected)
        local session = Sessions:Routed()
        if connected and session then refresh(session.id, session.directory) end
    end)

    ctx:AddPanel({
        id = "main", title = "Watchdog", icon = "eye", pane = "side",
        mobile = { title = "Watchdog", order = 54, kind = "menu", icon = "eye" },
        onFocus = function(props) refresh(props.sessionId, props.directory) end,
        render = function(view, props)
            local sid, directory = props.sessionId, props.directory
            local s = state(sid)
            return view:Memo(`watchdog:{sid}`, changed:Version(), function()
                local children = {}
                if s.loading and not s.status then table.insert(children, ui.text("Loading Watchdog...", { color = "text-weak" })) end
                if s.error then
                    table.insert(children, ui.text(s.error, { color = "status-danger", wrap = true }))
                    table.insert(children, ui.button({ text = "Retry", size = "small", onPress = view:Handler(function() refresh(sid, directory) end) }))
                end
                if s.notice then table.insert(children, ui.text(s.notice, { color = "status-warning", wrap = true })) end
                if s.operationsReadable == false then table.insert(children, ui.text(`Abort records could not be read: {s.operationsReason or "unknown error"}. Recovery actions may not cover every operation.`, { color = "status-warning", wrap = true })) end
                local tabs = {}
                for _, tab in { "operations", "reviews", "settings" } do
                    table.insert(tabs, ui.button({ key = `watchdog-tab-{tab}`, text = string.upper(string.sub(tab, 1, 1)) .. string.sub(tab, 2), size = "small", variant = if s.tab == tab then "neutral" else "ghost-muted", pressed = s.tab == tab, onPress = view:Handler(function() s.tab = tab; changed:Fire() end) }))
                end
                table.insert(tabs, ui.spacer())
                if s.settings then
                    table.insert(tabs, ui.button({ text = if s.settings.on then "Turn Watchdog off" else "Turn Watchdog on", size = "small", disabled = s.busy, onPress = view:Handler(function() act(sid, directory, "setWatchdogSetting", { key = "on", value = not s.settings.on }) end) }))
                end
                table.insert(children, ui.row({ w = "full", align = "center", gap = 4, wrap = true }, tabs))
                if s.status and s.settings then
                    local status, cfg = s.status, s.settings
                    local pending, effective = status.pending, status.effective
                    if s.tab == "reviews" then
                    local chain = status.chain
                    local chainText = if not chain then "Capability unknown" elseif chain.status == "passed" and chain.wired then `Review chain available: {chain.reason}` elseif chain.status == "passed" then "Review chain not wired: no calls are reviewed" else `Review chain {chain.status}: {chain.reason}`
                    table.insert(children, ui.text(chainText, { color = "text-weak", wrap = true }))
                    table.insert(children, ui.settingsList({ title = "Status" }, {
                        ui.settingsRow({ id = "wd-pending", title = "Pending review", description = `{pending.inFlight} in flight, {if pending.durableUnreadable then "unknown durable" else tostring(pending.durable) .. " durable"}, {pending.waiting} waiting` }, nil),
                        ui.settingsRow({ id = "wd-bans", title = "Effective bans", description = `{effective.activeOperations} operations cover {effective.sessionsCovered} sessions; {effective.incompleteOperations} have incomplete containment.` }, nil),
                    }))
                    if pending.durableUnreadable then table.insert(children, ui.text("The durable review ledger could not be read. The list may be incomplete.", { color = "status-warning", wrap = true })) end
                    local reviews = {}
                    for _, review in pending.reviews or {} do
                        local detail = `{review.tool} · {review.action} · {review.stage}`
                        if review.interrupted then detail ..= ". Interrupted by a restart; the original call did not survive." end
                        local control = if review.interrupted then nil else ui.button({ text = "Reopen card", size = "small", disabled = s.busy, onPress = view:Handler(function() act(sid, directory, "reopenPendingReview", { itemID = review.id }) end) })
                        table.insert(reviews, ui.settingsRow({ id = `wd-review-{review.id}`, title = review.sessionID, description = detail }, control))
                    end
                    if #reviews > 0 then table.insert(children, ui.settingsList({ title = "Pending human reviews", catalog = true }, reviews)) elseif not pending.durableUnreadable then table.insert(children, ui.text("No pending human reviews.", { color = "text-weak" })) end
                    elseif s.tab == "settings" then
                    local controls = {}
                    local off = not cfg.on or s.busy
                    local function overridden(key: string): boolean
                        for _, name in cfg.envOverrides or {} do if name == key then return true end end
                        return false
                    end
                    for _, field in {
                        { key = "chain", title = "Review chain", note = "Reviews calls through the enabled judge stages. Off means nothing is reviewed." },
                        { key = "judgeAsk", title = "Judge host asks", note = "Review calls that the host already asks about." },
                        { key = "judgeJev", title = "Jev judge", note = "Review producing-session calls before the supervisor." },
                        { key = "judgeParent", title = "Parent judge", note = "Review subagent calls using inherited parent context." },
                        { key = "judgeSupervisor", title = "Supervisor judge", note = "Review calls with an independent supervisor." },
                    } do
                        local description = field.note .. (if overridden(field.key) then " Environment override active." else "")
                        table.insert(controls, ui.settingsRow({ id = `wd-setting-{field.key}`, title = field.title, description = description }, ui.switch({ label = field.title, checked = cfg.effective[field.key] == true, disabled = off, onChange = view:Handler(function(event) act(sid, directory, "setWatchdogSetting", { key = field.key, value = event.checked == true }) end) })))
                    end
                    for _, field in {
                        { key = "askMode", title = "Ask routing", note = "Judge before asking, or send host asks directly to you.", options = { { value = "judged", label = "Judged" }, { value = "immediate", label = "Immediate" } } },
                        { key = "judgeFailureVerdict", title = "Failed judge answer", note = "Allow weakens fail-closed behavior. Abort stops the session.", options = { { value = "propagate", label = "Propagate" }, { value = "allow", label = "Allow" }, { value = "abort", label = "Abort" } } },
                        { key = "judgeMode", title = "Judge mode", note = "Blocking waits for review; nonblocking reviews after the call runs.", options = { { value = "blocking", label = "Blocking" }, { value = "nonblocking", label = "Nonblocking" } } },
                    } do
                        local description = field.note .. (if overridden(field.key) then " Environment override active." else "")
                        table.insert(controls, ui.settingsRow({ id = `wd-setting-{field.key}`, title = field.title, description = description }, ui.select({ value = cfg.effective[field.key], options = field.options, disabled = off, onChange = view:Handler(function(event) if event.value then act(sid, directory, "setWatchdogSetting", { key = field.key, value = event.value }) end end) })))
                    end
                    for _, field in {
                        { key = "sessionCap", title = "Admission cap", note = "Maximum in-flight reviews per producing session." },
                        { key = "jevBatchMax", title = "Jev batch max", note = "Maximum Jev items in one review." },
                        { key = "jevBatchMs", title = "Jev collection window", note = "Milliseconds Jev items collect before review." },
                        { key = "supervisorBatchMax", title = "Supervisor batch max", note = "Maximum supervisor items in one review." },
                        { key = "supervisorBatchMs", title = "Supervisor collection window", note = "Milliseconds supervisor items collect before review." },
                    } do
                        local description = field.note .. (if overridden(field.key) then " Environment override active." else "")
                        table.insert(controls, ui.settingsRow({ id = `wd-setting-{field.key}`, title = field.title, description = description }, ui.button({ text = tostring(cfg.effective[field.key]), size = "small", disabled = off, onPress = view:Handler(function()
                            local text = Dialog:PromptAsync({ title = field.title, body = description, initial = tostring(cfg.effective[field.key]), confirmLabel = "Save" })
                            if text ~= nil then
                                local value = tonumber(text)
                                if value == nil then s.notice = "Enter a valid number."; changed:Fire(); return end
                                act(sid, directory, "setWatchdogSetting", { key = field.key, value = value })
                            end
                        end) })))
                    end
                    table.insert(children, ui.settingsList({ title = "Chain controls" }, controls))
                    local supervisor = s.featureSettings and s.featureSettings.config and s.featureSettings.config.hook_supervisor
                    if supervisor then
                        local supervisorRows = {}
                        for _, field in {
                            { key = "model", title = "Model", note = "Model ID for the supervisor's review call." },
                            { key = "timeoutMs", title = "Timeout", note = "Milliseconds before the review gives up." },
                            { key = "askWaitMs", title = "Ask wait time", note = "Milliseconds to wait for the permission request." },
                            { key = "batchMs", title = "Batch window", note = "Milliseconds per nonblocking batch window." },
                            { key = "batchMax", title = "Batch size", note = "Maximum calls in a nonblocking batch." },
                        } do
                            local original = supervisor[field.key]
                            if original ~= nil then
                                table.insert(supervisorRows, ui.settingsRow({ id = `wd-supervisor-{field.key}`, title = field.title, description = field.note }, ui.button({ text = tostring(original), size = "small", disabled = off, onPress = view:Handler(function()
                                    local text = Dialog:PromptAsync({ title = field.title, body = field.note, initial = tostring(original), confirmLabel = "Save" })
                                    if text ~= nil then
                                        local value: any = text
                                        if type(original) == "number" then
                                            value = tonumber(text)
                                            if value == nil then s.notice = "Enter a valid number."; changed:Fire(); return end
                                        end
                                        act(sid, directory, "setSetting", { scope = "feature", feature = "hook_supervisor", key = field.key, value = value })
                                    end
                                end) })))
                            end
                        end
                        table.insert(supervisorRows, ui.settingsRow({ id = "wd-supervisor-protocol", title = "Protocol", description = "Protocol for the supervisor's review call." }, ui.select({ value = supervisor.protocol, options = { { value = "systemone", label = "System One" }, { value = "chat", label = "Chat" }, { value = "opencode", label = "OpenCode" } }, disabled = off, onChange = view:Handler(function(event) if event.value then act(sid, directory, "setSetting", { scope = "feature", feature = "hook_supervisor", key = "protocol", value = event.value }) end end) })))
                        table.insert(supervisorRows, ui.settingsRow({ id = "wd-supervisor-toast", title = "Toast", description = "Announce supervisor calls when global toasts are enabled." }, ui.switch({ label = "Supervisor toast", checked = supervisor.toast == true, disabled = off, onChange = view:Handler(function(event) act(sid, directory, "setSetting", { scope = "feature", feature = "hook_supervisor", key = "toast", value = event.checked == true }) end) })))
                        table.insert(children, ui.settingsList({ title = "Supervisor" }, supervisorRows))
                    end
                    local secrets = {}
                    for _, field in {
                        { key = "receiptsWebhook", title = "Receipts webhook", present = cfg.receiptsWebhookPresent },
                        { key = "supervisorEndpoint", title = "Supervisor endpoint", present = cfg.supervisorEndpointPresent },
                    } do
                        table.insert(secrets, ui.settingsRow({ id = `wd-secret-{field.key}`, title = field.title, description = if field.present then "Configured. The value is write-only." else "Not configured. The value is write-only." }, ui.button({ text = "Change", size = "small", disabled = off, onPress = view:Handler(function()
                            local value = Dialog:PromptAsync({ title = field.title, secret = true, confirmLabel = "Save" })
                            if value ~= nil then act(sid, directory, "setWatchdogSecret", { key = field.key, value = value }) end
                        end) })))
                    end
                    table.insert(children, ui.settingsList({ title = "Watchdog secrets" }, secrets))
                    elseif s.tab == "operations" then
                    table.insert(children, ui.settingsList({ title = "Abort operations" }, {
                        ui.settingsRow({ id = "wd-operation-summary", title = `{effective.activeOperations} active operations`, description = `{effective.sessionsCovered} sessions covered · {effective.incompleteOperations} operations with incomplete containment` }, nil),
                    }))
                    if s.deliveryReadable == false then table.insert(children, ui.text("The delivery queue could not be read. Receipt and notice states are unknown.", { color = "status-warning", wrap = true })) end
                    local activeOperations, history = {}, {}
                    for _, operation in s.operations do
                        local description = `Session {operation.sessionID} · {#operation.scope} in scope · {operation.cause}`
                        if #operation.incomplete > 0 then description ..= ` · {#operation.incomplete} incomplete containment steps` end
                        if operation.delivery then description ..= ` · receipt {operation.delivery.receipt} · notice {operation.delivery.notice}` end
                        local buttons = {}
                        if operation.released == nil then
                            for _, choice in { { label = "Release", resume = false }, { label = "Release and continue", resume = true } } do
                                table.insert(buttons, ui.button({ text = choice.label, size = "small", disabled = s.busy, onPress = view:Handler(function()
                                    if Dialog:ConfirmAsync({ title = `{choice.label}?`, body = "Other operations may keep sessions blocked.", confirmLabel = choice.label }) then act(sid, directory, "releaseOperation", { operationID = operation.id, ["continue"] = choice.resume }) end
                                end) }))
                            end
                        end
                        local row = ui.settingsRow({ id = `wd-operation-{operation.id}`, title = if operation.released == nil then "Active operation" else "Released operation", description = description }, ui.row({ gap = 4, wrap = true }, buttons))
                        table.insert(if operation.released == nil then activeOperations else history, row)
                    end
                    if #activeOperations > 0 then table.insert(children, ui.settingsList({ title = "Active operations", catalog = true }, activeOperations)) elseif s.operationsReadable then table.insert(children, ui.text("No active abort operations.", { color = "text-weak" })) end
                    if #(effective.overlapping or {}) > 0 then
                        local rows = {}
                        for i, overlap in effective.overlapping do table.insert(rows, ui.settingsRow({ id = `wd-overlap-{i}`, title = overlap.sessionID, description = `Covered by {overlap.operations} active operations.` }, nil)) end
                        table.insert(children, ui.settingsList({ title = "Overlapping abort operations" }, rows))
                    end
                    if #history > 0 then table.insert(children, ui.settingsList({ title = "Operation history", catalog = true }, history)) end
                    end
                end
                return ui.col({ w = "full", h = "full", pad = 16, gap = 12, scrollY = true }, children)
            end)
        end,
    })
    ctx:AddCommand({ id = "open", title = "Open Watchdog", group = "View", requiresSession = true, run = function() Layout:OpenPanel("main") end })
end)
