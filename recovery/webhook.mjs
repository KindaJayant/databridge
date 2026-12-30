import {createServer} from 'node:http';
import {createHmac,timingSafeEqual} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {verify} from './provider.mjs';

// A single test order. This receiver records observations only.
export function receiver(file,env=process.env,request=fetch){
  const secret=env.RAZORPAY_TEST_WEBHOOK_SECRET;
  const order=env.TEST_ORDER_ID, paise=Number(env.TEST_AMOUNT_PAISE);
  if(!secret || !/^rzp_test_[a-zA-Z0-9]+$/.test(env.RAZORPAY_TEST_KEY_ID) ||
     !env.RAZORPAY_TEST_KEY_SECRET || !/^order_[a-zA-Z0-9]+$/.test(order) ||
     !Number.isSafeInteger(paise) || paise<1) throw Error('Configure one sandbox order and test keys');
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE IF NOT EXISTS matches(event TEXT PRIMARY KEY, payment TEXT UNIQUE, order_id TEXT UNIQUE, paise INTEGER)');
  const save=db.prepare('INSERT OR IGNORE INTO matches VALUES(?,?,?,?)');
  const find=db.prepare('SELECT * FROM matches WHERE event=? OR payment=? OR order_id=?');
  const server=createServer(async(req,res)=>{
    const finish=(status,text)=>{res.writeHead(status,{'Content-Type':'text/plain'});res.end(text)};
    if(req.method!=='POST'||req.url!=='/test/captured') return finish(404,'unknown');
    try {
      const parts=[];
      let n=0;
      for await(const chunk of req){
        n+=chunk.length;
        if(n>65536) return finish(413,'too large');
        parts.push(chunk);
      }
      const raw=Buffer.concat(parts);
      const sig=req.headers['x-razorpay-signature']||'';
      const expected=createHmac('sha256',secret).update(raw).digest();
      if(!/^[a-f0-9]{64}$/i.test(sig)||!timingSafeEqual(expected,Buffer.from(sig,'hex'))) return finish(401,'invalid signature');
      const event=req.headers['x-razorpay-event-id'];
      if(!/^[a-z0-9_-]{1,128}$/i.test(event||'')) return finish(400,'invalid event ID');
      const body=JSON.parse(raw);
      if(body?.event!=='payment.captured') return finish(200,'ignored');
      const p=body.payload?.payment?.entity;
      if(!/^pay_[a-zA-Z0-9]+$/.test(p?.id)||p.order_id!==order||p.currency!=='INR'||p.amount!==paise||p.status!=='captured'||p.captured!==true)
        return finish(409,'review');
      const replay=()=>{
        const row=find.get(event,p.id,order);
        if(!row) return false;
        if(row.payment===p.id&&row.order_id===order&&row.paise===paise) finish(200,'already recorded');
        else finish(409,'review');
        return true;
      };
      if(replay()) return;
      const result=await verify({payment:p.id,order,paise},env,request);
      if(result.decision!=='matched') return finish(503,'verification pending');
      if(save.run(event,p.id,order,paise).changes) return finish(200,'recorded');
      replay();
    }catch(error){finish(error instanceof SyntaxError?400:503,'unavailable')}
  });
  server.once('close',()=>db.close());
  return server;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  receiver('sandbox.sqlite').listen(4391,'127.0.0.1');
