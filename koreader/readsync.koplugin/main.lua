local Widget = require("ui/widget/container/widgetcontainer")
local Manager = require("ui/uimanager")
local Info = require("ui/widget/infomessage")
local Event = require("ui/event")
local Network = require("ui/network/manager")
local Storage = require("datastorage")
local json = require("json")
local http = require("socket.http")
local socketutil = require("socketutil")
local ltn12 = require("ltn12")
local Read = Widget:extend{name="readsync", is_doc_only=true}

function Read:init()
    self.ui.menu:registerToMainMenu(self)
end

-- Check both the Google trust chain and the Cloud Run hostname before sending a key.
local host = "read-sync-82386277894.asia-south1.run.app"
local function connect()
    local client = require("ssl.https").tcp({
        verify="peer", cafile="plugins/readsync.koplugin/google.pem"
    })()
    local establish = client.connect
    function client:connect(name, port)
        assert(name == host)
        assert(establish(self, name, port))
        local san = self:getpeercertificate():extensions()["2.5.29.17"]
        for _,dns in ipairs(san and san.dNSName or {}) do
            if dns == host or dns == "*.asia-south1.run.app" then return 1 end
        end
        self:close()
        error("Server certificate mismatch")
    end
    return client
end

local function request(key, data)
    local response = {}
    local body = json.encode(data)
    socketutil:set_timeout(10, 30)
    local ok, _, status = pcall(http.request, {
        url="https://"..host..":443/v1/kindle/sync",
        method="POST", redirect=false, create=connect,
        headers={authorization="ReadDevice "..key, ["content-type"]="application/json", ["content-length"]=tostring(#body)},
        source=ltn12.source.string(body), sink=ltn12.sink.table(response),
    })
    socketutil:reset_timeout()
    if not ok or tonumber(status) ~= 200 then
        if tonumber(status) == 401 then error("Pair again in Read Sync settings.", 0) end
        error("Sync failed. Check Wi-Fi, account and document. Retry from this book.", 0)
    end
    return json.decode(table.concat(response))
end

local function highlight(item)
    if not item.drawer or not item.text or not item.text:find("%S") then return end
    local y,m,d,h,min,s = (item.datetime or ""):match("(%d+)%-(%d+)%-(%d+) (%d+):(%d+):(%d+)")
    if not y then return end
    local stamp = os.time{year=tonumber(y), month=tonumber(m), day=tonumber(d),
                          hour=tonumber(h), min=tonumber(min), sec=tonumber(s)}
    local anchor = item.pos0 or item.page
    if type(anchor) == "table" then
        anchor = table.concat({item.page or "", anchor.x or "", anchor.y or ""}, "/")
    end
    return {text=item.text, anchor=tostring(anchor), createdAt=stamp*1000, chapter=item.chapter, note=item.note}
end

function Read:exchange(push)
    local id = self.ui.document.file:match("%-read%-(%x+)%.%w+$")
    if not id or #id ~= 64 then return "Download from a Read shelf using Use server filenames." end
    local file = io.open(Storage:getSettingsDir().."/readsync.json", "r")
    if not file then return "Pair in Read and copy readsync.json into koreader/settings/." end
    local config = file:read("*a")
    file:close()
    local key = json.decode(config).credential
    if not push then
        local result = request(key, {action="pull", id=id})
        if type(result.progress) ~= "number" then return "No position in Read yet." end
        if self.ui.paging and type(result.page) == "number" then
            self.ui:handleEvent(Event:new("GotoPage", result.page))
        else
            self.ui:handleEvent(Event:new("GotoPercent", result.progress*100))
        end
        return "Loaded Read position."
    end
    local reader = self.ui.paging or self.ui.rolling
    local data = {action="push", id=id, progress=reader:getLastPercent(), page=reader.current_page}
    local batch, count, skipped = {}, 0, 0
    for _,item in ipairs(self.ui.annotation and self.ui.annotation.annotations or {}) do
        local mark = highlight(item)
        if mark and #mark.text <= 12000 and #mark.anchor <= 1024 then
            batch[#batch+1] = mark
            count = count+1
        elseif item.drawer then skipped = skipped+1 end
        if #batch == 25 then
            request(key, {action="push", id=id, highlights=batch})
            batch = {}
        end
    end
    if #batch > 0 then data.highlights = batch end
    request(key, data)
    return "Position sent. Highlights submitted: "..count..". Skipped: "..skipped.."."
end

function Read:addToMainMenu(menu)
    local function run(push)
        Network:runWhenOnline(function()
            local ok, message = pcall(self.exchange, self, push)
            Manager:show(Info:new{text=ok and message or
                (tostring(message):find("^Pair again") and message or "Sync failed. Check pairing, file and Wi-Fi.")})
        end)
    end
    menu.readsync = {text="Read sync", sub_item_table={
        {text="Load position from Read", callback=function() run(false) end},
        {text="Overwrite Read position and send highlights", callback=function() run(true) end},
    }}
end
return Read
