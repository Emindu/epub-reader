-- From koreader/ run lua test.lua, optionally --live for an unauthenticated TLS check.
local function mock(name, obj) package.loaded[name]=obj end
mock("ui/widget/container/widgetcontainer",{extend=function(_,obj) return obj end})
mock("ui/uimanager",{})
mock("ui/widget/infomessage",{})
mock("ui/event",{new=function(_,name,value) return {name,value} end})
mock("ui/network/manager",{})
mock("datastorage",{getSettingsDir=function() return "." end})
mock("socketutil",{set_timeout=function() end,reset_timeout=function() end})
mock("json",require("cjson"))
local http=require("socket.http")
local plugin=dofile("readsync.koplugin/main.lua")
local events={}
plugin.ui={document={file="Test-read-"..string.rep("a",64)..".epub"},rolling={getLastPercent=function() return .32 end},
  annotation={annotations={}},handleEvent=function(_,event) events[#events+1]=event end}
local open=io.open
io.open=function(path,...)
    if path=="./readsync.json" then return {read=function() return '{"credential":"invalid"}' end,close=function() end} end
    return open(path,...)
end
if arg[1]=="--live" then
    local https=require("ssl.https")
    local tcp=https.tcp
    https.tcp=function(params)
        params.cafile=params.cafile:gsub("^plugins/","")
        return tcp(params)
    end
    local ok,err=pcall(plugin.exchange,plugin,false)
    assert(not ok and err:match("Pair again"),err)
    print("TLS and unauthenticated rejection passed")
end
local calls={}
http.request=function(req)
    calls[#calls+1]=require("json").decode(req.source())
    req.sink('{"progress":0.47,"page":12}')
    return 1,200
end
plugin:exchange(false)
assert(events[1][1]=="GotoPercent" and events[1][2]==47)
for i=1,26 do plugin.ui.annotation.annotations[i]={drawer="lighten",text="Test",datetime="2026-01-01 12:00:00",pos0="anchor"..i} end
plugin:exchange(true)
assert(#calls[2].highlights==25 and #calls[3].highlights==1 and calls[3].progress==.32)
plugin.ui.paging={current_page=7,getLastPercent=function() return .7 end}
plugin:exchange(false)
assert(events[2][1]=="GotoPage" and events[2][2]==12)
plugin.ui.document.file="wrong.pdf"
assert(plugin:exchange(true):find("Download"))
print("KOReader events, batching and file identity passed")
