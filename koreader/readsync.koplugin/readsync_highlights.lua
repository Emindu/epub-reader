local json = require("json")
local sha256 = require("ffi/sha2").sha256

local Highlights = {}

local function anchorOf(item)
    local anchor = item.pos0 or item.page
    if type(anchor) == "table" then
        anchor = table.concat({item.page or anchor.page or "", anchor.x or "", anchor.y or ""}, "/")
    end
    return tostring(anchor or "")
end

local function createdAt(item)
    local y, m, d, h, min, s = (item.datetime or ""):match("(%d+)%-(%d+)%-(%d+) (%d+):(%d+):(%d+)")
    if not y then return nil end
    return os.time({
        year = tonumber(y), month = tonumber(m), day = tonumber(d),
        hour = tonumber(h), min = tonumber(min), sec = tonumber(s),
    }) * 1000
end

function Highlights.mark(item)
    if not item.drawer or type(item.text) ~= "string" or not item.text:find("%S") then return nil end
    local stamp = createdAt(item)
    local anchor = anchorOf(item)
    if not stamp or #item.text > 12000 or #anchor > 1024 or anchor == "" then return nil end
    return {
        text = item.text,
        anchor = anchor,
        createdAt = stamp,
        chapter = type(item.chapter) == "string" and item.chapter or nil,
        note = type(item.note) == "string" and item.note or "",
        color = type(item.color) == "string" and item.color or "yellow",
        drawer = item.drawer,
    }
end

function Highlights.ensureId(item, account, mark)
    mark = mark or Highlights.mark(item)
    if not mark then return nil end
    local id = item.readsync_id
    if type(id) ~= "string" or not id:match("^%x+$") or #id ~= 64 then
        id = sha256(json.encode({mark.anchor, mark.createdAt, mark.text}))
        item.readsync_id = id
    end
    item.readsync_account = account
    mark.markId = id
    return mark
end

function Highlights.find(annotations, id)
    for index, item in ipairs(annotations or {}) do
        if item.readsync_id == id then return item, index end
    end
end

function Highlights.key(markId)
    return "koreader:" .. markId
end

function Highlights.shadowKey(bookId, markId)
    return bookId .. ":" .. markId
end

local function datetime(stamp)
    return os.date("%Y-%m-%d %H:%M:%S", math.floor(stamp / 1000))
end

-- New remote annotations can be reconstructed exactly for reflowable xpointers.
-- Paged/PDF marks have renderer-specific boxes, so only edits to an existing local
-- mark are applied there; a new paged mark is skipped rather than drawing it wrongly.
function Highlights.remoteItem(data, markId, account, ui)
    if type(data) ~= "table" or type(data.text) ~= "string" or not data.text:find("%S") then return nil end
    if type(data.createdAt) ~= "number" or type(data.anchor) ~= "string" then return nil end
    local item = {
        text = data.text,
        note = type(data.note) == "string" and data.note or nil,
        chapter = type(data.chapter) == "string" and data.chapter or nil,
        datetime = datetime(data.createdAt),
        drawer = type(data.drawer) == "string" and data.drawer or "lighten",
        color = type(data.color) == "string" and data.color or "yellow",
        readsync_id = markId,
        readsync_account = account,
        readsync_imported = true,
    }
    if ui.rolling and data.anchor:sub(1, 1) == "/" then
        item.pos0 = data.anchor
        item.page = data.anchor
        return item
    end
    return nil
end

function Highlights.updateExisting(item, data)
    if type(data.text) == "string" and data.text:find("%S") then item.text = data.text end
    if type(data.note) == "string" then item.note = data.note ~= "" and data.note or nil end
    if type(data.chapter) == "string" then item.chapter = data.chapter end
    if type(data.color) == "string" then item.color = data.color end
    if type(data.drawer) == "string" then item.drawer = data.drawer end
end

function Highlights.todayCount(annotations)
    local today = os.date("%Y-%m-%d")
    local count = 0
    for _, item in ipairs(annotations or {}) do
        if item.drawer and type(item.datetime) == "string" and item.datetime:sub(1, 10) == today then
            count = count + 1
        end
    end
    return count
end

return Highlights
