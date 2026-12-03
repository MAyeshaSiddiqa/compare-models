import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openRecords} from './records.mjs';
import {randomUUID,timingSafeEqual,createHash} from 'node:crypto';
import {settings,endpoint,presets,profiles,fixtureCatalog,replayEvidence,eligibility,taskOf,recommend,generate,reliability,loadCatalogSnapshot} from './engine.mjs';
import {buildCompareRun,RECORD_KIND_COMPARE_RUN} from './ranker/schema.mjs';
const files={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css']};
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
const problem=(status,message)=>Object.assign(Error(message),{status});
const digest=s=>createHash('sha256').update(s).digest();
const limits={maxConcurrentRuns:3,maxStartsPerMinute:12,perModelTimeoutMs:30000};
const serverVersion='poc-1';
const nowISO=()=>new Date().toISOString();
function classifyFailure(error,signal){
 if(signal.aborted){
  if(signal.reason?.name==='TimeoutError')return {kind:'timeout',message:'Deadline exceeded'};
  return {kind:'canceled',message:'Canceled'};
 }
 if(error?.kind==='rate_limited')return {kind:'rate_limited',message:error.message||'Provider rate-limited the request'};
 if(error?.kind==='network_error')return {kind:'network_error',message:error.message||'Network request failed'};
 if(error?.kind==='timeout')return {kind:'timeout',message:error.message||'Deadline exceeded'};
 if(error?.kind==='canceled')return {kind:'canceled',message:error.message||'Canceled'};
 if(error?.message?.match(/^Provider HTTP \d+$/))return {kind:'upstream_error',message:error.message};
 return {kind:'upstream_error',message:'Incomplete or failed response'};
}
function logEvent(event,payload={}){
 console.log(JSON.stringify({time:nowISO(),event,...payload}));
}
function pool(limit){
 let active=0;const queue=[];
 function next(){while(active<limit&&queue.length){const start=queue.shift();active++;start();}}
 return work=>new Promise((resolve,reject)=>{queue.push(async()=>{try{resolve(await work())}catch(e){reject(e)}finally{active--;next()}});next();});
}
export async function createApp({key='',password='',fetcher=fetch,dir='./data',managedStore=false,workers=3,registry=profiles,catalogMeta,countTokens,evidence=[],showCatalogInFixture=false,ranker=null,rankerMode='heuristic'}={}){
 if(key&&!password)throw Error('Live access requires REVIEW_PASSWORD.');
 if(!Number.isInteger(workers)||workers<1)throw Error('Invalid worker count.');
 const records=await openRecords(dir,managedStore);
 const work=pool(workers),starts=[];let runs=0;
 const registryMeta=catalogMeta??{source:'runtime',modelCount:registry.length,refreshedAt:nowISO(),fallback:false};
 async function catalog(){
  if(!key){
   if(!showCatalogInFixture)return fixtureCatalog;
   const merged=new Map(registry.map(m=>[m.id,{...m,access:false}]));
   for(const model of fixtureCatalog)merged.set(model.id,{...model,name:model.name+' (Replay)',provider:'Synthetic Replay',access:true});
   return [...merged.values()];
  }
  const r=await fetcher(endpoint+'/models',{signal:AbortSignal.timeout(5000),headers:{Authorization:'Bearer '+key}});
  if(!r.ok)throw problem(503,'Cannot verify project catalog.');
  const {data}=await r.json();if(!Array.isArray(data))throw problem(503,'Unexpected catalog.');
  const merged=new Map(registry.map(m=>[m.id,{...m,access:false}]));
  for(const {id,owned_by} of data)merged.set(id,{id,name:id,provider:owned_by,...merged.get(id),access:true});
  return [...merged.values()];
 }
 async function inspect(b){
  if(typeof b.prompt!=='string'||!b.prompt.trim())throw problem(400,'Enter a prompt.');
  const models=await catalog();
  return Promise.all(models.map(async m=>{
   // UTF-8 bound is deliberately conservative for the profiled byte-level tokenizers.
   // Operators can install the matching chat-template tokenizer for exact counts.
   let tokens=Buffer.byteLength(b.prompt)+64;
   if(countTokens&&m.access&&m.text){
    try{tokens=await countTokens(m.id,b.prompt);}
    catch{return {...m,tokens:null,status:'unknown',reason:'Model tokenizer unavailable'};}
   }
   if(!Number.isSafeInteger(tokens)||tokens<1)throw problem(503,'Token count unavailable.');
   const [status,reason]=eligibility(m,tokens);
   return {...m,tokens,status,reason};
  }));
 }
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  try{
   if(req.url==='/healthz')return json(res,200,{ok:true});
   if(password&&!timingSafeEqual(digest(req.headers.authorization??''),digest('Basic '+Buffer.from('reviewer:'+password).toString('base64')))){
    res.setHeader('WWW-Authenticate','Basic realm="Compare Models"');return json(res,401,{error:'Authentication required'});
   }
   if(req.method==='GET'&&Object.hasOwn(files,req.url)){const [f,type]=files[req.url];res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});return res.end(await readFile(new URL('./public/'+f,import.meta.url)));}
   if(req.method==='GET'&&req.url==='/api/config')return json(res,200,{
    mode:key?'live':'fixture',
    presets,
    counting:countTokens?'Model tokenizer':'Conservative UTF-8 byte bound + 64 template tokens',
    limits,
    reliability,
    catalog:registryMeta,
    serverVersion,
    ranking:{
     mode:rankerMode,
     artifactLoaded:Boolean(ranker),
     artifactVersion:ranker?.version??null,
     trainedAt:ranker?.trainedAt??null,
     acceptance:{metric:'NDCG@3',minGain:0,hybridAlpha:0.6}
    }
   });
   if(req.method!=='POST'||!['/api/inspect','/api/compare','/api/request','/api/feedback'].includes(req.url))throw problem(404,'Unknown endpoint');
   if(!req.headers['content-type']?.startsWith('application/json'))throw problem(415,'Expected JSON');
   if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)throw problem(403,'Origin mismatch');
   let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>1024*1024)throw problem(413,'Request too large');chunks.push(chunk);}
   let b;try{b=JSON.parse(Buffer.concat(chunks))}catch{throw problem(400,'Malformed JSON')}
   if(!b||typeof b!=='object')throw problem(400,'Expected object');
   if(req.url==='/api/request'||req.url==='/api/feedback'){
    if(typeof b.id!=='string'||!/^[\da-f-]{36}$/i.test(b.id))throw problem(400,'Invalid submission ID');
    let payload;
    if(req.url==='/api/request'){
     if(typeof b.model!=='string'||!b.model.trim()||b.model.length>150||typeof b.useCase!=='string'||b.useCase.length>500)throw problem(400,'Invalid request');
     payload={model:b.model.trim(),useCase:b.useCase};
    }else{
     if(b.consent!==true||typeof b.run!=='string'||typeof b.choice!=='string'||!Array.isArray(b.ratings)||b.ratings.some(r=>typeof r.id!=='string'||![r.correctness,r.clarity].every(v=>v===null||(Number.isInteger(v)&&v>=1&&v<=5))))throw problem(400,'Invalid feedback');
     payload={run:b.run,choice:b.choice,ratings:b.ratings.map(({id,correctness,clarity})=>({id,correctness,clarity}))};
    }
    await records.save(b.id,req.url,JSON.stringify(payload));
    return json(res,200,{id:b.id,saved:true});
   }
   const models=await inspect(b);
   if(req.url==='/api/inspect'){
    const weights=b.weights??[1,0,0];
    if(!Array.isArray(weights)||weights.length!==3||!weights.every(n=>Number.isFinite(n)&&n>=0&&n<=100)||!weights.some(Boolean))throw problem(400,'Choose at least one positive priority.');
    const task=taskOf(b.prompt),ev=key?evidence:replayEvidence();
    const ranking=recommend(models,task,ev,weights,{ranker,rankerMode,promptLen:Buffer.byteLength(b.prompt)});
    return json(res,200,{models,task,ranking});
   }
   const cmpWeights=b.weights;
   if(cmpWeights!==undefined&&(!Array.isArray(cmpWeights)||cmpWeights.length!==3||!cmpWeights.every(n=>Number.isFinite(n)&&n>=0&&n<=100)))throw problem(400,'Invalid compare weights.');
   if(!Array.isArray(b.models)||b.models.length<2||new Set(b.models).size!==b.models.length||!b.models.every(id=>models.some(m=>m.id===id&&m.status==='pass')))throw problem(400,'Select at least two distinct eligible models.');
   if(!key&&!presets.some(p=>p.prompt===b.prompt))throw problem(400,'Replay supports the supplied prompts. Configure live inference for custom prompts.');
   const now=Date.now();while(starts.length&&starts[0]<now-60000)starts.shift();
   if(runs>=limits.maxConcurrentRuns||starts.length>=limits.maxStartsPerMinute)throw problem(429,'Comparison capacity reached.');
   runs++;starts.push(now);
   const cancel=new AbortController();res.on('close',()=>cancel.abort());
   try{
    const emit=e=>{if(!res.destroyed)res.write(JSON.stringify(e)+'\n');};
    res.writeHead(200,{'Content-Type':'application/x-ndjson','X-Accel-Buffering':'no'});
    const run=randomUUID(),trace=randomUUID(),entered=performance.now();
    const task=taskOf(b.prompt),weights=cmpWeights??[100,0,0];
    const rankingIds=Array.isArray(b.ranking_ids)?b.ranking_ids.filter(id=>typeof id==='string'):null;
    emit({type:'start',run,trace,settings,mode:key?'live':'fixture',capacity:{activeRuns:runs,maxConcurrentRuns:limits.maxConcurrentRuns,recentStarts:starts.length,maxStartsPerMinute:limits.maxStartsPerMinute,workers}});
    logEvent('comparison.start',{trace,run,mode:key?'live':'fixture',models:b.models.length,activeRuns:runs,recentStarts:starts.length});
    const outcomes={};
    await Promise.all(b.models.map(id=>work(async()=>{
     if(cancel.signal.aborted)return;
     const queue_ms=performance.now()-entered;emit({type:'dispatch',id,queue_ms});
     const signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(limits.perModelTimeoutMs)]);
     try{
      const result=await generate({model:models.find(m=>m.id===id),prompt:b.prompt,key,fetcher,signal,onText:text=>emit({type:'delta',id,text})});
      emit({type:'result',id,result});
      outcomes[id]={state:'complete',completion_ms:Math.round(result.completion_ms),cost_available:result.cost_usd!==null};
      logEvent('comparison.model_complete',{trace,run,id,attempts:result.attempts,queue_ms:Math.round(queue_ms),ttft_ms:result.backend_ttft_ms===null?null:Math.round(result.backend_ttft_ms),completion_ms:Math.round(result.completion_ms),input_tokens:result.input,output_tokens:result.output,cost_available:result.cost_usd!==null});
     }catch(e){
      const failure=classifyFailure(e,signal);
      emit({type:'failed',id,error:failure.message,error_kind:failure.kind});
      outcomes[id]={state:'failed',error_kind:failure.kind};
      logEvent('comparison.model_failed',{trace,run,id,error_kind:failure.kind,error:failure.message,queue_ms:Math.round(queue_ms)});
     }
    })));
    const runPayload=buildCompareRun({
     run,trace,mode:key?'live':'fixture',task,prompt_len:Buffer.byteLength(b.prompt),
     weights,guided:Boolean(b.guided),models:b.models,ranking_ids:rankingIds,outcomes
    });
    try{await records.save(run,RECORD_KIND_COMPARE_RUN,JSON.stringify(runPayload));}catch(e){logEvent('comparison.run_record_failed',{trace,run,error:e.message});}
    emit({type:'done'});res.end();
    logEvent('comparison.done',{trace,run});
   }finally{runs--;}
  }catch(e){if(!res.headersSent)json(res,e.status??500,{error:e.status?e.message:'Service unavailable'});else res.end();}
 });
 server.on('close',()=>records.close());return server;
}
async function fileJSON(path,fallback){return path?JSON.parse(await readFile(path,'utf8')):fallback;}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const countTokens=process.env.TOKENIZER_MODULE?(await import(pathToFileURL(resolve(process.env.TOKENIZER_MODULE)))).countTokens:undefined;
 let registry,catalogMeta;
 if(process.env.MODEL_PROFILES){
  registry=await fileJSON(process.env.MODEL_PROFILES,profiles);
  catalogMeta={source:'env-file',modelCount:registry.length,refreshedAt:nowISO(),fallback:false};
 }else if(process.env.MODEL_CATALOG_SOURCE==='static'){
  registry=profiles;
  catalogMeta={source:'static',modelCount:registry.length,refreshedAt:nowISO(),fallback:false};
 }else{
  const snapshot=await loadCatalogSnapshot();
  registry=snapshot.profiles;
  catalogMeta=snapshot.metadata;
 }
 const {loadRankerArtifact}=await import('./ranker/artifact.mjs');
 const rankerMode=['heuristic','ml','hybrid'].includes(process.env.RANKER_MODE)?process.env.RANKER_MODE:'heuristic';
 const ranker=await loadRankerArtifact(process.env.RANKER_ARTIFACT);
 const server=await createApp({key:process.env.DO_INFERENCE_KEY,password:process.env.REVIEW_PASSWORD,dir:process.env.DATA_DIR,managedStore:process.env.RECORD_STORE==='postgres',workers:Number(process.env.WORKERS||3),countTokens,registry,catalogMeta,evidence:await fileJSON(process.env.EVIDENCE_FILE,[]),showCatalogInFixture:process.env.SHOW_DOCS_CATALOG_IN_FIXTURE!=='0',ranker,rankerMode});
 server.listen(Number(process.env.PORT||8080));
}
