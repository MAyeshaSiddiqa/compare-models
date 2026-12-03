import {cases} from '../suite.mjs';

export const FEATURE_NAMES=[
 'context_millions',
 'token_margin',
 'est_cost_usd',
 'evidence_quality',
 'evidence_latency_s',
 'weight_quality',
 'weight_cost',
 'weight_speed',
 'task_workflow',
 'task_guide',
 'task_incident',
 'prompt_len_k',
 'heuristic_norm'
];

const TASK_INDEX={workflow:0,guide:1,incident:2,general:3};

export function modelEvidenceStats(modelId,evidence){
 const rows=evidence.filter(r=>r.model===modelId&&r.suite==='workflow-v1');
 if(!rows.length)return {quality:null,latency_ms:null,passes:0,total:0};
 const passes=rows.filter(r=>r.pass===true).length;
 const quality=rows.length?(passes+1)/(rows.length+2):null;
 const ms=rows.every(r=>Number.isFinite(r.ms))?rows.reduce((s,r)=>s+r.ms,0)/rows.length:null;
 return {quality,latency_ms:ms,passes,total:rows.length};
}

export function wilsonLower(passes,total,z=1.96){
 if(total<=0)return null;
 const p=passes/total;
 const denom=1+z*z/total;
 const center=p+z*z/(2*total);
 const margin=z*Math.sqrt(p*(1-p)/total+z*z/(4*total*total));
 return Math.max(0,(center-margin)/denom);
}

export function normalizeWeights(weights){
 const sum=weights.reduce((s,w)=>s+(w>0?w:0),0)||1;
 return weights.map(w=>w>0?w/sum:0);
}

export function heuristicScoreForModel(model,task,evidence,weights){
 const eligible=model.status==='pass';
 if(!eligible)return null;
 const records=task==='workflow'?evidence.filter(r=>r.suite==='workflow-v1'&&r.model===model.id):[];
 const complete=cases.every(c=>records.some(r=>r.case===c.id));
 const rows=complete?cases.map(c=>records.find(r=>r.case===c.id)): [];
 const passes=rows.filter(r=>r.pass===true).length;
 const quality=rows.length?(passes+1)/(rows.length+2):null;
 const elapsed=rows.length&&rows.every(r=>Number.isFinite(r.ms))?rows.reduce((s,r)=>s+r.ms,0)/rows.length:null;
 const cost=Number.isFinite(model.input)&&Number.isFinite(model.output)?(model.tokens*model.input+512*model.output)/1e6:null;
 const values=[quality,cost===null?null:1/(1+cost/.01),elapsed===null?null:1/(1+elapsed/1000)];
 const covered=weights.every((w,i)=>!w||values[i]!==null);
 return covered?values.reduce((s,v,i)=>s+weights[i]*(v??0),0)/weights.reduce((s,w)=>s+w,0):null;
}

export function candidateFeatures({model,task,weights,promptLen,evidence,heuristicScore}){
 const w=normalizeWeights(weights);
 const stats=modelEvidenceStats(model.id,evidence);
 const qualityWilson=stats.total?wilsonLower(stats.passes,stats.total):stats.quality;
 const context=Number.isFinite(model.context)?model.context:0;
 const tokens=Number.isFinite(model.tokens)?model.tokens:0;
 const margin=context>0?Math.max(0,(context-tokens-512)/context):0;
 const cost=Number.isFinite(model.input)&&Number.isFinite(model.output)?(tokens*model.input+512*model.output)/1e6:null;
 const taskFlags=[0,0,0,0];
 taskFlags[TASK_INDEX[task]??3]=1;
 return {
  context_millions:context/1e6,
  token_margin:margin,
  est_cost_usd:cost??0,
  evidence_quality:qualityWilson??0,
  evidence_latency_s:(stats.latency_ms??0)/1000,
  weight_quality:w[0],
  weight_cost:w[1],
  weight_speed:w[2],
  task_workflow:taskFlags[0],
  task_guide:taskFlags[1],
  task_incident:taskFlags[2],
  prompt_len_k:(promptLen??0)/1000,
  heuristic_norm:heuristicScore??0
 };
}

export function featureVector(ctx){
 return FEATURE_NAMES.map(n=>ctx[n]??0);
}

export function diffFeatures(a,b){
 return a.map((x,i)=>x-b[i]);
}