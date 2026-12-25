local DataStorage = require("datastorage")
local json = require("json")
local sha256 = require("ffi/sha2").sha256

local State = {}
State.__index = State

local DEFAULT_SETTINGS = {
    autoDownload = false,
    autoOpenArticles = false,
    autoProgress = true,
    autoHighlights = true,
    autoReading = true,
    articleImages = true,
    shareStatus = true,
    downloadDir = nil,
    downloadAccount = false,
    periodicSeconds = 300,
}

local function readJson(path)
    local file = io.open(path, "rb")
    if not file then return nil end
    local content = file:read("*a")
    file:close()
    local ok, value = pcall(json.decode, content)
    if not ok or type(value) ~= "table" then return nil end
    return value
end

function State.new(directory)
    return setmetatable({
        directory = directory or DataStorage:getSettingsDir(),
        counter = 0,
        accounts = {},
    }, State)
end

function State:path(name)
    return self.directory .. "/" .. name
end

function State:atomicWrite(path, value)
    self.counter = self.counter + 1
    local temporary = path .. ".tmp-" .. tostring(os.time()) .. "-" .. tostring(self.counter)
    local file, err = io.open(temporary, "wb")
    if not file then return nil, err end
    local ok, writeErr = file:write(json.encode(value))
    if not ok then
        file:close()
        os.remove(temporary)
        return nil, writeErr
    end
    file:close()
    local renamed, renameErr = os.rename(temporary, path)
    if not renamed then
        os.remove(temporary)
        return nil, renameErr
    end
    return true
end

function State:settings()
    if self.settingsValue then return self.settingsValue end
    local stored = readJson(self:path("readsync-settings.json")) or {}
    local value = {}
    for key, default in pairs(DEFAULT_SETTINGS) do
        value[key] = stored[key] == nil and default or stored[key]
    end
    value.downloadDir = stored.downloadDir
    value.autoDownload = value.autoDownload == true
    value.autoOpenArticles = value.autoOpenArticles == true
    value.autoProgress = value.autoProgress ~= false
    value.autoHighlights = value.autoHighlights ~= false
    value.autoReading = value.autoReading ~= false
    value.articleImages = value.articleImages ~= false
    value.shareStatus = value.shareStatus ~= false
    value.periodicSeconds = math.max(60, tonumber(value.periodicSeconds) or 300)
    if type(value.downloadDir) ~= "string" or value.downloadDir == "" then value.downloadDir = nil end
    if type(value.downloadAccount) ~= "string" or not value.downloadAccount:match("^%x+$") or #value.downloadAccount ~= 64 then
        value.downloadAccount = nil
    end
    self.settingsValue = value
    return value
end

function State:saveSettings()
    return self:atomicWrite(self:path("readsync-settings.json"), self:settings())
end

local function base64url(value)
    for index = 1, #value do
        local character = value:sub(index, index)
        if not character:match("%w") and character ~= "_" and character ~= "-" then return false end
    end
    return true
end

function State.accountKey(credential)
    if type(credential) ~= "string" then return nil end
    local dot = credential:find(".", 1, true)
    if not dot then return nil end
    local owner, token = credential:sub(1, dot-1), credential:sub(dot+1)
    if #owner == 0 or #owner > 180 or #token ~= 43 or not base64url(owner) or not base64url(token) then
        return nil
    end
    return sha256(owner)
end

function State:blankAccount(account)
    return {
        version = 2,
        account = account,
        queue = {},
        downloads = {},
        progress = {},
        highlights = {},
        -- Reading time by "<book id>|<local day>", and the id it is reported under.
        -- Both live in this file: losing one without the other would miscount.
        reading = {},
        device = "",
        dashboard = nil,
        lastSyncAt = 0,
        lastError = "",
        nextRetryAt = 0,
        retryCount = 0,
    }
end

function State:account(account)
    assert(type(account) == "string" and account:match("^%x+$") and #account == 64)
    if self.accounts[account] then return self.accounts[account] end
    local stored = readJson(self:path("readsync-state-" .. account .. ".json"))
    local value = self:blankAccount(account)
    if stored and stored.account == account and stored.version == 2 then
        for key, default in pairs(value) do
            if stored[key] ~= nil then value[key] = stored[key] end
        end
    end
    value.queue = type(value.queue) == "table" and value.queue or {}
    value.downloads = type(value.downloads) == "table" and value.downloads or {}
    value.progress = type(value.progress) == "table" and value.progress or {}
    value.highlights = type(value.highlights) == "table" and value.highlights or {}
    value.reading = type(value.reading) == "table" and value.reading or {}
    value.device = type(value.device) == "string" and value.device or ""
    self.accounts[account] = value
    return value
end

function State:saveAccount(account)
    local value = type(account) == "string" and self:account(account) or account
    return self:atomicWrite(self:path("readsync-state-" .. value.account .. ".json"), value)
end

local function operationKey(op)
    return table.concat({op.kind or "", op.id or "", op.mark and op.mark.markId or op.day or ""}, "|")
end

local function sameOperation(a, b)
    return operationKey(a) == operationKey(b)
        and (a.updatedAt or a.queuedAt) == (b.updatedAt or b.queuedAt)
end

function State:enqueue(account, op)
    local value = self:account(account)
    op.account = account
    op.queuedAt = op.queuedAt or os.time() * 1000
    for index, existing in ipairs(value.queue) do
        if operationKey(existing) == operationKey(op) then
            value.queue[index] = op
            self:saveAccount(value)
            return op
        end
    end
    if #value.queue >= 500 then return nil, "Offline queue is full; sync before adding more changes." end
    value.queue[#value.queue + 1] = op
    self:saveAccount(value)
    return op
end

function State:removeOperation(account, op)
    local value = self:account(account)
    for index = #value.queue, 1, -1 do
        if sameOperation(value.queue[index], op) then table.remove(value.queue, index) end
    end
    self:saveAccount(value)
end

function State:removeBookOperations(account, id, kind)
    local value = self:account(account)
    for index = #value.queue, 1, -1 do
        local op = value.queue[index]
        if op.id == id and (not kind or op.kind == kind) then table.remove(value.queue, index) end
    end
    self:saveAccount(value)
end

function State:setStatus(account, message, retryDelay)
    local value = self:account(account)
    value.lastError = message or ""
    if message and message ~= "" then
        value.retryCount = math.min((value.retryCount or 0) + 1, 8)
        value.nextRetryAt = os.time() * 1000 + (retryDelay or math.min(300000, 15000 * 2 ^ (value.retryCount - 1)))
    else
        value.retryCount = 0
        value.nextRetryAt = 0
        value.lastSyncAt = os.time() * 1000
    end
    self:saveAccount(value)
end

return State
