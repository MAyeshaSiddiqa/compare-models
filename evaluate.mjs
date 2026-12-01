// Run deliberately: one billable call per case and model.
import {readFile,writeFile,rename} from 'node:fs/promises';
import {cases,casePrompt,grade,generate,endpoint,profiles} from './engine.mjs';
const key=process.env.DO_INFERENCE_KEY,ids=[...new Set(process.argv.slice(2))];
if(!key||ids.length<2)throw Error('Set DO_INFERENCE_KEY and pass two or more catalog IDs.');
const registry=process.env.MODEL_PROFILES?JSON.parse(await readFile(process.env.MODEL_PROFILES)):profiles;
const discovery=await fetch(endpoint+'/models',{headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(5000)});
if(!discovery.ok)throw Error('Catalog lookup failed');
const {data}=await discovery.json();
for(const id of ids)if(!data.some(m=>m.id===id)||!registry.some(m=>m.id===id&&m.text))throw Error('Unverified model '+id);
const rows=[];
for(const id of ids)for(const c of cases){
 const start=performance.now();
 const row={suite:'workflow-v1',case:c.id,model:id,at:new Date().toISOString(),max_tokens:512};
 try{const r=await generate({model:registry.find(m=>m.id===id),key,prompt:casePrompt(c),signal:AbortSignal.timeout(30000),onText(){}});
 Object.assign(row,{pass:grade(r.answer,c),finish:r.finish,returned:r.returned,input:r.input,output:r.output});}
 catch(e){Object.assign(row,{pass:false,error:e.message});}
 rows.push({...row,ms:performance.now()-start});
}
const file=process.env.EVIDENCE_FILE||'evidence.json',tmp=file+'.'+process.pid;
await writeFile(tmp,JSON.stringify(rows,null,2));await rename(tmp,file);
console.log('Saved',rows.length,'observations to',file);
