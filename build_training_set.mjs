import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {TRAINING_PAIR_SCHEMA,validateCompareRun,validateFeedbackPayload} from './ranker/schema.mjs';
import {buildEvidencePairs,buildFeedbackPairs} from './ranker/train.mjs';
import {fixtureCatalog,taskOf,replayEvidence} from './engine.mjs';

function loadRecords(dir){
 const db=new DatabaseSync(resolve(dir,'records.sqlite'));
 try{return db.prepare('SELECT id, kind, payload FROM comparison_records').all();}
 finally{db.close();}
}

async function loadEvidence(path){
 return path?JSON.parse(await readFile(path,'utf8')):replayEvidence();
}

export async function buildTrainingSet({dataDir='./data',evidenceFile='',prompt}={}){
 const evidence=await loadEvidence(evidenceFile||process.env.EVIDENCE_FILE);
 let rows=[];
 try{rows=loadRecords(dataDir);}catch{rows=[];}
 const compareRuns=rows.filter(r=>r.kind==='/api/compare-run').map(r=>JSON.parse(r.payload)).filter(validateCompareRun);
 const feedbackRows=rows.filter(r=>r.kind==='/api/feedback');
 const feedbackByRun=new Map();
 for(const row of feedbackRows){
  if(!validateFeedbackPayload(row.payload))continue;
  const p=JSON.parse(row.payload);
  feedbackByRun.set(p.run,p);
 }
 const groups=[];
 for(const run of compareRuns){
  const catalog=fixtureCatalog.map(m=>({...m,status:'pass',tokens:run.prompt_len||800}));
  const evidencePairs=buildEvidencePairs(catalog,run.task,evidence,run.weights,run.prompt_len);
  const feedbackPairs=buildFeedbackPairs({...run,catalog_snapshot:catalog,evidence,prompt:prompt??''},'',feedbackByRun);
  groups.push({run:run.run,pairs:[...evidencePairs,...feedbackPairs]});
 }
 if(!groups.length){
  const models=fixtureCatalog.map(m=>({...m,status:'pass',tokens:800,input:.25,output:.8}));
  const promptText=prompt??'Create a workflow JSON';
  const task=taskOf(promptText);
  const weights=[100,0,0];
  const pairs=buildEvidencePairs(models,task,evidence,weights,promptText.length);
  return {schema:TRAINING_PAIR_SCHEMA,generatedAt:new Date().toISOString(),groups:[{run:'bootstrap',pairs}],pairCount:pairs.length};
 }
 const pairs=groups.flatMap(g=>g.pairs);
 return {schema:TRAINING_PAIR_SCHEMA,generatedAt:new Date().toISOString(),groups,pairCount:pairs.length};
}

import {pathToFileURL} from 'node:url';
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const out=process.env.TRAINING_SET_OUT||'training_set.json';
 const set=await buildTrainingSet({dataDir:process.env.DATA_DIR||'./data'});
 const {writeFile}=await import('node:fs/promises');
 await writeFile(out,JSON.stringify(set,null,2));
 console.log('Wrote',set.pairCount,'pair groups to',out);
}