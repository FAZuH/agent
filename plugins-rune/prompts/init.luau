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
            states[sid] = { tab = "awaiting", prompts = {}, loading = false, generation = 0 }
        end
        return states[sid]
    end

    local function family(sid: string): { string }
        local all = Sessions:List({})
        local parents: { [string]: string } = {}
        for _, session in all do
            if session.parentId then parents[session.id] = session.parentId end
        end
        local root = sid
        local seen: { [string]: boolean } = {}
        while parents[root] and not seen[root] do
            seen[root] = true
            root = parents[root]
        end
        local ids = { root }
        local included: { [string]: boolean } = { [root] = true }
        local added = true
        while added do
            added = false
            for _, session in all do
                if not included[session.id] and session.parentId and included[session.parentId] then
                    included[session.id] = true
                    table.insert(ids, session.id)
                    added = true
                end
            end
        end
        if not included[sid] then table.insert(ids, sid) end
        return ids
    end

    local function rpc(method: string, input: any, directory: string): (any?, string?)
        local path = `/api/rpc/prompt/{method}?location%5Bdirectory%5D={Server:EncodeUri(directory)}`
        local response = Server:RequestAsync("POST", path, { input = input })
        if not response or not response.ok then
            return nil, if response then (response.error or response.text or "Request failed") else "Server unavailable"
        end
        local result = response.json
        if type(result) ~= "table" then return nil, "Invalid server response" end
        local output = result.output or (if type(result.data) == "table" then result.data.output else nil)
        if type(output) ~= "table" then return nil, "Invalid RPC response" end
        return output, nil
    end

    local function load(sid: string, directory: string)
        local s = state(sid)
        s.generation += 1
        local generation = s.generation
        s.loading = true
        s.error = nil
        changed:Fire()
        local ids = family(sid)
        local prompts = {}
        for first = 1, #ids, 200 do
            local batch = {}
            for i = first, math.min(first + 199, #ids) do table.insert(batch, ids[i]) end
            local result, err = rpc("list", { sessionIDs = batch }, directory)
            if s.generation ~= generation then return end
            if err then
                s.loading = false
                s.error = err
                changed:Fire()
                return
            end
            for _, item in result.prompts or {} do table.insert(prompts, item) end
        end
        table.sort(prompts, function(a, b) return (a.at or 0) > (b.at or 0) end)
        s.prompts = prompts
        local settings = rpc("getSettings", {}, directory)
        if s.generation ~= generation then return end
        if settings then s.settings = settings end
        s.loading = false
        changed:Fire()
    end

    local function refresh(sid: string, directory: string)
        task.spawn(function() load(sid, directory) end)
    end

    local function category(item: any): string
        if item.answeredAt then return "answered" end
        if item.dismissedAt then return "dismissed" end
        return "awaiting"
    end

    local function content(item: any): string
        local parts = {}
        local prompts = item.prompts or {}
        for i, procedure in prompts.procedures or {} do
            table.insert(parts, `### P{i}: {procedure.title or "Procedure"}`)
            if procedure.description then table.insert(parts, procedure.description) end
            for n, step in procedure.steps or {} do table.insert(parts, `{n}. {step}`) end
        end
        for i, question in prompts.questions or {} do
            table.insert(parts, `### Q{i}: {question.title or "Question"}`)
            if question.body then table.insert(parts, question.body) end
            if question.recommendation then table.insert(parts, `Recommendation: {question.recommendation}`) end
            local answer = item.answers and item.answers[tostring(i - 1)]
            table.insert(parts, `Answer: {answer or "Not answered"}`)
        end
        return table.concat(parts, "\n\n")
    end

    local function action(sid: string, directory: string, method: string, input: any)
        local s = state(sid)
        if s.busy then return end
        s.busy = true
        changed:Fire()
        local result, err = rpc(method, input, directory)
        s.busy = false
        if err or not result or not result.ok then
            s.error = err or (result and (result.reason or result.error)) or "Action failed"
            changed:Fire()
            return
        end
        load(sid, directory)
    end

    Server:OnEvent("rpc.prompt.changed"):Connect(function()
        local session = Sessions:Routed()
        if session then refresh(session.id, session.directory) end
    end)
    Server.Connected:Connect(function(connected)
        local session = Sessions:Routed()
        if connected and session then refresh(session.id, session.directory) end
    end)

    ctx:AddPanel({
        id = "main",
        title = "Prompts",
        icon = "checklist",
        pane = "side",
        mobile = { title = "Prompts", order = 52, kind = "menu", icon = "checklist" },
        onFocus = function(props) refresh(props.sessionId, props.directory) end,
        render = function(view, props)
            local sid, directory = props.sessionId, props.directory
            local s = state(sid)
            return view:Memo(`prompts:{sid}`, changed:Version(), function()
                local children = {}
                if s.loading then table.insert(children, ui.text("Loading prompts...")) end
                if s.error then
                    table.insert(children, ui.text(s.error, { color = "status-danger", wrap = true }))
                    table.insert(children, ui.button({ text = "Retry", onPress = view:Handler(function() refresh(sid, directory) end) }))
                end
                if s.viewing then
                    local item = s.viewing
                    table.insert(children, ui.button({ text = "Back to prompts", variant = "ghost", size = "small", onPress = view:Handler(function() s.viewing = nil; changed:Fire() end) }))
                    table.insert(children, ui.text(item.title or item.description or "Prompt", { weight = "semibold", wrap = true }))
                    table.insert(children, ui.markdown({ source = content(item), w = "full" }))
                else
                    local tabs = {}
                    for _, tab in { "awaiting", "answered", "dismissed", "settings" } do
                        table.insert(tabs, ui.button({ text = string.upper(string.sub(tab, 1, 1)) .. string.sub(tab, 2), variant = if s.tab == tab then "neutral" else "ghost-muted", size = "small", pressed = s.tab == tab, onPress = view:Handler(function() s.tab = tab; changed:Fire() end) }))
                    end
                    table.insert(children, ui.row({ w = "full", wrap = true, gap = 4 }, tabs))
                    if s.tab == "settings" then
                        table.insert(children, ui.text("Settings", { size = 15, weight = "semibold" }))
                        table.insert(children, ui.text("Control which prompt sections appear.", { color = "text-weak", wrap = true }))
                        local rows = {}
                        for _, setting in { { key = "sidebar", title = "Sidebar", note = "Master visibility toggle" }, { key = "showPrompts", title = "Prompts", note = "Prompts section" } } do
                            local enabled = not s.settings or s.settings[setting.key] ~= false
                            table.insert(rows, ui.settingsRow({ id = `prompts-setting-{setting.key}`, title = setting.title, description = setting.note },
                                ui.switch({ checked = enabled, disabled = s.busy, label = setting.title, onChange = view:Handler(function(event)
                                    action(sid, directory, "setSetting", { key = setting.key, value = event.checked })
                                end) })))
                        end
                        table.insert(children, ui.settingsList({ title = "Panel visibility", w = "full" }, rows))
                    end
                    if s.tab == "awaiting" then
                        local awaiting = 0
                        for _, item in s.prompts do if category(item) == "awaiting" then awaiting += 1 end end
                        if awaiting > 0 then
                            table.insert(children, ui.row({ w = "full", align = "center", gap = 8 }, { ui.text(`{awaiting} awaiting`, { color = "text-weak", grow = 1 }), ui.button({ text = "Dismiss all", variant = "ghost-muted", size = "small", disabled = s.busy, onPress = view:Handler(function()
                                if Dialog:ConfirmAsync({ title = "Dismiss all awaiting prompts?", body = "Every unanswered prompt in this session family is marked dismissed. The records stay.", confirmLabel = "Dismiss all", destructive = true }) then
                                    local ids = family(sid)
                                    for first = 1, #ids, 200 do
                                        local batch = {}
                                        for i = first, math.min(first + 199, #ids) do table.insert(batch, ids[i]) end
                                        action(sid, directory, "dismissAll", { sessionIDs = batch })
                                        if s.error then break end
                                    end
                                end
                            end) }) }))
                        end
                    end
                    local count = 0
                    local rows = {}
                    for _, item in s.prompts do
                        if category(item) == s.tab then
                            count += 1
                            local buttons = {
                                ui.button({ text = "View", variant = "ghost", size = "small", onPress = view:Handler(function() s.viewing = item; changed:Fire() end) }),
                            }
                            if s.tab == "awaiting" then
                                if item.prompts and item.prompts.questions and #item.prompts.questions > 0 then
                                    table.insert(buttons, ui.button({ text = "Reopen card", variant = "ghost", size = "small", disabled = s.busy, onPress = view:Handler(function() action(sid, directory, "reopen", { sessionID = item.sessionID, promptID = item.id }) end) }))
                                end
                                table.insert(buttons, ui.button({ text = "Dismiss", variant = "ghost-muted", size = "small", disabled = s.busy, onPress = view:Handler(function()
                                    action(sid, directory, "dismiss", { sessionID = item.sessionID, promptID = item.id })
                                end) }))
                            end
                            local owner = Sessions:Get(item.sessionID)
                            local title = item.title or item.description or "Prompt"
                            local ownerTitle = if owner then owner.title else item.sessionID
                            if props.width < 550 then
                                table.insert(rows, ui.col({ w = "full", gap = 4, px = 16, py = 12 }, {
                                    ui.text(title, { weight = "semibold", wrap = true }),
                                    ui.text(ownerTitle, { color = "text-weak", wrap = true }),
                                    ui.row({ w = "full", gap = 4, wrap = true }, buttons),
                                }))
                            else
                                table.insert(rows, ui.settingsRow({ id = `prompt-{item.id}`, title = title, description = ownerTitle }, ui.row({ gap = 4, wrap = true }, buttons)))
                            end
                        end
                    end
                    if count > 0 then table.insert(children, ui.settingsList({ w = "full", catalog = true }, rows)) end
                    if s.tab ~= "settings" and count == 0 and not s.loading and not s.error then table.insert(children, ui.text(`No {s.tab} prompts.`, { color = "text-weak" })) end
                end
                return ui.col({ w = "full", h = "full", pad = 16, gap = 12, scrollY = true }, children)
            end)
        end,
    })
    ctx:AddCommand({ id = "open", title = "Open Prompts", group = "View", requiresSession = true, run = function() Layout:OpenPanel("main") end })
end)
