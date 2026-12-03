import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {fixtureCatalog,recommend,replayEvidence,presets,taskOf} from './engine.mjs';
import {loadRankerArtifact} from './ranker/artifact.mjs';
import {validateCompareRun,validateFeedbackPayload} from './ranker/schema.mjs';
import {modelEvidenceStats,heuristicScoreForModel} from './ranker/features.mjs';

export const ACCEPTANCE={
 minNdcgGain:0,
 minHeldoutNdcgGain:0,
 hybridWinnerTop1MinRateAgainstHeuristic:1,
 hybridSuccessAt3MinVsHeuristic:1,
 costPriorityNoRegression:true
};

const COST_WEIGHTS=[0,100,0];
const QUALITY_WEIGHTS=[100,0,0];
const SUGGEST_K=3;

function ndcgAtK(ranking,relevance,k=3){
 const relMap=new Map(relevance.map(r=>[r.id,r.rel]));
 const dcg=ranking.slice(0,k).reduce((s,r,i)=>s+((relMap.get(r.id)??0)/Math.log2(i+2)),0);
 const ideal=[...relevance].sort((a,b)=>b.rel-a.rel).slice(0,k).reduce((s,r,i)=>s+r.rel/Math.log2(i+2),0);
 return ideal?dcg/ideal:0;
}

function relevanceFromHeuristic(models,task,evidence){
 const ranked=recommend(models,task,evidence,QUALITY_WEIGHTS,{rankerMode:'heuristic'});
 return ranked.map((r,i)=>({id:r.id,rel:(ranked.length-i)/ranked.length}));
}

function proxyWinnerForPreset(preset,models,evidence){
 if(preset.task==='workflow'){
  let best=null,bestPasses=-1;
  for(const m of models){
   const stats=modelEvidenceStats(m.id,evidence);
   if(stats.passes>bestPasses||(stats.passes===bestPasses&&best&&m.id<best.id)){
    bestPasses=stats.passes;
    best=m.id;
   }
  }
  return best;
 }
 const ranked=recommend(models,preset.task,evidence,QUALITY_WEIGHTS,{rankerMode:'heuristic',promptLen:preset.prompt.length});
 return ranked[0]?.id??null;
}

function winnerAlignment(ranking,winnerId,k=3){
 if(!winnerId)return {top1_hit:false,success_at_3:false};
 const top1=ranking[0]?.id;
 const topK=new Set(ranking.slice(0,k).map(r=>r.id));
 return {top1_hit:top1===winnerId,success_at_3:topK.has(winnerId)};
}

function estimateCostUsd(model){
 if(!Number.isFinite(model.input)||!Number.isFinite(model.output)||!Number.isFinite(model.tokens))return null;
 return (model.tokens*model.input+512*model.output)/1e6;
}

function costUtilityScore(model){
 const cost=estimateCostUsd(model);
 return cost===null?null:1/(1+cost/.01);
}

function costPriorityMetrics(ranking,models){
 const top=ranking[0];
 const model=models.find(m=>m.id===top?.id);
 const cost=model?estimateCostUsd(model):null;
 const utility=costUtilityScore(model);
 return {top1_id:top?.id??null,top1_cost_usd:cost,top1_utility:utility};
}

function loadFeedbackCases(dataDir){
 if(!dataDir)return [];
 let rows;
 try{
  const db=new DatabaseSync(resolve(dataDir,'records.sqlite'));
  try{rows=db.prepare('SELECT kind,payload FROM comparison_records').all();}
  finally{db.close();}
 }catch{return [];}
 const runs=rows.filter(r=>r.kind==='/api/compare-run').map(r=>JSON.parse(r.payload)).filter(validateCompareRun);
 const feedbackByRun=new Map();
 for(const row of rows.filter(r=>r.kind==='/api/feedback')){
  if(!validateFeedbackPayload(row.payload))continue;
  const p=JSON.parse(row.payload);
  feedbackByRun.set(p.run,p);
 }
 const cases=[];
 for(const run of runs){
  const fb=feedbackByRun.get(run.run);
  if(!fb||fb.choice==='abstain'||fb.choice==='tie')continue;
  if(!run.models.includes(fb.choice))continue;
  cases.push({task:run.task,weights:run.weights,prompt_len:run.prompt_len,winner:fb.choice,models:run.models});
 }
 return cases;
}

function splitHeldOutPresets(heldOutTasks){
 const held=new Set(heldOutTasks);
 const train=[],test=[];
 for(const p of presets)(held.has(p.task)?test:train).push(p);
 if(!test.length)for(const p of presets)test.push(p);
 return {train,test};
}

export function evaluateRanker({artifact,models,evidence,presetsList=presets,heldOutTasks,feedbackCases=[]}){
 const modes=['heuristic','ml','hybrid'];
 const ndcg={all:{},heldout:{}};
 const winner={proxy:{heuristic:null,ml:null,hybrid:null},feedback:{count:feedbackCases.length,heuristic:null,ml:null,hybrid:null}};
 const cost={weights:COST_WEIGHTS,heuristic:null,hybrid:null};

 for(const mode of modes){
  let all=0,hold=0;
  let top1=0,at3=0,n=0;
  const {train,test}=splitHeldOutPresets(heldOutTasks??['incident']);
  for(const preset of presetsList){
   const rel=relevanceFromHeuristic(models,preset.task,evidence);
   const ranked=recommend(models,preset.task,evidence,QUALITY_WEIGHTS,{
    rankerMode:mode,ranker:artifact,promptLen:preset.prompt.length
   });
   all+=ndcgAtK(ranked,rel,SUGGEST_K);
   const winnerId=proxyWinnerForPreset(preset,models,evidence);
   const align=winnerAlignment(ranked,winnerId,SUGGEST_K);
   if(align.top1_hit)top1++;
   if(align.success_at_3)at3++;
   n++;
  }
  ndcg.all[mode]=all/presetsList.length;
  let hSum=0;
  for(const preset of test){
   const rel=relevanceFromHeuristic(models,preset.task,evidence);
   const ranked=recommend(models,preset.task,evidence,QUALITY_WEIGHTS,{
    rankerMode:mode,ranker:artifact,promptLen:preset.prompt.length
   });
   hSum+=ndcgAtK(ranked,rel,SUGGEST_K);
  }
  ndcg.heldout[mode]={ndcg3:hSum/test.length,tasks:[...new Set(test.map(p=>p.task))],fold_size:test.length};
  winner.proxy[mode]={top1_hit_rate:n?top1/n:0,success_at_3_rate:n?at3/n:0,samples:n};
 }

 let fbTop1={heuristic:0,ml:0,hybrid:0},fbAt3={heuristic:0,ml:0,hybrid:0};
 for(const fbCase of feedbackCases){
  const promptLen=fbCase.prompt_len||400;
  const scoped=models.filter(m=>fbCase.models.includes(m.id)&&m.status==='pass');
  if(scoped.length<2)continue;
  for(const mode of modes){
   const ranked=recommend(scoped,fbCase.task,evidence,fbCase.weights,{
    rankerMode:mode,ranker:artifact,promptLen
   });
   const align=winnerAlignment(ranked,fbCase.winner,SUGGEST_K);
   if(align.top1_hit)fbTop1[mode]++;
   if(align.success_at_3)fbAt3[mode]++;
  }
 }
 if(feedbackCases.length){
  for(const mode of modes){
   winner.feedback[mode]={
    top1_hit_rate:fbTop1[mode]/feedbackCases.length,
    success_at_3_rate:fbAt3[mode]/feedbackCases.length
   };
  }
 }

 for(const mode of ['heuristic','hybrid']){
  const ranked=recommend(models,'general',evidence,COST_WEIGHTS,{
   rankerMode:mode,ranker:artifact,promptLen:800
  });
  cost[mode]=costPriorityMetrics(ranked,models);
 }

 const checks={
  ndcg3_ml_not_worse:ndcg.all.ml>=ndcg.all.heuristic+ACCEPTANCE.minNdcgGain,
  ndcg3_hybrid_not_worse:ndcg.all.hybrid>=ndcg.all.heuristic+ACCEPTANCE.minNdcgGain,
  heldout_ml_not_worse:ndcg.heldout.ml.ndcg3>=ndcg.heldout.heuristic.ndcg3+ACCEPTANCE.minHeldoutNdcgGain,
  heldout_hybrid_not_worse:ndcg.heldout.hybrid.ndcg3>=ndcg.heldout.heuristic.ndcg3+ACCEPTANCE.minHeldoutNdcgGain,
  hybrid_proxy_top1_vs_heuristic:winner.proxy.hybrid.top1_hit_rate>=winner.proxy.heuristic.top1_hit_rate*ACCEPTANCE.hybridWinnerTop1MinRateAgainstHeuristic,
  hybrid_proxy_success_at_3_vs_heuristic:winner.proxy.hybrid.success_at_3_rate>=winner.proxy.heuristic.success_at_3_rate*ACCEPTANCE.hybridSuccessAt3MinVsHeuristic,
  cost_priority_no_regression:!ACCEPTANCE.costPriorityNoRegression||(
   cost.hybrid.top1_utility!==null&&cost.heuristic.top1_utility!==null
    ?cost.hybrid.top1_utility>=cost.heuristic.top1_utility
    :(cost.hybrid.top1_cost_usd??Infinity)<=(cost.heuristic.top1_cost_usd??Infinity)
  )
 };
 if(feedbackCases.length){
  checks.feedback_hybrid_top1_vs_heuristic=winner.feedback.hybrid.top1_hit_rate>=winner.feedback.heuristic.top1_hit_rate;
 }

 return {
  acceptance:{pass:Object.values(checks).every(Boolean),checks},
  ndcg3:ndcg,
  winner_alignment:winner,
  cost_priority:cost,
  rollout:{heuristic:'baseline',hybrid:'default_staging',ml:'reviewer_signoff'}
 };
}

async function main(){
 const artifact=await loadRankerArtifact(process.env.RANKER_ARTIFACT||'data/ranker-artifact.json');
 if(!artifact){console.error('No artifact');process.exit(1);}
 const evidence=replayEvidence();
 const models=fixtureCatalog.map(m=>({...m,status:'pass',tokens:800,input:.25,output:.8}));
 const heldOut=(process.env.HELD_OUT_TASKS||'incident').split(',').map(s=>s.trim()).filter(Boolean);
 const feedbackCases=loadFeedbackCases(process.env.DATA_DIR||'./data');
 const report=evaluateRanker({artifact,models,evidence,heldOutTasks:heldOut,feedbackCases});
 console.log(JSON.stringify(report,null,2));
 process.exit(report.acceptance.pass?0:2);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main().catch(e=>{console.error(e);process.exit(1);});
}