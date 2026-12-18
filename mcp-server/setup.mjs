// Print portable client settings by default. Only explicit flags register a client.
import { fileURLToPath } from 'node:url';
import { readFile, writeFile, copyFile, rename, mkdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const name = 'read-connect';
const script = fileURLToPath(new URL('./server.mjs',import.meta.url));
const entry = {command:process.execPath,args:[script]};
const args = process.argv.slice(2);
const config = {mcpServers:{[name]:entry}};
if (!args.length) {
  console.log('Claude Desktop JSON\n'+JSON.stringify(config,null,2));
  console.log('\nChatGPT Desktop / Codex TOML\n[mcp_servers.read-connect]\ncommand = '+JSON.stringify(entry.command)+'\nargs = '+JSON.stringify(entry.args));
} else if (args[0]==='--chatgpt' && args.length===1) {
  const cli = process.platform==='win32'?'codex.exe':'codex';
  const existing = spawnSync(cli,['mcp','get',name,'--json'],{encoding:'utf8'});
  if (existing.error) throw new Error('Install the Codex CLI or use the printed TOML configuration.');
  if (existing.status===0) {
    console.log('read-connect already exists. Leaving this entry unchanged.');
  } else {
    const result = spawnSync(cli,['mcp','add',name,'--',entry.command,script],{stdio:'inherit'});
    if (result.status!==0) throw new Error('Codex could not register Read Connect.');
  }
} else if (args[0]==='--claude' && args.length<=2) {
  const base = process.platform==='win32'?process.env.APPDATA:
    process.platform==='darwin'?join(homedir(),'Library','Application Support'):join(homedir(),'.config');
  const packaged = process.platform==='win32' && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA,'Claude-Data','claude_pzs8sxrjxfjjc','claude_desktop_config.json') : null;
  const file = args[1] ? resolve(args[1]) : packaged && existsSync(packaged)
    ? packaged : join(base,'Claude','claude_desktop_config.json');
  if (!file.endsWith('claude_desktop_config.json')) throw new Error('Select claude_desktop_config.json in Claude Desktop.');
  const raw = await readFile(file,'utf8').catch(e => { if(e.code==='ENOENT')return null; throw e; });
  const data = raw===null ? {} : JSON.parse(raw.replace(/^\uFEFF/,''));
  if (!data || typeof data!=='object' || Array.isArray(data)) throw new Error('Invalid Claude configuration.');
  data.mcpServers ??= {};
  if (typeof data.mcpServers!=='object' || Array.isArray(data.mcpServers)) throw new Error('Invalid mcpServers configuration.');
  if (Object.hasOwn(data.mcpServers,name)) {
    console.log('read-connect already exists. Leaving this entry unchanged.');
  } else {
    await mkdir(dirname(file),{recursive:true});
    if (raw!==null) await copyFile(file,file+'.backup-'+Date.now());
    data.mcpServers[name]=entry;
    const temp=file+'.read-connect-'+process.pid;
    await writeFile(temp,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});
    await rename(temp,file);
    console.log('Registered Read Connect in '+file+'. Restart Claude Desktop.');
  }
} else {
  console.error('Usage: node mcp-server/setup.mjs [--claude [path-to-claude_desktop_config.json] | --chatgpt]');
  process.exitCode=1;
}
