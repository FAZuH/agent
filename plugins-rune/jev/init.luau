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
        if not states[sid] then
            states[sid] = { tab = "blocked", loading = false, generation = 0, approvals = {}, bans = {}, operations = {}, calls = {} }
        end
        return states[sid]
    end

    local function rpc(method: string, input: any, directory: string): (any?, string?)
        local path = `/api/rpc/jev/{method}?location%5Bdirectory%5D={Server:EncodeUri(directory)}`
        local response = Server:RequestAsync("POST", path, { input = input })
        if not response or not response.ok then
            return nil, if response then (response.error or response.text or "Request failed") else "Server unavailable"
        end
        local json = response.json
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
        local status, statusError = rpc("status", {}, directory)
        local approvals, approvalsError = rpc("approvals", {}, directory)
        local bans, bansError = rpc("listToolBans", {}, directory)
        local operations, operationsError = rpc("abortOperations", {}, directory)
        local calls, callsError = rpc("log", { limit = 30, sessionID = if s.sessionOnly then sid else nil }, directory)
        local settings, settingsError = rpc("getSettings", {}, directory)
        if generation ~= s.generation then return end
        s.loading = false
        s.error = statusError or approvalsError or bansError or operationsError or callsError or settingsError
        if status then s.status = status end
        if approvals then s.approvals = approvals.approvals or {} end
        if bans then s.bans = bans.toolBans or {} end
        if operations then
            s.operationsReadable = operations.ok == true
            s.operationsReason = operations.reason
            s.operations = if operations.ok then (operations.operations or {}) else {}
        elseif operationsError then
            s.operationsReadable = false
            s.operationsReason = operationsError
            s.operations = {}
        end
        if calls then s.calls = calls.rows or {} end
        if settings then s.settings = settings end
        changed:Fire()
    end

    local function refresh(sid: string, directory: string)
        task.spawn(function() load(sid, directory) end)
    end

    local function act(sid: string, directory: string, method: string, input: any)
        local s = state(sid)
        if s.busy then return end
        s.busy = true
        s.notice = nil
        changed:Fire()
        local result, err = rpc(method, input, directory)
        if err or not result or not result.ok then
            s.notice = err or (result and (result.error or result.reason)) or "The action could not be verified."
        elseif method == "releaseOperation" then
            local ban = result.ban or {}
            if (ban.failed or 0) > 0 or #(result.covered or {}) > 0 or not result.durable or #(result.incomplete or {}) > 0 then
                s.notice = `Release incomplete: {ban.failed or 0} bans failed, {#(result.covered or {})} sessions remain covered, {#(result.incomplete or {})} steps incomplete. Check the operation before retrying.`
            end
        elseif method == "stopSession" then
            if result.outcome ~= "known" or not result.sealed or not result.durable or #(result.incomplete or {}) > 0 or #(result.enforcedBy or {}) == 0 then
                s.notice = "The stop has limits or could not be fully verified. Check the abort operation and its enforcement before retrying."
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
        id = "main",
        title = "Jev",
        icon = "shield",
        pane = "side",
        mobile = { title = "Jev", order = 53, kind = "menu", icon = "shield" },
        onFocus = function(props) refresh(props.sessionId, props.directory) end,
        render = function(view, props)
            local sid, directory = props.sessionId, props.directory
            local s = state(sid)
            return view:Memo(`jev:{sid}`, changed:Version(), function()
                local children = {}
                if s.loading and not s.status then table.insert(children, ui.text("Loading Jev...", { color = "text-weak" })) end
                if s.error then
                    table.insert(children, ui.text(s.error, { color = "status-danger", wrap = true }))
                    table.insert(children, ui.button({ text = "Retry", size = "small", onPress = view:Handler(function() refresh(sid, directory) end) }))
                end
                if s.notice then table.insert(children, ui.text(s.notice, { color = "status-warning", wrap = true })) end
                local tabs = {}
                for _, tab in { "blocked", "features", "calls", "settings" } do
                    table.insert(tabs, ui.button({ key = `jev-tab-{tab}`, text = string.upper(string.sub(tab, 1, 1)) .. string.sub(tab, 2), size = "small", variant = if s.tab == tab then "neutral" else "ghost-muted", pressed = s.tab == tab, onPress = view:Handler(function() s.tab = tab; changed:Fire() end) }))
                end
                table.insert(tabs, ui.spacer())
                if s.status then
                    table.insert(tabs, ui.button({ text = if s.status.enabled then "Turn Jev off" else "Turn Jev on", size = "small", disabled = s.busy, onPress = view:Handler(function() act(sid, directory, "setEnabled", { on = not s.status.enabled }) end) }))
                end
                table.insert(children, ui.row({ w = "full", wrap = true, gap = 4 }, tabs))
                if s.tab == "blocked" then
                    local rows = {}
                    if #s.approvals > 0 then
                        table.insert(children, ui.row({ w = "full", align = "center", gap = 4, wrap = true }, {
                            ui.text(`{#s.approvals} calls need you`, { color = "text-weak", grow = 1 }),
                            ui.button({ text = "Approve all", size = "small", disabled = s.busy, onPress = view:Handler(function()
                                if Dialog:ConfirmAsync({ title = "Approve all held calls?", body = "Every call currently held by Jev gets a one-time grant.", confirmLabel = "Approve all" }) then act(sid, directory, "approveAll", {}) end
                            end) }),
                            ui.button({ text = "Reject all", variant = "ghost-muted", size = "small", disabled = s.busy, onPress = view:Handler(function()
                                if Dialog:ConfirmAsync({ title = "Reject all held calls?", body = "Every call currently held by Jev is rejected. The calls stay in the log.", confirmLabel = "Reject all", destructive = true }) then act(sid, directory, "rejectAll", {}) end
                            end) }),
                        }))
                    end
                    for _, approval in s.approvals do
                        local controls = {
                            ui.button({ text = "Approve once", size = "small", disabled = s.busy, onPress = view:Handler(function() act(sid, directory, "approve", { token = approval.token, sessionID = approval.sessionID }) end) }),
                            ui.button({ text = "Reject", variant = "ghost", size = "small", disabled = s.busy, onPress = view:Handler(function() act(sid, directory, "reject", { token = approval.token }) end) }),
                            ui.button({ text = "Stop session", variant = "ghost-muted", size = "small", disabled = s.busy, onPress = view:Handler(function()
                                if Dialog:ConfirmAsync({ title = "Stop this session?", body = "This aborts the session and can restrict its subagents.", confirmLabel = "Stop session", destructive = true }) then act(sid, directory, "stopSession", { sessionID = approval.sessionID }) end
                            end) }),
                        }
                        table.insert(rows, ui.settingsRow({ id = `jev-approval-{approval.token}`, title = approval.action or "Held call", description = approval.subject or approval.reason or "" }, ui.row({ gap = 4, wrap = true }, controls)))
                    end
                    if #rows > 0 then table.insert(children, ui.settingsList({ title = "Held calls", catalog = true }, rows)) elseif not s.loading and not s.error then table.insert(children, ui.text("Nothing blocked", { color = "text-weak" })) end
                    if s.operationsReadable == false then table.insert(children, ui.text(`Session-ban coverage could not be read: {s.operationsReason or "unknown error"}. No lift is claimed.`, { color = "status-warning", wrap = true })) end
                    local operationRows = {}
                    for _, operation in s.operations do
                        if operation.released == nil then
                            table.insert(operationRows, ui.settingsRow({ id = `jev-operation-{operation.id}`, title = operation.sessionID, description = `Covers {#operation.scope} sessions. Other operations may keep a ban in force.` }, ui.button({ text = "Lift session ban", size = "small", disabled = s.busy, onPress = view:Handler(function()
                                if Dialog:ConfirmAsync({ title = "Lift this session ban?", body = "Other active operations may keep sessions blocked.", confirmLabel = "Lift ban" }) then act(sid, directory, "releaseOperation", { operationID = operation.id }) end
                            end) })))
                        end
                    end
                    if #operationRows > 0 then table.insert(children, ui.settingsList({ title = "Session bans" }, operationRows)) end
                    local banRows = {}
                    for _, ban in s.bans do
                        table.insert(banRows, ui.settingsRow({ id = `jev-ban-{ban.sessionID}`, title = ban.sessionID, description = ban.reason or "Tool ban active" }, ui.row({ gap = 4, wrap = true }, {
                            ui.button({ text = "Lift tool ban", size = "small", disabled = s.busy, onPress = view:Handler(function() act(sid, directory, "liftToolBan", { sessionID = ban.sessionID }) end) }),
                            ui.button({ text = "Lift and resume", size = "small", variant = "ghost", disabled = s.busy, onPress = view:Handler(function() act(sid, directory, "liftToolBanAndResume", { sessionID = ban.sessionID }) end) }),
                        })))
                    end
                    if #banRows > 0 then table.insert(children, ui.settingsList({ title = "Tool bans" }, banRows)) end
                elseif s.tab == "features" and s.status then
                    local rows = {}
                    for _, feature in s.status.features or {} do
                        if feature.key == "hook_skill_pick" or feature.key == "hook_tool_risk" or feature.key == "hook_tool_standard" then
                            table.insert(rows, ui.settingsRow({ id = `jev-feature-{feature.key}`, title = feature.label, description = feature.what }, ui.switch({ label = feature.label, checked = feature.on, disabled = s.busy, onChange = view:Handler(function(event) act(sid, directory, "setFeature", { key = feature.key, on = event.checked == true }) end) })))
                        end
                    end
                    table.insert(children, ui.settingsList({ title = "Features" }, rows))
                elseif s.tab == "settings" and s.settings then
                    local cfg = s.settings
                    local rows = {}
                    for _, field in {
                        { key = "think", title = "Thinking", note = "Whether the model reasons before it answers." },
                        { key = "sidebar", title = "Sidebar", note = "Show recent hook calls in the sidebar." },
                        { key = "sidebarSubject", title = "Sidebar subjects", note = "Include a clipped subject in each sidebar line." },
                        { key = "toast", title = "Toast calls", note = "Announce hook calls with a toast." },
                    } do
                        table.insert(rows, ui.settingsRow({ id = `jev-setting-{field.key}`, title = field.title, description = field.note }, ui.switch({ label = field.title, checked = cfg[field.key] == true, disabled = s.busy, onChange = view:Handler(function(event) act(sid, directory, "setSetting", { scope = "state", key = field.key, value = event.checked == true }) end) })))
                    end
                    for _, field in {
                        { key = "model", title = "Model", note = "The provider's wire model ID." },
                        { key = "keyEnv", title = "Key env vars", note = "Environment variable names checked before the key file." },
                        { key = "keyFile", title = "Key file", note = "Key file used when no environment variable matched." },
                        { key = "approveTtl", title = "Approval TTL", note = "Seconds a blocked call stays approvable." },
                        { key = "sidebarCount", title = "Sidebar calls", note = "How many recent calls the sidebar shows." },
                        { key = "logMax", title = "Log cap", note = "Maximum number of call-log entries." },
                    } do
                        table.insert(rows, ui.settingsRow({ id = `jev-setting-{field.key}`, title = field.title, description = field.note }, ui.button({ text = tostring(cfg[field.key]), size = "small", disabled = s.busy, onPress = view:Handler(function()
                            local value = Dialog:PromptAsync({ title = field.title, body = field.note, initial = tostring(cfg[field.key]), confirmLabel = "Save" })
                            if value ~= nil then
                                local nextValue: any = value
                                if type(cfg[field.key]) == "number" then
                                    nextValue = tonumber(value)
                                    if nextValue == nil then s.notice = "Enter a valid number."; changed:Fire(); return end
                                end
                                act(sid, directory, "setSetting", { scope = "state", key = field.key, value = nextValue })
                            end
                        end) })))
                    end
                    table.insert(rows, ui.settingsRow({ id = "jev-setting-protocol", title = "Protocol", description = "How Jev is asked for a decision." }, ui.select({ value = cfg.protocol, disabled = s.busy, options = { { value = "systemone", label = "System One" }, { value = "chat", label = "Chat" }, { value = "opencode", label = "OpenCode" } }, onChange = view:Handler(function(event) if event.value then act(sid, directory, "setSetting", { scope = "state", key = "protocol", value = event.value }) end end) })))
                    table.insert(rows, ui.settingsRow({ id = "jev-setting-yolo", title = "YOLO propagate", description = "What a propagate verdict does while the client auto-accepts." }, ui.select({ value = cfg.yoloAsk, disabled = s.busy, options = { { value = "block-notify", label = "Block and notify" }, { value = "no-op", label = "No-op" } }, onChange = view:Handler(function(event) if event.value then act(sid, directory, "setSetting", { scope = "state", key = "yoloAsk", value = event.value }) end end) })))
                    table.insert(children, ui.settingsList({ title = "Connection and display" }, rows))
                    local secrets = {}
                    for _, field in { { key = "apiKey", title = "API key", present = cfg.secrets.keyPresent }, { key = "alertWebhook", title = "Alert webhook", present = cfg.secrets.webhookPresent } } do
                        table.insert(secrets, ui.settingsRow({ id = `jev-secret-{field.key}`, title = field.title, description = if field.present then "Configured. The value is write-only." else "Not configured. The value is write-only." }, ui.button({ text = "Change", size = "small", disabled = s.busy, onPress = view:Handler(function()
                            local value = Dialog:PromptAsync({ title = field.title, secret = true, confirmLabel = "Save" })
                            if value ~= nil then act(sid, directory, "setSecret", { key = field.key, value = value }) end
                        end) })))
                    end
                    table.insert(children, ui.settingsList({ title = "Secrets" }, secrets))
                    for _, group in {
                        { key = "hook_skill_pick", title = "Skill picker" },
                        { key = "hook_tool_risk", title = "Tool risk" },
                        { key = "hook_tool_standard", title = "Tool standard" },
                    } do
                        local fields = cfg.config and cfg.config[group.key]
                        if fields then
                            local groupRows = {}
                            local keys = {}
                            for key in fields do if key ~= "alertWebhook" then table.insert(keys, key) end end
                            table.sort(keys)
                            for _, key in keys do
                                local value = fields[key]
                                local words = string.gsub(string.gsub(key, "(%l)(%u)", "%1 %2"), "_", " ")
                                local label = string.upper(string.sub(words, 1, 1)) .. string.sub(words, 2)
                                local control
                                if type(value) == "boolean" then
                                    control = ui.switch({ label = label, checked = value, disabled = s.busy, onChange = view:Handler(function(event) act(sid, directory, "setSetting", { scope = "feature", feature = group.key, key = key, value = event.checked == true }) end) })
                                else
                                    control = ui.button({ text = tostring(value), size = "small", disabled = s.busy, onPress = view:Handler(function()
                                        local text = Dialog:PromptAsync({ title = label, initial = tostring(value), confirmLabel = "Save" })
                                        if text ~= nil then
                                            local nextValue: any = text
                                            if type(value) == "number" then
                                                nextValue = tonumber(text)
                                                if nextValue == nil then s.notice = "Enter a valid number."; changed:Fire(); return end
                                            end
                                            act(sid, directory, "setSetting", { scope = "feature", feature = group.key, key = key, value = nextValue })
                                        end
                                    end) })
                                end
                                table.insert(groupRows, ui.settingsRow({ id = `jev-setting-{group.key}-{key}`, title = label }, control))
                            end
                            if #groupRows > 0 then table.insert(children, ui.settingsList({ title = group.title }, groupRows)) end
                        end
                    end
                elseif s.tab == "calls" then
                    table.insert(children, ui.row({ w = "full", align = "center" }, {
                        ui.text("Recent calls", { weight = "semibold", grow = 1 }),
                        ui.button({ text = if s.sessionOnly then "This session" else "All sessions", variant = "ghost", size = "small", onPress = view:Handler(function() s.sessionOnly = not s.sessionOnly; refresh(sid, directory) end) }),
                    }))
                    local rows = {}
                    for i, call in s.calls do
                        local label = tostring(call.hook or call.event or "Call")
                        local description = tostring(call.verdict or call.outcome or call.detail or "")
                        table.insert(rows, ui.settingsRow({ id = `jev-call-{i}`, title = label, description = description }, nil))
                    end
                    if #rows > 0 then table.insert(children, ui.settingsList({ catalog = true }, rows)) elseif not s.loading and not s.error then table.insert(children, ui.text("No Jev calls logged yet.", { color = "text-weak" })) end
                end
                return ui.col({ w = "full", h = "full", pad = 16, gap = 12, scrollY = true }, children)
            end)
        end,
    })
    ctx:AddCommand({ id = "open", title = "Open Jev", group = "View", requiresSession = true, run = function() Layout:OpenPanel("main") end })
end)
