import {diffFeatures,featureVector,candidateFeatures,heuristicScoreForModel} from './features.mjs';
import {createArtifact,ARTIFACT_VERSION} from './artifact.mjs';
import {fixtureCatalog,taskOf,replayEvidence} from '../engine.mjs';
import {promptFamily} from './schema.mjs';

function sigmoid(x){return 1/(1+Math.exp(-x));}

export function buildEvidencePairs(models,task,evidence,weights,promptLen){
 const eligible=models.filter(m=>m.status==='pass');
 const scored=eligible.map(m=>({
  id:m.id,
  q:heuristicScoreForModel(m,task,evidence,weights)??candidateFeatures({model:m,task,weights,promptLen,evidence,heuristicScore:0}).evidence_quality
 }));
 const pairs=[];
 for(let i=0;i<scored.length;i++){
  for(let j=i+1;j<scored.length;j++){
   const better=scored[i].q>=scored[j].q?scored[i]:scored[j];
   const worse=scored[i].q>=scored[j].q?scored[j]:scored[i];
   if(Math.abs(better.q-worse.q)<1e-4)continue;
   const am=eligible.find(m=>m.id===better.id);
   const bm=eligible.find(m=>m.id===worse.id);
   const fa=featureVector(candidateFeatures({model:am,task,weights,promptLen,evidence,heuristicScore:scored.find(s=>s.id===am.id).q}));
   const fb=featureVector(candidateFeatures({model:bm,task,weights,promptLen,evidence,heuristicScore:scored.find(s=>s.id===bm.id).q}));
   pairs.push({diff:diffFeatures(fa,fb),label:1,weight:0.55,source:'evidence',group:task+'|'+weights.join(',')});
  }
 }
 return pairs;
}

export function buildFeedbackPairs(run,prompt,feedbackByRun){
 const fb=feedbackByRun.get(run.run);
 if(!fb||fb.choice==='abstain'||fb.choice==='tie')return [];
 const winner=fb.choice;
 const models=run.models.filter(id=>id!==winner);
 const task=run.task,weights=run.weights,promptLen=run.prompt_len;
 const eligible=run.catalog_snapshot??[];
 const evidence=run.evidence??[];
 const wm=eligible.find(m=>m.id===winner);
 if(!wm)return [];
 const wVec=featureVector(candidateFeatures({model:wm,task,weights,promptLen,evidence,heuristicScore:heuristicScoreForModel(wm,task,evidence,weights)}));
 const pairs=[];
 for(const id of models){
  const m=eligible.find(x=>x.id===id);
  if(!m)continue;
  const conf=confidenceFromRatings(fb.ratings,id,winner);
  const oVec=featureVector(candidateFeatures({model:m,task,weights,promptLen,evidence,heuristicScore:heuristicScoreForModel(m,task,evidence,weights)}));
  pairs.push({diff:diffFeatures(wVec,oVec),label:1,weight:0.45*conf,source:'feedback',group:promptFamily(prompt)});
 }
 return pairs;
}

function confidenceFromRatings(ratings,loserId,winnerId){
 const w=ratings?.find(r=>r.id===winnerId);
 const l=ratings?.find(r=>r.id===loserId);
 const score=r=>{
  const parts=[r?.correctness,r?.clarity].filter(v=>Number.isInteger(v));
  return parts.length?parts.reduce((s,v)=>s+v,0)/(parts.length*5):0.5;
 };
 return 0.5+0.5*Math.max(0,score(w)-score(l));
}

export function trainLogisticPairwise(pairs,{epochs=400,lr=0.08,l2=0.02,dim}={}){
 const d=dim??(pairs[0]?.diff.length??0);
 const w=new Array(d+1).fill(0);
 for(let ep=0;ep<epochs;ep++){
  for(const p of pairs){
   const x=p.diff;
   let z=w[0];
   for(let i=0;i<d;i++)z+=w[i+1]*x[i];
   const pred=sigmoid(z);
   const err=(pred-p.label)*p.weight;
   w[0]-=lr*err;
   for(let i=0;i<d;i++)w[i+1]-=lr*(err*x[i]+l2*w[i+1]);
  }
 }
 return w;
}

export function bootstrapPairsFromReplay(){
 const evidence=replayEvidence();
 const models=fixtureCatalog.map(m=>({...m,status:'pass',tokens:800,input:.3,output:1}));
 const pairs=[];
 for(const preset of [
  {task:'workflow',prompt:'workflow JSON',weights:[100,0,0],promptLen:400},
  {task:'guide',prompt:'guide',weights:[50,50,0],promptLen:200},
  {task:'incident',prompt:'incident',weights:[0,0,100],promptLen:180}
 ]){
  const task=preset.task;
  pairs.push(...buildEvidencePairs(models,task,evidence,preset.weights,preset.promptLen));
 }
 return pairs;
}

export function trainRankerFromPairs(pairs,metrics={}){
 if(!pairs.length)throw Error('No training pairs');
 const dim=pairs[0].diff.length;
 const coef=trainLogisticPairwise(pairs,{dim});
 return createArtifact({coefficients:coef,metrics:{...metrics,pairs:pairs.length,version:ARTIFACT_VERSION}});
}

export function syntheticTrainingBundle(){
 const models=fixtureCatalog.map(m=>({...m,status:'pass',tokens:900,input:.25,output:.8}));
 const evidence=replayEvidence();
 const pairs=[];
 const prompts=[
  'Create a workflow JSON urgent production_outage',
  'Turn this activity log into a guide for Settings Members',
  'deployment checkout errors hypothesis timeout'
 ];
 for(const prompt of prompts){
  const task=taskOf(prompt);
  const weights=[100,0,0];
  pairs.push(...buildEvidencePairs(models,task,evidence,weights,prompt.length));
 }
 return trainRankerFromPairs(pairs,{bootstrap:'replay',ndcg3:null});
}