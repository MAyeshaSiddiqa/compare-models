import {readFile} from 'node:fs/promises';
import {fixtureCatalog,recommend,replayEvidence,presets} from './engine.mjs';
import {loadRankerArtifact} from './ranker/artifact.mjs';

const ACCEPTANCE={minNdcgGain:0,top1TieRateMax:1};

function ndcgAtK(ranking,relevance,k=3){
 const relMap=new Map(relevance.map(r=>[r.id,r.rel]));
 const dcg=ranking.slice(0,k).reduce((s,r,i)=>s+((relMap.get(r.id)??0)/Math.log2(i+2)),0);
 const ideal=[...relevance].sort((a,b)=>b.rel-a.rel).slice(0,k).reduce((s,r,i)=>s+r.rel/Math.log2(i+2),0);
 return ideal?dcg/ideal:0;
}

function relevanceFromHeuristic(task,evidence){
 const models=fixtureCatalog.map(m=>({...m,status:'pass',tokens:800,input:.3,output:.8}));
 const ranked=recommend(models,task,evidence,[100,0,0],{rankerMode:'heuristic'});
 return ranked.map((r,i)=>({id:r.id,rel:(ranked.length-i)/ranked.length}));
}

async function main(){
 const artifact=await loadRankerArtifact(process.env.RANKER_ARTIFACT||'data/ranker-artifact.json');
 if(!artifact){console.error('No artifact');process.exit(1);}
 const evidence=replayEvidence();
 const models=fixtureCatalog.map(m=>({...m,status:'pass',tokens:800,input:.3,output:.8}));
 let ndcgH=0,ndcgM=0,n=0;
 for(const preset of presets){
   const rel=relevanceFromHeuristic(preset.task,evidence);
   const h=recommend(models,preset.task,evidence,[100,0,0],{rankerMode:'heuristic',promptLen:preset.prompt.length});
   const m=recommend(models,preset.task,evidence,[100,0,0],{rankerMode:'ml',ranker:artifact,promptLen:preset.prompt.length});
   ndcgH+=ndcgAtK(h,rel,3);
   ndcgM+=ndcgAtK(m,rel,3);
   n++;
 }
 const avgH=ndcgH/n,avgM=ndcgM/n;
 const pass=avgM>=avgH+ACCEPTANCE.minNdcgGain;
 console.log(JSON.stringify({ndcg3_heuristic:avgH,ndcg3_ml:avgM,gain:avgM-avgH,pass,rollout:{heuristic:'baseline',hybrid:'default_staging',ml:'reviewer_signoff'}},null,2));
 process.exit(pass?0:2);
}
main().catch(e=>{console.error(e);process.exit(1);});