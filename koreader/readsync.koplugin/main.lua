local Widget = require("ui/widget/container/widgetcontainer")
local Manager = require("ui/uimanager")
local Info = require("ui/widget/infomessage")
local ConfirmBox = require("ui/widget/confirmbox")
local ButtonDialog = require("ui/widget/buttondialog")
local Menu = require("ui/widget/menu")
local Event = require("ui/event")
local Network = require("ui/network/manager")
local Storage = require("datastorage")
local ReaderUI = require("apps/reader/readerui")
local DownloadMgr = require("ui/downloadmgr")
local json = require("json")
local http = require("socket.http")
local socket = require("socket")
local socketutil = require("socketutil")
local ltn12 = require("ltn12")
local lfs = require("libs/libkoreader-lfs")
local util = require("util")
local State = require("readsync_state")
local Highlights = require("readsync_highlights")
local Downloads = require("readsync_download")

local Read = Widget:extend{name="readsync", is_doc_only=false}
local HOST = "read-sync-82386277894.asia-south1.run.app"
local CAFile
local MAX_JSON = 4 * 1024 * 1024
local MAX_DOWNLOAD = 128 * 1024 * 1024
local nowMs = function() return math.floor(socket.gettime() * 1000) end

local function dnsNames(certificate)
    local ok, extensions = pcall(function() return certificate:extensions() end)
    if not ok or type(extensions) ~= "table" then return {} end
    local san = extensions["2.5.29.17"]
    if type(san) ~= "table" then return {} end
    local names = san.dNSName or san.dnsName or {}
    if type(names) == "string" then return {names} end
    return type(names) == "table" and names or {}
end

-- LuaSec 1.3 verifies the chain but not the hostname. Require SAN dNSName and
-- allow only an exact name or one left-most wildcard label; never fall back to CN.
local function hostnameMatch(host, certificate)
    if type(host) ~= "string" or not certificate then return false end
    host = host:lower():gsub("%.$", "")
    for _, name in ipairs(dnsNames(certificate)) do
        if type(name) == "string" then
            name = name:lower():gsub("%.$", "")
            if name == host then return true end
            local suffix = name:match("^%*(%..+)$")
            if suffix then
                local prefix = host:sub(1, #host - #suffix)
                if #prefix > 0 and host:sub(-#suffix) == suffix and not prefix:find(".", 1, true) then
                    return true
                end
            end
        end
    end
    return false
end

local function connect()
    local client = require("ssl.https").tcp({verify="peer", cafile=CAFile})()
    local establish = client.connect
    function client:connect(name, port)
        if name ~= HOST or tonumber(port) ~= 443 then error("Unexpected TLS destination", 0) end
        local ok = establish(self, name, port)
        if not ok then error("TLS handshake failed", 0) end
        local okCert, certificate = pcall(function() return self:getpeercertificate() end)
        if not okCert or not hostnameMatch(HOST, certificate) then
            self:close()
            error("Server certificate hostname mismatch", 0)
        end
        return 1
    end
    return client
end

local function responseSink(limit)
    local chunks, size = {}, 0
    return function(chunk)
        if not chunk then return 1 end
        size = size + #chunk
        if size > limit then return nil, "Response too large" end
        chunks[#chunks + 1] = chunk
        return 1
    end, function() return table.concat(chunks) end
end

local function request(credential, path, body, options)
    options = options or {}
    local encoded = json.encode(body or {})
    local sink = options.sink
    local content
    if not sink then sink, content = responseSink(MAX_JSON) end
    socketutil:set_timeout(10, options.timeout or 45)
    -- Table-form LuaSocket requests return 1, HTTP code, headers, status line.
    -- pcall adds its own success flag before all four values.
    local ok, completed, code, headers = pcall(http.request, {
        url="https://"..HOST..":443"..path,
        method="POST", redirect=false, create=connect,
        headers={authorization="ReadDevice "..credential, ["content-type"]="application/json",
            ["content-length"]=tostring(#encoded)},
        source=ltn12.source.string(encoded), sink=sink,
    })
    socketutil:reset_timeout()
    if not ok or not completed then error("Secure network request failed", 0) end
    code = tonumber(code)
    if not code then error("Invalid HTTP status", 0) end
    local result = {status=code, headers=headers or {}}
    if content then
        local raw = content()
        local okJson, decoded = pcall(json.decode, raw)
        if not okJson then
            if code >= 200 and code < 300 then error("Invalid server response", 0) end
            decoded = {}
        end
        result.body, result.raw = decoded, raw
    end
    return result
end

local function fileBytes(path)
    if lfs.attributes(path, "mode") ~= "file" then return nil, "Not a regular file" end
    local file, err = io.open(path, "rb")
    if not file then return nil, err end
    local size, seekErr = file:seek("end")
    local bytes = tonumber(size)
    if not bytes then file:close() return nil, seekErr end
    local reset, resetErr = file:seek("set", 0)
    if not reset then file:close() return nil, resetErr end
    local chunk, readErr = file:read(1)
    file:close()
    if bytes > 0 and not chunk then return nil, readErr or "Read failed" end
    return bytes
end

local function verifiedBytes(path, expected)
    local size, err = fileBytes(path)
    if not size then return nil, err end
    if expected and size ~= expected then
        return nil, string.format("Size mismatch: expected %d bytes, found %d", expected, size)
    end
    return size
end

local function downloadFile(credential, id, temporary)
    local file, err = io.open(temporary, "wb")
    if not file then return nil, nil, err end
    local size = 0
    local sink = function(chunk)
        if not chunk then return 1 end
        size = size + #chunk
        if size > MAX_DOWNLOAD then return nil, "Download too large" end
        local ok, writeErr = file:write(chunk)
        if not ok then return nil, writeErr end
        return 1
    end
    local ok, result = pcall(request, credential, "/v1/kindle/download", {id=id}, {sink=sink, timeout=120})
    if ok and result.status == 200 then pcall(require("ffi/util").fsyncOpenedFile, file) end
    file:close()
    if not ok then
        os.remove(temporary)
        return nil, nil, "Secure download failed"
    end
    if result.status ~= 200 then
        os.remove(temporary)
        return nil, result.status, "Download failed; the queued request was kept."
    end
    local headers = result.headers or {}
    local expected = tonumber(headers["content-length"] or headers["Content-Length"])
    local bytes, verifyErr = verifiedBytes(temporary, expected)
    if not bytes then
        os.remove(temporary)
        return nil, nil, "Downloaded file failed verification: "..tostring(verifyErr)
    end
    return true, bytes, expected
end

local function info(text)
    Manager:show(Info:new{text=text})
end

local function dayRequest()
    local date = os.date("*t")
    local start = os.time{year=date.year, month=date.month, day=date.day, hour=0, min=0, sec=0}
    return {day=os.date("%Y-%m-%d"), since=start*1000, ["until"]=(start+86400)*1000}
end

local function duration(seconds)
    seconds = math.max(0, tonumber(seconds) or 0)
    if seconds < 60 then return tostring(math.floor(seconds)).."s" end
    if seconds < 3600 then return tostring(math.floor(seconds/60)).."m" end
    return string.format("%dh %02dm", math.floor(seconds/3600), math.floor(seconds%3600/60))
end

local function safeStem(title)
    local stem = tostring(title or "book"):gsub("[%c\\/:*?\"<>|]", " ")
        :gsub("%s+", " "):gsub("^%.+", ""):gsub("^%s+", ""):gsub("%s+$", "")
    stem = util.fixUtf8(stem:sub(1, 60), "")
    if stem == "" then stem = "book" end
    local reserved = {CON=true,PRN=true,AUX=true,NUL=true,COM1=true,COM2=true,COM3=true,
        COM4=true,COM5=true,COM6=true,COM7=true,COM8=true,COM9=true,
        LPT1=true,LPT2=true,LPT3=true,LPT4=true,LPT5=true,LPT6=true,LPT7=true,LPT8=true,LPT9=true}
    if reserved[stem:upper()] then stem = "_"..stem end
    return stem
end

Downloads.configure{
    lfs=lfs, request=request, verifiedBytes=verifiedBytes, nowMs=nowMs, maxDownload=MAX_DOWNLOAD,
}

function Read:init()
    local source = debug.getinfo(1, "S").source
    CAFile = (self.path or source:match("^@(.*)/[^/]+$")) .. "/google.pem"
    self.state = State.new(Storage:getSettingsDir())
    self.settings = self.state:settings()
    self.downloadCounter = 0
    self.busy = false
    self.periodicScheduled = false
    self.progressScheduled = false
    self.periodicTask = function()
        self.periodicScheduled = false
        if not self.current then return end
        local credential, account = self:credentials()
        if credential and self:automaticAllowed() and self.current.account == account then
            if self.settings.autoProgress then self:queueProgress(account) end
            self:flush(false)
        end
        self:schedulePeriodic()
    end
    self.progressTask = function()
        self.progressScheduled = false
        local credential, account = self:credentials()
        if credential and self.current and self:automaticAllowed() and self.current.account == account then
            self:queueProgress(account)
            self:flush(false)
        end
    end
    self.ui.menu:registerToMainMenu(self)
    Manager:nextTick(function()
        local credential, account = self:credentials()
        if credential and self:autoDownloadEnabled(account) and Network:isOnline() then
            self:flush(false)
            self:refreshDashboard(account, credential)
        end
    end)
end

function Read:credentials()
    self.pairScope = "core"
    local file = io.open(Storage:getSettingsDir().."/readsync.json", "rb")
    if not file then return nil, nil, "Pair in Read and copy readsync.json into koreader/settings/." end
    local content = file:read("*a")
    file:close()
    local ok, config = pcall(json.decode, content)
    local credential = ok and type(config) == "table" and config.credential or nil
    local account = State.accountKey(credential)
    if not account then return nil, nil, "Pair again in Read Sync settings." end
    self.pairScope = ok and type(config) == "table" and config.scope == "full" and "full" or "core"
    return credential, account, nil, self.pairScope
end

function Read:fullAccess()
    return self.pairScope == "full"
end

function Read:automaticAllowed()
    return self.current and self.current.automatic and self:fullAccess()
end

function Read:autoDownloadEnabled(account)
    return self:fullAccess() and self.settings.autoDownload == true and self.settings.downloadAccount == account
end

function Read:identity(account)
    local file = self.ui.document and self.ui.document.file or ""
    local id, tag = file:match("%-read%-(%x+)%-(%x+)%.%w+$")
    if id and #id == 64 and tag == account:sub(1, 12) then
        local record = self.state:account(account).downloads[id]
        if record and record.account == account and record.path == file then
            return {id=id, automatic=true, account=account, file=file}
        end
        return nil
    end
    id = file:match("%-read%-(%x+)%.%w+$")
    if id and #id == 64 then return {id=id, automatic=false, account=account, file=file} end
end

function Read:position()
    local reader = self.ui.paging or self.ui.rolling
    if not reader then return {progress=0} end
    local position = {progress=tonumber(reader:getLastPercent()) or 0}
    if self.ui.paging then
        position.page = self.ui.paging.current_page
    elseif self.ui.rolling then
        local location = reader:getLastProgress()
        if type(location) == "string" then position.location = location end
    end
    return position
end

local function remotePosition(body)
    return {progress=tonumber(body.progress) or 0, page=body.page,
        location=type(body.location) == "string" and body.location or nil}
end

local function samePosition(a, b)
    return math.abs((a.progress or 0)-(b.progress or 0)) < 0.0001
        and (a.page == b.page) and (a.location == b.location)
end

function Read:queueProgress(account, baseUpdatedAt, force)
    if not self.current then return end
    local id = self.current.id
    local value = self.state:account(account)
    local record = value.progress[id] or {baseUpdatedAt=0, updatedAt=0, dirty=false}
    local position = self:position()
    if not force and not record.dirty and samePosition(record["local"] or {}, position) then return end
    local updatedAt = nowMs()
    local op = {kind="progress", id=id, progress=position.progress, page=position.page,
        location=position.location, updatedAt=updatedAt,
        baseUpdatedAt=baseUpdatedAt or record.baseUpdatedAt or 0}
    local queued, err = self.state:enqueue(account, op)
    if not queued then
        value.lastError = err
        self.state:saveAccount(value)
        return nil, err
    end
    record["local"] = position
    record.updatedAt = updatedAt
    record.baseUpdatedAt = op.baseUpdatedAt
    record.dirty = true
    record.conflict = nil
    value.progress[id] = record
    self.state:saveAccount(value)
    return op
end

function Read:markPositionDirty()
    if not self.current or not self:automaticAllowed() or not self.settings.autoProgress or self.applyingPosition then return end
    local credential, account = self:credentials()
    if not credential or self.current.account ~= account then return end
    local value = self.state:account(account)
    local record = value.progress[self.current.id] or {baseUpdatedAt=0, updatedAt=0}
    record["local"] = self:position()
    record.updatedAt = nowMs()
    record.dirty = true
    value.progress[self.current.id] = record
    if not self.progressScheduled then
        self.progressScheduled = true
        Manager:scheduleIn(30, self.progressTask)
    end
end

function Read:schedulePeriodic()
    if self.periodicScheduled or not self.current or not self:automaticAllowed() then return end
    if not self.settings.autoProgress and not self.settings.autoHighlights then return end
    self.periodicScheduled = true
    Manager:scheduleIn(self.settings.periodicSeconds, self.periodicTask)
end

function Read:applyPosition(body)
    self.applyingPosition = true
    if type(body.page) == "number" and self.ui.paging then
        self.ui:handleEvent(Event:new("GotoPage", body.page))
    elseif type(body.location) == "string" and self.ui.rolling then
        self.ui:handleEvent(Event:new("GotoXPointer", body.location))
    elseif type(body.progress) == "number" then
        self.ui:handleEvent(Event:new("GotoPercent", body.progress*100))
    end
    self.applyingPosition = false
end

function Read:showProgressConflict(remote, account)
    if not self.current or self.current.account ~= account or type(remote) ~= "table" then return end
    local id = self.current.id
    local value = self.state:account(account)
    local record = value.progress[id] or {baseUpdatedAt=0, updatedAt=0, dirty=false}
    record.conflict = remote.updatedAt or 0
    value.progress[id] = record
    for _, op in ipairs(value.queue) do
        if op.kind == "progress" and op.id == id then op.conflict = true end
    end
    self.state:saveAccount(value)
    local localPosition = self:position()
    local dialog
    dialog = ButtonDialog:new{
        title="Read progress conflict",
        text=string.format("Read: %d%%\nThis Kindle: %d%%\n\nChoose which position to keep. Backward movement happens only when you choose Use Read.",
            math.floor((remote.progress or 0)*100+0.5), math.floor((localPosition.progress or 0)*100+0.5)),
        buttons={
            {{
                text="Use Read", callback=function()
                    Manager:close(dialog)
                    if not self.current or self.current.id ~= id then return end
                    self.state:removeBookOperations(account, id, "progress")
                    self:applyPosition(remote)
                    value.progress[id] = {["local"]=remotePosition(remote), baseUpdatedAt=remote.updatedAt or 0,
                        updatedAt=remote.updatedAt or 0, dirty=false}
                    self.state:saveAccount(value)
                end,
            },{
                text="Keep Kindle", callback=function()
                    Manager:close(dialog)
                    if not self.current or self.current.id ~= id then return end
                    record.conflict = nil
                    self:queueProgress(account, remote.updatedAt or 0, true)
                    self:flush(true)
                end,
            }},
            {{text="Cancel", callback=function()
                Manager:close(dialog)
                record.dismissed = remote.updatedAt or 0
                self.state:saveAccount(value)
            end}},
        },
    }
    Manager:show(dialog)
end

function Read:checkOpen(account, credential)
    if not self.current or not self:automaticAllowed() then return end
    local id = self.current.id
    local value = self.state:account(account)
    if not Network:isOnline() then
        if value.progress[id] and value.progress[id].dirty then self:queueProgress(account) end
        return
    end
    if self.settings.autoHighlights then self:prepareHighlights(account) end
    local ok, result = pcall(request, credential, "/v1/kindle/sync", {action="pull", id=id, includeHighlights=true})
    if not ok then
        value.lastError = "Offline; changes remain queued."
        self.state:saveAccount(value)
        return
    end
    if result.status == 401 then
        self.state:setStatus(account, "Pair again in Read Sync settings.", 900000)
        return
    end
    if result.status ~= 200 or not result.body then
        self.state:setStatus(account, "Sync unavailable; will retry after reconnect.")
        return
    end
    local body = result.body
    if self.settings.autoProgress then
        local record = value.progress[id] or {baseUpdatedAt=0, updatedAt=0, dirty=false}
        if type(body.progress) == "number" then
            local remote = remotePosition(body)
            local localPosition = self:position()
            local different = not samePosition(remote, localPosition)
            local newRemote = (body.updatedAt or 0) ~= (record.baseUpdatedAt or 0)
            if different and (newRemote or record.dirty) and record.dismissed ~= body.updatedAt and record.conflict ~= body.updatedAt then
                self:showProgressConflict(body, account)
            elseif not different then
                record.baseUpdatedAt = body.updatedAt or 0
                if not record.dirty then record["local"] = localPosition end
                value.progress[id] = record
                self.state:saveAccount(value)
            end
        elseif record.dirty then
            self:queueProgress(account)
        end
    end
    if self.settings.autoHighlights then
        self:applyHighlights(body.highlights or {}, account)
        self:queueMissingHighlights(account)
    end
    self.state:setStatus(account, "")
end

function Read:annotations()
    return self.ui.annotation and self.ui.annotation.annotations or {}
end

function Read:prepareHighlights(account)
    for _, item in ipairs(self:annotations()) do
        local mark = Highlights.mark(item)
        if mark then Highlights.ensureId(item, account, mark) end
    end
end

function Read:queueHighlight(item, account, deleted)
    if not self.current then return end
    local mark = Highlights.mark(item)
    if not mark then return end
    Highlights.ensureId(item, account, mark)
    local value = self.state:account(account)
    local shadow = value.highlights[Highlights.shadowKey(self.current.id, mark.markId)] or {}
    mark.baseUpdatedAt = shadow.updatedAt or 0
    mark.updatedAt = nowMs()
    mark.deleted = deleted or nil
    local op, err = self.state:enqueue(account, {kind="highlight", id=self.current.id, mark=mark})
    if not op then value.lastError = err end
    self.state:saveAccount(value)
end

function Read:queueMissingHighlights(account)
    if not self.current then return end
    local value = self.state:account(account)
    for _, item in ipairs(self:annotations()) do
        local mark = Highlights.mark(item)
        if mark then
            Highlights.ensureId(item, account, mark)
            local shadow = value.highlights[Highlights.shadowKey(self.current.id, mark.markId)]
            local pending = false
            for _, op in ipairs(value.queue) do
                if op.kind == "highlight" and op.id == self.current.id and op.mark.markId == mark.markId then
                    pending = true
                end
            end
            if not shadow and not pending then self:queueHighlight(item, account, false) end
        end
    end
end

function Read:onAnnotationsModified(args)
    if self.applyingRemote or not self.current or not self:automaticAllowed() or not self.settings.autoHighlights then return end
    local item = args and args[1]
    if not item or not item.drawer then return end
    local credential, account = self:credentials()
    if not credential or self.current.account ~= account then return end
    local deleted = type(args.index_modified) == "number" and args.index_modified < 0
    if deleted and (not item.readsync_id or item.readsync_account ~= account) then return end
    self:queueHighlight(item, account, deleted)
end

local function ownedRemoteData(data)
    if type(data) ~= "table" then return false end
    return data.source == "koreader" or (data.source == nil and tostring(data.chapter or ""):match("^KOReader") ~= nil)
end

function Read:applyHighlights(rows, account)
    if type(rows) ~= "table" or #rows == 0 or not self.current then return end
    local value = self.state:account(account)
    local annotations = self:annotations()
    local changed = false
    self.applyingRemote = true
    for _, row in ipairs(rows) do
        local markId = type(row.markId) == "string" and row.markId or nil
        if markId and markId:match("^%x+$") and #markId == 64 and (row.deleted or ownedRemoteData(row.data)) then
            local item, index = Highlights.find(annotations, markId)
            local shadowKey = Highlights.shadowKey(self.current.id, markId)
            local shadow = value.highlights[shadowKey]
            local pending = false
            for _, op in ipairs(value.queue) do
                if op.kind == "highlight" and op.id == self.current.id and op.mark.markId == markId then pending = true end
            end
            if item and item.readsync_account == account and (not shadow or shadow.updatedAt ~= row.updatedAt) then
                if not pending then
                    if row.deleted then
                        if self.ui.highlight and self.ui.highlight.writePdfAnnotation then
                            pcall(self.ui.highlight.writePdfAnnotation, self.ui.highlight, "delete", item)
                        end
                        table.remove(annotations, index)
                    elseif type(row.data) == "table" then
                        Highlights.updateExisting(item, row.data)
                        if self.ui.rolling and type(row.data.anchor) == "string" and row.data.anchor:sub(1, 1) == "/" then
                            item.pos0, item.page = row.data.anchor, row.data.anchor
                        end
                    end
                    value.highlights[shadowKey] = {updatedAt=row.updatedAt, deleted=row.deleted==true, data=row.data}
                    changed = true
                end
            elseif not item and not row.deleted and type(row.data) == "table" then
                local imported = Highlights.remoteItem(row.data, markId, account, self.ui)
                if imported and self.ui.annotation and self.ui.annotation.addItem then
                    self.ui.annotation:addItem(imported)
                    value.highlights[shadowKey] = {updatedAt=row.updatedAt, deleted=false, data=row.data}
                    changed = true
                end
            end
        end
    end
    self.applyingRemote = false
    if changed then
        if self.ui.doc_settings then self.ui.doc_settings:saveSetting("annotations", annotations) end
        if self.ui.view and self.ui.view.footer then pcall(self.ui.view.footer.maybeUpdateFooter, self.ui.view.footer) end
        self.state:saveAccount(value)
    end
end

local function queueIndex(value, op)
    for index, candidate in ipairs(value.queue) do if candidate == op then return index end end
end

local function deferBlocked(plugin, value, index, op, reason, conflict)
    op.blockedReason = reason
    if conflict then op.conflict = true end
    table.remove(value.queue, index)
    value.queue[#value.queue + 1] = op
    value.lastError = reason
    plugin.state:saveAccount(value)
end

function Read:flush(manual)
    if self.busy then return false end
    local credential, account = self:credentials()
    if not credential then return false, "Pair this Kindle in Read Sync settings." end
    local value = self.state:account(account)
    if not manual and value.nextRetryAt > nowMs() then return false end
    if not Network:isOnline() then
        value.lastError = "Offline; "..tostring(#value.queue).." change(s) queued."
        self.state:saveAccount(value)
        return false
    end
    self.busy = true
    local ok, message = true, nil
    local snapshot = {}
    for index, op in ipairs(value.queue) do snapshot[index] = op end
    for _, op in ipairs(snapshot) do
        local index = queueIndex(value, op)
        if index then
        if op.account ~= account then
            ok, message = false, "Account binding mismatch; nothing was sent."
            break
        end
        if op.conflict or op.blockedReason then
            ok = false
            message = op.blockedReason or "Resolve the sync conflict before retrying."
        else
        if op.kind == "download" then
            local downloaded, status, err = self:download(op, account, credential)
            if downloaded then
                self.state:removeOperation(account, op)
            else
                ok, message = false, err or "Download did not complete; the operation was kept."
                if status == 401 then
                    self.state:setStatus(account, "Pair again in Read Sync settings.", 900000)
                    break
                elseif not status or status >= 500 then
                    self.state:setStatus(account, "Download unavailable; will retry after reconnect.")
                    break
                elseif status >= 400 and status < 500 then
                    deferBlocked(self, value, index, op, message, status == 409 or op.conflict == true)
                else
                    self.state:setStatus(account, "Download unavailable; will retry.")
                    break
                end
            end
        else
            local body
            if op.kind == "progress" then
                body = {action="push", id=op.id, progress=op.progress, page=op.page,
                    location=op.location, baseUpdatedAt=op.baseUpdatedAt, updatedAt=op.updatedAt}
            elseif op.kind == "highlight" then
                body = {action="push", id=op.id, highlights={op.mark}}
            else
                ok, message = false, "Unknown queued operation; nothing was sent."
                deferBlocked(self, value, index, op, message, false)
                break
            end
            local sent, result = pcall(request, credential, "/v1/kindle/sync", body)
            if not sent then
                self.state:setStatus(account, "Sync unavailable; will retry after reconnect.")
                ok, message = false, "Sync unavailable; queued changes were kept."
                break
            end
            if result.status == 200 and result.body and not result.body.error then
                if op.kind == "progress" then
                    local record = value.progress[op.id] or {}
                    record.baseUpdatedAt = result.body.updatedAt or op.updatedAt
                    record["local"] = {progress=op.progress, page=op.page, location=op.location}
                    if record.updatedAt == op.updatedAt then record.dirty = false end
                    record.conflict = nil
                    value.progress[op.id] = record
                elseif op.kind == "highlight" then
                    local mark = result.body.marks and result.body.marks[1]
                    if mark and mark.status ~= "stale" then
                        value.highlights[Highlights.shadowKey(op.id, op.mark.markId)] = {
                            updatedAt=mark.updatedAt, deleted=mark.deleted==true, data=mark.data}
                    end
                end
                self.state:removeOperation(account, op)
            elseif result.status == 409 then
                ok, message = false, "A newer sync exists; resolve it from Blocked operations."
                op.remoteConflict = result.body and result.body.conflict or nil
                deferBlocked(self, value, index, op, message, true)
                if op.kind == "progress" and self.current and self.current.id == op.id then
                    self:showProgressConflict(op.remoteConflict, account)
                end
            elseif result.status == 401 then
                self.state:setStatus(account, "Pair again in Read Sync settings.", 900000)
                ok, message = false, "Pair again; queued changes were kept."
                break
            elseif result.status >= 400 and result.status < 500 then
                ok = false
                message = result.body and result.body.error or "Sync rejected this operation; it was kept."
                deferBlocked(self, value, index, op, message, false)
            else
                self.state:setStatus(account, "Sync unavailable; will retry after reconnect.")
                ok, message = false, "Sync did not complete; queued changes were kept."
                break
            end
        end
        end
        end
    end
    if ok then self.state:setStatus(account, "") else
        value.lastError = message or "Some operations are blocked; other changes were processed."
        self.state:saveAccount(value)
    end
    self.busy = false
    return ok, message
end

local function blockedOperations(value)
    local rows = {}
    for _, op in ipairs(value.queue) do
        if op.conflict or op.blockedReason then rows[#rows+1] = op end
    end
    return rows
end

function Read:showBlockedOperations(account)
    local value = self.state:account(account)
    local items = {}
    for _, op in ipairs(blockedOperations(value)) do
        local title = op.book and op.book.title or value.downloads[op.id] and value.downloads[op.id].title or op.id
        items[#items+1] = {text=string.format("%s · %s\n%s", op.kind or "unknown", tostring(title),
            op.blockedReason or "Resolve the sync conflict before retrying."), callback=function()
            self:showOperationResolution(account, op)
        end}
    end
    if #items == 0 then return info("No blocked operations. Other queued changes can retry normally.") end
    Manager:show(Menu:new{title="Blocked operations ("..tostring(#items)..")", item_table=items})
end

function Read:showOperationResolution(account, op)
    local value = self.state:account(account)
    local items = {
        {text="Retry operation", callback=function()
            if not queueIndex(value, op) then return info("This operation is no longer queued.") end
            op.conflict, op.blockedReason, op.remoteConflict = nil, nil, nil
            value.lastError = ""
            self.state:saveAccount(value)
            local ok, message = self:flush(true)
            info(ok and "Operation completed." or (message or "Operation is still queued."))
        end},
    }
    local record = value.downloads[op.id]
    if record and not record.pending and record.account == account
        and lfs.attributes(record.path, "mode") == "file" then
        items[#items+1] = {text="Open downloaded book", callback=function() ReaderUI:showReader(record.path) end}
    end
    if op.kind == "progress" and op.remoteConflict and self.current
        and self.current.id == op.id and self.current.account == account then
        items[#items+1] = {text="Resolve position conflict", callback=function()
            self:showProgressConflict(op.remoteConflict, account)
        end}
    end
    items[#items+1] = {text="Remove local operation", callback=function()
        local dialog
        dialog = ConfirmBox:new{
            text="Remove this blocked local operation? Pending incomplete files may be removed; completed downloads are never deleted.",
            ok_text="Remove operation",
            ok_callback=function()
                Manager:close(dialog)
                local removed, message
                if op.kind == "download" then
                    removed, message = Downloads.discard(self, op, value, account, self.settings.downloadDir)
                else
                    self.state:removeOperation(account, op)
                    removed, message = true, "Blocked local operation removed."
                end
                info(message or (removed and "Operation removed." or "Operation kept."))
            end,
        }
        Manager:show(dialog)
    end}
    Manager:show(Menu:new{title="Blocked Read operation", item_table=items})
end

function Read:refreshDashboard(account, credential)
    if not self:fullAccess() then return self.state:account(account).dashboard end
    if not Network:isOnline() then
        self.state:setStatus(account, "Offline. Connect Wi-Fi and reopen Read dashboard.")
        return self.state:account(account).dashboard
    end
    local body = {action="dashboard"}
    for key, value in pairs(dayRequest()) do body[key] = value end
    local ok, result = pcall(request, credential, "/v1/kindle/sync", body)
    if not ok or result.status ~= 200 or type(result.body) ~= "table" or type(result.body.books) ~= "table" or result.body.error then
        local reason = not ok and "Check Wi-Fi and device clock." or
            (result.status == 401 and "Pair again in Read." or
            (result.status == 403 and "Full pairing required." or "HTTP "..tostring(result.status)))
        self.state:setStatus(account, "Dashboard unavailable. "..reason)
        return self.state:account(account).dashboard
    end
    local value = self.state:account(account)
    value.dashboard = result.body
    self.state:saveAccount(value)
    if self:autoDownloadEnabled(account) then
        for _, book in ipairs(result.body.books or {}) do
            if book.queued and book.article and book.extension == "epub" and not value.downloads[book.id] then
                self.state:enqueue(account, {kind="download", id=book.id, book=book})
            end
        end
    end
    self.state:setStatus(account, "")
    self:flush(false)
    return result.body
end

function Read:download(op, account, credential)
    if not self:fullAccess() then return nil, 403, "Full pairing is required for downloads. Re-pair in Read with full access enabled." end
    local value = self.state:account(account)
    local existing = value.downloads[op.id]
    if existing and existing.account ~= account then
        return Downloads.blocked(self, op, value, "Account binding mismatch; the existing file was left untouched.")
    end
    if existing and existing.pending then
        return Downloads.resume(self, op, value, existing, account, credential, self.settings.downloadDir)
    elseif existing then
        local mode = lfs.attributes(existing.path, "mode")
        if mode == "file" then
            local size, err = verifiedBytes(existing.path, existing.bytes)
            if not size then return Downloads.blocked(self, op, value, "The downloaded file failed verification: "..tostring(err)) end
            return Downloads.acknowledge(op, credential)
        elseif mode then
            return Downloads.blocked(self, op, value, "The downloaded path is invalid; it was left untouched.")
        end
        value.downloads[op.id] = nil
        self.state:saveAccount(value)
    end
    local book = op.book
    if not book and value.dashboard then
        for _, candidate in ipairs(value.dashboard.books or {}) do if candidate.id == op.id then book = candidate end end
    end
    if not book then
        local dashboard = self:refreshDashboard(account, credential)
        for _, candidate in ipairs(dashboard and dashboard.books or {}) do if candidate.id == op.id then book = candidate end end
    end
    if not book then return nil, 404, "Book is no longer available." end
    if not op.manual and (not self:autoDownloadEnabled(account) or not book.queued or not book.article or book.extension ~= "epub") then
        return true
    end
    local directory = self.settings.downloadDir
    if not directory or lfs.attributes(directory, "mode") ~= "directory" then
        return Downloads.blocked(self, op, value, "Choose a download folder in Read sync settings, then retry this operation.")
    end
    local extension = book.extension == "pdf" and "pdf" or book.extension == "txt" and "txt" or "epub"
    local filename = safeStem(book.title).."-read-"..op.id.."-"..account:sub(1, 12).."."..extension
    local final = directory:gsub("/$", "").."/"..filename
    if lfs.attributes(final) or lfs.attributes(final..".readsync") then
        return Downloads.blocked(self, op, value, "A file or download folder with this name already exists; nothing was overwritten.")
    end
    local temporary
    repeat
        self.downloadCounter = self.downloadCounter + 1
        temporary = directory:gsub("/$", "").."/.readsync-"..account:sub(1, 12).."-"..op.id.."-"..tostring(nowMs()).."-"..tostring(self.downloadCounter)..".tmp"
    until not lfs.attributes(temporary)
    local downloaded, bytes, statusOrErr = downloadFile(credential, op.id, temporary)
    if downloaded ~= true then return nil, bytes, statusOrErr end
    -- Prefer a same-directory hard link; FAT uses the verified folder fallback.
    local linked, linkErr = false, nil
    if type(lfs.link) == "function" then
        local called, result, err = pcall(lfs.link, temporary, final)
        linked = called and result or false
        linkErr = called and err or result
    end
    if not linked then
        return Downloads.publish(self, {op=op, value=value, account=account, credential=credential,
            book=book, directory=directory, temporary=temporary, bytes=bytes, final=final,
            extension=extension, skipLink=true, linkErr=linkErr})
    end
    local size, err = verifiedBytes(final, bytes)
    if not size then
        value.downloads[op.id] = {account=account, path=final, source=temporary, bytes=bytes,
            title=book.title, extension=extension, pending=true, ownedFinal=true}
        self.state:saveAccount(value)
        return Downloads.blocked(self, op, value, "The published file failed verification: "..tostring(err))
    end
    os.remove(temporary)
    value.downloads[op.id] = {account=account, path=final, title=book.title,
        extension=extension, bytes=bytes, downloadedAt=nowMs()}
    if not self.state:saveAccount(value) then return nil, 409, "The file is complete but its download state could not be saved." end
    return Downloads.acknowledge(op, credential)
end

-- Menu rows can outlive a download. Resolve the account and file again at tap time.
function Read:localBookPath(account, id)
    local record = self.state:account(account).downloads[id]
    if not record or record.pending or record.account ~= account or type(record.path) ~= "string" then return end
    local bytes = verifiedBytes(record.path, record.bytes)
    if bytes and bytes > 0 then return record.path end
end

function Read:openLocalBook(account, id)
    Manager:nextTick(function()
        local _, current = self:credentials()
        if current ~= account or not self:fullAccess() then return info("Pairing changed. Reopen the Read dashboard.") end
        local path = self:localBookPath(account, id)
        if not path then return info("The local file is unavailable. Check Downloaded and retry.") end
        if self.bookMenu then Manager:close(self.bookMenu); self.bookMenu = nil end
        if self.dashboardMenu then Manager:close(self.dashboardMenu); self.dashboardMenu = nil end
        ReaderUI:showReader(path)
    end)
end

function Read:manualDownload(book, expectedAccount)
    local credential, account = self:credentials()
    if not credential then return info("Pair this Kindle in Read Sync settings.") end
    if expectedAccount and expectedAccount ~= account then return info("Pairing changed. Reopen the Read dashboard.") end
    if not self:fullAccess() then return info("Downloads require full pairing. Re-pair in Read with full access enabled; original progress sync remains available.") end
    if self:localBookPath(account, book.id) then return self:openLocalBook(account, book.id) end
    local queued, err = self.state:enqueue(account, {kind="download", id=book.id, book=book, manual=true})
    if not queued then return info(err) end
    local _, message = self:flush(true)
    -- Acknowledgement can fail after the file is already safely published.
    if not self:localBookPath(account, book.id) then return info(message or "Download queued; sync when online.") end
    if not book.article then return info("Download complete.") end
    if self.settings.autoOpenArticles then return self:openLocalBook(account, book.id) end
    Manager:show(ConfirmBox:new{
        text="Download complete.\n\n"..tostring(book.title or "Article"),
        ok_text="Read now", cancel_text="Later",
        ok_callback=function() self:openLocalBook(account, book.id) end,
    })
end

function Read:exchange(push)
    local credential, account = self:credentials()
    if not credential then return "Pair in Read and copy readsync.json into koreader/settings/." end
    local identity = self:identity(account)
    if not identity then return "Download from a Read shelf using Use server filenames or the Read dashboard." end
    self.current = identity
    self:prepareHighlights(account)
    if not push then
        local ok, result = pcall(request, credential, "/v1/kindle/sync", {action="pull", id=identity.id, includeHighlights=self:fullAccess()})
        if not ok or result.status ~= 200 then
            return result and result.status == 401 and "Pair again in Read Sync settings." or "Sync failed. Check Wi-Fi and pairing."
        end
        if type(result.body.progress) == "number" then
            self.state:removeBookOperations(account, identity.id, "progress")
            self:applyPosition(result.body)
            local value = self.state:account(account)
            value.progress[identity.id] = {["local"]=remotePosition(result.body), baseUpdatedAt=result.body.updatedAt or 0,
                updatedAt=result.body.updatedAt or 0, dirty=false}
            self.state:saveAccount(value)
        end
        if self:fullAccess() then self:applyHighlights(result.body.highlights or {}, account) end
        return "Loaded Read position."
    end
    local annotations = self:annotations()
    local batch, count, skipped = {}, 0, 0
    local function sendBatch()
        if #batch == 0 then return true end
        local ok, result = pcall(request, credential, "/v1/kindle/sync", {action="push", id=identity.id, highlights=batch})
        if not ok or result.status ~= 200 then return false end
        local value = self.state:account(account)
        for index, mark in ipairs(batch) do
            local saved = result.body.marks and result.body.marks[index]
            if saved then value.highlights[Highlights.shadowKey(identity.id, mark.markId)] = {
                updatedAt=saved.updatedAt, deleted=saved.deleted==true, data=saved.data} end
        end
        self.state:saveAccount(value)
        batch = {}
        return true
    end
    for _, item in ipairs(annotations) do
        local mark = Highlights.mark(item)
        if mark then
            Highlights.ensureId(item, account, mark)
            local value = self.state:account(account)
            local shadow = value.highlights[Highlights.shadowKey(identity.id, mark.markId)] or {}
            mark.baseUpdatedAt = shadow.updatedAt or 0
            mark.updatedAt = nowMs()
            batch[#batch+1] = mark
            count = count + 1
            if #batch == 25 and not sendBatch() then return "Sync failed. Check Wi-Fi and pairing." end
        elseif item.drawer then
            skipped = skipped + 1
        end
    end
    if not sendBatch() then return "Sync failed. Check Wi-Fi and pairing." end
    local position = self:position()
    local ok, result = pcall(request, credential, "/v1/kindle/sync", {action="push", id=identity.id,
        progress=position.progress, page=position.page, location=position.location})
    if not ok or result.status ~= 200 then return "Sync failed. Check Wi-Fi and pairing." end
    return "Position sent. Highlights submitted: "..count..". Skipped: "..skipped.."."
end

function Read:statusText(value)
    if value.lastError and value.lastError ~= "" then return value.lastError.." Queue: "..tostring(#value.queue) end
    if value.lastSyncAt > 0 then return "Synced "..os.date("%Y-%m-%d %H:%M", math.floor(value.lastSyncAt/1000)).." · Queue: "..tostring(#value.queue) end
    return "Not synced yet · Queue: "..tostring(#value.queue)
end

-- KOReader's json.null is a function, so server nulls are not nil.
local function progressPercent(book)
    local progress = type(book.progress) == "table" and book.progress.progress
    if type(progress) ~= "number" or progress ~= progress or progress < 0 or progress > 1 then return nil end
    return math.floor(progress*100+0.5)
end

local function listOf(value) return type(value) == "table" and value or {} end

function Read:showBookList(mode, account)
    local value = self.state:account(account)
    local dashboard = type(value.dashboard) == "table" and value.dashboard or {books={}, continue={}}
    local continue = {}
    for _, id in ipairs(listOf(dashboard.continue)) do continue[id] = true end
    local items = {}
    if mode == "inbox" then
        items[#items+1] = {text="Download all queued articles", callback=function()
            for _, book in ipairs(listOf(dashboard.books)) do
                if type(book) == "table" and book.queued and book.article then self.state:enqueue(account, {kind="download", id=book.id, book=book, manual=true}) end
            end
            self:flush(true)
        end}
    end
    for _, book in ipairs(listOf(dashboard.books)) do
        local record = type(book) == "table" and value.downloads[book.id]
        local include = type(book) == "table" and (mode == "library" or mode == "inbox" and book.queued
            or mode == "continue" and continue[book.id] or mode == "downloaded" and record)
        if include then
            local percent = progressPercent(book)
            local progress = percent and string.format(" · %d%%", percent) or ""
            local state = record and " · downloaded" or book.queued and " · inbox" or ""
            items[#items+1] = {text=tostring(book.title)..progress..state, callback=function()
                self:manualDownload(book, account)
            end}
        end
    end
    if #items == 0 then items[1] = {text="Nothing here yet"} end
    self.bookMenu = Menu:new{title=({continue="Continue reading",inbox="Article inbox",library="Read library",downloaded="Downloaded"})[mode] or "Read", item_table=items}
    Manager:show(self.bookMenu)
end

function Read:showDashboard()
    local credential, account = self:credentials()
    if not credential then return info("Pair in Read Sync settings, then copy readsync.json to koreader/settings/.") end
    if not self:fullAccess() then
        return info("Core pairing keeps original progress and highlight import only. Re-pair in Read with full access enabled for the dashboard and downloads.")
    end
    local value = self.state:account(account)
    local dashboard = self:refreshDashboard(account, credential) or value.dashboard
    if type(dashboard) ~= "table" then return info(self:statusText(value)) end
    local today = type(dashboard.today) == "table" and dashboard.today or nil
    local function count(list) return type(list) == "table" and #list or 0 end
    local seconds = tonumber(today and today.seconds) or 0
    if self.ui.statistics and self.ui.statistics.getTodayBookStats then
        local ok, localSeconds = pcall(self.ui.statistics.getTodayBookStats, self.ui.statistics)
        if ok then seconds = math.max(seconds, tonumber(localSeconds) or 0) end
    end
    local highlights = tonumber(today and today.highlights) or 0
    if not today then highlights = Highlights.todayCount(self:annotations()) end
    local downloaded = 0
    for _ in pairs(value.downloads) do downloaded = downloaded + 1 end
    local items = {
        {text="Sync: "..self:statusText(value), callback=function() self:flush(true) end},
        {text=string.format("Today: %s · %d highlights", duration(seconds), highlights)},
        {text="Continue reading ("..tostring(count(dashboard.continue))..")", callback=function() self:showBookList("continue", account) end},
        {text="Article inbox ("..tostring(dashboard.inbox or 0)..")", callback=function() self:showBookList("inbox", account) end},
        {text="Library ("..tostring(count(dashboard.books))..")", callback=function() self:showBookList("library", account) end},
        {text="Downloaded ("..tostring(downloaded)..")", callback=function() self:showBookList("downloaded", account) end},
        {text="Manual sync", callback=function()
            local ok, message = self:flush(true)
            info(ok and "Sync complete." or (message or "Sync will retry when online."))
        end},
        {text="Settings", callback=function() Manager:show(Menu:new{title="Read sync settings", item_table=self:settingsItems()}) end},
    }
    local blocked = #blockedOperations(value)
    if blocked > 0 then
        items[#items+1] = {text="Blocked operations ("..tostring(blocked)..")", callback=function()
            self:showBlockedOperations(account)
        end}
    end
    self.dashboardMenu = Menu:new{title="Read", item_table=items}
    Manager:show(self.dashboardMenu)
end

function Read:chooseFolder(callback)
    DownloadMgr:new{title="Choose Read download folder", onConfirm=function(path)
        self.settings.downloadDir = path
        self.state:saveSettings()
        if callback then callback(path) end
    end}:chooseDir(self.settings.downloadDir)
end

function Read:toggleAutomaticDownloads()
    local credential, account = self:credentials()
    if not credential then return info("Pair this Kindle in Read Sync settings.") end
    if not self:fullAccess() then return info("Automatic downloads require full pairing. Re-pair in Read with full access enabled; original progress sync remains available.") end
    if self:autoDownloadEnabled(account) then
        self.settings.autoDownload = false
        self.settings.downloadAccount = nil
        self.state:saveSettings()
        return
    end
    Manager:show(ConfirmBox:new{
        text="Allow Read to create new EPUB files in a folder you choose for this paired account? Downloads run only when this device is already online. Existing files are never overwritten.",
        ok_text="Choose folder",
        ok_callback=function()
            self:chooseFolder(function()
                local currentCredential, currentAccount = self:credentials()
                if not currentCredential or currentAccount ~= account or not self:fullAccess() then
                    return info("The account or pairing scope changed; confirm automatic downloads again with a full pair.")
                end
                self.settings.autoDownload = true
                self.settings.downloadAccount = account
                self.state:saveSettings()
                if Network:isOnline() then self:refreshDashboard(account, currentCredential) end
            end)
        end,
    })
end

function Read:settingsItems()
    return {
        {text_func=function()
            local _, account = self:credentials()
            return "Automatic article downloads: "..(account and self:autoDownloadEnabled(account) and "on" or "off")
        end,
            callback=function() self:toggleAutomaticDownloads() end, keep_menu_open=true},
        {text="Choose download folder", callback=function() self:chooseFolder() end, keep_menu_open=true},
        {text_func=function() return "Auto-open articles after manual download: "..(self.settings.autoOpenArticles and "on" or "off") end,
            callback=function()
                self.settings.autoOpenArticles = not self.settings.autoOpenArticles
                if not self.state:saveSettings() then
                    self.settings.autoOpenArticles = not self.settings.autoOpenArticles
                    info("Could not save the auto-open setting.")
                end
            end, keep_menu_open=true},
        {text_func=function() return "Automatic progress sync: "..(self.settings.autoProgress and "on" or "off") end,
            callback=function()
                self.settings.autoProgress = not self.settings.autoProgress
                self.state:saveSettings()
            end, keep_menu_open=true},
        {text_func=function() return "KOReader highlight sync: "..(self.settings.autoHighlights and "on" or "off") end,
            callback=function()
                self.settings.autoHighlights = not self.settings.autoHighlights
                self.state:saveSettings()
            end, keep_menu_open=true},
        {text="Download queued articles now", callback=function()
            local credential, account = self:credentials()
            if not credential then return info("Pair this Kindle first.") end
            if not self:fullAccess() then return info("Downloads require full pairing. Re-pair in Read with full access enabled.") end
            local dashboard = self:refreshDashboard(account, credential)
            for _, book in ipairs(dashboard and dashboard.books or {}) do
                if book.queued and book.article then self.state:enqueue(account, {kind="download", id=book.id, book=book, manual=true}) end
            end
            self:flush(true)
        end},
        {text="Blocked operations and resolution", callback=function()
            local credential, account = self:credentials()
            if not credential then return info("Pair this Kindle first.") end
            self:showBlockedOperations(account)
        end, keep_menu_open=true},
        {text="Retry offline queue", callback=function() self:flush(true) end, keep_menu_open=true},
        {text="Pairing and privacy help", callback=function()
            info("Pair in web Settings → Sync. The credential stays in readsync.json. Queue files contain only an account hash. OPDS remains separate and read-only. Automatic work never turns on Wi-Fi.")
        end},
    }
end

function Read:addToMainMenu(menuItems)
    menuItems.readsync = {text="Read sync", sub_item_table={
        {text="Read dashboard", callback=function() self:showDashboard() end},
        {text="Sync now", callback=function() self:flush(true) end},
        {text="Settings", sub_item_table=self:settingsItems()},
        {text="Load position from Read", enabled_func=function() return self.ui.document ~= nil end,
            callback=function()
                local ok, message = pcall(self.exchange, self, false)
                info(ok and message or "Sync failed. Check pairing, file and Wi-Fi.")
            end},
        {text="Overwrite Read position and send highlights", enabled_func=function() return self.ui.document ~= nil end,
            callback=function()
                local ok, message = pcall(self.exchange, self, true)
                info(ok and message or "Sync failed. Check pairing, file and Wi-Fi.")
            end},
    }}
end

function Read:onReaderReady()
    local credential, account = self:credentials()
    self.current = credential and self:identity(account) or nil
    if self.current and self:automaticAllowed() then
        self:schedulePeriodic()
        if self.settings.autoProgress or self.settings.autoHighlights then
            Manager:nextTick(function()
                if self.current and Network:isOnline() then self:checkOpen(account, credential) end
            end)
        end
    end
end

function Read:onPageUpdate()
    self:markPositionDirty()
end

function Read:onPosUpdate()
    self:markPositionDirty()
end

function Read:onCloseDocument()
    if self.current and self:automaticAllowed() then
        local credential, account = self:credentials()
        if credential and self.current.account == account then
            if self.settings.autoProgress then self:queueProgress(account) end
            self:flush(false)
        end
    end
    if self.progressScheduled then Manager:unschedule(self.progressTask) end
    if self.periodicScheduled then Manager:unschedule(self.periodicTask) end
    self.progressScheduled, self.periodicScheduled = false, false
    self.current = nil
end

function Read:onNetworkConnected()
    if not Network:isOnline() then return end
    Manager:nextTick(function()
        local credential, account = self:credentials()
        if not credential then return end
        self:flush(false)
        if self:autoDownloadEnabled(account) then self:refreshDashboard(account, credential) end
    end)
end

function Read:onCloseWidget()
    if self.progressScheduled then Manager:unschedule(self.progressTask) end
    if self.periodicScheduled then Manager:unschedule(self.periodicTask) end
    self.progressScheduled, self.periodicScheduled = false, false
end

-- Exported only for the mocked compatibility tests; KOReader uses the plugin table.
Read._test = {hostnameMatch=hostnameMatch, safeStem=safeStem, request=request, downloadFile=downloadFile}
return Read
