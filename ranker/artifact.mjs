import {readFile} from 'node:fs/promises';
import {FEATURE_NAMES} from './features.mjs';

export const ARTIFACT_VERSION=1;

export function createArtifact({coefficients,trainedAt,metrics,labelBlend}){
 if(coefficients.length!==FEATURE_NAMES.length+1)throw Error('Invalid coefficient length');
 return {
  version:ARTIFACT_VERSION,
  featureNames:[...FEATURE_NAMES],
  coefficients,
  trainedAt:trainedAt??new Date().toISOString(),
  labelBlend:labelBlend??{evidence:0.55,feedback:0.45},
  metrics:metrics??{}
 };
}

export function validateArtifact(artifact){
 if(!artifact||artifact.version!==ARTIFACT_VERSION)return false;
 if(!Array.isArray(artifact.coefficients)||artifact.coefficients.length!==artifact.featureNames?.length+1)return false;
 return artifact.featureNames.every((n,i)=>n===FEATURE_NAMES[i]);
}

export async function loadRankerArtifact(path){
 if(!path)return null;
 try{
  const raw=JSON.parse(await readFile(path,'utf8'));
  if(!validateArtifact(raw))return null;
  return raw;
 }catch{return null;}
}

export function dot(coefficients,vector){
 let s=coefficients[0];
 for(let i=0;i<vector.length;i++)s+=coefficients[i+1]*vector[i];
 return s;
}