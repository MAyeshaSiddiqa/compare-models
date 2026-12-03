import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createApp} from './server.mjs';
import {grade,presets,fixtureCatalog,settings,eligibility,recommend,cases,replayEvidence} from './engine.mjs';
import {syntheticTrainingBundle} from './ranker/train.mjs';
import {validateArtifact} from './ranker/artifact.mjs';
import {evaluateRanker,ACCEPTANCE} from './eval_ranker.mjs';
async function app(t,opts={}){
 const dir=await mkdtemp(tmpdir()+'/compare-');
 const server=await createApp({dir,...opts});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
 return (path,b)=>fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',...(opts.password?{Authorization:'Basic '+Buffer.from('reviewer:'+opts.password).toString('base64')}:{})},body:JSON.stringify(b)});
}
test('eligibility boundaries and unknown capability',()=>{
 const m=fixtureCatalog[0];assert.equal(eligibility(m,15000)[0],'pass');assert.equal(eligibility(m,15001)[0],'fail');assert.equal(eligibility({...m,context:15000},15000)[0],'fail');assert.equal(eligibility({...m,text:null},1)[0],'unknown');
});
test('workflow grader distinguishes conjunction from disjunction',()=>{
 const c={op:'all',fields:['urgent','production_outage'],action:'page'};
 assert.equal(grade(JSON.stringify(c),c),true);assert.equal(grade(JSON.stringify({...c,op:'any'}),c),false);
});
test('measured recommendation and missing evidence',()=>{
 const models=fixtureCatalog.map(m=>({...m,status:'pass'}));
 const rows=cases.map(c=>({model:models[3].id,suite:'workflow-v1',case:c.id,pass:true,ms:100}));
 const workflow=recommend(models,'workflow',rows,[1,0,0]);
 assert.equal(workflow[0].score,.8);
 assert.equal(workflow[0].explanation.evidence_coverage.measured,true);
 assert.equal(workflow[0].explanation.weight_impact.dominant,'quality');
 const incident=recommend(models,'incident',rows,[1,0,0]);
 assert.ok(incident.every(r=>r.score===null));
 assert.ok(incident.every(r=>r.explanation.evidence_coverage.measured===false));
 assert.ok(incident.every(r=>r.explanation.rank_reason.includes('unmeasured')));
});
test('weight impact and explanation track selected priorities',()=>{
 const models=[
  {id:'alpha',status:'pass',tokens:200,input:.1,output:.1},
  {id:'beta',status:'pass',tokens:200,input:1,output:1}
 ];
 const ranked=recommend(models,'general',[],[0,100,0]);
 assert.equal(ranked[0].id,'alpha');
 assert.ok(ranked.every(r=>r.explanation.weight_impact.dominant==='cost'));
 assert.ok(ranked.every(r=>r.explanation.signal_breakdown.cost.missing===false));
});
test('inspect includes deterministic explanation payload',async t=>{
 const post=await app(t);
 const inspect=await(await post('inspect',{prompt:presets[0].prompt,weights:[100,0,0]})).json();
 const first=inspect.ranking[0];
 assert.ok(first.explanation);
 assert.equal(first.explanation.constraint_pass.ok,true);
 assert.ok(Array.isArray(first.explanation.weight_impact.active));
 assert.equal(typeof first.explanation.rank_reason,'string');
});
test('full eligible set streams once per candidate with queue and isolated results',async t=>{
 const post=await app(t,{workers:1});const prompt=presets[0].prompt;
 const {models}=await (await post('inspect',{prompt})).json();
 const ids=models.map(m=>m.id);const r=await post('compare',{prompt,models:ids});assert.equal(r.status,200);
 const events=(await r.text()).trim().split('\n').map(JSON.parse);
 for(const id of ids){const e=events.filter(x=>x.id===id);assert.equal(e[0].type,'dispatch');assert.ok(e.filter(x=>x.type==='delta').length>1);assert.equal(e.at(-1).type,'result');}
 assert.equal(events.filter(e=>e.type==='result').length,ids.length);assert.equal(events.at(-1).type,'done');
 assert.equal((await post('compare',{prompt,models:[ids[0],ids[0]]})).status,400);
});
test('model requests deduplicate and reject conflicting retry',async t=>{
 const post=await app(t);const b={id:crypto.randomUUID(),model:'Example',useCase:''};
 for(let i=0;i<2;i++)assert.equal((await post('request',b)).status,200);
 assert.equal((await post('request',{...b,model:'Other'})).status,409);
});
test('live adapter handles fragmented SSE and partial failure, unknown IDs stay provisional',async t=>{
 const registry=fixtureCatalog.slice(0,2);let calls=0;
 const fetcher=async(url,options)=>{
  if(url.endsWith('/models'))return Response.json({data:[...registry,{id:'unknown'}]});
  calls++;const params=JSON.parse(options.body);assert.equal(params.max_tokens,settings.max_tokens);
  if(params.model===registry[1].id)return new Response('',{status:429});
  const chunks=['data: {"choices":[{"del','ta":{"content":"hey"}}]}\r\n\r\n','data: {"usage":{"prompt_tokens":8,"completion_tokens":1},"choices":[]}\n\ndata: [DONE]\n\n'];
  return new Response(new ReadableStream({start(c){for(const s of chunks)c.enqueue(new TextEncoder().encode(s));c.close();}}));
 };
 const post=await app(t,{key:'test',password:'test',registry,fetcher});
 const {models}=await(await post('inspect',{prompt:'hello'})).json();assert.equal(models.at(-1).status,'unknown');
 const ev=(await(await post('compare',{prompt:'hello',models:registry.map(m=>m.id)})).text()).trim().split('\n').map(JSON.parse);
 assert.equal(calls,4);
 assert.equal(ev.find(e=>e.type==='failed').error,'Provider HTTP 429');
 assert.equal(ev.find(e=>e.type==='failed').error_kind,'rate_limited');
 assert.equal(ev.find(e=>e.type==='result').result.answer,'hey');
});
test('config includes catalog and operational metadata',async t=>{
 const post=await app(t,{registry:fixtureCatalog.slice(0,3),catalogMeta:{source:'test',modelCount:3,refreshedAt:'2026-01-01T00:00:00.000Z',fallback:false}});
 const inspectRes=await post('inspect',{prompt:'hello'});
 const res=await fetch(new URL('/api/config',inspectRes.url));
 const cfg=await res.json();
 assert.equal(cfg.catalog.source,'test');
 assert.equal(cfg.catalog.modelCount,3);
 assert.equal(cfg.limits.maxConcurrentRuns,3);
 assert.equal(cfg.reliability.maxAttempts,3);
});
test('start event carries trace and capacity metadata',async t=>{
 const post=await app(t,{workers:1});
 const prompt=presets[0].prompt;
 const {models}=await (await post('inspect',{prompt})).json();
 const ids=models.slice(0,2).map(m=>m.id);
 const ev=(await(await post('compare',{prompt,models:ids})).text()).trim().split('\n').map(JSON.parse);
 const start=ev.find(e=>e.type==='start');
 assert.match(start.trace,/^[\da-f-]{36}$/i);
 assert.equal(start.capacity.maxConcurrentRuns,3);
 assert.equal(start.capacity.maxStartsPerMinute,12);
});
test('authentication is mandatory for live mode and a bad key cannot expose config',async t=>{
 await assert.rejects(createApp({key:'x'}),/REVIEW_PASSWORD/);
 const dir=await mkdtemp(tmpdir()+'/auth-');const s=await createApp({dir,key:'x',password:'private'});await new Promise(r=>s.listen(0,'127.0.0.1',r));
 try{assert.equal((await fetch('http://127.0.0.1:'+s.address().port+'/api/config')).status,401);}
 finally{await new Promise(r=>s.close(r));await rm(dir,{force:true,recursive:true});}
});
test('all three presets execute in both paths and missing cost or latency stays unknown',async t=>{
 const post=await app(t);
 for(const preset of presets){
  const inspect=await(await post('inspect',{prompt:preset.prompt})).json();const top=inspect.ranking.slice(0,3);
  assert.equal(top.length,3);assert.equal(top[0].score===null,preset.task!=='workflow');
  const run=await post('compare',{prompt:preset.prompt,models:top.map(r=>r.id)});
  const ev=(await run.text()).trim().split('\n').map(JSON.parse);
  assert.equal(ev.filter(e=>e.type==='result').length,3);
  if(preset.task==='guide')assert.ok(ev.find(e=>e.type==='result').result.rubric);
 }
});
test('provider text reaches the HTTP client before upstream completion',async t=>{
 let release;
 const gate=new Promise(r=>{release=r});
 const registry=fixtureCatalog.slice(0,2);
 const fetcher=async url=>{
  if(url.endsWith('/models'))return Response.json({data:registry});
  return new Response(new ReadableStream({async start(controller){
   const bytes=new TextEncoder();
   controller.enqueue(bytes.encode('data: {"choices":[{"delta":{"content":"first"}}]}\n\n'));
   await gate;
   controller.enqueue(bytes.encode('data: [DONE]\n\n'));
   controller.close();
  }}));
 };
 const post=await app(t,{key:'test',password:'test',registry,fetcher});
 const response=await post('compare',{prompt:'hello',models:registry.map(m=>m.id)});
 const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
 let received='';
 try{while(!received.includes('"type":"delta"'))received+=(await reader.read()).value;assert.ok(!received.includes('"type":"done"'));}
 finally{release();}
 while(!(await reader.read()).done){}
});
test('learning-to-rank artifact ranks deterministically and hybrid preserves explanations',()=>{
 const artifact=syntheticTrainingBundle();
 assert.ok(validateArtifact(artifact));
 const models=fixtureCatalog.map(m=>({...m,status:'pass',tokens:800,input:.25,output:.8}));
 const evidence=models.flatMap(m=>cases.map(c=>({model:m.id,suite:'workflow-v1',case:c.id,pass:true,ms:100+cases.indexOf(c)})));
 const h=recommend(models,'workflow',evidence,[100,0,0],{rankerMode:'heuristic'});
 const m=recommend(models,'workflow',evidence,[100,0,0],{rankerMode:'ml',ranker:artifact,promptLen:400});
 assert.deepEqual(m,recommend(models,'workflow',evidence,[100,0,0],{rankerMode:'ml',ranker:artifact,promptLen:400}));
 assert.ok(m[0].explanation.ranking_method==='ml');
 assert.ok(Array.isArray(m[0].explanation.feature_attribution_top));
 const hybrid=recommend(models,'workflow',evidence,[100,0,0],{rankerMode:'hybrid',ranker:artifact,promptLen:400});
 assert.equal(hybrid[0].explanation.ranking_method,'hybrid');
});
test('eval ranker report includes held-out and business checks',()=>{
 const artifact=syntheticTrainingBundle();
 const models=fixtureCatalog.map(m=>({...m,status:'pass',tokens:800,input:.25,output:.8}));
 const report=evaluateRanker({artifact,models,evidence:replayEvidence(),heldOutTasks:['incident']});
 assert.ok(report.acceptance.pass);
 assert.deepEqual(report.ndcg3.heldout.heuristic.tasks,['incident']);
 assert.equal(report.ndcg3.heldout.heuristic.fold_size,1);
 assert.equal(report.winner_alignment.proxy.hybrid.samples,3);
 assert.ok(Object.hasOwn(report.cost_priority,'hybrid'));
 assert.ok(Object.values(report.acceptance.checks).every(Boolean));
 assert.ok(ACCEPTANCE.costPriorityNoRegression);
});
test('ranker fallback when artifact missing',()=>{
 const models=fixtureCatalog.map(m=>({...m,status:'pass',tokens:800}));
 const ranked=recommend(models,'workflow',[],[100,0,0],{rankerMode:'ml',ranker:null});
 assert.ok(ranked.every(r=>r.explanation.fallback_used));
});
test('compare run metadata persists for training joins',async t=>{
 const dir=await mkdtemp(tmpdir()+'/compare-');
 const server=await createApp({dir});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
 const post=(path,b)=>fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});
 const prompt=presets[0].prompt;
 const {models,ranking}=await (await post('inspect',{prompt,weights:[100,0,0]})).json();
 const ids=models.filter(m=>m.status==='pass').slice(0,2).map(m=>m.id);
 const ev=(await(await post('compare',{prompt,models:ids,weights:[100,0,0],guided:true,ranking_ids:ranking.map(r=>r.id)})).text()).trim().split('\n').map(JSON.parse);
 const run=ev.find(e=>e.type==='start').run;
 const {DatabaseSync}=await import('node:sqlite');
 const {resolve}=await import('node:path');
 const db=new DatabaseSync(resolve(dir,'records.sqlite'));
 const row=db.prepare('SELECT kind,payload FROM comparison_records WHERE id=?').get(run);
 assert.equal(row.kind,'/api/compare-run');
 const payload=JSON.parse(row.payload);
 assert.equal(payload.schema,'compare-run-v1');
 assert.deepEqual(payload.weights,[100,0,0]);
 db.close();
});
test('identical model request survives server restart',async()=>{
 const dir=await mkdtemp(tmpdir()+'/restart-');const id=crypto.randomUUID();
 try{for(const useCase of ['initial','changed']){
  const server=await createApp({dir});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:'Demo X',id,useCase})});
  assert.equal(response.status,useCase==='initial'?200:409);}
  finally{await new Promise(r=>server.close(r));}
 }}finally{await rm(dir,{recursive:true,force:true});}
});
