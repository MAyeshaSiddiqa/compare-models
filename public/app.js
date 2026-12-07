/** Thin client: static UI calling the Python (or Node) JSON / NDJSON API. */
const el=id=>document.getElementById(id);
function node(tag,text){const n=document.createElement(tag);n.textContent=text;return n;}
const checked=new Set();
let config,inspection,guided=false,busy=false,inspecting=false,version=0,abort,trial,requestId,feedbackId;
const views=new Map();
function failureLabel(kind,message){
 const prefix={timeout:'Timed out',rate_limited:'Rate limited',network_error:'Network issue',upstream_error:'Provider failed',canceled:'Canceled'}[kind]??'Failed';
 return prefix+(message?': '+message:'');
}
const scoreLabel=n=>Number.isFinite(n)?n.toFixed(3):'unmeasured';
const modeLabel=kind=>({quality:'Quality-dominant',cost:'Cost-dominant',speed:'Speed-dominant',balanced:'Balanced priorities'})[kind]??'Constraint-driven';
async function post(path,body,signal){
 const r=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
 if(!r.ok)throw Error((await r.json()).error);return r;
}
function weights(){return ['quality','cost','speed'].map(id=>Number(el(id).value));}
function renderWhyModels(){
 const panel=el('whyPanel'),cards=el('whyCards');
 cards.replaceChildren();
 if(!inspection?.ranking?.length){panel.hidden=true;return;}
 const [wq,wc,ws]=weights();
 el('whySummary').textContent='Based on your priorities: Quality '+wq+' · Cost '+wc+' · Speed '+ws;
 const top=inspection.ranking.slice(0,Math.min(3,inspection.ranking.length));
 for(const [idx,rank] of top.entries()){
  const model=inspection.models.find(m=>m.id===rank.id);
  const explain=rank.explanation??{};
  const card=node('article','');card.className='why-card';
  const title=node('div','');title.className='title-row';
  title.append(node('strong','#'+(idx+1)+' '+(model?.name??rank.id)),node('small','Score '+scoreLabel(rank.score)));
  const badges=node('div','');badges.className='why-badges';
  const evidence=explain.evidence_coverage?.measured
   ?'Evidence '+explain.evidence_coverage.passed+'/'+explain.evidence_coverage.total
   :'Evidence unmeasured';
  for(const [label,warn] of [
   [explain.constraint_pass?.ok===false?'Ineligible':'Eligible',explain.constraint_pass?.ok===false],
   [evidence,!explain.evidence_coverage?.measured],
   [modeLabel(explain.weight_impact?.dominant),explain.weight_impact?.dominant==='balanced']
  ]){const badge=node('span',label);badge.className='badge'+(warn?' warn':'');badges.append(badge);}
  const bullets=node('ul','');
  const points=[
   explain.constraint_pass?.reason&&'Constraints: '+explain.constraint_pass.reason,
   explain.evidence_coverage?.measured
    ?'Quality evidence: '+explain.evidence_coverage.passed+'/'+explain.evidence_coverage.total+' checks passed'
    :`Quality evidence: ${explain.evidence_coverage?.reason??'unmeasured'}`,
   explain.missing_signals?.length?'Missing weighted signals: '+explain.missing_signals.join(', '):null,
   explain.rank_reason??rank.reason
  ].filter(Boolean);
  for(const text of points){const li=node('li',text);bullets.append(li);}
  card.append(title,badges,bullets);
  cards.append(card);
 }
 panel.hidden=false;
}
function renderModels(){
 const q=el('search').value.trim().toLowerCase();const ms=inspection?.models??[];
 const ordered=guided&&inspection?[...inspection.ranking.map(r=>ms.find(m=>m.id===r.id)),...ms.filter(m=>m.status!=='pass')]:ms;
 const visible=ordered.filter(m=>[m.id,m.name,m.provider].join(' ').toLowerCase().includes(q));
 el('models').replaceChildren();el('missing').hidden=!q||visible.length>0||!inspection;
 for(const m of visible){
  const label=node('label',''),box=node('input','');box.type='checkbox';box.checked=checked.has(m.id);box.disabled=m.status!=='pass';
  box.onchange=()=>{if(box.checked)checked.add(m.id);else checked.delete(m.id);updateRun();};
  const row=node('div','');row.className='model-row';
  const info=node('span','');
  info.append(node('strong',m.name));
  const id=node('small',m.id);id.className='model-id';info.append(id);
  const meta=node('small',m.provider+' · '+(Number.isFinite(m.context)?m.context.toLocaleString()+' ctx':'context unpublished'));meta.className='model-meta';info.append(meta);
  row.append(info,box);
  label.append(row);
  const rank=inspection.ranking.find(r=>r.id===m.id);
  const badges=node('span','');badges.className='model-badges';
  const priced=Number.isFinite(m.input)&&Number.isFinite(m.output);
  const measured=Boolean(rank&&rank.reason.includes('workflow checks passed'));
  const costBadge=node('span',priced?'priced':'pricing unknown');costBadge.className='badge'+(priced?'':' warn');
  const evidenceBadge=node('span',measured?'evidence measured':'evidence unmeasured');evidenceBadge.className='badge'+(measured?'':' warn');
  badges.append(costBadge,evidenceBadge);
  label.append(badges);
  const reason=node('small',guided&&rank?rank.reason+(rank.score===null?' · no measured order':''):m.reason);
  reason.className='model-reason';
  label.append(reason);
  el('models').append(label);
 }
 updateRun();
}
function updateRun(){el('run').disabled=busy||!inspection||checked.size<2;el('hint').textContent=checked.size+' selected · 512 output tokens per candidate';}
function updateSelectionButtons(){
 const pick=el('pick'),guide=el('guide');
 pick.classList.toggle('active',!guided);guide.classList.toggle('active',guided);
 pick.setAttribute('aria-pressed',String(!guided));guide.setAttribute('aria-pressed',String(guided));
 pick.disabled=busy||inspecting;guide.disabled=busy||inspecting;
 if(inspecting){el('selectionState').textContent='Refreshing model selection...';return;}
 if(!inspection){
  el('selectionState').textContent='Prompt changed. Choose a mode to refresh model recommendations.';
  return;
 }
 if(guided)el('selectionState').textContent='Suggest models is active. Top recommended eligible models were preselected.';
 else el('selectionState').textContent='Pick my models is active. Review eligible models and choose at least two.';
}
async function inspect(useGuide){
 const seq=++version;guided=useGuide;inspection=null;inspecting=true;el('models').replaceChildren();el('missing').hidden=true;el('whyPanel').hidden=true;updateRun();updateSelectionButtons();el('error').textContent='';
 try{
  const data=await (await post('inspect',{prompt:el('prompt').value,weights:weights()})).json();
  if(seq!==version)return;inspection=data;const ids=data.ranking.map(r=>r.id);
  if(guided){checked.clear();ids.slice(0,3).forEach(id=>checked.add(id));}
  else for(const id of checked)if(!ids.includes(id))checked.delete(id);
  el('coverage').textContent=ids.length+' eligible of '+data.models.length+' catalog models'+(guided?' · '+Math.min(3,ids.length)+' suggested · '+data.task:'');
  renderModels();
  renderWhyModels();
 }catch(e){if(seq===version)el('error').textContent=e.message;}
 finally{if(seq===version){inspecting=false;updateSelectionButtons();}}
}
el('pick').onclick=()=>inspect(false);el('guide').onclick=()=>inspect(true);
function invalidate(){version++;inspection=null;el('models').replaceChildren();el('coverage').textContent='Review the selection for this prompt.';el('missing').hidden=true;el('whyPanel').hidden=true;updateRun();updateSelectionButtons();}
el('prompt').oninput=invalidate;el('prefs').oninput=invalidate;
el('preset').onchange=()=>{el('prompt').value=config.presets[el('preset').selectedIndex].prompt;inspect(guided);};
el('search').oninput=()=>{requestId=null;el('ack').textContent='';if(inspection)renderModels();};
el('useCase').oninput=()=>requestId=null;
el('request').onclick=async()=>{try{requestId??=crypto.randomUUID();await post('request',{id:requestId,model:el('search').value,useCase:el('useCase').value});el('ack').textContent='Request received.';}catch(e){el('error').textContent=e.message;}};
function createCard(id){
 const box=node('article',''),state=node('small','Queued'),answer=node('pre',''),metrics=node('small','');
 const model=inspection.models.find(m=>m.id===id);
 box.append(node('h3',model.name),node('small',model.id),state,answer,metrics);
 const rating={};for(const aspect of ['correctness','clarity']){
  const label=node('label',aspect+' '),select=node('select','');select.append(new Option('Unrated',''));
  for(let n=1;n<=5;n++)select.append(new Option(n,n));label.append(select);box.append(label);rating[aspect]=select;
 }
 el('cards').append(box);views.set(id,{state,answer,metrics,rating});
}
const ms=n=>Number.isFinite(n)?Math.round(n)+' ms':'pending';
async function compare(){
 const start=performance.now();busy=true;abort=new AbortController();views.clear();feedbackId=null;
 updateSelectionButtons();
 el('results').hidden=false;el('cards').replaceChildren();el('error').textContent='';el('status').textContent='Comparison in progress';el('setup').inert=true;
 el('runHealth').hidden=true;el('runTrace').textContent='';el('runMode').textContent='';el('runCapacity').textContent='';
 el('export').disabled=el('feedback').disabled=true;el('stop').disabled=false;
 const ids=[...checked];trial={prompt:el('prompt').value,mode:config.mode,weights:weights(),guided,ranking:inspection.ranking,explanations:inspection.ranking.map(({id,explanation,score,reason})=>({id,score,reason,explanation})),rows:{},two_answers_ms:null};
 el('winner').replaceChildren(new Option('Abstain','abstain'));
 for(const id of ids){createCard(id);trial.rows[id]={state:'queued',answer:''};}
 let successes=0,ended=false;
 try{
  const r=await post('compare',{prompt:trial.prompt,models:ids,weights:trial.weights,guided, ranking_ids:inspection?.ranking?.map(x=>x.id)},abort.signal);
  let buffer='';const reader=r.body.pipeThrough(new TextDecoderStream()).getReader();
  while(true){const {value,done}=await reader.read();if(done)break;buffer+=value;let cut;
   while((cut=buffer.indexOf('\n'))>=0){const e=JSON.parse(buffer.slice(0,cut));buffer=buffer.slice(cut+1);
    if(e.type==='start'){
     trial.run=e.run;trial.trace=e.trace;trial.settings=e.settings;trial.capacity=e.capacity;
     el('runHealth').hidden=false;
     const traceLabel=typeof e.trace==='string'&&e.trace.length?e.trace.slice(0,8):'unavailable';
     el('runTrace').textContent='Trace '+traceLabel;
     el('runMode').textContent='Mode '+e.mode;
     const c=e.capacity??{};
     el('runCapacity').textContent='Capacity '+(c.activeRuns??'?')+'/'+(c.maxConcurrentRuns??'?')+' active · '+(c.recentStarts??'?')+'/'+(c.maxStartsPerMinute??'?')+' starts/min';
     continue;
    }
    if(e.type==='done'){ended=true;continue;}
    const row=trial.rows[e.id],v=views.get(e.id);
    if(e.type==='dispatch'){row.queue_ms=e.queue_ms;row.state='generating';v.state.textContent='Generating';}
    if(e.type==='delta'){row.answer+=e.text;v.answer.textContent=row.answer;
     if(!row.renderScheduled){
      row.renderScheduled=true;
      requestAnimationFrame(()=>{row.first_visible_ms=performance.now()-start;row.streaming_frame=row.state==='generating';});
     }}
    if(e.type==='failed'){row.state='failed';row.error=e.error;row.error_kind=e.error_kind;v.state.textContent=failureLabel(e.error_kind,e.error);}
    if(e.type==='result'){Object.assign(row,e.result);row.state='complete';v.state.textContent='Complete';successes++;
     if(successes===2)trial.two_answers_ms=performance.now()-start;
     v.metrics.textContent=['Queue '+ms(row.queue_ms),'TTFT '+ms(row.backend_ttft_ms),'First visible '+ms(row.first_visible_ms),'Completion '+ms(row.completion_ms),row.cost_usd==null?'Cost unavailable':'Estimated $'+row.cost_usd.toFixed(6),row.input==null?'Usage unavailable':row.input+' input / '+row.output+' output tokens',row.rubric?'Guide checks: '+Object.entries(row.rubric).map(([k,v])=>k+' '+(v?'pass':'fail')).join(', '):'',row.check===null?'':row.check?'Workflow check passed':'Workflow check failed'].filter(Boolean).join(' · ');
    }
   }
  }
  if(!ended)throw Error('Stream interrupted');
 }catch(e){el('error').textContent=abort.signal.aborted?'Run stopped.':e.message;}
 finally{
  busy=false;el('setup').inert=false;el('stop').disabled=true;updateRun();
  updateSelectionButtons();
  for(const [id,row] of Object.entries(trial.rows))if(!['complete','failed'].includes(row.state)){row.state='interrupted';views.get(id).state.textContent='Interrupted';}
  if(successes>=2){el('winner').append(new Option('Tie','tie'));for(const id of ids.filter(id=>trial.rows[id].state==='complete'))el('winner').append(new Option(id,id));}
  el('status').textContent=successes+' of '+ids.length+' completed'+(trial.two_answers_ms===null?'':' · Two answers in '+ms(trial.two_answers_ms));
  el('export').disabled=false;el('feedback').disabled=!trial.run;
 }
}
el('run').onclick=compare;el('stop').onclick=()=>abort.abort();
function ratings(){return [...views].map(([id,v])=>({id,...Object.fromEntries(Object.entries(v.rating).map(([k,s])=>[k,s.value?Number(s.value):null]))}));}
el('feedback').onclick=async()=>{try{feedbackId??=crypto.randomUUID();await post('feedback',{id:feedbackId,run:trial.run,choice:el('winner').value,ratings:ratings(),consent:true});el('feedback').disabled=true;el('status').append(' · Feedback saved');}catch(e){el('error').textContent=e.message;}};
el('export').onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({...trial,choice:el('winner').value,ratings:ratings()},null,2)],{type:'application/json'}));const a=node('a','');a.href=url;a.download='comparison.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
try{
 config=await (await fetch('/api/config')).json();el('mode').textContent=config.mode==='fixture'?'Synthetic replay':'Live inference';
 config.presets.forEach(p=>el('preset').append(new Option(p.name)));el('prompt').value=config.presets[0].prompt;
 el('counting').textContent='Input budget: 15,000 tokens. Counting method: '+config.counting+'.';
 const catalog=config.catalog??{};
 el('catalogMeta').textContent='Catalog: '+(catalog.source??'unknown')+' · '+(catalog.modelCount??'?')+' models · refreshed '+(catalog.refreshedAt?new Date(catalog.refreshedAt).toLocaleString():'unknown');
 await inspect(false);
 updateSelectionButtons();
}catch(e){el('error').textContent=e.message;}
