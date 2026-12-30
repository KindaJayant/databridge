import test from 'node:test';
import assert from 'node:assert/strict';
import {verify} from './provider.mjs';
const order={payment:'pay_Synthetic1',order:'order_Synthetic1',paise:39900};
const env={RAZORPAY_TEST_KEY_ID:'rzp_test_fixture',RAZORPAY_TEST_KEY_SECRET:'fixture'};
const record={entity:'payment',id:order.payment,order_id:order.order,amount:39900,currency:'INR',
  amount_refunded:0,refund_status:null,status:'captured',captured:true,email:'private@example.invalid'};
test('reject non-test configuration and invalid IDs before any request',async()=>{
  let calls=0;
  const request=()=>calls++;
  await assert.rejects(verify(order,{...env,RAZORPAY_TEST_KEY_ID:'rzp_live_fixture'},request));
  await assert.rejects(verify({...order,payment:'pay_../bad'},env,request));
  await assert.rejects(verify({...order,paise:0.1},env,request));
  assert.equal(calls,0);
});
test('exact match only, no provider payload in output',async()=>{
  for(const patch of [{},{entity:'order'},{id:'pay_wrong'},{order_id:null},{amount:39899},
    {currency:'USD'},{amount_refunded:10},{refund_status:'full'},{captured:false},{status:'authorized'}]){
    const result=await verify(order,env,async(url,opts)=>{
      assert.equal(url,'https://api.razorpay.com/v1/payments/'+order.payment);
      assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');
      return Response.json({...record,...patch});
    });
    assert.equal(result.decision,Object.keys(patch).length?'review':'matched');
    assert.ok(!JSON.stringify(result).includes(record.email));
  }
});
test('unavailable or malformed provider data goes to review',async()=>{
  for(const request of [()=>{throw Error('timeout')},()=>new Response('bad'),... [401,404,429,503].map(status=>()=>new Response('',{status}))]){
    assert.equal((await verify(order,env,request)).decision,'review');
  }
});
