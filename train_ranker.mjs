import {writeFile,readFile} from 'node:fs/promises';
import {buildTrainingSet} from './build_training_set.mjs';
import {trainRankerFromPairs,syntheticTrainingBundle} from './ranker/train.mjs';

async function main(){
 const out=process.env.RANKER_OUT||'data/ranker-artifact.json';
 let pairs=[];
 const setPath=process.env.TRAINING_SET;
 if(setPath){
  const set=JSON.parse(await readFile(setPath,'utf8'));
  pairs=set.groups.flatMap(g=>g.pairs);
 }else{
  const built=await buildTrainingSet({dataDir:process.env.DATA_DIR||'./data'});
  pairs=built.groups.flatMap(g=>g.pairs);
 }
 const artifact=pairs.length?trainRankerFromPairs(pairs,{pairs:pairs.length,source:'dataset'}):syntheticTrainingBundle();
 await writeFile(out,JSON.stringify(artifact,null,2));
 console.log('Saved ranker artifact',out,'pairs',pairs.length||'bootstrap');
}
main().catch(e=>{console.error(e);process.exit(1);});