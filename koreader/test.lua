-- Run from koreader/ with texlua test.lua (or Lua 5.1+ with LuaSocket/LFS).
-- All KOReader services and network responses are mocked; no live credential is used.
local lfs = require("lfs")
local socket = require("socket")
local http = require("socket.http")

package.path = "./readsync.koplugin/?.lua;" .. package.path

local function copy(value, seen)
    if type(value) ~= "table" then return value end
    seen = seen or {}
    if seen[value] then return seen[value] end
    local result = {}
    seen[value] = result
    for key, item in pairs(value) do result[copy(key, seen)] = copy(item, seen) end
    return result
end

local json = {values={}, counter=0}
local function canonical(value)
    local kind = type(value)
    if kind == "nil" then return "null" end
    if kind == "number" or kind == "boolean" then return tostring(value) end
    if kind == "string" then
        return '"' .. value:gsub("\\", "\\\\"):gsub('"', '\\"'):gsub("\n", "\\n"):gsub("\r", "\\r") .. '"'
    end
    local length = #value
    local array = length > 0
    if array then
        for key in pairs(value) do
            if type(key) ~= "number" or key < 1 or key > length or key % 1 ~= 0 then array = false end
        end
    end
    local parts = {}
    if array then
        for index = 1, length do parts[#parts+1] = canonical(value[index]) end
        return "[" .. table.concat(parts, ",") .. "]"
    end
    local keys = {}
    for key in pairs(value) do keys[#keys+1] = tostring(key) end
    table.sort(keys)
    for _, key in ipairs(keys) do parts[#parts+1] = canonical(key) .. ":" .. canonical(value[key]) end
    return "{" .. table.concat(parts, ",") .. "}"
end
json.canonical = canonical
json.encode = function(value)
    json.counter = json.counter + 1
    local token = "@fixture-json-" .. json.counter
    json.values[token] = copy(value)
    return token
end
json.decode = function(token)
    if not json.values[token] then error("Invalid fixture JSON") end
    return copy(json.values[token])
end
package.loaded.json = json

local function sha256(input)
    local text = json.values[input] and canonical(json.values[input]) or tostring(input)
    local hash = 7
    for index = 1, #text do hash = (hash * 33 + text:byte(index)) % 2147483647 end
    return string.format("%064x", hash)
end
package.loaded["ffi/sha2"] = {sha256=sha256}
package.loaded["ffi/util"] = {fsyncOpenedFile=function() end}

local base = os.tmpname()
os.remove(base)
assert(lfs.mkdir(base))
local settingsDir = base .. "/settings"
local downloadsDir = base .. "/downloads"
assert(lfs.mkdir(settingsDir))
assert(lfs.mkdir(downloadsDir))

-- Windows rename does not replace an existing file, and Windows LFS has no
-- link primitive. Shim both for fixtures; hard-link atomicity still needs an
-- on-device check. The mock preserves link's fail-if-destination-exists contract.
if package.config:sub(1, 1) == "\\" then
    local rename = os.rename
    os.rename = function(from, to)
        if lfs.attributes(to) then os.remove(to) end
        return rename(from, to)
    end
    lfs.link = function(from, to)
        if lfs.attributes(to) then return nil, "destination exists" end
        local input = assert(io.open(from, "rb"))
        local output = assert(io.open(to, "wb"))
        while true do
            local chunk = input:read(8192)
            if not chunk then break end
            output:write(chunk)
        end
        input:close()
        output:close()
        return true
    end
end

local shown, scheduled, events, opened = {}, {}, {}, {}
local Manager = {}
function Manager:show(widget) shown[#shown+1] = widget end
function Manager:close(widget) widget.closed = true end
function Manager:forceRePaint() end
function Manager:nextTick(callback) callback() end
function Manager:scheduleIn(seconds, callback) scheduled[callback] = seconds end
function Manager:unschedule(callback) scheduled[callback] = nil end

local function widgetModule()
    return {new=function(_, value) return value end}
end
local Network = {online=true}
function Network:isOnline() return self.online end
function Network:runWhenOnline() error("Automatic sync must not force Wi-Fi") end
function Network:turnOnWifi() error("Automatic sync must not force Wi-Fi") end

package.loaded["ui/widget/container/widgetcontainer"] = {extend=function(_, value) return value end}
package.loaded["ui/uimanager"] = Manager
package.loaded["ui/widget/infomessage"] = widgetModule()
package.loaded["ui/widget/confirmbox"] = widgetModule()
package.loaded["ui/widget/buttondialog"] = widgetModule()
package.loaded["ui/widget/menu"] = {new=function(_, value)
    value.switchItemTable = function(self, _, items) self.item_table = items end
    return value
end}
package.loaded["ui/widget/inputdialog"] = {new=function(_, value)
    value.getInputText = function(self) return self.typed or "" end
    return value
end}
package.loaded["ui/event"] = {new=function(_, name, value) return {name=name, value=value} end}
package.loaded["ui/network/manager"] = Network
package.loaded["datastorage"] = {getSettingsDir=function() return settingsDir end}
package.loaded["apps/reader/readerui"] = {showReader=function(_, path) opened[#opened+1] = path end}
package.loaded["ui/downloadmgr"] = {new=function(_, value)
    value.chooseDir = function(self) self.onConfirm(downloadsDir) end
    return value
end}
package.loaded["socketutil"] = {set_timeout=function() end, reset_timeout=function() end}
package.loaded["libs/libkoreader-lfs"] = lfs
package.loaded.util = {fixUtf8=function(value) return value end}

local currentCertificate
local tlsParams
package.loaded["ssl.https"] = {tcp=function(params)
    tlsParams = params
    return function()
        local client = {closed=false}
        function client:connect() return 1 end
        function client:getpeercertificate() return currentCertificate end
        function client:close() self.closed = true end
        return client
    end
end}

local credential = "fixture_user-." .. string.rep("x", 42) .. "_"
local function writePair(scope)
    local file = assert(io.open(settingsDir .. "/readsync.json", "wb"))
    file:write(json.encode({credential=credential, scope=scope}))
    file:close()
end
writePair("full")

local calls, responses = {}, {}
local function respond(status, body, raw, headers)
    responses[#responses+1] = {status=status, body=body, raw=raw, headers=headers}
end
http.request = function(request)
    local body = json.decode(request.source())
    calls[#calls+1] = {url=request.url, body=body, headers=request.headers, create=request.create}
    local response = table.remove(responses, 1) or {status=200, body={accepted=1, marks={}, updatedAt=body.updatedAt or 1}}
    if response.networkError then return nil, "offline", "offline" end
    reqSink(request, response)
    return 1, response.status or 200, response.headers or {["content-type"]="application/json"}, tostring(response.status or 200)
end
function reqSink(request, response)
    request.sink(response.raw or json.encode(response.body or {}))
    request.sink(nil)
end

local currentProgress, currentLocation = 0.32, "/1/2"
local plugin = dofile("readsync.koplugin/main.lua")
plugin.path = "./readsync.koplugin"
plugin.ui = {
    menu={registerToMainMenu=function() end},
    document={file=""},
    rolling={getLastPercent=function() return currentProgress end,
        getLastProgress=function() return currentLocation end},
    annotation={annotations={}, addItem=function(self, item)
        self.annotations[#self.annotations+1] = item
        return #self.annotations
    end},
    handleEvent=function(_, event) events[#events+1] = event end,
    doc_settings={saveSetting=function() end},
    view={footer={maybeUpdateFooter=function() end}},
}
plugin:init()
local State = require("readsync_state")
local account = State.accountKey(credential)
assert(account and #account == 64)
assert(plugin.is_doc_only == false)

local function cert(names)
    return {extensions=function()
        return {["2.5.29.17"]=names and {dNSName=names} or {}}
    end}
end
local host = "read-sync-82386277894.asia-south1.run.app"
assert(plugin._test.hostnameMatch(host, cert({host})))
assert(plugin._test.hostnameMatch(host, cert({"*.asia-south1.run.app"})))
assert(not plugin._test.hostnameMatch(host, cert({"*.run.app"})))
assert(not plugin._test.hostnameMatch(host, cert({"example.com"})))
assert(not plugin._test.hostnameMatch(host, cert()))
assert(plugin._test.safeStem('A/B: "Story"') == "A B Story")

local function reset()
    writePair("full")
    plugin.pairScope = "full"
    calls, responses, shown, events = {}, {}, {}, {}
    plugin.busy = false
    plugin.current = nil
    plugin.applyingRemote = nil
    plugin.applyingPosition = nil
    Network.online = true
    plugin.settings.autoDownload = false
    plugin.settings.downloadAccount = nil
    plugin.settings.autoProgress = true
    plugin.settings.autoHighlights = true
    plugin.settings.downloadDir = downloadsDir
    plugin.ui.annotation.annotations = {}
    plugin.ui.paging = nil
    currentProgress, currentLocation = 0.32, "/1/2"
    local value = plugin.state:account(account)
    value.queue, value.downloads, value.progress, value.highlights = {}, {}, {}, {}
    value.dashboard = nil
    value.lastError, value.nextRetryAt, value.retryCount = "", 0, 0
    plugin.state:saveAccount(value)
end

local function useAutomatic(id)
    local path = downloadsDir .. "/Book-read-" .. id .. "-" .. account:sub(1, 12) .. ".epub"
    local value = plugin.state:account(account)
    value.downloads[id] = {account=account, path=path, title="Book", extension="epub"}
    plugin.state:saveAccount(value)
    plugin.ui.document.file = path
    plugin.current = plugin:identity(account)
    assert(plugin.current and plugin.current.automatic and plugin.current.id == id)
end

local function findButton(widget, text)
    for _, row in ipairs(widget.buttons or {}) do
        for _, button in ipairs(row) do if button.text == text then return button end end
    end
end

-- File Manager + reader menu and a table-form LuaSocket response.
reset()
local menu = {}
plugin:addToMainMenu(menu)
assert(menu.readsync and menu.readsync.sub_item_table[1].text == "Read dashboard")
local legacyId = string.rep("1", 64)
plugin.ui.document.file = "Legacy-read-" .. legacyId .. ".epub"
plugin.ui.paging = {current_page=7, getLastPercent=function() return 0.7 end}
respond(200, {progress=0.47, page=12, updatedAt=100, highlights={}})
assert(plugin:exchange(false) == "Loaded Read position.")
assert(calls[1].body.action == "pull" and events[#events].name == "GotoPage" and events[#events].value == 12)
currentCertificate = cert({host})
local tlsClient = calls[1].create()
assert(tlsClient:connect(host, 443) == 1)
assert(tlsParams.verify == "peer" and tlsParams.cafile:match("google%.pem$"))
assert(not pcall(function() tlsClient:connect("other.example", 443) end))
currentCertificate = cert({"example.com"})
local badClient = calls[1].create()
assert(not pcall(function() badClient:connect(host, 443) end) and badClient.closed)

for index = 1, 26 do
    plugin.ui.annotation.annotations[index] = {drawer="lighten", text="Test"..index,
        datetime="2026-01-01 12:00:00", pos0="/anchor/"..index, page="/anchor/"..index}
end
calls = {}
assert(plugin:exchange(true):match("Highlights submitted: 26"))
assert(#calls == 3 and #calls[1].body.highlights == 25 and #calls[2].body.highlights == 1)
assert(calls[3].body.progress == 0.7)

-- Reader-ready performs an automatic check; close does not require Wi-Fi.
reset()
local openId = string.rep("a", 64)
useAutomatic(openId)
respond(200, {progress=currentProgress, location=currentLocation, updatedAt=10, highlights={}})
plugin:onReaderReady()
assert(plugin.current.automatic and calls[1].body.action == "pull")
assert(plugin.periodicScheduled)
plugin.settings.autoProgress = false
plugin:onCloseDocument()
assert(plugin.current == nil and not plugin.periodicScheduled)

-- A backward remote position is never applied without an explicit choice.
reset()
local conflictId = string.rep("b", 64)
useAutomatic(conflictId)
currentProgress, currentLocation = 0.7, "/local"
respond(200, {progress=0.2, location="/remote", updatedAt=50, highlights={}})
plugin:checkOpen(account, credential)
local dialog = shown[#shown]
assert(dialog and dialog.title:match("^Read progress conflict") and dialog.title:match("Read: 20%%\nThis Kindle: 70%%") and #events == 0)
findButton(dialog, "Use Read").callback()
assert(events[#events].name == "GotoXPointer" and events[#events].value == "/remote")

-- Offline work persists, reconnect drains it, and another account stays untouched.
reset()
local queueId = string.rep("c", 64)
useAutomatic(queueId)
Network.online = false
plugin:queueProgress(account, nil, true)
assert(#plugin.state:account(account).queue == 1 and #calls == 0)
local reloaded = State.new(settingsDir)
local persisted = reloaded:account(account)
assert(#persisted.queue == 1 and persisted.queue[1].credential == nil)
assert(not canonical(persisted):find(credential, 1, true))
local otherCredential = "other." .. string.rep("y", 43)
local otherAccount = State.accountKey(otherCredential)
plugin.state:enqueue(otherAccount, {kind="progress", id=string.rep("9", 64), progress=0.9,
    updatedAt=99, baseUpdatedAt=0})
Network.online = true
respond(200, {updatedAt=1234})
assert(plugin:flush(true))
assert(#plugin.state:account(account).queue == 0 and #plugin.state:account(otherAccount).queue == 1)
assert(calls[#calls].body.id == queueId)
Network.online = false
plugin:queueProgress(account, nil, true)
Network.online = true
respond(200, {updatedAt=1235})
plugin:onNetworkConnected()
assert(#plugin.state:account(account).queue == 0)
plugin.state:account(otherAccount).queue = {}

-- Add, edit and delete retain one stable identity; ordinary marks are not touched.
reset()
local highlightBook = string.rep("d", 64)
useAutomatic(highlightBook)
local item = {drawer="lighten", text="Text", datetime="2026-01-01 12:00:00",
    pos0="/1/2", page="/1/2", chapter="Chapter"}
plugin.ui.annotation.annotations[1] = item
plugin:onAnnotationsModified({item, index_modified=1})
local value = plugin.state:account(account)
assert(#value.queue == 1)
local markId = value.queue[1].mark.markId
item.note = "Edited"
plugin:onAnnotationsModified({item, index_modified=1})
assert(#value.queue == 1 and value.queue[1].mark.markId == markId and value.queue[1].mark.note == "Edited")
plugin:onAnnotationsModified({item, index_modified=-1})
assert(#value.queue == 1 and value.queue[1].mark.deleted == true)
local ordinary = {drawer="lighten", text="Ordinary", datetime="2026-01-01 12:00:00", pos0="/ordinary"}
plugin:onAnnotationsModified({ordinary, index_modified=-1})
assert(#value.queue == 1)
value.queue = {}
plugin.ui.annotation.annotations = {}
local remoteId = string.rep("e", 64)
plugin:applyHighlights({{markId=remoteId, updatedAt=10, data={source="web", text="Not imported",
    anchor="/bad", createdAt=1}}}, account)
assert(#plugin.ui.annotation.annotations == 0)
local remoteData = {source="koreader", text="Imported", anchor="/remote", createdAt=1,
    chapter="KOReader", note="first", drawer="lighten", color="yellow"}
plugin:applyHighlights({{markId=remoteId, updatedAt=10, data=remoteData}}, account)
assert(#plugin.ui.annotation.annotations == 1 and plugin.ui.annotation.annotations[1].readsync_imported)
remoteData = copy(remoteData)
remoteData.note = "second"
plugin:applyHighlights({{markId=remoteId, updatedAt=11, data=remoteData}}, account)
assert(plugin.ui.annotation.annotations[1].note == "second")
plugin:applyHighlights({{markId=remoteId, updatedAt=12, deleted=true}}, account)
assert(#plugin.ui.annotation.annotations == 0)

-- Manual and automatic downloads publish complete files, deduplicate, and never overwrite.
reset()
local downloadId = string.rep("f", 64)
local book = {id=downloadId, title='A/B: "Story"', article=true, queued=true, extension="epub"}
local op = {kind="download", id=downloadId, book=book, manual=true, account=account, queuedAt=1}
respond(200, nil, "EPUB-BYTES")
respond(200, {removed=true})
local ok, status, message = plugin:download(op, account, credential)
assert(ok, tostring(status) .. ": " .. tostring(message))
local final = downloadsDir .. "/" .. plugin._test.safeStem(book.title) .. "-read-" .. downloadId .. "-" .. account:sub(1, 12) .. ".epub"
local downloaded = assert(io.open(final, "rb"))
assert(downloaded:read("*a") == "EPUB-BYTES")
downloaded:close()
assert(plugin.state:account(account).downloads[downloadId].path == final)
local callCount = #calls
respond(200, {removed=true})
assert(plugin:download(op, account, credential))
assert(#calls == callCount + 1, "duplicate download must only acknowledge the queue")

local occupiedId = string.rep("2", 64)
local occupiedBook = {id=occupiedId, title="Occupied", article=true, queued=true, extension="epub"}
local occupiedPath = downloadsDir .. "/Occupied-read-" .. occupiedId .. "-" .. account:sub(1, 12) .. ".epub"
local occupied = assert(io.open(occupiedPath, "wb"))
occupied:write("KEEP")
occupied:close()
callCount = #calls
local occupiedOp = {kind="download", id=occupiedId, book=occupiedBook, manual=true, account=account, queuedAt=1}
ok, status = plugin:download(occupiedOp, account, credential)
assert(not ok and status == 409 and #calls == callCount)
occupied = assert(io.open(occupiedPath, "rb"))
assert(occupied:read("*a") == "KEEP")
occupied:close()

plugin.settings.autoDownload = false
local skippedId = string.rep("3", 64)
local skipped = plugin:download({kind="download", id=skippedId, manual=false, account=account,
    book={id=skippedId, title="Opt in", article=true, queued=true, extension="epub"}}, account, credential)
assert(skipped and #calls == callCount)

-- Dashboard refresh queues an opted-in article, then renders cached native menus offline.
reset()
plugin.settings.autoDownload = true
plugin.settings.downloadAccount = account
local autoId = string.rep("4", 64)
local autoBook = {id=autoId, title="Automatic", article=true, queued=true, extension="epub"}
respond(200, {books={autoBook}, continue={autoId}, inbox=1, today={seconds=120, highlights=3}})
respond(200, nil, "AUTO-EPUB")
respond(200, {removed=true})
plugin:refreshDashboard(account, credential)
local autoPath = downloadsDir .. "/Automatic-read-" .. autoId .. "-" .. account:sub(1, 12) .. ".epub"
assert(lfs.attributes(autoPath, "mode") == "file")
assert(#plugin.state:account(account).queue == 0)
Network.online = false
plugin:showDashboard()
local dashboard = shown[#shown]
assert(dashboard.title == "Read" and #dashboard.item_table >= 8)
assert(dashboard.item_table[3].text:match("^This %a+'s paper$") and dashboard.item_table[4].text == "Today's top threads")
assert(dashboard.item_table[5].text == "Today's tech paper")
assert(dashboard.item_table[6].text:match("Continue reading"))
assert(dashboard.item_table[7].text:match("Article inbox"))
assert(dashboard.item_table[9].text:match("Downloaded %(1%)"))

-- Release scope regression: missing scope is core, not full.
reset()
writePair("core")
local coreCredential, coreAccount, _, coreScope = plugin:credentials()
assert(coreCredential == credential and coreAccount == account and coreScope == "core")
assert(not plugin:fullAccess() and not plugin:autoDownloadEnabled(account))

local coreId = string.rep("7", 64)
plugin.ui.document.file = "Legacy-read-" .. coreId .. ".epub"
plugin.ui.paging = {current_page=7, getLastPercent=function() return 0.7 end}
respond(200, {progress=0.47, page=12, updatedAt=100, highlights={{markId=string.rep("8", 64), data={source="koreader"}}}})
assert(plugin:exchange(false) == "Loaded Read position.")
assert(calls[1].body.action == "pull" and calls[1].body.includeHighlights == false)
assert(#plugin.ui.annotation.annotations == 0, "core ignores remote highlights")

plugin.settings.autoDownload = true
plugin.settings.downloadAccount = account
assert(not plugin:autoDownloadEnabled(account))
useAutomatic(coreId)
local coreCalls = #calls
plugin:onReaderReady()
assert(#calls == coreCalls and not plugin.periodicScheduled)
plugin:refreshDashboard(account, credential)
assert(#calls == coreCalls, "core dashboard refresh makes no request")

local coreBook = {id=string.rep("9", 64), title="Core denial", article=true, queued=true, extension="epub"}
local coreOp = {kind="download", id=coreBook.id, book=coreBook, manual=true, account=account}
local coreOk, coreStatus = plugin:download(coreOp, account, credential)
assert(not coreOk and coreStatus == 403 and #calls == coreCalls)
plugin:manualDownload(coreBook)
plugin:toggleAutomaticDownloads()
plugin:showDashboard()
assert(#calls == coreCalls and #plugin.state:account(account).queue == 0)
assert(shown[#shown].text:match("Core pairing"))

local function releasePaths(id, title)
    local book = {id=id, title=title, article=true, queued=true, extension="epub"}
    local op = {kind="download", id=id, book=book, manual=true, account=account, queuedAt=1}
    local filename = plugin._test.safeStem(title).."-read-"..id.."-"..account:sub(1, 12)..".epub"
    local root = downloadsDir.."/"..filename
    return book, op, root, root..".readsync/"..filename
end

local function releaseContent(path)
    local file = assert(io.open(path, "rb"))
    local content = file:read("*a")
    file:close()
    return content
end

reset()
local originalLink = lfs.link
lfs.link = nil
local fatBook, fatOp, fatRoot, fatPath = releasePaths(string.rep("a", 64), "FAT missing")

respond(200, nil, "EPUB-BYTES", {["content-length"]="10"})
respond(200, {removed=true})

local fatOk, fatStatus, fatMessage = plugin:download(fatOp, account, credential)

lfs.link = originalLink
assert(fatOk, tostring(fatStatus)..": "..tostring(fatMessage))

assert(not lfs.attributes(fatRoot) and releaseContent(fatPath) == "EPUB-BYTES")
local fatRecord = plugin.state:account(account).downloads[fatOp.id]
assert(fatRecord.path == fatPath and not fatRecord.pending and fatRecord.bytes == 10)

reset()
local failedBook, failedOp, failedRoot, failedPath = releasePaths(legacyId, "Book")

lfs.link = function() return nil, "mock FAT link failure" end

respond(200, nil, "EPUB-BYTES", {["content-length"]="10"})

respond(200, {removed=true})

local failedOk, failedStatus, failedMessage = plugin:download(failedOp, account, credential)

lfs.link = originalLink

assert(failedOk, tostring(failedStatus)..": "..tostring(failedMessage))

assert(not lfs.attributes(failedRoot) and releaseContent(failedPath) == "EPUB-BYTES")
local failedRecord = plugin.state:account(account).downloads[failedOp.id]
assert(failedRecord.path == failedPath and not failedRecord.pending and failedRecord.bytes == 10)

reset()
local crashBook, crashOp, crashRoot, crashPath = failedBook, failedOp, failedRoot, failedPath
local crashFolder = failedRoot..".readsync"

local crashValue = plugin.state:account(account)
crashValue.downloads[crashOp.id] = {account=account, path=crashPath,
    source=downloadsDir.."/.readsync-"..account:sub(1, 12).."-"..crashOp.id.."-1-1.tmp",
    temporary=crashFolder.."/.readsync-"..crashOp.id..".tmp", folder=crashFolder, bytes=10,
    title="Book", extension="epub", pending=true, ownedFinal=true}

plugin.state:saveAccount(crashValue)

respond(200, {removed=true})

local crashOk, crashStatus, crashMessage = plugin:download(crashOp, account, credential)

assert(crashOk, tostring(crashStatus)..": "..tostring(crashMessage))

local crashRecord = plugin.state:account(account).downloads[crashOp.id]
assert(not crashRecord.pending and releaseContent(crashPath) == "EPUB-BYTES")
assert(#calls == 1 and calls[1].body.action == "downloaded", "recovery only retries acknowledgement")

local Downloads = require("readsync_download")

responses[#responses+1] = {networkError=true}

local offlineOk, offlineStatus, offlineMessage = plugin:download(crashOp, account, credential)

assert(not offlineOk and offlineStatus == nil and offlineMessage:match("retry"))

assert(releaseContent(crashPath) == "EPUB-BYTES" and not crashRecord.pending)

local reconnectOk = plugin:download(crashOp, account, credential)

assert(reconnectOk and #calls == 3)

assert(calls[2].body.action == "downloaded" and calls[3].body.action == "downloaded")

plugin.state:enqueue(account, crashOp)

local discardOk = Downloads.discard(plugin, crashOp, plugin.state:account(account), account, downloadsDir)

assert(discardOk and releaseContent(crashPath) == "EPUB-BYTES" and #plugin.state:account(account).queue == 0)

reset()
local firstOp = {kind="progress", id=conflictId, progress=0.1, updatedAt=1, baseUpdatedAt=0}
local secondOp = {kind="progress", id=queueId, progress=0.2, updatedAt=2, baseUpdatedAt=0}
plugin.state:enqueue(account, firstOp)
plugin.state:enqueue(account, secondOp)

respond(409, {error="newer", conflict={progress=0.9, updatedAt=50}})

local queueOk, queueMessage = plugin:flush(true)

assert(not queueOk and #calls == 2)

assert(calls[1].body.id == conflictId and calls[2].body.id == queueId)

local queueValue = plugin.state:account(account)
assert(#queueValue.queue == 1 and queueValue.queue[1] == firstOp and firstOp.conflict)

assert(queueValue.progress[queueId]["local"].progress == 0.2)

local thirdOp = {kind="progress", id=openId, progress=0.3, updatedAt=3, baseUpdatedAt=0}
plugin.state:enqueue(account, thirdOp)

local skippedOk = plugin:flush(true)

assert(not skippedOk and #calls == 3 and calls[3].body.id == openId)

assert(#queueValue.queue == 1 and queueValue.queue[1] == firstOp)

plugin:showBlockedOperations(account)

local blockedMenu = shown[#shown]

assert(blockedMenu.title == "Blocked operations (1)" and #blockedMenu.item_table == 1)

blockedMenu.item_table[1].callback()

local resolutionMenu = shown[#shown]

assert(resolutionMenu.title == "Blocked Read operation" and resolutionMenu.item_table[1].text == "Retry operation")

resolutionMenu.item_table[1].callback()

assert(#queueValue.queue == 0 and #calls == 4 and not firstOp.conflict)

reset()
plugin.settings.autoDownload = true
plugin.settings.downloadAccount = account
plugin.settings.downloadDir = downloadsDir
assert(plugin.state:settings().downloadDir == downloadsDir, "state settings lost dir before save")
assert(plugin.state:saveSettings())
local startupBook, startupOp, startupRoot, startupPath = releasePaths(remoteId, "Book")

respond(200, {books={startupBook}, continue={}, inbox=1, today={seconds=0, highlights=0}})

respond(200, nil, "EPUB-BYTES", {["content-length"]="10"})

local startupSettings = State.new(settingsDir):settings()
assert(startupSettings.downloadDir == downloadsDir, "download folder must survive restart")
plugin:init()

assert(#calls == 3 and calls[1].body.action == "dashboard" and calls[3].body.action == "downloaded")

assert(calls[2].url:match("/v1/kindle/download") and releaseContent(startupRoot) == "EPUB-BYTES")

local startupRecord = plugin.state:account(account).downloads[startupBook.id]
assert(startupRecord.path == startupRoot and #plugin.state:account(account).queue == 0)

-- The original row stays on screen after Later. Tap it again without a network.
reset()
assert(not plugin.settings.autoOpenArticles and #opened == 0)
local function selectArticle(id, title)
    local item = releasePaths(string.rep(id,64), title)
    plugin.state:account(account).dashboard = {books={item}}
    plugin:showBookList("library", account)
    local tap = shown[#shown].item_table[1].callback
    respond(200, nil, "EPUB-BYTES", {["content-length"]="10"})
    respond(200, {removed=true})
    tap()
    return tap, plugin.state:account(account).downloads[item.id].path
end
lfs.link = nil
local tap, laterPath = selectArticle("5", "Read later")
local prompt = shown[#shown]
assert(prompt.ok_text == "Read now" and prompt.cancel_text == "Later" and #opened == 0)
Manager:close(prompt)
Network.online = false
local prior = #calls
tap()
assert(#calls == prior and #opened == 1 and opened[1] == laterPath)
Network.online = true
local _, nowPath = selectArticle("6", "Read now")
shown[#shown].ok_callback()
assert(#opened == 2 and opened[2] == nowPath)
lfs.link = originalLink
for _, option in ipairs(plugin:settingsItems()) do
    if option.text_func and option.text_func():match("^Auto%-open") then option.callback() end
end
assert(State.new(settingsDir):settings().autoOpenArticles)
local _, autoOpenPath = selectArticle("7", "Open directly")
assert(#opened == 3 and opened[3] == autoOpenPath)
local bg, bgOp = releasePaths(string.rep("8",64), "Background")
bgOp.manual = false
plugin.settings.autoDownload, plugin.settings.downloadAccount = true, account
respond(200, nil, "EPUB-BYTES")
respond(200, {removed=true})
local before = #shown
assert(plugin:download(bgOp, account, credential))
assert(#opened == 3 and #shown == before)
-- Dashboard rows with KOReader json.null (a function) progress must not crash the Library list.
local nullFn = function() end
local nullBooks = {}
for i = 1, 72 do
    local b = releasePaths(string.format("%064d", 1000+i), "Null "..i)
    if i == 3 or i == 40 then b.progress = nullFn
    elseif i == 5 then b.progress = {progress=nullFn}
    elseif i == 6 then b.progress = {progress=0/0}
    elseif i == 7 then b.progress = {progress=2}
    elseif i == 8 then b.progress = {progress=0}
    elseif i == 9 then b.progress = {progress=0.456} end
    nullBooks[i] = b
end
plugin.state:account(account).dashboard = {books=nullBooks, continue=nullFn, today=nullFn}
plugin:showBookList("library", account)
local nullMenu = shown[#shown].item_table
assert(#nullMenu == 72, "all 72 rows must show, got "..#nullMenu)
assert(nullMenu[3].text == "Null 3 · inbox" and nullMenu[40].text == "Null 40 · inbox")
assert(nullMenu[5].text == "Null 5 · inbox" and nullMenu[6].text == "Null 6 · inbox" and nullMenu[7].text == "Null 7 · inbox")
assert(nullMenu[8].text == "Null 8 · 0% · inbox" and nullMenu[9].text == "Null 9 · 46% · inbox")
respond(200, nil, "EPUB-BYTES", {["content-length"]="10"})
respond(200, {removed=true})
nullMenu[3].callback()
assert(plugin.state:account(account).downloads[nullBooks[3].id], "menu callback must still work for a null-progress row")

-- Pictures are requested for articles only, and only while the setting is on.
reset()
local function requestedImages(id, article)
    local book = {id=string.rep(id, 64), title="Pictures "..id..tostring(article), article=article, queued=true, extension="epub"}
    respond(200, nil, "EPUB-BYTES")
    respond(200, {removed=true})
    local from = #calls
    assert(plugin:download({kind="download", id=book.id, book=book, manual=true, account=account}, account, credential))
    return calls[from+1].body.images
end
assert(plugin.settings.articleImages and requestedImages("a", true) == true)
assert(requestedImages("b", false) == nil)
plugin.settings.articleImages = false
assert(requestedImages("c", true) == nil)
plugin.settings.articleImages = true

-- Reading time: capped per page, paused by sleep, split by day, sent as a running total.
local realTime = socket.gettime
local clock = os.time{year=2026, month=3, day=4, hour=12}
socket.gettime = function() return clock end
reset()
plugin.settings.autoProgress, plugin.settings.autoHighlights = false, false
local readingId = string.rep("6", 64)
useAutomatic(readingId)
plugin:onReaderReady()
assert(plugin.periodicScheduled, "reading time alone keeps the periodic sync")
clock = clock + 30
plugin:onPageUpdate()
clock = clock + 3600
plugin:onPageUpdate()
clock = clock + 10
plugin:onSuspend()
local readingState = plugin.state:account(account)
assert(#calls == 0 and #readingState.queue == 1, "sleep saves without using the network")
assert(readingState.queue[1].seconds == 160 and readingState.queue[1].day == "2026-03-04")
clock = clock + 7200
plugin:onPageUpdate()
plugin:onResume()
clock = clock + 20
plugin:onPageUpdate()
respond(200, {accepted=1})
plugin.periodicTask()
local sent = calls[#calls].body
assert(sent.action == "reading" and sent.id == readingId and sent.seconds == 180 and #sent.device == 16)
assert(#readingState.queue == 0 and State.new(settingsDir):account(account).device == sent.device)
local quiet = #calls
plugin.periodicTask()
assert(#calls == quiet, "nothing new is not sent again")
clock = os.time{year=2026, month=3, day=5, hour=9}
plugin:onResume()
clock = clock + 5
plugin:onCloseDocument()
assert(calls[#calls].body.day == "2026-03-05" and calls[#calls].body.seconds == 5 and plugin.lastActivity == nil)
plugin.settings.autoReading = false
useAutomatic(readingId)
plugin:onReaderReady()
clock = clock + 50
quiet = #calls
plugin:onCloseDocument()
assert(#calls == quiet)
plugin.settings.autoReading = true
socket.gettime = realTime

-- Finishing: replaces the end pop-up, stays in step with KOReader, opens the next article.
reset()
opened = {}
plugin.settings.autoOpenArticles = false
local summary, originals = {status="reading"}, 0
package.loaded["apps/reader/readerui"].showReader = function(_, path) opened[#opened+1] = path end
plugin.ui.doc_settings.readSetting = function(_, key) return key == "summary" and summary or nil end
plugin.ui.status = {
    onEndOfBook=function() originals = originals + 1 end,
    markBook=function() summary.status = summary.status == "complete" and "reading" or "complete" end,
}
local doneId, nextId, laterId = string.rep("b", 63).."1", string.rep("b", 63).."2", string.rep("b", 63).."3"
local function row(id, title, extra)
    local item = {id=id, title=title, article=true, queued=true, extension="epub", progress=nullFn}
    for key, field in pairs(extra or {}) do item[key] = field end
    return item
end
useAutomatic(doneId)
local finishState = plugin.state:account(account)
finishState.dashboard = {books={row(doneId, "This"), row(laterId, "Read already", {progress={progress=1, updatedAt=5, finishedAt=5}}),
    row(nextId, "Next one")}}
plugin.settings.autoReading = false
respond(200, {progress=currentProgress, location=currentLocation, updatedAt=10, finishedAt=nullFn, highlights={}})
plugin:onReaderReady()
plugin.ui.status:onEndOfBook()
local ending = shown[#shown]
assert(originals == 0 and ending.title:match("Next: Next one"))
findButton(ending, "More options").callback()
assert(originals == 1)
respond(200, {updatedAt=20})
respond(200, nil, "EPUB-BYTES")
respond(200, {removed=true})
findButton(ending, "Finish and open next article").callback()
local finishCall
for _, call in ipairs(calls) do if call.body.finished ~= nil then finishCall = call.body end end
assert(finishCall.finished == true and finishCall.id == doneId and finishCall.baseUpdatedAt == 10)
assert(summary.status == "complete" and #opened == 1 and opened[1]:find(nextId, 1, true))
assert(finishState.progress[doneId].finished == nil and plugin:currentFinished())
plugin:showBookList("library", account)
assert(shown[#shown].item_table[1].text:match("finished"))
plugin:onPageUpdate()
plugin.progressTask()
assert(calls[#calls].body.finished == nil, "later positions leave the mark alone")

-- Offline marks wait in the queue; a later position keeps them; undo works.
Network.online = false
assert(plugin:markFinished(false))
assert(shown[#shown].text:match("next sync") and summary.status == "reading")
plugin:queueProgress(account, nil, true)
assert(#finishState.queue == 1 and finishState.queue[1].finished == false)
Network.online = true
respond(200, {updatedAt=30})
assert(plugin:flush(true) and calls[#calls].body.finished == false and not plugin:currentFinished())

-- A mark made in KOReader's own menus is sent on close.
summary.status = "complete"
respond(200, {updatedAt=40})
plugin:onCloseDocument()
assert(calls[#calls].body.finished == true and finishState.progress[doneId].done)

-- A newer position in Read is asked about before the next article opens.
reset()
opened, summary.status = {}, "reading"
useAutomatic(doneId)
plugin.state:account(account).dashboard = {books={row(nextId, "Next one")}}
plugin.statusAtOpen = false
respond(409, {error="newer", conflict={progress=0.9, updatedAt=99, finishedAt=nullFn}})
plugin:showEndOfBook(function() end)
findButton(shown[#shown], "Finish and open next article").callback()
assert(#opened == 0 and shown[#shown].title:match("^Read progress conflict"))
respond(200, {updatedAt=100})
findButton(shown[#shown], "Keep Kindle").callback()
assert(calls[#calls].body.finished == true and calls[#calls].body.baseUpdatedAt == 99)
assert(#plugin.state:account(account).queue == 0 and plugin:currentFinished())

-- Other end-of-document actions, legacy files and core pairs keep KOReader's behaviour.
_G.G_reader_settings = {readSetting=function() return "next_file" end, isTrue=function() return false end}
originals = 0
plugin.ui.status:onEndOfBook()
_G.G_reader_settings = nil
plugin.pairScope = "core"
plugin.ui.status:onEndOfBook()
assert(originals == 2)

-- Conflicts: only a real move elsewhere asks, and each one asks once.
local function conflicts()
    local count = 0
    for _, widget in ipairs(shown) do if widget.title and widget.title:match("^Read progress conflict") then count = count + 1 end end
    return count
end
local function reopen(remote)
    remote.highlights, remote.page = {}, nullFn
    respond(200, remote)
    plugin:onReaderReady()
end
reset()
plugin.settings.autoReading = false
local echoId = string.rep("c", 63).."1"
useAutomatic(echoId)
local echoState = plugin.state:account(account)
currentProgress, currentLocation = 0.4, "/4"
plugin:queueProgress(account, nil, true)
respond(200, {updatedAt=100})
assert(plugin:flush(true))
-- Reopened after our own push, with a render that reports a slightly different spot.
currentLocation = "/4/1"
plugin:onPageUpdate()
reopen({progress=0.4, location="/4", updatedAt=100, finishedAt=nullFn})
assert(conflicts() == 0 and #echoState.queue == 1 and echoState.queue[1].baseUpdatedAt == 100)
-- An app saved the same position back, while the Kindle read on.
currentProgress, currentLocation = 0.6, "/6"
plugin:onPageUpdate()
respond(409, {error="newer", conflict={progress=0.4, page=nullFn, location=nullFn, updatedAt=150}})
respond(200, {updatedAt=151})
plugin.progressTask()
assert(conflicts() == 0 and #echoState.queue == 0 and calls[#calls].body.baseUpdatedAt == 150 and calls[#calls].body.progress == 0.6)
assert(echoState.progress[echoId].baseUpdatedAt == 151)
-- Read rounds the same page differently.
reopen({progress=0.603, location=nullFn, updatedAt=200, finishedAt=nullFn})
assert(conflicts() == 0 and echoState.progress[echoId].baseUpdatedAt == 200)
-- A leftover conflict from the old plugin clears itself.
echoState.queue = {{kind="progress", id=echoId, account=account, progress=0.6, updatedAt=1, baseUpdatedAt=1, conflict=true, blockedReason="old"}}
echoState.progress[echoId].dismissed = 200
reopen({progress=0.603, location=nullFn, updatedAt=201, finishedAt=nullFn})
assert(conflicts() == 0 and #echoState.queue == 0 and not echoState.progress[echoId].dismissed)
-- A real move asks once; "Not now" stays quiet while reading on.
currentProgress = 0.62
plugin:onPageUpdate()
respond(409, {error="newer", conflict={progress=0.9, page=nullFn, location=nullFn, updatedAt=300}})
plugin.progressTask()
assert(conflicts() == 1)
plugin:showProgressConflict({progress=0.9, updatedAt=300}, account)
assert(conflicts() == 1, "one dialog at a time")
findButton(shown[#shown], "Not now").callback()
local before409 = #calls
for step = 1, 3 do
    currentProgress = 0.62 + step/100
    plugin:onPageUpdate()
    plugin.progressTask()
end
assert(conflicts() == 1 and #calls == before409 and #echoState.queue == 1 and echoState.queue[1].conflict)
reopen({progress=0.9, location=nullFn, updatedAt=300, finishedAt=nullFn})
assert(conflicts() == 1)
-- A later move in Read asks again, and closing the book closes the question.
reopen({progress=0.95, location=nullFn, updatedAt=400, finishedAt=nullFn})
assert(conflicts() == 2)
respond(200, {updatedAt=401})
findButton(shown[#shown], "Keep Kindle").callback()
assert(calls[#calls].body.baseUpdatedAt == 400 and #echoState.queue == 0)
reopen({progress=0.1, location=nullFn, updatedAt=500, finishedAt=nullFn})
assert(conflicts() == 3 and plugin.conflictDialog)
plugin:onCloseDocument()
assert(not plugin.conflictDialog)

-- Kindle status travels with a sync, or alone at most every five minutes.
do
    package.loaded.device = {model="KindleBasic3", getPowerDevice=function() return {
        getCapacity=function() return 72 end, isCharging=function() return false end, isCharged=function() return false end} end}
    package.loaded.version = {getCurrentRevision=function() return "v2026.10" end}
    package.loaded["datastorage"].getDataDir = function() return "." end
    package.loaded.util.diskUsage = function() return {total=6e9, used=4e9, available=2e9} end
    plugin.ui.getCurrentPage = function() return 4 end
    plugin.ui.document.getPageCount = function() return 20 end
    local value = plugin.state:account(account)
    value.queue, value.nextRetryAt = {}, 0
    plugin.current = {id=string.rep("c", 64), account=account, automatic=true}
    plugin:flush(true)
    local sent = calls[#calls].body
    assert(sent.action == "status" and sent.status.battery == 72 and sent.status.charging == false)
    assert(sent.status.model == "KindleBasic3" and sent.status.version == "v2026.10" and sent.status.freeBytes == 2e9)
    assert(sent.status.book == plugin.current.id and sent.status.page == 4 and sent.status.pages == 20)
    assert(#sent.status.device == 16 and sent.status.blocked == 0)
    local before = #calls
    plugin:flush(false)
    assert(#calls == before, "an idle status is throttled")
    local realTime = socket.gettime
    socket.gettime = function() return realTime() + 301 end
    plugin:flush(false)
    assert(#calls == before + 1 and calls[#calls].body.action == "status")
    socket.gettime = realTime
    -- With a change to send there is no extra request.
    currentProgress = 0.44
    plugin:queueProgress(account)
    plugin:flush(true)
    assert(#calls == before + 2 and calls[#calls].body.action == "push" and calls[#calls].body.status.battery == 72)
    -- No second attempt after a failed send, and a failed status alone does not matter.
    currentProgress = 0.45
    plugin:queueProgress(account)
    respond(503, {})
    plugin:flush(true)
    assert(#calls == before + 3 and #value.queue == 1)
    plugin:flush(true)
    assert(#value.queue == 0)
    respond(404, {error="Book not found"})
    assert(plugin:flush(true) == true and value.lastError == "")
    -- A device that reports nothing still syncs; the setting and core pairs send none.
    package.loaded.device.getPowerDevice = function() error("none") end
    package.loaded.util.diskUsage = nil
    plugin:flush(true)
    assert(calls[#calls].body.status.battery == nil and calls[#calls].body.status.model == "KindleBasic3")
    before = #calls
    plugin.settings.shareStatus = false
    plugin:flush(true)
    plugin.settings.shareStatus = true
    writePair("core")
    plugin:flush(true)
    writePair("full")
    assert(#calls == before)
    plugin.current = nil
end
-- Daily editions: made once, opened offline afterwards, explained when they fail.
do
    reset()
    local realTime, base = os.time, os.date("*t")
    local function clock(hour)
        local at = realTime{year=base.year, month=base.month, day=base.day, hour=hour, min=30}
        os.time = function(value) return value and realTime(value) or at end
    end
    clock(8)
    local folder, today = downloadsDir.."/Read daily", os.date("%Y-%m-%d", os.time()-4*3600)
    local paper = folder.."/The Daily Read "..today.." 1 morning.epub"
    local before = #opened
    Network.online = false
    plugin:openEdition("paper")
    assert(#calls == 0 and shown[#shown].text:match("Connect to Wi%-Fi") and #opened == before)
    Network.online = true
    respond(503, {error="Too few news sources answered."})
    plugin:openEdition("paper")
    assert(shown[#shown].text == "Too few news sources answered." and not lfs.attributes(paper) and #opened == before)
    respond(200, nil, "epub", {["content-length"]="9"})
    plugin:openEdition("paper")
    assert(not lfs.attributes(paper) and not lfs.attributes(folder.."/.readsync-paper.tmp"), "a cut-off file is not kept")
    for index = 1, 43 do
        local old = assert(io.open(string.format("%s/The Daily Read 2020-02-%02d.epub", folder, index), "wb"))
        old:close()
    end
    respond(200, nil, "epub", {["content-length"]="4"})
    plugin:openEdition("paper")
    local body = calls[#calls].body
    assert(calls[#calls].url:match("/v1/kindle/download$") and body.edition == "paper" and body.day == today and body.part == "morning" and body.id == nil)
    assert(opened[#opened] == paper and shown[#shown].closed)
    assert(not lfs.attributes(folder.."/The Daily Read 2020-02-02.epub") and lfs.attributes(folder.."/The Daily Read 2020-02-03.epub"))
    Network.online = false
    local asked = #calls
    plugin:openEdition("paper")
    assert(#calls == asked and #opened == before + 2)
    Network.online = true
    respond(200, nil, "epub", {["content-length"]="4"})
    plugin:openEdition("threads")
    assert(calls[#calls].body.edition == "threads" and calls[#calls].body.part == nil and opened[#opened] == folder.."/Top Threads "..today..".epub")
    respond(200, nil, "epub", {["content-length"]="4"})
    plugin:openEdition("tech")
    assert(calls[#calls].body.edition == "tech" and calls[#calls].body.part == nil and opened[#opened] == folder.."/The Tech Read "..today..".epub")
    -- The part follows the clock; after midnight it is still the evening paper of the day before.
    local yesterday = os.date("%Y-%m-%d", realTime{year=base.year, month=base.month, day=base.day-1, hour=12})
    for _, case in ipairs({{4, today, "1 morning"}, {11, today, "1 morning"}, {12, today, "2 afternoon"},
        {17, today, "2 afternoon"}, {18, today, "3 evening"}, {23, today, "3 evening"}, {2, yesterday, "3 evening"}}) do
        clock(case[1])
        respond(200, nil, "epub", {["content-length"]="4"})
        plugin:openEdition("paper")
        responses = {}
        assert(opened[#opened] == folder.."/The Daily Read "..case[2].." "..case[3]..".epub", case[1])
    end
    assert(calls[#calls].body.part == "evening" and calls[#calls].body.day == yesterday)
    local items = {}
    plugin:addToMainMenu(items)
    assert(items.readsync.sub_item_table[2].text_func() == "This evening's paper")
    os.time = realTime
    asked = #calls
    writePair("core")
    plugin:openEdition("paper")
    writePair("full")
    assert(#calls == asked and shown[#shown].text:match("full pairing"))
end

-- Categories: shown from the dashboard, changed offline, sent as ticks only, and kept over a refresh.
reset()
do
    local ml, other = string.rep("a", 32), string.rep("b", 32)
    local function row(n, categories)
        return {id=string.format("%064d", 9000+n), title="Guide "..n, article=false, extension="epub", categories=categories}
    end
    local function board()
        return {books={row(1, {ml}), row(2, {}), row(3, {ml, other})}, continue={}, inbox=0, unfiled=1,
            categories={{id=other, name="History", count=1}, {id=ml, name="ML", count=2}}}
    end
    local function named(menu, text)
        for _, item in ipairs(menu.item_table) do if item.text == text then return item end end
        local all = {}
        for _, item in ipairs(menu.item_table) do all[#all+1] = item.text end
        error("no row "..text.." in: "..table.concat(all, " | "))
    end
    local function top() return shown[#shown] end
    respond(200, board())
    plugin:showDashboard()
    named(top(), "Categories (2)").callback()
    named(top(), "History (1)")
    named(top(), "Not in a category (1)")
    local before = #calls
    named(top(), "ML (2)").callback()
    assert(#calls == before and top().title == "ML" and #top().item_table == 2, "a complete category needs no request")

    -- Offline: tick another category for Guide 1, untick the first, and make a new one.
    Network.online = false
    local list = top()
    assert(list:onMenuHold(named(list, "Guide 1")))
    local picker = top()
    assert(picker.subtitle == "Guide 1")
    picker:onMenuSelect(named(picker, "□ History"))
    picker:onMenuSelect(named(picker, "✓ ML"))
    named(picker, "✓ History")
    named(picker, "□ ML")
    named(picker, "New category").callback()
    local input = top()
    input.typed = "  Market   making "
    input.buttons[1][2].callback()
    assert(input.closed)
    named(picker, "✓ Market making")
    picker.close_callback()
    assert(#calls == before, "nothing is sent offline")
    local value = plugin.state:account(account)
    assert(#value.queue == 2 and value.queue[1].kind == "filing" and value.queue[2].kind == "category")
    local made = value.queue[2].id
    assert(made:match("^%x+$") and #made == 32)
    assert(value.queue[1].changes[other] == true and value.queue[1].changes[ml] == false and value.queue[1].changes[made] == true)
    plugin:showCategories(account)
    named(top(), "History (2)")
    named(top(), "ML (1)")
    named(top(), "Market making (1)")
    named(top(), "Not in a category (1)")
    -- It survives a restart.
    assert(#State.new(settingsDir):account(account).queue == 2)

    -- Online again: the answer predates the changes, which are laid over it and then sent.
    Network.online = true
    respond(200, board())
    respond(200, {accepted=1})
    respond(200, {accepted=1})
    plugin:refreshDashboard(account, credential)
    assert(#value.queue == 0, "queue sent")
    local filed, created = calls[#calls-1].body, calls[#calls].body
    assert(filed.action == "file" and filed.id == row(1).id and filed.changes[other] == true and filed.changes[ml] == false)
    assert(created.action == "newCategory" and created.category == made and created.name == "Market making")
    plugin:showCategories(account)
    named(top(), "Market making (1)")
    named(top(), "ML (1)")

    -- A name that exists is reused, whatever its capitals.
    before = #calls
    plugin:newCategory(account, function(id) assert(id == ml) end)
    top().typed = "ml"
    top().buttons[1][2].callback()
    assert(#calls == before and #value.queue == 0)

    -- More in the category than the dashboard holds: ask for it, or say so when that fails.
    local wide = board()
    wide.categories[2].count = 27
    value.dashboard = wide
    respond(200, {books={row(1, {ml}), row(3, {ml}), row(50, {ml})}})
    plugin:showBookList("category", account, wide.categories[2])
    assert(calls[#calls].body.action == "category" and calls[#calls].body.category == ml and #top().item_table == 3)
    top():onMenuHold(named(top(), "Guide 50"))
    top():onMenuSelect(named(top(), "✓ ML"))
    assert(wide.categories[2].count == 26, "a document outside the dashboard still counts")
    value.queue = {}
    Network.online = false
    plugin:showBookList("category", account, wide.categories[2])
    named(top(), "24 more: connect Wi-Fi and open this list again")
    Network.online = true

    -- An older server sends no categories: nothing about them shows, and holding does nothing.
    local old = board()
    old.categories = nil
    respond(200, old)
    plugin:showDashboard()
    for _, item in ipairs(top().item_table) do assert(not tostring(item.text):match("^Categories")) end
    local count = #shown
    plugin:showBookList("library", account)
    top():onMenuHold(top().item_table[1])
    assert(#shown == count + 1)
end
print("KOReader categories, daily editions, finish marks, article pictures, reading time, Kindle status, FAT recovery, Read now, Later, offline reopen, auto-open and quiet background downloads passed")
