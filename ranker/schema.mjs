export const COMPARE_RUN_SCHEMA='compare-run-v1';
export const TRAINING_PAIR_SCHEMA='ltr-pair-v1';
export const RECORD_KIND_COMPARE_RUN='/api/compare-run';

/** @typedef {import('./types').CompareRunEvent} CompareRunEvent */

export function promptFamily(prompt){
 for(const key of ['workflow','guide','incident'])if(new RegExp(key,'i').test(prompt))return key;
 return 'general';
}

export function validateCompareRun(payload){
 if(!payload||payload.schema!==COMPARE_RUN_SCHEMA)return false;
 if(typeof payload.run!=='string'||typeof payload.trace!=='string')return false;
 if(!Array.isArray(payload.models)||payload.models.length<2)return false;
 if(!Array.isArray(payload.weights)||payload.weights.length!==3)return false;
 return typeof payload.task==='string'&&typeof payload.prompt_len==='number';
}

export function buildCompareRun({
 run,trace,at,mode,task,prompt_len,weights,guided,models,ranking_ids,outcomes
}){
 return {
  schema:COMPARE_RUN_SCHEMA,
  run,trace,at:at??new Date().toISOString(),
  mode,task,prompt_len,
  weights:weights.map(Number),
  guided:Boolean(guided),
  models:[...models],
  ranking_ids:ranking_ids?[...ranking_ids]:null,
  outcomes
 };
}

export function validateFeedbackPayload(raw){
 try{
  const p=typeof raw==='string'?JSON.parse(raw):raw;
  return p&&typeof p.run==='string'&&typeof p.choice==='string'&&Array.isArray(p.ratings);
 }catch{return false;}
}