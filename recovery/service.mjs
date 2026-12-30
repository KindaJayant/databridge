import {createServer} from 'node:http';
import {metrics,open,ingest,claim,settle,bank,receive} from './store.mjs';
import {setTimeout as pause} from 'node:timers/promises';
import {join} from 'node:path';
const dir=process.env.DATA_DIR || '.';
const role=process.argv[2];
const host='127.0.0.1';
const port=Number(process.env.PORT??4311);
const dest=Number(process.env.BANK_PORT??4312);
const receiver=role==='bank';
const db=receiver?bank(join(dir,'bank.sqlite')):open(join(dir,'queue.sqlite'));
if(role==='worker'){
  while(true){
    const x=claim(db,Date.now(),Number(process.env.LEASE_MS||30000));
    if(!x){await pause(100);continue}
    let result='unavailable';
    try {
      const {shop,payment,account,paise}=x;
      const res=await fetch('http://'+host+':'+dest+'/credits',{
        method:'POST',body:JSON.stringify({shop,payment,account,paise}),
        signal:AbortSignal.timeout(3000),redirect:'error'
      });
      const body=await res.json();
      if(res.ok && ['accepted','replayed'].includes(body.status))result=body.status;
      if(res.status===409)result='rejected';
    } catch { /* Failure can occur after the receiver commits. Retry with the same ID. */ }
    if(process.argv.includes('--crash-after-credit') && result==='accepted')process.exit(42);
    settle(db,x,result);
  }
} else if(receiver || role==='inbox'){
  const server=createServer(async(req,res)=>{
    function send(code,data){
      res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(data));
    }
    if(!receiver && req.method==='GET' && req.url==='/metrics')return send(200,metrics(db));
    if(req.method==='GET'&&req.url==='/status')return send(200,receiver?
      {credits:db.prepare('SELECT * FROM credits ORDER BY rowid DESC LIMIT 100').all()}:
      {jobs:db.prepare('SELECT * FROM jobs ORDER BY rowid DESC LIMIT 100').all(),
       audit:db.prepare('SELECT * FROM audit ORDER BY seq DESC LIMIT 100').all()});
    if(req.method!=='POST'||req.url!==(receiver?'/credits':'/events'))return send(404,{});
    let raw='';
    try {
      for await(const chunk of req){raw+=chunk;if(raw.length>4096)return send(413,{})}
      const x=JSON.parse(raw);
      const status=receiver?receive(db,x):ingest(db,x);
      send(({invalid:400,conflict:409,rejected:409,queued:202})[status]??200,{status});
    } catch(e){send(e instanceof SyntaxError?400:503,{status:'error'})}
  });
  server.listen(receiver?dest:port,host,()=>console.log('ready',server.address().port));
} else throw Error('Choose inbox, worker or bank');
