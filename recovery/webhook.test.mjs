import test from 'node:test';
import assert from 'node:assert/strict';
import {receiver} from './webhook.mjs';
import {createHmac} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {join} from 'node:path';
const env={RAZORPAY_TEST_KEY_ID:'rzp_test_mock',RAZORPAY_TEST_KEY_SECRET:'mock',RAZORPAY_TEST_WEBHOOK_SECRET:'test',TEST_ORDER_ID:'order_demo',TEST_AMOUNT_PAISE:'100'};
const p={entity:'payment',id:'pay_1',order_id:'order_demo',amount:100,status:'captured',captured:true,currency:'INR',amount_refunded:0,refund_status:null};
test('receiver rejects live configuration',()=>assert.throws(()=>receiver(':memory:',{...env,RAZORPAY_TEST_KEY_ID:'rzp_live_mock'})));
test('signed delivery, independent verification, concurrent replay and restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'test-events-'));
  let server, calls=0,record={...p,amount_refunded:1};
  t.after(async()=>{if(server.listening)await stop();rmSync(dir,{recursive:true})});
  async function stop(){await new Promise(resolve=>server.close(resolve))}
  async function start(){
    server=receiver(join(dir,'events.db'),env,async()=>{calls++;return Response.json(record)});
    server.listen(0,'127.0.0.1');await once(server,'listening');
  }
  await start();
  const send=(entity=p,suffix='',event='evt1')=>{
    const raw=JSON.stringify({event:'payment.captured',payload:{payment:{entity}}});
    return fetch('http://127.0.0.1:'+server.address().port+'/test/captured',{method:'POST',body:raw+suffix,headers:{
      'x-razorpay-event-id':event,'x-razorpay-signature':createHmac('sha256','test').update(raw).digest('hex')}});
  };
  assert.equal((await send(p,' ')).status,401);
  assert.equal((await send(p,' '.repeat(66000))).status,413);
  assert.equal((await send({...p,amount:99})).status,409);
  assert.equal(calls,0);
  assert.equal((await send()).status,503);
  record=p;
  const results=await Promise.all(Array.from({length:12},async()=> (await send()).text()));
  assert.equal(results.filter(v=>v==='recorded').length,1);
  assert.equal(results.filter(v=>v==='already recorded').length,11);
  await stop(); await start();
  assert.equal(await (await send(p,'','evt2')).text(),'already recorded');
  assert.equal((await send({...p,id:'pay_2'})).status,409);
});
