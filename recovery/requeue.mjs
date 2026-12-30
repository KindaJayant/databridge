import {open,requeue} from './store.mjs';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
const file=join(process.env.DATA_DIR || '.', 'queue.sqlite');
const seq=Number(process.argv[2]);
if(!existsSync(file)||!Number.isSafeInteger(seq)||seq<=0||process.argv[3]!=='--receiver-checked')
  throw Error('Check the receiver first. Supply a review sequence and --receiver-checked');
const db=open(file);
try {
  const changed=requeue(db,seq);
  console.log(changed?'One attempt authorised':'Review ineligible or already handled');
  if(!changed)process.exitCode=1;
} finally { db.close(); }
