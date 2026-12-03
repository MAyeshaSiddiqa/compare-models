import {dot} from './artifact.mjs';
import {candidateFeatures,featureVector,FEATURE_NAMES,heuristicScoreForModel} from './features.mjs';

function sigmoid(x){return 1/(1+Math.exp(-x));}

export function scoreCandidate(ctx,artifact){
 const vector=featureVector(ctx);
 const raw=dot(artifact.coefficients,vector);
 return {ml_score:raw,ml_confidence:sigmoid(raw),vector};
}

export function topAttributions(vector,coefficients,limit=4){
 const items=[];
 for(let i=0;i<FEATURE_NAMES.length;i++){
  const contrib=coefficients[i+1]*vector[i];
  if(Math.abs(contrib)<1e-6)continue;
  items.push({feature:FEATURE_NAMES[i],contribution:contrib});
 }
 items.sort((a,b)=>Math.abs(b.contribution)-Math.abs(a.contribution));
 return items.slice(0,limit);
}

export function rankWithMl({models,task,evidence,weights,promptLen,artifact,heuristicRanking}){
 const heuristicById=new Map((heuristicRanking??[]).map(r=>[r.id,r.score]));
 const rows=models.filter(m=>m.status==='pass').map(m=>{
  const h=heuristicById.get(m.id)??heuristicScoreForModel(m,task,evidence,weights);
  const ctx=candidateFeatures({model:m,task,weights,promptLen,evidence,heuristicScore:h});
  const {ml_score,ml_confidence,vector}=scoreCandidate(ctx,artifact);
  return {
   id:m.id,
   ml_score,
   ml_confidence,
   heuristic_score:h,
   attributions:topAttributions(vector,artifact.coefficients)
  };
 });
 rows.sort((a,b)=>b.ml_score-a.ml_score||a.id.localeCompare(b.id));
 return rows;
}

export function blendHybrid(heuristicRows,mlRows,alpha=0.6){
 const mlMap=new Map(mlRows.map(r=>[r.id,r]));
 return heuristicRows.map(h=>{
  const m=mlMap.get(h.id);
  const hNorm=h.score??0;
  const ml=m?.ml_score??0;
  const blend=alpha*ml+(1-alpha)*hNorm;
  return {...h,score:blend,ml_score:m?.ml_score??null,ml_confidence:m?.ml_confidence??null,
   feature_attribution_top:m?.attributions??[],ranking_method:'hybrid',fallback_used:false};
 }).sort((a,b)=>(b.score??-1)-(a.score??-1)||a.id.localeCompare(b.id));
}