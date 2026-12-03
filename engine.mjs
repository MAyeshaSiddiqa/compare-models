import {setTimeout as sleep} from 'node:timers/promises';
import {rankWithMl,blendHybrid} from './ranker/score.mjs';
import {cases,casePrompt} from './suite.mjs';
export const endpoint = 'https://inference.do-ai.run/v1';
export const settings = {max_tokens:512, stream:true};
export const reliability = {maxAttempts:3,baseBackoffMs:180,maxBackoffMs:1200};
export const profiles = [
  {id:'mistral-3-14B',name:'Ministral 3 14B',provider:'Mistral',input:.20,output:.20},
  {id:'minimax-m2.5',name:'MiniMax M2.5',provider:'MiniMax',input:.30,output:1.20},
  {id:'kimi-k2.6',name:'Kimi K2.6',provider:'Moonshot',input:.95,output:4}
].map(m=>({...m,text:true,context:16000}));
const docsModelsURL='https://docs.digitalocean.com/products/inference/details/models/index.html.md';
const docsPricingURL='https://docs.digitalocean.com/products/inference/details/pricing/index.html.md';
const providerAlias={alibaba:'Alibaba',anthropic:'Anthropic',deepseek:'DeepSeek',meta:'Meta',moonshot:'Moonshot AI',nvidia:'NVIDIA',openai:'OpenAI',reflection:'Reflection AI',typesafe:'TypeSafe AI',mistral:'Mistral AI','z.ai':'Z.ai',google:'Google',minimax:'MiniMax'};
function normalizeLabel(s){return s.toLowerCase().replace(/[`'"()]/g,'').replace(/\bpublic preview\b/g,'').replace(/\s+/g,' ').trim();}
function numeric(text){
 const n=String(text).replace(/,/g,'').trim();
 if(n==='Not published'||n==='Not Applicable'||!n)return null;
 const value=Number(n);
 return Number.isFinite(value)?value:null;
}
function splitRow(line){
 const cells=line.trim().slice(1,-1).split('|').map(c=>c.trim());
 return cells;
}
function extractPriceCell(text){
 const m=text.match(/Input \$([0-9.]+).*?Output \$([0-9.]+)/i);
 return m?{input:Number(m[1]),output:Number(m[2])}:null;
}
function parsePricing(md){
 const rates=new Map();
 for(const line of md.split('\n')){
  if(!line.startsWith('|')||line.includes('---'))continue;
  const cells=splitRow(line);
  if(cells.length<2||cells[0]==='Model')continue;
  const price=extractPriceCell(cells[1]);
  if(!price)continue;
  rates.set(normalizeLabel(cells[0]),price);
 }
 return rates;
}
function inferText(name,id,notes){
 const hint=(name+' '+id+' '+notes).toLowerCase();
 if(/image|audio|video|tts|speech|diarization|diffusion|system one|not openai-compatible/.test(hint))return false;
 return true;
}
function parseCatalog(md,pricing){
 const out=[];
 let section='';
 for(const line of md.split('\n')){
  if(line.startsWith('## '))section=line.slice(3).trim();
  if(!line.startsWith('|')||line.includes('---'))continue;
  const cells=splitRow(line);
  if(cells.length<5||cells.includes('Model ID'))continue;
  let model,name,id,context,serverless,notes,provider;
  if(section==='DigitalOcean-Hosted Models'){
   [provider,name,id,,context,,serverless,,,notes='']=cells;
  }else if(section.endsWith('Models')){
   provider=section.replace(/\s*Models$/,'');
   [name,id,context,,serverless,notes='']=cells;
  }else{
   continue;
  }
  if(!/`[^`]+`/.test(id)||!serverless.includes('✔'))continue;
  const modelId=id.match(/`([^`]+)`/)?.[1];
  if(!modelId)continue;
  const cleanName=name.replace(/`/g,'').trim();
  const label=normalizeLabel(cleanName);
  const rate=pricing.get(label);
  const pfx=modelId.split('-')[0].toLowerCase();
  out.push({
   id:modelId,
   name:cleanName,
   provider:providerAlias[pfx]||providerAlias[provider.toLowerCase()]||provider,
   text:inferText(cleanName,modelId,notes),
   context:numeric(context),
   input:rate?.input,
   output:rate?.output
  });
 }
 const dedup=new Map();
 for(const model of out){
  const prev=dedup.get(model.id);
  dedup.set(model.id,prev?{...prev,...model,text:prev.text&&model.text,context:prev.context??model.context,input:prev.input??model.input,output:prev.output??model.output}:model);
 }
 return [...dedup.values()];
}
export async function loadCatalogSnapshot({fetcher=fetch,modelsURL=docsModelsURL,pricingURL=docsPricingURL}={}){
 const refreshedAt=new Date().toISOString();
 try{
  const [modelsRes,pricingRes]=await Promise.all([
   fetcher(modelsURL,{signal:AbortSignal.timeout(6000)}),
   fetcher(pricingURL,{signal:AbortSignal.timeout(6000)})
  ]);
  if(!modelsRes.ok||!pricingRes.ok)throw Error('catalog docs unavailable');
  const [modelsMD,pricingMD]=await Promise.all([modelsRes.text(),pricingRes.text()]);
  const parsed=parseCatalog(modelsMD,parsePricing(pricingMD));
  if(parsed.length)return {profiles:parsed,metadata:{source:'docs',modelsURL,pricingURL,modelCount:parsed.length,refreshedAt,fallback:false}};
  return {profiles,metadata:{source:'static-fallback',modelsURL,pricingURL,modelCount:profiles.length,refreshedAt,fallback:true}};
 }catch{
  return {profiles,metadata:{source:'static-fallback',modelsURL,pricingURL,modelCount:profiles.length,refreshedAt,fallback:true}};
 }
}
export async function loadCatalogProfiles(opts={}){
 return (await loadCatalogSnapshot(opts)).profiles;
}
const contract='Return only JSON with keys op ("all" or "any"), fields (the two input names), and action.';
export const presets=[
 {name:'Workato · Enterprise automation',task:'workflow',prompt:'Create a workflow that pages the on-call engineer only when a support ticket is both urgent and about a production outage. Use fields urgent and production_outage and action page. '+contract},
 {name:'Scribe · Workflow documentation',task:'guide',prompt:'Turn this activity log into a guide for a new teammate: open Settings, select Members, invite Priya as Viewer. The invitation expires, so resend it. Separate the normal flow from the recovery step.'},
 {name:'Traversal · Incident investigation',task:'incident',prompt:'Summarize impact, cite evidence for a leading hypothesis, and suggest the next check. 09:00 deployment begins. 09:02 upstream timeouts rise. 09:03 checkout errors increase. No per-version breakdown is available.'}
];
export {cases,casePrompt} from './suite.mjs';
export function grade(text,c){
 try{
  const x=JSON.parse(text);
  if(Object.keys(x).length!==3||!['all','any'].includes(x.op)||x.action!==c.action||!Array.isArray(x.fields)||x.fields.length!==2||!c.fields.every(f=>x.fields.includes(f)))return false;
  return [[false,false],[true,false],[false,true],[true,true]].every(bits=>(x.op==='all'?bits.every(Boolean):bits.some(Boolean))===(c.op==='all'?bits.every(Boolean):bits.some(Boolean)));
 }catch{return false}
}
export function taskOf(p){
 if(/workflow/i.test(p)&&/JSON/i.test(p))return 'workflow';
 if(/guide|step.by.step/i.test(p))return 'guide';
 if(/incident|hypothesis|timeout/i.test(p))return 'incident';
 return 'general';
}
export const fixtureCatalog=[
 {id:'deepseek-v4.1-flash',name:'DeepSeek V4.1 Flash',provider:'DeepSeek',text:true,context:1048576,access:true},
 {id:'gemini-2.5-pro',name:'Gemini 2.5 Pro',provider:'Google',text:true,context:1048576,access:true},
 {id:'anthropic-claude-opus-5.5',name:'Claude Opus 5.5',provider:'Anthropic',text:true,context:1000000,access:true},
 {id:'anthropic-claude-sonnet-5.5',name:'Claude Sonnet 5.5',provider:'Anthropic',text:true,context:1000000,access:true},
 {id:'openai-gpt-6.2-sol',name:'GPT-6.2 Sol',provider:'OpenAI',text:true,context:1050000,access:true}
];
export function eligibility(model,count){
 if(model.access===false)return ['fail','Key lacks access'];
 if(!model.access)return ['unknown','Project access unverified'];
 if(model.text===false)return ['fail','Text chat unsupported'];
 if(model.text!==true||!model.context)return ['unknown','Chat profile unverified'];
 if(count>15000||count+settings.max_tokens>model.context)return ['fail','Input or context budget exceeded'];
 return ['pass','Access, text chat and context verified'];
}
function dominantWeight(weights){
 const labels=['quality','cost','speed'];
 const max=Math.max(...weights);
 if(max<=0)return 'none';
 const leaders=labels.filter((_,i)=>weights[i]===max&&weights[i]>0);
 return leaders.length===1?leaders[0]:'balanced';
}
function explanationFor({model,rows,passes,quality,elapsed,cost,values,weights,covered,ml}){
 const missingSignals=[
  weights[0]&&quality===null?'quality':null,
  weights[1]&&cost===null?'cost':null,
  weights[2]&&elapsed===null?'speed':null
 ].filter(Boolean);
 const measured=rows.length>0;
 const dominant=dominantWeight(weights);
 const rankReason=measured
  ?`${passes}/${rows.length} workflow checks passed; ${dominant==='balanced'?'multiple priorities':'ranking influenced mostly by '+dominant}.`
  :`Task quality evidence is unmeasured; ranking uses compatible available signals.`;
 return {
  constraint_pass:{
   ok:model.status==='pass',
   reason:model.reason,
   tokens:model.tokens,
   context:model.context
  },
  evidence_coverage:measured
   ?{measured:true,suite:'workflow-v1',passed:passes,total:rows.length}
   :{measured:false,reason:'Task-specific quality evidence unavailable'},
  signal_breakdown:{
   quality:{value:quality,normalized:values[0],weight:weights[0],missing:quality===null},
   cost:{estimated_usd:cost,normalized:values[1],weight:weights[1],missing:cost===null},
   speed:{latency_ms:elapsed,normalized:values[2],weight:weights[2],missing:elapsed===null},
   covered
  },
  weight_impact:{
   dominant,
   active:[
    weights[0]>0?'quality':null,
    weights[1]>0?'cost':null,
    weights[2]>0?'speed':null
   ].filter(Boolean)
  },
  missing_signals:missingSignals,
  rank_reason:rankReason,
  ...(ml?{
   ranking_method:ml.ranking_method,
   ml_score:ml.ml_score,
   ml_confidence:ml.ml_confidence,
   feature_attribution_top:ml.feature_attribution_top,
   fallback_used:ml.fallback_used
  }:{})
 };
}
function recommendHeuristic(models,task,evidence,weights){
 const eligible=models.filter(m=>m.status==='pass');
 const records=task==='workflow'?evidence.filter(r=>r.suite==='workflow-v1'&&eligible.some(m=>m.id===r.model)): [];
 const complete=eligible.filter(m=>cases.every(c=>records.some(r=>r.model===m.id&&r.case===c.id)));
 const scored=eligible.map(m=>{
  const rows=complete.includes(m)?cases.map(c=>records.find(r=>r.model===m.id&&r.case===c.id)): [];
  const passes=rows.filter(r=>r.pass===true).length;
  const quality=rows.length?(passes+1)/(rows.length+2):null;
  const elapsed=rows.length&&rows.every(r=>Number.isFinite(r.ms))?rows.reduce((s,r)=>s+r.ms,0)/rows.length:null;
  const cost=Number.isFinite(m.input)&&Number.isFinite(m.output)?(m.tokens*m.input+512*m.output)/1e6:null;
  const values=[quality,cost===null?null:1/(1+cost/.01),elapsed===null?null:1/(1+elapsed/1000)];
  const covered=weights.every((w,i)=>!w||values[i]!==null);
  const score=covered?values.reduce((s,v,i)=>s+weights[i]*(v??0),0)/weights.reduce((s,w)=>s+w,0):null;
  return {
   id:m.id,
   score,
   reason:rows.length?passes+'/'+rows.length+' workflow checks passed · small sample':'Text chat compatible · task quality unmeasured',
   cost,
   explanation:explanationFor({model:m,rows,passes,quality,elapsed,cost,values,weights,covered})
  };
 });
 return scored.sort((a,b)=>(b.score??-1)-(a.score??-1)||a.id.localeCompare(b.id));
}
export function recommend(models,task,evidence,weights,opts={}){
 const {ranker=null,rankerMode='heuristic',promptLen=0}=opts;
 const heuristic=recommendHeuristic(models,task,evidence,weights);
 if(rankerMode==='heuristic'||!ranker){
  return heuristic.map(r=>({...r,explanation:{...r.explanation,ranking_method:'heuristic',fallback_used:!ranker&&rankerMode!=='heuristic'}}));
 }
 const mlRows=rankWithMl({models,task,evidence,weights,promptLen,artifact:ranker,heuristicRanking:heuristic});
 if(rankerMode==='ml'){
  const byId=new Map(heuristic.map(r=>[r.id,r]));
  return mlRows.map(m=>{
   const base=byId.get(m.id);
   return {
    id:m.id,
    score:m.ml_score,
    reason:(base?.reason??'ML ranking')+' · learning-to-rank score',
    cost:base?.cost,
    explanation:explanationFor({
     model:models.find(x=>x.id===m.id),
     ...heuristicExplainPayload(base,models,task,evidence,weights),
     ml:{ranking_method:'ml',ml_score:m.ml_score,ml_confidence:m.ml_confidence,feature_attribution_top:m.attributions,fallback_used:false}
    })
   };
  });
 }
 return blendHybrid(heuristic,mlRows,0.6).map(r=>{
  const base=heuristic.find(h=>h.id===r.id);
  return {...r,reason:(base?.reason??'')+' · hybrid heuristic+ML',
   explanation:{...base.explanation,
    ranking_method:'hybrid',
    ml_score:r.ml_score,
    ml_confidence:r.ml_confidence,
    feature_attribution_top:r.feature_attribution_top,
    fallback_used:false,
    rank_reason:base.explanation.rank_reason+' ML blend applied.'}};
 });
}
function heuristicExplainPayload(base,models,task,evidence,weights){
 if(!base)return {model:{status:'pass'},rows:[],passes:0,quality:null,elapsed:null,cost:null,values:[null,null,null],weights,covered:false};
 const m=models.find(x=>x.id===base.id);
 const eligible=models.filter(x=>x.status==='pass');
 const records=task==='workflow'?evidence.filter(r=>r.suite==='workflow-v1'&&eligible.some(x=>x.id===r.model)): [];
 const complete=eligible.filter(x=>cases.every(c=>records.some(r=>r.model===x.id&&r.case===c.id)));
 const rows=complete.includes(m)?cases.map(c=>records.find(r=>r.model===m.id&&r.case===c.id)): [];
 const passes=rows.filter(r=>r.pass===true).length;
 const quality=rows.length?(passes+1)/(rows.length+2):null;
 const elapsed=rows.length&&rows.every(r=>Number.isFinite(r.ms))?rows.reduce((s,r)=>s+r.ms,0)/rows.length:null;
 const cost=base.cost;
 const values=base.explanation?.signal_breakdown?[base.explanation.signal_breakdown.quality.value,base.explanation.signal_breakdown.cost.normalized,base.explanation.signal_breakdown.speed.normalized]:[quality,cost===null?null:1/(1+cost/.01),elapsed===null?null:1/(1+elapsed/1000)];
 const covered=base.explanation?.signal_breakdown?.covered??weights.every((w,i)=>!w||values[i]!==null);
 return {model:m,rows,passes,quality,elapsed,cost,values,weights,covered};
}
function fixtureText(prompt,id){
 const i=fixtureCatalog.findIndex(x=>x.id===id);
 const c=cases.find(c=>casePrompt(c)===prompt);
 if(c||prompt===presets[0].prompt){const rule=c??{op:'all',fields:['urgent','production_outage'],action:'page'};return JSON.stringify({op:i===1?'any':rule.op,fields:rule.fields,action:rule.action});}
 if(prompt===presets[1].prompt)return i===1?'Invite Priya as Editor in Settings → Members.':'Open Settings → Members. Invite Priya as Viewer.\nRecovery: if the invitation expires, resend it.';
 if(prompt===presets[2].prompt)return i===1?'The deployment caused the checkout errors.':'Checkout errors increased at 09:03. Upstream timeouts rose one minute earlier. Compare error rates across deployed and previous versions before assigning cause.';
 throw Error('Use a supplied preset in synthetic replay.');
}
export function replayEvidence(){
 return fixtureCatalog.flatMap(model=>cases.map(c=>({
  model:model.id,case:c.id,suite:'workflow-v1',pass:grade(fixtureText(casePrompt(c),model.id),c),ms:null
 })));
}
function failure(kind,message,extra={}){
 return Object.assign(Error(message),{kind,...extra});
}
function transientStatus(status){
 return status===429||status===408||status===409||status===425||status>=500;
}
function classifyAbort(signal){
 const timeout=signal?.aborted&&signal.reason?.name==='TimeoutError';
 return timeout?failure('timeout','Deadline exceeded'):failure('canceled','Canceled');
}
function isTransient(error){
 return error?.kind==='rate_limited'||error?.kind==='network_error'||error?.kind==='upstream_error';
}
function parseSseResult({response,start,returned,answer,first,finish,usage,onText}){
 return new Promise(async(resolve,reject)=>{
  let model=returned,buffer='',ended=false,text=answer,ttft=first,reason=finish,stats=usage;
  try{
   for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
    buffer+=chunk;
    let eol;
    while((eol=buffer.indexOf('\n'))!==-1){
     const line=buffer.slice(0,eol).trimEnd();buffer=buffer.slice(eol+1);
     if(!line.startsWith('data:'))continue;
     const raw=line.slice(5).trim();
     if(raw==='[DONE]'){ended=true;break;}
     const event=JSON.parse(raw);model=event.model??model;
     if(event.error)throw failure('upstream_error','Provider stream error');
     const choice=event.choices?.[0];
     const delta=choice?.delta?.content;
     if(typeof delta==='string'&&delta){ttft??=performance.now()-start;text+=delta;onText(delta);}
     reason=choice?.finish_reason??reason;stats=event.usage??stats;
    }
    if(ended)break;
   }
   if(!ended&&!reason)throw failure('upstream_error','Incomplete provider stream');
   resolve({answer:text,backend_ttft_ms:ttft,finish:reason,usage:stats,returned:model});
  }catch(error){reject(error);}
 });
}
export async function generate({model,prompt,key,fetcher=fetch,signal,onText}){
 const start=performance.now();let answer='',first=null,finish=null,usage={},returned=model.id,attempt=0;
 function delta(s){if(typeof s==='string'&&s){first??=performance.now()-start;answer+=s;onText(s);}}
 if(!key){
  for(const part of fixtureText(prompt,model.id).match(/.{1,14}/gs)){await sleep(28,undefined,{signal});delta(part);}
  finish='fixture';attempt=1;
 }else{
  for(attempt=1;attempt<=reliability.maxAttempts;attempt++){
   if(signal?.aborted)throw classifyAbort(signal);
   try{
    const response=await fetcher(endpoint+'/chat/completions',{method:'POST',signal,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:model.id,messages:[{role:'user',content:prompt}],...settings,stream_options:{include_usage:true}})});
    if(!response.ok){
     const kind=response.status===429?'rate_limited':'upstream_error';
     const err=failure(kind,'Provider HTTP '+response.status,{status:response.status});
     if(transientStatus(response.status)&&attempt<reliability.maxAttempts){
      const jitter=Math.floor(Math.random()*80);
      const backoff=Math.min(reliability.baseBackoffMs*2**(attempt-1)+jitter,reliability.maxBackoffMs);
      await sleep(backoff,undefined,{signal});
      continue;
     }
     throw err;
    }
    const parsed=await parseSseResult({response,start,returned,answer,first,finish,usage,onText:delta});
    answer=parsed.answer;first=parsed.backend_ttft_ms;finish=parsed.finish;usage=parsed.usage;returned=parsed.returned;
    break;
   }catch(error){
    if(signal?.aborted)throw classifyAbort(signal);
    const known=error?.kind?error:failure('network_error',error?.message||'Network request failed');
    if(isTransient(known)&&attempt<reliability.maxAttempts){
      const jitter=Math.floor(Math.random()*80);
      const backoff=Math.min(reliability.baseBackoffMs*2**(attempt-1)+jitter,reliability.maxBackoffMs);
      await sleep(backoff,undefined,{signal});
      continue;
    }
    throw known;
   }
  }
 }
 if(!answer.trim())throw Error('Empty provider response');
 let rubric=null;
 if(prompt===presets[1].prompt){
  rubric={viewerRole:/\bViewer\b/i.test(answer)&&!(/\bEditor\b/i.test(answer)),recoveryReference:/expir/i.test(answer)&&/resend/i.test(answer)};
 }
 const input=usage.prompt_tokens??null,output=usage.completion_tokens??null;
 return {answer,finish,input,output,returned,rubric,backend_ttft_ms:first,completion_ms:performance.now()-start,cost_usd:input!==null&&output!==null&&Number.isFinite(model.input)&&Number.isFinite(model.output)?(input*model.input+output*model.output)/1e6:null,check:prompt===presets[0].prompt?grade(answer,{op:'all',fields:['urgent','production_outage'],action:'page'}):null,attempts:attempt};
}
