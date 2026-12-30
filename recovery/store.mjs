import { DatabaseSync } from 'node:sqlite';

export function open(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS jobs(
      shop TEXT, payment TEXT, account TEXT NOT NULL, paise INTEGER NOT NULL,
      state TEXT DEFAULT 'queued', attempts INTEGER DEFAULT 0,
      available INTEGER DEFAULT 0, PRIMARY KEY(shop,payment));
    CREATE INDEX IF NOT EXISTS job_state ON jobs(state,available);
    CREATE TABLE IF NOT EXISTS events(
      shop TEXT, event TEXT, payment TEXT, account TEXT, paise INTEGER,
      PRIMARY KEY(shop,event));
    CREATE TABLE IF NOT EXISTS audit(
      seq INTEGER PRIMARY KEY, at INTEGER, shop TEXT, payment TEXT, action TEXT, detail TEXT);`);
  return db;
}
function atomic(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
function log(db, job, action, detail = '') {
  db.prepare('INSERT INTO audit(at,shop,payment,action,detail) VALUES(?,?,?,?,?)')
    .run(Date.now(),job.shop,job.payment,action,detail);
}
export function valid(x) {
  return x && ['shop','payment','account'].every(k=>typeof x[k] === 'string' &&
    /^[A-Za-z0-9_-]{1,48}$/.test(x[k])) && Number.isSafeInteger(x.paise) &&
    x.paise > 0 && x.paise <= 1000000000;
}
export function ingest(db, x, now=Date.now()) {
  if (!valid(x) || typeof x.event !== 'string' || !/^[A-Za-z0-9_-]{1,48}$/.test(x.event))
    return 'invalid';
  return atomic(db, () => {
    const old = db.prepare('SELECT * FROM events WHERE shop=? AND event=?').get(x.shop,x.event);
    const job = db.prepare('SELECT * FROM jobs WHERE shop=? AND payment=?').get(x.shop,x.payment);
    const changed = v => v && (v.account!==x.account || v.paise!==x.paise || v.payment!==x.payment);
    if (!old) db.prepare('INSERT INTO events VALUES (?,?,?,?,?)')
      .run(x.shop,x.event,x.payment,x.account,x.paise);
    const status = changed(old) || changed(job) ? 'conflict' : job ? 'duplicate' : 'queued';
    if(status==='queued') db.prepare('INSERT INTO jobs(shop,payment,account,paise,available) VALUES(?,?,?,?,?)')
      .run(x.shop,x.payment,x.account,x.paise,now);
    log(db,x,status,x.event);
    return status;
  });
}
// BEGIN IMMEDIATE serializes workers only for the claim. No lock spans the HTTP call.
export function claim(db, now=Date.now(), lease=30000) {
  return atomic(db,()=>{
    // A dead worker never calls settle. Bound expired leases too.
    const expired=db.prepare(`UPDATE jobs SET state='review'
      WHERE state='sending' AND attempts>=5 AND available<=? RETURNING shop,payment`).all(now);
    for(const row of expired) log(db,row,'review','lease-expired');
    const x=db.prepare(`UPDATE jobs SET attempts=attempts+1,state='sending',available=?
      WHERE rowid=(SELECT rowid FROM jobs WHERE state IN ('queued','sending','retry')
        AND available<=? ORDER BY available,rowid LIMIT 1) RETURNING *`).get(now+lease,now);
    if(x) log(db,x,'sending',String(x.attempts));
    return x;
  });
}
export function settle(db,x,result,now=Date.now()) {
  return atomic(db,()=>{
    const state = result==='accepted'||result==='replayed' ? 'done' :
      result==='rejected'||x.attempts>=5 ? 'review' : 'retry';
    const changed=db.prepare(`UPDATE jobs SET state=?,available=?
      WHERE shop=? AND payment=? AND state='sending' AND attempts=?`)
      .run(state,now+5000*2**Math.min(x.attempts-1,5),x.shop,x.payment,x.attempts).changes;
    if(changed) log(db,x,state,result);
    return changed ? state : 'stale';
  });
}
// The receiver owns a separate durable database. An HTTP retry cannot create a second credit.
export function receive(db,x) {
  if(!valid(x)) return 'rejected';
  return atomic(db,()=>{
    const old=db.prepare('SELECT account,paise FROM credits WHERE shop=? AND payment=?').get(x.shop,x.payment);
    if(old) return old.account===x.account && old.paise===x.paise ? 'replayed' : 'rejected';
    db.prepare('INSERT INTO credits VALUES(?,?,?,?)').run(x.shop,x.payment,x.account,x.paise);
    return 'accepted';
  });
}
export function bank(file) {
  const db=new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS credits(shop TEXT,payment TEXT,account TEXT,paise INTEGER,PRIMARY KEY(shop,payment))`);
  return db;
}

// Keep payment references, accounts and tenant IDs out of monitoring.
export function metrics(db,now=Date.now()) {
  const counts={queued:0,sending:0,retry:0,review:0,done:0};
  for(const row of db.prepare('SELECT state,count(*) n FROM jobs GROUP BY state').all())
    counts[row.state]=row.n;
  const expired=db.prepare("SELECT count(*) n FROM jobs WHERE state='sending' AND available<=?").get(now).n;
  const audit=db.prepare(`SELECT count(*) FILTER (WHERE action='duplicate') duplicates,
    count(*) FILTER (WHERE action='conflict') conflicts,
    count(*) FILTER (WHERE action='done' AND detail='replayed') replays FROM audit`).get();
  return {counts,expired,...audit};
}

// Re-open only transient failures after the receiver has been checked.
// Use the review audit sequence as a single-use operator confirmation.
export function requeue(db, reviewSeq, now=Date.now()){
  return atomic(db,()=>{
    const row=db.prepare(`SELECT a.shop,a.payment FROM audit a JOIN jobs j
      ON a.shop=j.shop AND a.payment=j.payment
      WHERE a.seq=? AND j.state='review' AND a.action='review'
      AND a.detail IN ('unavailable','lease-expired')
      AND NOT EXISTS(SELECT 1 FROM audit b WHERE b.shop=a.shop
        AND b.payment=a.payment AND b.seq>a.seq AND b.action IN ('review','requeued','conflict'))`).get(reviewSeq);
    if(!row) return false;
    // Keep the lifetime attempt counter as the lease fence.
    db.prepare("UPDATE jobs SET state='retry',available=? WHERE shop=? AND payment=?")
      .run(now,row.shop,row.payment);
    log(db,row,'requeued',String(reviewSeq));
    return true;
  });
}
