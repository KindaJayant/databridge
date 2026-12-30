import {pathToFileURL} from 'node:url';

// Compare a provider observation with an independent order expectation.
// A match never triggers a transfer, retry or settlement.
export async function verify({payment,order,paise}, env=process.env, request=fetch) {
  const key=env.RAZORPAY_TEST_KEY_ID, secret=env.RAZORPAY_TEST_KEY_SECRET;
  if(!/^rzp_test_[a-zA-Z0-9]+$/.test(key) || !secret) throw Error('Test credentials required');
  if(!/^pay_[a-zA-Z0-9]+$/.test(payment) || !/^order_[a-zA-Z0-9]+$/.test(order) ||
     !Number.isSafeInteger(paise) || paise<=0) throw Error('Check payment ID, order ID and integer paise');
  const review = reason=>({decision:'review',reason});
  let r,p;
  try {
    r=await request('https://api.razorpay.com/v1/payments/'+payment,{
      method:'GET',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{Authorization:'Basic '+Buffer.from(key+':'+secret).toString('base64')}
    });
    if(!r.ok) return review('HTTP '+r.status);
    p=await r.json();
  } catch {return review('No usable provider response')}
  if(p?.entity!=='payment'||p.id!==payment||p.order_id!==order) return review('Identity mismatch');
  if(p.currency!=='INR'||p.amount!==paise) return review('Currency or amount mismatch');
  if(p.amount_refunded!==0||p.refund_status!==null) return review('Refund or unknown refund state');
  if(p.status!=='captured'||p.captured!==true) return review('Capture unconfirmed');
  return {decision:'matched',reason:'Captured payment matches the order'};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const [payment,order,value]=process.argv.slice(2);
    const result=await verify({payment,order,paise:Number(value)});
    console.log(JSON.stringify(result));
    if(result.decision!=='matched') process.exitCode=2;
  } catch(e) {console.error(e.message);process.exitCode=1}
}
