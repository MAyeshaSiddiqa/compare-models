// Optional exact counter for operator-provisioned Hugging Face tokenizer files.
import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const paths=JSON.parse(await readFile(process.env.TOKENIZER_PATHS,'utf8'));
export function countTokens(model,prompt){
 if(!paths[model])throw Error('Missing tokenizer mapping for '+model);
 return new Promise((resolve,reject)=>{
  const child=spawn(process.env.PYTHON||'python3',[fileURLToPath(new URL('./token_count.py',import.meta.url)),paths[model]],{stdio:['pipe','pipe','ignore'],timeout:20000});
  let out='';child.stdout.setEncoding('utf8').on('data',s=>out+=s);
  child.on('error',reject);child.stdin.on('error',reject);
  child.on('close',code=>code===0?resolve(Number(out.trim())):reject(Error('Tokenizer unavailable')));
  child.stdin.end(JSON.stringify([{role:'user',content:prompt}]));
 });
}
