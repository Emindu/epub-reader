local Widget = require("ui/widget/container/widgetcontainer")
local Manager = require("ui/uimanager")
local Info = require("ui/widget/infomessage")
local ConfirmBox = require("ui/widget/confirmbox")
local ButtonDialog = require("ui/widget/buttondialog")
local Menu = require("ui/widget/menu")
local InputDialog = require("ui/widget/inputdialog")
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
local sha256 = require("ffi/sha2").sha256

local Read = Widget:extend{name="readsync", is_doc_only=false}
local HOST = "read-sync-82386277894.asia-south1.run.app"
local CAFile
local MAX_JSON = 4 * 1024 * 1024
local MAX_DOWNLOAD = 128 * 1024 * 1024
-- Longest time one page can count for, as in KOReader's own statistics.
local MAX_PAGE_MS = 120000
local KEEP_READING_MS = 90 * 86400000
-- With nothing else to send, report the Kindle's status at most this often.
local STATUS_MS = 300000
local lastStatusAt = 0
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
    socketutil:set_timeout(options.blockTimeout or 10, options.timeout or 45)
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

-- Returns true and the size, or nil, the HTTP status, a message and the server's own words.
local function fetchFile(credential, body, temporary, options)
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
    options.sink = sink
    local ok, result = pcall(request, credential, "/v1/kindle/download", body, options)
    if ok and result.status == 200 then pcall(require("ffi/util").fsyncOpenedFile, file) end
    file:close()
    if not ok then
        os.remove(temporary)
        return nil, nil, "Secure download failed"
    end
    if result.status ~= 200 then
        local reply = io.open(temporary, "rb")
        local okJson, decoded = pcall(json.decode, reply and reply:read(4096) or "")
        if reply then reply:close() end
        os.remove(temporary)
        local said = okJson and type(decoded) == "table" and type(decoded.error) == "string" and decoded.error or nil
        return nil, result.status, "Download failed; the queued request was kept.", said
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

local function downloadFile(credential, id, temporary, images)
    -- The server collects the pictures before it sends the first byte.
    return fetchFile(credential, {id=id, images=images or nil}, temporary,
        {blockTimeout=images and 60 or nil, timeout=images and 240 or 120})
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
            self:queueReading(account)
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

-- KOReader decodes a JSON null as a function, so check types and never just nil.
local function remotePosition(body)
    return {progress=type(body.progress) == "number" and body.progress or 0,
        page=type(body.page) == "number" and body.page or nil,
        location=type(body.location) == "string" and body.location or nil}
end

local function samePosition(a, b)
    return math.abs((a.progress or 0)-(b.progress or 0)) < 0.0001
        and (a.page == b.page) and (a.location == b.location)
end

-- The same spot, allowing for how differently Read and KOReader count pages: a
-- position from Read has no KOReader location and never matches to the decimal.
function Read:samePlace(a, b)
    if a.page and b.page then return a.page == b.page end
    if a.location and a.location == b.location then return true end
    local document = self.ui.document
    local pages = document and type(document.info) == "table" and tonumber(document.info.number_of_pages) or 0
    local margin = pages > 0 and math.min(0.1, 1.01/pages) or 0
    return math.abs((a.progress or 0)-(b.progress or 0)) <= math.max(0.005, margin)
end

-- A new revision in Read is not always a new position: the apps save the position
-- they received from this Kindle again. Only a real move elsewhere needs a question.
function Read:remoteUnmoved(record, remote, position)
    if type(remote.progress) ~= "number" then return true end
    local known = record.synced or (not record.dirty and record["local"] and record["local"].progress)
    if type(known) == "number" and math.abs(known-remote.progress) < 0.0005 then return true end
    return self:samePlace(remotePosition(remote), position)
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
        location=position.location, updatedAt=updatedAt, finished=record.finished,
        baseUpdatedAt=baseUpdatedAt or record.baseUpdatedAt or 0}
    if force then
        record.dismissed = nil
    elseif record.dismissed then
        -- The user postponed this conflict. Keep the position here without asking again.
        op.conflict, op.blockedReason = true, "Resolve the sync conflict before retrying."
        op.remoteConflict = record.remoteConflict
    end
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
    local position = self:position()
    -- Opening a book also reports its page; that is not a move.
    if not record.dirty and samePosition(record["local"] or {}, position) then return end
    if not record.dirty and not record.synced and record["local"] then record.synced = record["local"].progress end
    record["local"] = position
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
    if not self.settings.autoProgress and not self.settings.autoHighlights and not self.settings.autoReading then return end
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
    if self.conflictDialog then return end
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
    local function percent(position) return math.floor((position.progress or 0)*100+0.5) end
    local dialog
    local function postpone()
        self.conflictDialog = nil
        record.dismissed = remote.updatedAt or 0
        record.remoteConflict = remote
        self.state:saveAccount(value)
    end
    dialog = ButtonDialog:new{
        title=string.format("Read progress conflict\n\nRead: %d%%\nThis Kindle: %d%%\n\nWhich position do you want to keep?",
            percent(remotePosition(remote)), percent(localPosition)),
        title_align="center",
        tap_close_callback=postpone,
        buttons={
            {{
                text="Use Read", callback=function()
                    self.conflictDialog = nil
                    Manager:close(dialog)
                    if not self.current or self.current.id ~= id then return end
                    self.state:removeBookOperations(account, id, "progress")
                    self:applyPosition(remote)
                    value.progress[id] = {["local"]=remotePosition(remote), baseUpdatedAt=remote.updatedAt or 0,
                        updatedAt=remote.updatedAt or 0, dirty=false, synced=remotePosition(remote).progress, done=type(remote.finishedAt) == "number"}
                    self.state:saveAccount(value)
                end,
            },{
                text="Keep Kindle", callback=function()
                    self.conflictDialog = nil
                    Manager:close(dialog)
                    if not self.current or self.current.id ~= id then return end
                    record.conflict = nil
                    record.synced = remotePosition(remote).progress
                    self:queueProgress(account, remote.updatedAt or 0, true)
                    self:flush(true)
                end,
            }},
            {{text="Not now", callback=function()
                Manager:close(dialog)
                postpone()
            end}},
        },
    }
    self.conflictDialog = dialog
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
    local status = self:deviceStatus(account)
    local ok, result = pcall(request, credential, "/v1/kindle/sync", {action="pull", id=id,
        includeHighlights=true, status=status})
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
    if status then lastStatusAt = nowMs() end
    local body = result.body
    if self.settings.autoProgress then
        local record = value.progress[id] or {baseUpdatedAt=0, updatedAt=0, dirty=false}
        if record.finished == nil then record.done = type(body.finishedAt) == "number" end
        if type(body.progress) == "number" then
            local remote = remotePosition(body)
            local localPosition = self:position()
            if (body.updatedAt or 0) == (record.baseUpdatedAt or 0) or self:remoteUnmoved(record, body, localPosition) then
                -- Nothing moved elsewhere. Drop any conflict left over from an echo and
                -- send reading done here since the last sync.
                local pending = record.dirty or record.finished ~= nil
                self.state:removeBookOperations(account, id, "progress")
                record.baseUpdatedAt = body.updatedAt or 0
                record.synced = remote.progress
                record.conflict, record.dismissed, record.remoteConflict = nil, nil, nil
                if not pending then record["local"] = localPosition end
                value.progress[id] = record
                self.state:saveAccount(value)
                if pending then self:queueProgress(account, nil, true) end
            elseif record.dismissed ~= body.updatedAt then
                self:showProgressConflict(body, account)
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

-- Reading time: the gap between page turns, capped so an abandoned page counts little.
function Read:trackReading()
    local last = self.lastActivity
    if not self.current or not self.settings.autoReading or not self:automaticAllowed() then
        self.lastActivity = nil
        return
    end
    -- Not started, or asleep: onReaderReady and onResume start the clock.
    if not last then return end
    local now = nowMs()
    self.lastActivity = now
    if now <= last then return end
    local value = self.state:account(self.current.account)
    local day = os.date("%Y-%m-%d", math.floor(last/1000))
    local key = self.current.id.."|"..day
    local reader = self.ui.paging or self.ui.rolling
    local progress = reader and tonumber(reader:getLastPercent()) or 0
    local entry = value.reading[key]
    if not entry then
        entry = {id=self.current.id, day=day, ms=0, firstAt=last, startProgress=progress}
        value.reading[key] = entry
    end
    local spent = math.min(now-last, MAX_PAGE_MS)
    entry.ms = entry.ms + spent
    entry.lastAt = last + spent
    entry.endProgress = progress
    entry.dirty = true
end

local function blockedOperations(value)
    local rows = {}
    for _, op in ipairs(value.queue) do
        if op.conflict or op.blockedReason then rows[#rows+1] = op end
    end
    return rows
end

function Read:deviceId(value)
    if value.device == "" then
        value.device = sha256(table.concat({value.account, tostring(nowMs()), tostring({}), tostring(math.random())}, "|")):sub(1, 16)
    end
    return value.device
end

-- Battery, storage and the open book, for the Kindle page in Read. Each value is read
-- on its own: a device that cannot report one leaves it out.
function Read:deviceStatus(account)
    if not self.settings.shareStatus or not self:fullAccess() then return nil end
    local value = self.state:account(account)
    local downloads = 0
    for _ in pairs(value.downloads) do downloads = downloads + 1 end
    local status = {device=self:deviceId(value), downloads=downloads, blocked=#blockedOperations(value)}
    local function whole(number)
        number = tonumber(number)
        return number and number >= 0 and number < 1e15 and math.floor(number) or nil
    end
    pcall(function()
        local Device = require("device")
        status.model = type(Device.model) == "string" and Device.model or nil
        local power = Device:getPowerDevice()
        status.battery = whole(power:getCapacity())
        status.charging = power:isCharging() == true
        status.charged = power:isCharged() == true
    end)
    pcall(function()
        local revision = require("version"):getCurrentRevision()
        status.version = type(revision) == "string" and revision:sub(1, 60) or nil
    end)
    pcall(function()
        local disk = util.diskUsage(Storage:getDataDir())
        status.freeBytes, status.totalBytes = whole(disk.available), whole(disk.total)
    end)
    if self.current and self.current.account == account then
        status.book = self.current.id
        pcall(function()
            status.page, status.pages = whole(self.ui:getCurrentPage()), whole(self.ui.document:getPageCount())
        end)
    end
    return status
end

-- Each operation carries the day's total so far, so a repeated send cannot count twice.
function Read:queueReading(account)
    local value = self.state:account(account)
    self:deviceId(value)
    for key, entry in pairs(value.reading) do
        local seconds = math.floor((entry.ms or 0)/1000)
        if entry.dirty and seconds >= 1 then
            local op, err = self.state:enqueue(account, {kind="reading", id=entry.id, day=entry.day, device=value.device,
                seconds=seconds, firstAt=entry.firstAt, lastAt=entry.lastAt, startProgress=entry.startProgress,
                endProgress=entry.endProgress, updatedAt=nowMs()})
            if op then entry.dirty = false else value.lastError = err end
        elseif not entry.dirty and (entry.lastAt or 0) < nowMs() - KEEP_READING_MS then
            value.reading[key] = nil
        end
    end
    self.state:saveAccount(value)
end

-- KOReader's own "finished" mark, or nil when it cannot be read.
function Read:kindleStatus()
    local settings = self.ui.doc_settings
    if not settings or not settings.readSetting then return nil end
    local ok, summary = pcall(settings.readSetting, settings, "summary")
    if not ok then return nil end
    return type(summary) == "table" and summary.status == "complete"
end

-- A book finished through KOReader's own menus is finished in Read too.
function Read:adoptKindleStatus(account)
    if not self.settings.autoProgress then return end
    local status = self:kindleStatus()
    if status == nil or self.statusAtOpen == nil or status == self.statusAtOpen then return end
    self.statusAtOpen = status
    if status ~= self:currentFinished() then self:queueFinished(account, status) end
end

function Read:queueFinished(account, finished)
    local value = self.state:account(account)
    local record = value.progress[self.current.id] or {baseUpdatedAt=0, updatedAt=0, dirty=false}
    record.finished, record.done = finished, finished
    value.progress[self.current.id] = record
    return self:queueProgress(account, nil, true)
end

-- "book" is a dashboard row. The local answer wins until Read has a newer one.
function Read:isFinished(value, book)
    local record = value.progress[book.id]
    local remote = type(book.progress) == "table" and book.progress or {}
    if record and record.done ~= nil and (record.finished ~= nil
        or (record.baseUpdatedAt or 0) >= (tonumber(remote.updatedAt) or 0)) then return record.done end
    return type(remote.finishedAt) == "number"
end

function Read:currentFinished()
    if not self.current then return false end
    local value = self.state:account(self.current.account)
    local record = value.progress[self.current.id]
    if record and record.done ~= nil then return record.done end
    local dashboard = type(value.dashboard) == "table" and value.dashboard or {}
    for _, book in ipairs(type(dashboard.books) == "table" and dashboard.books or {}) do
        if type(book) == "table" and book.id == self.current.id then return self:isFinished(value, book) end
    end
    return false
end

-- Returns true once the change is saved here, even if it still has to be sent.
function Read:markFinished(finished, quiet)
    local credential, account = self:credentials()
    if not credential or not self.current or self.current.account ~= account or not self:automaticAllowed() then
        info("Open a book downloaded from the Read dashboard with full pairing first.")
        return false
    end
    local op, err = self:queueFinished(account, finished)
    if not op then
        info(err or "Could not save this change.")
        return false
    end
    local status = self.ui.status
    if status and status.markBook and self:kindleStatus() == not finished then pcall(status.markBook, status) end
    self.statusAtOpen = self:kindleStatus()
    self:flush(true)
    -- A newer position in Read: its dialog is on screen and must be answered first.
    if op.conflict then return false end
    if not quiet then
        local text = finished and "Marked as finished." or "Marked as unread."
        for _, queued in ipairs(self.state:account(account).queue) do
            if queued == op then text = text.." It will reach Read at the next sync." end
        end
        info(text)
    end
    return true
end

-- The next unfinished article: one already on this Kindle first, then the inbox.
function Read:nextArticle(account)
    local value = self.state:account(account)
    local dashboard = type(value.dashboard) == "table" and value.dashboard or {}
    local waiting
    for _, book in ipairs(type(dashboard.books) == "table" and dashboard.books or {}) do
        if type(book) == "table" and book.article and book.id ~= self.current.id and not self:isFinished(value, book) then
            if self:localBookPath(account, book.id) then return book end
            if not waiting and book.queued and Network:isOnline() then waiting = book end
        end
    end
    return waiting
end

-- Replaces KOReader's end-of-document pop-up for Read downloads only. Any other
-- end-of-document action the user picked in KOReader is left alone.
function Read:hookEndOfBook()
    local status = self.ui.status
    if not status or type(status.onEndOfBook) ~= "function" or status.readsyncHooked then return end
    local original = status.onEndOfBook
    status.readsyncHooked = true
    status.onEndOfBook = function(module, ...)
        local settings = rawget(_G, "G_reader_settings")
        local action = settings and settings:readSetting("end_document_action") or "pop-up"
        if action ~= "pop-up" or not self.current or not self:automaticAllowed() then return original(module, ...) end
        if settings and settings:isTrue("end_document_auto_mark") and not self:currentFinished() then
            if not self:markFinished(true, true) then return end
        end
        self:showEndOfBook(function() original(module) end)
    end
end

function Read:showEndOfBook(more)
    local account = self.current.account
    local finished = self:currentFinished()
    local following = self:nextArticle(account)
    local dialog
    local function button(text, callback)
        return {{text=text, callback=function()
            Manager:close(dialog)
            callback()
        end}}
    end
    local buttons = {button(finished and "Mark as unread" or "Mark as finished", function() self:markFinished(not finished) end)}
    if following then
        buttons[#buttons+1] = button(finished and "Open next article" or "Finish and open next article", function()
            if finished or self:markFinished(true, true) then self:manualDownload(following, account, true) end
        end)
    end
    buttons[#buttons+1] = button("More options", more)
    buttons[#buttons+1] = button("Cancel", function() end)
    dialog = ButtonDialog:new{
        title="You've reached the end."..(following and "\nNext: "..util.fixUtf8(tostring(following.title or "Article"):sub(1, 80), "") or ""),
        title_align="center",
        buttons=buttons,
    }
    Manager:show(dialog)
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
    -- The status travels with the first change, so it costs no request of its own.
    local status = self:deviceStatus(account)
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
                    location=op.location, finished=op.finished, baseUpdatedAt=op.baseUpdatedAt, updatedAt=op.updatedAt}
            elseif op.kind == "highlight" then
                body = {action="push", id=op.id, highlights={op.mark}}
            elseif op.kind == "reading" then
                body = {action="reading", id=op.id, device=op.device, day=op.day, seconds=op.seconds,
                    firstAt=op.firstAt, lastAt=op.lastAt, startProgress=op.startProgress, endProgress=op.endProgress}
            elseif op.kind == "category" then
                body = {action="newCategory", category=op.id, name=op.name}
            elseif op.kind == "filing" then
                body = {action="file", id=op.id, changes=op.changes}
            else
                ok, message = false, "Unknown queued operation; nothing was sent."
                deferBlocked(self, value, index, op, message, false)
                break
            end
            body.status = status
            local sent, result = pcall(request, credential, "/v1/kindle/sync", body)
            if sent and result.status == 409 and op.kind == "progress" then
                local remote = type(result.body) == "table" and result.body.conflict
                local record = value.progress[op.id] or {}
                if type(remote) == "table" and self:remoteUnmoved(record, remote, op) then
                    op.baseUpdatedAt = tonumber(remote.updatedAt) or 0
                    record.baseUpdatedAt, body.baseUpdatedAt = op.baseUpdatedAt, op.baseUpdatedAt
                    sent, result = pcall(request, credential, "/v1/kindle/sync", body)
                end
            end
            if not sent then
                self.state:setStatus(account, "Sync unavailable; will retry after reconnect.")
                ok, message = false, "Sync unavailable; queued changes were kept."
                break
            end
            if result.status < 500 and status then status, lastStatusAt = nil, nowMs() end
            if result.status == 200 and result.body and not result.body.error then
                if op.kind == "progress" then
                    local record = value.progress[op.id] or {}
                    record.baseUpdatedAt = result.body.updatedAt or op.updatedAt
                    record["local"] = {progress=op.progress, page=op.page, location=op.location}
                    if record.updatedAt == op.updatedAt then record.dirty = false end
                    if record.finished == op.finished then record.finished = nil end
                    record.synced = op.progress
                    record.conflict, record.dismissed, record.remoteConflict = nil, nil, nil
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
    -- A failed send above sets nextRetryAt; there is no point in trying again now.
    if status and value.nextRetryAt <= nowMs() and (manual or math.abs(nowMs()-lastStatusAt) >= STATUS_MS) then
        lastStatusAt = nowMs()
        pcall(request, credential, "/v1/kindle/sync", {action="status", status=status})
    end
    self.busy = false
    return ok, message
end

function Read:showBlockedOperations(account)
    local value = self.state:account(account)
    local items = {}
    for _, op in ipairs(blockedOperations(value)) do
        local title = op.book and op.book.title or op.name or op.title or value.downloads[op.id] and value.downloads[op.id].title or op.id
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
                    if op.kind == "progress" and value.progress[op.id] then
                        value.progress[op.id].finished, value.progress[op.id].done = nil, nil
                    end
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
    local body = {action="dashboard", status=self:deviceStatus(account)}
    for key, value in pairs(dayRequest()) do body[key] = value end
    local ok, result = pcall(request, credential, "/v1/kindle/sync", body)
    if not ok or result.status ~= 200 or type(result.body) ~= "table" or type(result.body.books) ~= "table" or result.body.error then
        local reason = not ok and "Check Wi-Fi and device clock." or
            (result.status == 401 and "Pair again in Read." or
            (result.status == 403 and "Full pairing required." or "HTTP "..tostring(result.status)))
        self.state:setStatus(account, "Dashboard unavailable. "..reason)
        return self.state:account(account).dashboard
    end
    if body.status then lastStatusAt = nowMs() end
    local value = self.state:account(account)
    value.dashboard = result.body
    self:applyPendingCategories(value)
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
    local downloaded, bytes, statusOrErr = downloadFile(credential, op.id, temporary,
        self.settings.articleImages and book.article == true)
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

function Read:manualDownload(book, expectedAccount, openAfter)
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
    if openAfter or self.settings.autoOpenArticles then return self:openLocalBook(account, book.id) end
    Manager:show(ConfirmBox:new{
        text="Download complete.\n\n"..tostring(book.title or "Article"),
        ok_text="Read now", cancel_text="Later",
        ok_callback=function() self:openLocalBook(account, book.id) end,
    })
end

-- The daily editions: three papers, one set of top threads and one tech paper. Read's server makes each once,
-- when first asked. The files are plain books beside the library downloads, and the day
-- changes at 4 AM as in Read.
local function currentEdition(kind)
    local now = os.time()
    local day = os.date("%Y-%m-%d", now-4*3600)
    if kind == "threads" then
        return {name="Top Threads", what="today's top threads", day=day, file=day, kept=14}
    elseif kind == "tech" then
        return {name="The Tech Read", what="today's tech paper", day=day, file=day, kept=14}
    end
    local hour = tonumber(os.date("%H", now))
    local index, part = 3, "evening"
    if hour >= 4 and hour < 12 then index, part = 1, "morning"
    elseif hour >= 12 and hour < 18 then index, part = 2, "afternoon" end
    -- The number keeps a day's papers in reading order in the file list.
    return {name="The Daily Read", what="this "..part.."'s paper", day=day, part=part,
        file=day.." "..index.." "..part, kept=42}
end

local function paperTitle()
    return (currentEdition("paper").what:gsub("^t", "T"))
end

local function removeOldEditions(folder, name, kept)
    local found = {}
    for file in lfs.dir(folder) do
        if file:sub(1, #name) == name and file:sub(#name+1):match("^ %d%d%d%d%-%d%d%-%d%d[%w ]*%.epub$") then found[#found+1] = file end
    end
    table.sort(found)
    for index = 1, #found-kept do os.remove(folder.."/"..found[index]) end
end

function Read:openEdition(kind)
    local edition = currentEdition(kind)
    local credential = self:credentials()
    if not credential then return info("Pair this Kindle in Read Sync settings.") end
    if not self:fullAccess() then return info("Daily editions require full pairing. Re-pair in Read with full access enabled.") end
    local directory = self.settings.downloadDir
    if not directory or lfs.attributes(directory, "mode") ~= "directory" then
        return self:chooseFolder(function() self:openEdition(kind) end)
    end
    local folder = directory:gsub("/$", "").."/Read daily"
    local path = folder.."/"..edition.name.." "..edition.file..".epub"
    -- A file only gets this name once it is complete.
    if lfs.attributes(path, "mode") ~= "file" then
        if not Network:isOnline() then return info("Connect to Wi-Fi to get "..edition.what..".") end
        if not lfs.attributes(folder) then lfs.mkdir(folder) end
        if lfs.attributes(folder, "mode") ~= "directory" then return info("Could not create the folder "..folder..".") end
        local wait = Info:new{text="Getting "..edition.what..". The first time this can take a minute."}
        Manager:show(wait)
        Manager:forceRePaint()
        local temporary = folder.."/.readsync-"..kind..".tmp"
        local fetched, status, message, said = fetchFile(credential, {edition=kind, day=edition.day, part=edition.part}, temporary, {blockTimeout=120, timeout=180})
        Manager:close(wait)
        if not fetched then
            return info(said or (status == 401 and "Pair again in Read.") or (status and "Could not get "..edition.what..". HTTP "..tostring(status))
                or tostring(message or "Check Wi-Fi and try again."))
        end
        local renamed, err = os.rename(temporary, path)
        if not renamed then
            os.remove(temporary)
            return info("Could not save "..edition.what..": "..tostring(err or ""))
        end
        pcall(removeOldEditions, folder, edition.name, edition.kept)
    end
    Manager:nextTick(function()
        if self.dashboardMenu then Manager:close(self.dashboardMenu); self.dashboardMenu = nil end
        ReaderUI:showReader(path)
    end)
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
                updatedAt=result.body.updatedAt or 0, dirty=false, synced=result.body.progress}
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

-- Categories are named in Read or here, and are the same in both. The dashboard brings
-- them; a server that does not know them sends none, and then nothing about them shows.
local function categoriesOf(dashboard)
    return type(dashboard) == "table" and type(dashboard.categories) == "table" and dashboard.categories or nil
end

local function inCategory(book, id)
    for _, known in ipairs(listOf(book.categories)) do if known == id then return true end end
    return false
end

-- Show a change in the saved dashboard at once; the queue carries it to Read.
local function applyFiling(dashboard, id, changes, shownRow)
    local rows = {}
    for _, book in ipairs(listOf(dashboard.books)) do
        if type(book) == "table" and book.id == id then rows[#rows+1] = book end
    end
    if shownRow and shownRow ~= rows[1] then rows[#rows+1] = shownRow end
    if #rows == 0 then return end
    local before, after = {}, {}
    for _, category in ipairs(categoriesOf(dashboard) or {}) do
        local was, now = inCategory(rows[1], category.id), changes[category.id]
        if now == nil then now = was end
        if was then before[#before+1] = category.id end
        if now then after[#after+1] = category.id end
        if was ~= now then category.count = math.max(0, (tonumber(category.count) or 0) + (now and 1 or -1)) end
    end
    if (#before == 0) ~= (#after == 0) then
        dashboard.unfiled = math.max(0, (tonumber(dashboard.unfiled) or 0) + (#after == 0 and 1 or -1))
    end
    for _, book in ipairs(rows) do
        book.categories = {}
        for index, category in ipairs(after) do book.categories[index] = category end
    end
end

local function addCategory(dashboard, id, name)
    local categories = categoriesOf(dashboard)
    for _, category in ipairs(categories) do if category.id == id then return end end
    categories[#categories+1] = {id=id, name=name, count=0}
    table.sort(categories, function(a, b) return tostring(a.name):lower() < tostring(b.name):lower() end)
end

-- A fresh dashboard does not know the changes still waiting in the queue.
function Read:applyPendingCategories(value)
    if not categoriesOf(value.dashboard) then return end
    for _, op in ipairs(value.queue) do
        if op.kind == "category" then addCategory(value.dashboard, op.id, op.name) end
    end
    for _, op in ipairs(value.queue) do
        if op.kind == "filing" and type(op.changes) == "table" then applyFiling(value.dashboard, op.id, op.changes) end
    end
end

function Read:setCategory(account, book, id, on)
    local value = self.state:account(account)
    local changes = {}
    for _, op in ipairs(value.queue) do
        if op.kind == "filing" and op.id == book.id then
            for known, state in pairs(listOf(op.changes)) do changes[known] = state end
        end
    end
    changes[id] = on
    local queued, err = self.state:enqueue(account, {kind="filing", id=book.id, title=book.title, changes=changes})
    if not queued then info(err) return false end
    applyFiling(value.dashboard, book.id, {[id]=on}, book)
    self.state:saveAccount(value)
    return true
end

function Read:newCategory(account, done)
    local dialog
    local function create()
        local name = util.fixUtf8(tostring(dialog:getInputText() or ""), ""):gsub("%s+", " "):gsub("^ ", ""):gsub(" $", "")
        if name == "" then return end
        if #name > 60 then return info("Please use a shorter name.") end
        local value = self.state:account(account)
        local categories = categoriesOf(value.dashboard)
        Manager:close(dialog)
        if not categories then return end
        for _, category in ipairs(categories) do
            if tostring(category.name):lower() == name:lower() then return done(category.id) end
        end
        local id = sha256(table.concat({account, name, tostring(nowMs()), tostring({}), tostring(math.random())}, "|")):sub(1, 32)
        local queued, err = self.state:enqueue(account, {kind="category", id=id, name=name})
        if not queued then return info(err) end
        addCategory(value.dashboard, id, name)
        self.state:saveAccount(value)
        done(id)
    end
    dialog = InputDialog:new{title="New category", input_hint="Category name", buttons={{
        {text="Cancel", id="close", callback=function() Manager:close(dialog) end},
        {text="Create", is_enter_default=true, callback=create},
    }}}
    Manager:show(dialog)
    if dialog.onShowKeyboard then dialog:onShowKeyboard() end
end

-- Tick the categories one document belongs in. Sent when the list closes, not at each tick.
function Read:chooseCategories(book, account)
    local value = self.state:account(account)
    if not categoriesOf(value.dashboard) then return info("Open Read dashboard on Wi-Fi first to load your categories.") end
    local menu, changed
    local function rows()
        local items = {}
        for _, category in ipairs(categoriesOf(value.dashboard) or {}) do
            local on = inCategory(book, category.id)
            items[#items+1] = {text=(on and "✓ " or "□ ")..tostring(category.name), callback=function()
                if self:setCategory(account, book, category.id, not on) then
                    changed = true
                    menu:switchItemTable(nil, rows(), -1)
                end
            end}
        end
        items[#items+1] = {text="New category", callback=function()
            self:newCategory(account, function(id)
                if self:setCategory(account, book, id, true) then
                    changed = true
                    menu:switchItemTable(nil, rows(), -1)
                end
            end)
        end}
        return items
    end
    menu = Menu:new{title="Categories", subtitle=tostring(book.title or "Document"), item_table=rows(),
        -- Menu runs close_callback after every tap as well; only a real close should sync.
        onMenuSelect=function(_, item) item.callback() return true end,
        close_callback=function() if changed then changed = nil self:flush(false) end end}
    self.categoryMenu = menu
    Manager:show(menu)
end

function Read:showCategories(account)
    local dashboard = self.state:account(account).dashboard
    local items = {}
    for _, category in ipairs(categoriesOf(dashboard) or {}) do
        items[#items+1] = {text=string.format("%s (%d)", tostring(category.name), tonumber(category.count) or 0),
            callback=function() self:showBookList("category", account, category) end}
    end
    if #items > 0 then
        items[#items+1] = {text=string.format("Not in a category (%d)", tonumber(dashboard.unfiled) or 0),
            callback=function() self:showBookList("category", account, {id="none", name="Not in a category", count=dashboard.unfiled}) end}
    end
    items[#items+1] = {text="New category", callback=function()
        self:newCategory(account, function()
            self:flush(false)
            if self.categoriesMenu then Manager:close(self.categoriesMenu) end
            self:showCategories(account)
        end)
    end}
    items[#items+1] = {text="How to add documents", callback=function()
        info("In any Read list, press and hold a document to choose its categories. You can also add many at once in Read on the web.")
    end}
    self.categoriesMenu = Menu:new{title="Categories", item_table=items}
    Manager:show(self.categoriesMenu)
end

-- The saved dashboard holds up to 100 documents. When a category has more than are here,
-- ask Read for the rest; offline, show what there is.
function Read:categoryBooks(account, category)
    local value = self.state:account(account)
    local books = {}
    for _, book in ipairs(listOf(value.dashboard and value.dashboard.books)) do
        if type(book) == "table" and (category.id == "none" and #listOf(book.categories) == 0
            or inCategory(book, category.id)) then books[#books+1] = book end
    end
    local missing = (tonumber(category.count) or 0) - #books
    if missing <= 0 then return books, 0 end
    local credential, current = self:credentials()
    if not credential or current ~= account or not self:fullAccess() or not Network:isOnline() then return books, missing end
    -- Read must know about changes made here before it is asked.
    self:flush(false)
    local ok, result = pcall(request, credential, "/v1/kindle/sync", {action="category", category=category.id})
    if not ok or result.status ~= 200 or type(result.body) ~= "table" or type(result.body.books) ~= "table" then return books, missing end
    return result.body.books, 0
end

function Read:showBookList(mode, account, category)
    local value = self.state:account(account)
    local found, missing
    if mode == "category" then found, missing = self:categoryBooks(account, category) end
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
    for _, book in ipairs(found or listOf(dashboard.books)) do
        local record = type(book) == "table" and value.downloads[book.id]
        local include = type(book) == "table" and (found or mode == "library" or mode == "inbox" and book.queued
            or mode == "continue" and continue[book.id] or mode == "downloaded" and record)
        if include then
            local percent = progressPercent(book)
            local progress = percent and string.format(" · %d%%", percent) or ""
            local state = (self:isFinished(value, book) and " · finished" or "")
                ..(record and " · downloaded" or book.queued and " · inbox" or "")
            items[#items+1] = {text=tostring(book.title)..progress..state, book=book, callback=function()
                self:manualDownload(book, account)
            end}
        end
    end
    if #items == 0 then items[1] = {text="Nothing here yet"} end
    if missing and missing > 0 then
        items[#items+1] = {text=string.format("%d more: connect Wi-Fi and open this list again", missing)}
    end
    self.bookMenu = Menu:new{title=category and tostring(category.name) or ({continue="Continue reading",inbox="Article inbox",library="Read library",downloaded="Downloaded"})[mode] or "Read", item_table=items,
        onMenuHold=function(_, item)
            if item.book and categoriesOf(value.dashboard) then self:chooseCategories(item.book, account) end
            return true
        end}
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
        {text=paperTitle(), callback=function() self:openEdition("paper") end},
        {text="Today's top threads", callback=function() self:openEdition("threads") end},
        {text="Today's tech paper", callback=function() self:openEdition("tech") end},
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
    local categories = categoriesOf(dashboard)
    if categories then
        table.insert(items, 9, {text="Categories ("..tostring(#categories)..")", callback=function() self:showCategories(account) end})
    end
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
        {text_func=function() return "Kindle reading time in Read journal: "..(self.settings.autoReading and "on" or "off") end,
            callback=function()
                self.settings.autoReading = not self.settings.autoReading
                self.lastActivity = self.settings.autoReading and self.current and nowMs() or nil
                self.state:saveSettings()
            end, keep_menu_open=true},
        {text_func=function() return "Pictures in article downloads: "..(self.settings.articleImages and "on" or "off") end,
            callback=function()
                self.settings.articleImages = not self.settings.articleImages
                self.state:saveSettings()
            end, keep_menu_open=true},
        {text_func=function() return "Kindle status on Read's Kindle page: "..(self.settings.shareStatus and "on" or "off") end,
            callback=function()
                self.settings.shareStatus = not self.settings.shareStatus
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
        {text_func=paperTitle, callback=function() self:openEdition("paper") end},
        {text="Today's top threads", callback=function() self:openEdition("threads") end},
        {text="Today's tech paper", callback=function() self:openEdition("tech") end},
        {text="Sync now", callback=function() self:flush(true) end},
        {text_func=function() return self:currentFinished() and "Mark as unread" or "Mark as finished" end,
            enabled_func=function() return self.current ~= nil and self:automaticAllowed() == true end,
            callback=function() self:markFinished(not self:currentFinished()) end},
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
    self.lastActivity = nil
    if self.current and self:automaticAllowed() then
        if self.settings.autoReading then self.lastActivity = nowMs() end
        self.statusAtOpen = self:kindleStatus()
        self:hookEndOfBook()
        self:schedulePeriodic()
        if self.settings.autoProgress or self.settings.autoHighlights then
            Manager:nextTick(function()
                if self.current and Network:isOnline() then self:checkOpen(account, credential) end
            end)
        end
    end
end

function Read:onPageUpdate()
    self:trackReading()
    self:markPositionDirty()
end

function Read:onPosUpdate()
    self:trackReading()
    self:markPositionDirty()
end

function Read:onCloseDocument()
    if self.current and self:automaticAllowed() then
        local credential, account = self:credentials()
        if credential and self.current.account == account then
            self:trackReading()
            self:queueReading(account)
            self:adoptKindleStatus(account)
            if self.settings.autoProgress then self:queueProgress(account) end
            self:flush(false)
        end
    end
    self.lastActivity = nil
    if self.conflictDialog then
        Manager:close(self.conflictDialog)
        self.conflictDialog = nil
    end
    if self.progressScheduled then Manager:unschedule(self.progressTask) end
    if self.periodicScheduled then Manager:unschedule(self.periodicTask) end
    self.progressScheduled, self.periodicScheduled = false, false
    self.current = nil
end

-- Sleeping is not reading. Only save here: the network may already be going down.
function Read:onSuspend()
    if not self.current then return end
    self:trackReading()
    self.lastActivity = nil
    local credential, account = self:credentials()
    if credential and self.current.account == account then self:queueReading(account) end
end

function Read:onResume()
    if self.current and self:automaticAllowed() and self.settings.autoReading then self.lastActivity = nowMs() end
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
