local Downloads = {}
local env

function Downloads.configure(dependencies)
    env = dependencies
end

local function parentPath(path)
    return type(path) == "string" and path:match("^(.*)/[^/]*$") or nil
end

local function validPending(record, op, account, directory)
    if type(record) ~= "table" or record.account ~= account or record.pending ~= true
        or record.ownedFinal ~= true or type(record.path) ~= "string"
        or type(record.bytes) ~= "number" or record.bytes < 0 or record.bytes > env.maxDownload
        or record.bytes % 1 ~= 0 then return false end
    local root = directory:gsub("/$", "")
    local extension = record.extension == "pdf" and "pdf" or record.extension == "txt" and "txt" or "epub"
    local suffix = "-read-"..op.id.."-"..account:sub(1, 12).."."..extension
    local filename = record.path:match("([^/]+)$") or ""
    local sourceName = type(record.source) == "string" and record.source:match("([^/]+)$") or ""
    local sourcePrefix = ".readsync-"..account:sub(1, 12).."-"..op.id.."-"
    if filename:sub(-#suffix) ~= suffix or sourceName:sub(1, #sourcePrefix) ~= sourcePrefix
        or sourceName:sub(-4) ~= ".tmp" or parentPath(record.source) ~= root then return false end
    if record.folder then
        local folder = root.."/"..filename..".readsync"
        return record.folder == folder and record.path == folder.."/"..filename
            and record.temporary == folder.."/.readsync-"..op.id..".tmp"
    end
    return record.path == root.."/"..filename
end

function Downloads.acknowledge(op, credential)
    local ok, result = pcall(env.request, credential, "/v1/kindle/sync", {action="downloaded", id=op.id})
    if ok and result.status == 200 then return true end
    if not ok or not result.status or result.status >= 500 then
        return nil, ok and result.status or nil, "Download saved; queue acknowledgement will retry after reconnect."
    end
    return nil, result.status, result.status == 401 and "Pair again; the downloaded file was kept." or "Download acknowledgement was rejected; the file was kept."
end

function Downloads.blocked(plugin, op, value, reason)
    op.conflict = true
    op.blockedReason = reason
    value.lastError = reason
    plugin.state:saveAccount(value)
    return nil, 409, reason
end

local function complete(plugin, value, record)
    record.pending = nil
    record.ownedFinal = nil
    record.source = nil
    record.temporary = nil
    record.folder = nil
    record.downloadedAt = env.nowMs()
    return plugin.state:saveAccount(value)
end

local function removePendingSources(record)
    local lfs = env.lfs
    for _, key in ipairs({"source", "temporary"}) do
        local path = record[key]
        if type(path) == "string" and path ~= record.path and lfs.attributes(path, "mode") == "file" then
            os.remove(path)
        end
    end
end

local function publishPending(plugin, op, value, record, account, directory)
    local lfs = env.lfs
    if not validPending(record, op, account, directory) then
        return Downloads.blocked(plugin, op, value, "Pending download metadata is invalid; nothing was moved or overwritten.")
    end
    local finalMode = lfs.attributes(record.path, "mode")
    if finalMode then
        if finalMode ~= "file" then
            return Downloads.blocked(plugin, op, value, "The pending destination is not a file; it was left untouched.")
        end
        local size, err = env.verifiedBytes(record.path, record.bytes)
        if not size then return Downloads.blocked(plugin, op, value, "The pending file is incomplete: "..tostring(err)) end
        removePendingSources(record)
        if not complete(plugin, value, record) then
            return nil, 409, "The file is complete but its download state could not be saved; retry acknowledgement."
        end
        return true
    end
    if not record.folder then
        return Downloads.blocked(plugin, op, value, "The pending file is missing; remove the blocked operation and download again.")
    end
    local folderMode = lfs.attributes(record.folder, "mode")
    if not folderMode then
        local made, err = lfs.mkdir(record.folder)
        if not made then return Downloads.blocked(plugin, op, value, "Could not create the exclusive download folder: "..tostring(err or "")) end
    elseif folderMode ~= "directory" then
        return Downloads.blocked(plugin, op, value, "The pending download folder is invalid; nothing was overwritten.")
    end
    if not lfs.attributes(record.temporary) then
        local size, err = env.verifiedBytes(record.source, record.bytes)
        if not size then return Downloads.blocked(plugin, op, value, "The pending source is missing or incomplete: "..tostring(err)) end
        local renamed, renameErr = os.rename(record.source, record.temporary)
        if not renamed then return Downloads.blocked(plugin, op, value, "Could not stage the verified download: "..tostring(renameErr or "")) end
    end
    local stagedSize, stagedErr = env.verifiedBytes(record.temporary, record.bytes)
    if not stagedSize then return Downloads.blocked(plugin, op, value, "The staged file is incomplete: "..tostring(stagedErr)) end
    if lfs.attributes(record.path) then
        return Downloads.blocked(plugin, op, value, "The destination appeared during publication; nothing was replaced.")
    end
    local renamed, renameErr = os.rename(record.temporary, record.path)
    if not renamed then return Downloads.blocked(plugin, op, value, "Could not publish the verified download: "..tostring(renameErr or "")) end
    local publishedSize, publishedErr = env.verifiedBytes(record.path, record.bytes)
    if not publishedSize then return Downloads.blocked(plugin, op, value, "The published file failed verification: "..tostring(publishedErr)) end
    removePendingSources(record)
    if not complete(plugin, value, record) then
        return nil, 409, "The file is complete but its download state could not be saved; retry acknowledgement."
    end
    return true
end

function Downloads.resume(plugin, op, value, record, account, credential, directory)
    local published, status, err = publishPending(plugin, op, value, record, account, directory or "")
    if not published then return nil, status, err end
    return Downloads.acknowledge(op, credential)
end

function Downloads.publish(plugin, args)
    local lfs = env.lfs
    local op, value, account = args.op, args.value, args.account
    local credential, book, directory = args.credential, args.book, args.directory
    local temporary, bytes, final, extension = args.temporary, args.bytes, args.final, args.extension
    local linked, linkErr = false, args.linkErr
    if not args.skipLink and type(lfs.link) == "function" then
        local called, result, err = pcall(lfs.link, temporary, final)
        linked = called and result or false
        linkErr = called and err or result
    end
    if linked then
        local size, err = env.verifiedBytes(final, bytes)
        if not size then
            value.downloads[op.id] = {account=account, path=final, source=temporary, bytes=bytes,
                title=book.title, extension=extension, pending=true, ownedFinal=true}
            plugin.state:saveAccount(value)
            return Downloads.blocked(plugin, op, value, "The published file failed verification: "..tostring(err))
        end
        os.remove(temporary)
        value.downloads[op.id] = {account=account, path=final, title=book.title,
            extension=extension, bytes=bytes, downloadedAt=env.nowMs()}
        if not plugin.state:saveAccount(value) then return nil, 409, "The file is complete but its download state could not be saved." end
        return Downloads.acknowledge(op, credential)
    end
    if lfs.attributes(final) then
        os.remove(temporary)
        return Downloads.blocked(plugin, op, value, "The destination appeared during publication; nothing was replaced. "..tostring(linkErr or ""))
    end
    -- FAT commonly has no hard links. Save account-scoped recovery metadata before
    -- creating an exclusive folder, then rename only verified, nonexistent paths.
    local filename = final:match("([^/]+)$")
    local folder = final..".readsync"
    local published = folder.."/"..filename
    local staged = folder.."/.readsync-"..op.id..".tmp"
    value.downloads[op.id] = {account=account, path=published, source=temporary, temporary=staged,
        folder=folder, bytes=bytes, title=book.title, extension=extension, pending=true, ownedFinal=true}
    if not plugin.state:saveAccount(value) then
        value.downloads[op.id] = nil
        os.remove(temporary)
        return nil, 409, "Could not save pending download metadata; nothing was published."
    end
    local ok, status, err = publishPending(plugin, op, value, value.downloads[op.id], account, directory)
    if not ok then return nil, status, err end
    return Downloads.acknowledge(op, credential)
end

function Downloads.discard(plugin, op, value, account, directory)
    local lfs = env.lfs
    local record = value.downloads[op.id]
    if record and record.pending and (record.account ~= account or not validPending(record, op, account, directory or "")) then
        return false, "Pending download metadata could not be validated; the operation and files were kept."
    end
    if record and record.pending and record.account == account and validPending(record, op, account, directory or "") then
        local mode = lfs.attributes(record.path, "mode")
        if mode then
            if mode ~= "file" then return false, "The pending destination is not a file; the operation and path were kept." end
            local size = env.verifiedBytes(record.path, record.bytes)
            if size then
                op.conflict, op.blockedReason = nil, nil
                complete(plugin, value, record)
                return false, "A complete file was found and kept. Use Retry to acknowledge it."
            end
            os.remove(record.path)
        end
        removePendingSources(record)
        if record.folder then lfs.rmdir(record.folder) end
        value.downloads[op.id] = nil
    end
    plugin.state:removeOperation(account, op)
    return true, "Blocked local operation removed. Existing completed downloads were not deleted."
end

return Downloads
