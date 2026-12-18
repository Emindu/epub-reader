import {test} from 'node:test';
import assert from 'node:assert/strict';
import {zipSync,strToU8} from 'fflate';
import {existsSync} from 'node:fs';
import {digest} from './auth.mjs';
import {createApp} from './app.mjs';
import {explore,resolveSource} from './knowledge.mjs';
import {extract} from './extract.mjs';
import {fixture} from '../scripts/pdf-fixture.mjs';

test('PDF pages and EPUB spine preserve citations and skip scripts',async()=>{
  const pdf=await extract(Buffer.from(fixture()),'pdf');
  assert.equal(pdf.length,5);
  assert.equal(pdf[3].chapter,'Page 4');
  assert.match(pdf[3].text,/Evidence changes/);
  const bytes=zipSync({
    'META-INF/container.xml':strToU8('<container><rootfile full-path="OPS/book.opf"/></container>'),
    'OPS/book.opf':strToU8('<package><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/><itemref idref="b"/><itemref idref="a"/></package>'),
    'OPS/a.xhtml':strToU8('<p>Last</p>'),
    'OPS/b.xhtml':strToU8('<h1>First</h1><script>ignored</script><p>Content</p>')
  });
  const epub=await extract(bytes,'epub');
  assert.equal(epub[0].chapter,'Section 1 · First');
  assert.deepEqual(epub.map(x=>x.text),['First Content','Last']);
});
test('classic fallback works with storage offline',async()=>{
  const db={evidence:async()=>[],titles:async()=>new Map(),semantic:{read(){throw Error();}}};
  assert.equal((await explore(db,'u',{query:'car'})).mode,'fallback');
  assert.deepEqual((await explore(db,'u',{query:'car',mode:'classic'})).hits,[]);
});
test('opt-in indexing, synonym retrieval, graph, stale/deleted sources and erasure',{
  skip:!existsSync(new URL('./model/model_quantized.onnx',import.meta.url))
},async()=>{
  const rows=['Automobile repair and maintenance','Vehicle servicing and engine repair','Birdwatching in the rainforest'].map((title,i)=>({
    kind:'book',id:digest('book|*|key'+i),key:'key'+i,updatedAt:10,data:{title,format:'md'}
  }));
  let snapshot={},reads=0;
  const db={
    evidence:async()=>[],catalog:async()=>rows,
    titles:async()=>new Map(rows.map(r=>[r.id,r])),
    get:async(_,id)=>rows.find(r=>r.id===id),
    file:async(_,key)=>{reads++;return Buffer.from('# Guide\n'+rows.find(r=>r.key===key).data.title);},
    semantic:{
      read:async uid=>{assert.equal(uid,'alice');return structuredClone(snapshot);},
      write:async(uid,g,index)=>{assert.equal(uid,'alice');snapshot={generation:1,index};},
      erase:async()=>{snapshot={};}
    }
  };
  const server=createApp({db,issuer:'https://test.example',allowed:new Set(['alice']),verify:async uid=>({uid})}).listen(0,'127.0.0.1');
  await new Promise(r=>server.once('listening',r));
  try{
    const post=(action,user='alice')=>fetch('http://127.0.0.1:'+server.address().port+'/live/semantic',{
      method:'POST',headers:{origin:'http://tauri.localhost',authorization:'Bearer '+user,'content-type':'application/json'},body:JSON.stringify({action})
    });
    assert.equal((await post('enable','other')).status,401);
    assert.equal((await (await post('step')).json()).enabled,false);
    assert.equal((await (await post('enable')).json()).remaining,3);
    for(let i=0;i<3;i++)assert.equal((await post('step')).status,200);
    assert.equal(reads,3);
    const query=()=>explore(db,'alice',{query:'car mechanic'});
    const result=await query();
    assert.equal(result.mode,'hybrid');
    assert.ok(result.hits.length);
    const hit=result.hits[0];
    assert.notEqual(hit.book,'key2');
    assert.equal((await resolveSource(db,'alice',hit.source)).chapter,'Guide');
    assert.ok((await explore(db,'alice',{})).topics.length);
    const row=rows.find(r=>r.key===hit.book);
    row.updatedAt++;
    assert.equal(await resolveSource(db,'alice',hit.source),undefined);
    snapshot.index.scanned=0;
    await post('scan');await post('step');assert.equal(reads,4);
    row.deleted=true;
    assert.ok(!(await query()).hits.some(p=>p.book===hit.book));
    await post('disable');
    assert.deepEqual((await query()).hits,[]);
  }finally{server.close();}
});
