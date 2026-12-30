import {fileURLToPath} from "node:url";
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {metrics,open,ingest,requeue,claim,settle,bank,receive} from './store.mjs';
const sample={shop:'shop1',payment:'pay7',event:'evt1',account:'A',paise:39900};
test('event retries, changed IDs and tenant boundaries',()=>{
  const db=open(':memory:');
  for(const paise of [0,-2,1.5,'4',Infinity])assert.equal(ingest(db,{...sample,paise}),'invalid');
  assert.equal(ingest(db,sample),'queued');
  assert.equal(ingest(db,{...sample,event:'evt2'}),'duplicate');
  assert.equal(ingest(db,{...sample,payment:'pay8'}),'conflict');
  assert.equal(ingest(db,{...sample,event:'evt3',paise:1}),'conflict');
  assert.equal(ingest(db,{...sample,shop:'shop2'}),'queued');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jobs').get().n,2);
  db.close();
});
test('a late worker cannot undo a newer acknowledgement',()=>{
  const db=open(':memory:');ingest(db,sample,0);
  const a=claim(db,0,10);assert.equal(claim(db,9),undefined);
  const b=claim(db,10,10);assert.equal(settle(db,b,'accepted'),'done');
  assert.equal(settle(db,a,'unavailable'),'stale');db.close();
});
test('outages back off then stop for review',()=>{
  const db=open(':memory:');ingest(db,sample,0);
  let now=0;
  for(let i=1;i<=5;i++){
    const job=claim(db,now);assert.equal(job.attempts,i);
    assert.equal(settle(db,job,'unavailable',now),i===5?'review':'retry');
    now+=5000*2**(i-1);assert.equal(claim(db,now-1),undefined);
  }
  assert.equal(claim(db,now+1),undefined);db.close();
});
test('receiver rejects a changed account on a previously credited reference',()=>{
  const db=bank(':memory:');assert.equal(receive(db,sample),'accepted');
  assert.equal(receive(db,{...sample,account:'B'}),'rejected');db.close();
});
test('crash between remote credit and local acknowledgement',{timeout:20000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'recovery-'));
  const env={...process.env,DATA_DIR:dir,BANK_PORT:'0',PORT:'0',LEASE_MS:'650'};
  const children=[];
  t.after(async()=>{
    await Promise.all(children.map(async c=>{if(c.exitCode===null && !c.signalCode){const done=once(c,'exit');c.kill();await done}}));
    rmSync(dir,{recursive:true,force:true});
  });
  function start(...args){
    const c=spawn(process.execPath,[fileURLToPath(new URL('./service.mjs',import.meta.url)),...args],{env,stdio:['ignore','pipe','inherit']});
    children.push(c);return c;
  }
  async function listen(name){
    const c=start(name);
    const [data]=await once(c.stdout,'data');
    return String(data).trim().split(' ')[1];
  }
  env.BANK_PORT=await listen('bank');
  const port=await listen('inbox');
  const url='http://127.0.0.1:';
  const post=x=>fetch(url+port+'/events',{method:'POST',body:JSON.stringify(x)}).then(r=>r.json());
  const status=p=>fetch(url+p+'/status').then(r=>r.json());
  const times=[];
  const before=performance.now();
  const timed=async x=>{
    const start=performance.now();
    const reply=await post(x);
    times.push(performance.now()-start);
    return reply;
  };
  const replies=await Promise.all(Array.from({length:100},(_,i)=>timed({...sample,event:'ev'+(i%10)})));
  const batchMs=performance.now()-before;
  times.sort((a,b)=>a-b);
  assert.equal(replies.filter(x=>x.status==='queued').length,1);
  assert.equal(replies.filter(x=>x.status==='duplicate').length,99);
  assert.equal((await post({...sample,paise:1})).status,'conflict');
  const [exit]=await once(start('worker','--crash-after-credit'),'exit');assert.equal(exit,42);
  assert.equal((await status(port)).jobs[0].state,'sending');
  assert.equal((await status(env.BANK_PORT)).credits.length,1);
  const restart=performance.now();
  start('worker');start('worker');
  let recovered;
  for(let i=0;i<80;i++){
    recovered=await status(port);
    if(recovered.jobs[0].state==='done')break;
    await delay(100);
  }
  const credits=(await status(env.BANK_PORT)).credits;
  assert.equal(recovered.jobs[0].state,'done');
  assert.equal(recovered.jobs[0].attempts,2);
  assert.equal(recovered.audit[0].detail,'replayed');
  assert.equal(credits.length,1);assert.equal(credits[0].paise,sample.paise);
  const recoveryMs=performance.now()-restart;
  const report=await fetch(url+port+'/metrics').then(r=>r.json());
  assert.deepEqual(report,{counts:{queued:0,sending:0,retry:0,review:0,done:1},expired:0,duplicates:99,conflicts:1,replays:1});
  console.log(JSON.stringify({batchMs,p50:times[49],p95:times[94],recoveryMs,deliveries:100,duplicates:99,crashExit:exit,attempts:recovered.jobs[0].attempts,credits:credits.length,paise:credits[0].paise,receipt:recovered.audit[0].detail}));
});

test('five lost acknowledgements require review, even when no worker settles',()=>{
  const db=open(':memory:');
  ingest(db,sample,0);
  let job;
  for(let i=0;i<5;i++)job=claim(db,i*10,10);
  assert.equal(metrics(db,49).expired,0);
  assert.equal(metrics(db,50).expired,1);
  assert.equal(claim(db,50,10),undefined);
  assert.equal(settle(db,job,'accepted'),'stale');
  assert.equal(metrics(db,51).counts.review,1);
  assert.equal(db.prepare("SELECT detail FROM audit ORDER BY seq DESC LIMIT 1").get().detail,'lease-expired');
  db.close();
});

test('overdue retry precedes 500 new arrivals and survives a 15 second outage',()=>{
  const db=open(':memory:');
  ingest(db,sample,0);
  assert.equal(settle(db,claim(db,0),'unavailable',0),'retry');
  for(let i=0;i<500;i++)ingest(db,{...sample,payment:'later'+i,event:'late'+i},6000+i);
  const retry=claim(db,15001);
  assert.equal(retry.payment,sample.payment);
  assert.equal(settle(db,retry,'accepted',15002),'done');
  db.close();
});
test('operator can grant one extra try without reviving a stale lease',()=>{
  const db=open(':memory:');ingest(db,sample,0);
  let job;
  for(let i=0;i<5;i++) job=claim(db,i*10,10);
  claim(db,50,10);
  const id=db.prepare("SELECT seq FROM audit WHERE action='review'").get().seq;
  assert.equal(requeue(db,id,51),true);
  assert.equal(requeue(db,id,51),false);
  const next=claim(db,51);
  assert.equal(settle(db,job,'accepted',52),'stale');
  assert.equal(settle(db,next,'unavailable',53),'review');
  assert.equal(requeue(db,id,54),false);
  db.close();
});
test('rejected credits cannot be requeued',()=>{
  const db=open(':memory:');ingest(db,sample,0);
  settle(db,claim(db,0),'rejected');
  assert.equal(requeue(db,db.prepare("SELECT max(seq) AS id FROM audit").get().id),false);
  db.close();
});
