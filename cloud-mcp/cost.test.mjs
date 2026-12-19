import test from 'node:test';
import assert from 'node:assert/strict';
import {measure} from './usage.mjs';
import {scan} from './semantic.mjs';
import {explore} from './knowledge.mjs';
import {pack} from './encoder.mjs';
import {existsSync} from 'node:fs';

test('bootstrap watermark, tombstones, out-of-order device clocks, retries and idle scans',async()=>{
  let calls=0;
  const old={id:'old',seq:7,kind:'book',updatedAt:13};
  const db={
    revision:async()=>7,catalog:async()=>{calls++;return [old];},
    changes:async(_,since)=>since===7?[{...old,seq:8,deleted:true},
      {id:'other',kind:'highlight',seq:9,updatedAt:2},{id:'ignore',seq:10,kind:'progress'}]:[]
  };
  const index={records:{old:{kind:'book',version:13,parts:[]}}};
  await scan(db,'u',index);
  assert.equal(index.since,7);
  await scan(db,'u',index);
  assert.deepEqual(index.todo,['other']);
  assert.equal(index.since,10);
  assert.ok(!index.records.old);
  index.records.other={kind:'highlight',version:2,parts:[]};
  index.records.missed={kind:'book',skipped:true,failedAt:1,parts:[]};
  await scan(db,'u',index);
  assert.deepEqual(index.todo,['missed']);
  index.todo=[];
  assert.equal(await scan(db,'u',index),false);
  assert.equal(calls,1);
  db.changes=async()=>Array.from({length:1001},(_,i)=>({seq:i+11,id:'id'+i,kind:'progress'}));
  await scan(db,'u',index);
  assert.equal(index.more,true);
  assert.equal(index.since,1010);
});

test('cache rechecks UID, query, sync cursor, and index generation',{
  skip:!existsSync(new URL('./model/model_quantized.onnx',import.meta.url))
},async()=>{
  let loads=0,seq=1,generation=1;
  const db={
    revision:async()=>seq,evidence:async()=>[],titles:async()=>new Map(),
    semantic:{generation:async()=>generation,read:async()=>{
      loads++;
      return {index:{links:[],todo:[],records:{one:{parts:[{book:'a',text:'test',vector:pack(new Float32Array(384))}]}}}};
    }}
  };
  const lookup=(user='a',query='test')=>explore(db,user,{query});
  await lookup();await lookup();assert.equal(loads,1);
  await lookup('b');await lookup('a','other');assert.equal(loads,3);
  seq++;await lookup();generation++;await lookup();assert.equal(loads,5);
  generation=0;await lookup();assert.equal(loads,6);
});

test('usage totals include only Read services and use Pacific day and month boundaries',async()=>{
  const report=await measure('test','fixture',new Date('2026-03-12T00:15:00Z'),async(url,options)=>{
    assert.equal(options.headers.Authorization,'Bearer fixture');
    const params=new URL(url).searchParams;
    const run=params.get('filter').includes('run.googleapis');
    assert.equal(params.get('interval.startTime'),run?'2026-03-01T08:00:00.000Z':'2026-03-11T07:00:00.000Z');
    return Response.json({timeSeries:['read-web','unrelated'].map(service_name=>({
      resource:{labels:{service_name}},points:[{value:{int64Value:'3'}},{value:{doubleValue:2.5}}]
    }))});
  });
  assert.deepEqual(report.metrics.requests,{'read-sync':0,'read-connect':0,'read-web':5.5});
  assert.equal(report.metrics.reads.all,11);
});
