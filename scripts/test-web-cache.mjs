import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

let url=process.argv[2],server;
try{
  if(!url){
    server=spawn(process.execPath,['web/server/server.mjs'],{env:{...process.env,PORT:'0',K_SERVICE:'read-test'},stdio:['ignore','pipe','inherit']});
    const [msg]=await once(server.stdout,'data');
    url=msg.toString().trim().split(' ').at(-1);
  }
  for(const path of ['/','/index.html','/manifest.webmanifest','/voca/model/config.json']){
    const response=await fetch(url+path);
    assert.equal(response.status,200);
    const tag=response.headers.get('etag');
    assert.ok(tag);
    assert.match(response.headers.get('cache-control'),path.includes('voca')?/max-age=86400/:/no-cache/);
    const body=await response.text();
    if(path==='/'){
      const asset=body.match(/\/assets\/index-[^"]+\.js/)[0];
      assert.match((await fetch(url+asset,{method:'HEAD'})).headers.get('cache-control'),/immutable/);
    }
    const cached=await fetch(url+path,{headers:{'If-None-Match':tag}});
    assert.equal(cached.status,304);
    assert.equal(await cached.text(),'');
    assert.equal((await fetch(url+path,{method:'HEAD',headers:{'If-None-Match':'"stale"'}})).status,200);
  }
  assert.equal((await fetch(url+'/api/article?url=https://example.org',{headers:{'X-Read-Client':'1'}})).status,401);
  // Compressed on the wire, and the same bytes for a client without Brotli.
  for(const path of ['/','/voca/model/phonemizer/lexicon.tsv']){
    const plain=await fetch(url+path,{headers:{'Accept-Encoding':'identity'}}),small=await fetch(url+path,{headers:{'Accept-Encoding':'br'}});
    assert.equal(plain.headers.get('content-encoding'),null);
    assert.equal(small.headers.get('content-encoding'),'br');
    assert.match(small.headers.get('vary'),/accept-encoding/i);
    const body=await plain.text();
    assert.equal(await small.text(),body);
    assert.ok(Number(small.headers.get('content-length'))<body.length/3);
  }
  console.log('Static cache, shell revalidation, conditional 304s and authenticated importer passed');
}finally{server?.kill();}
