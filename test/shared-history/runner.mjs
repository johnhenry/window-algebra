// Vendored from johnhenry/constrain tooling/history-fixtures at commit bfaac8063ca9a754955f4fa74b220ef91c18de9f. Do not edit; run scripts/sync-shared-history.mjs.
// A tiny runner for fixtures.json. It has no dependency on either library: an adapter maps the abstract ops onto one.
//
// An adapter is { name, caps: string[], create(setup) -> session }, and a session implements:
//   run(step)      apply one op; return { ok?, outcome? } for ops that have a result
//   observe()      return { values, canUndo, canRedo, undoLabel, depth, redoDepth, dirty? }
// `name` is 'constrain' or 'windowAlgebra': the key under `expect` whose values override the common ones.
// Copy this file and fixtures.json into any repo whose history groups edits and write an adapter for it.
import assert from 'node:assert/strict';

const LIBRARIES=['constrain','windowAlgebra'];
const near=(a,b)=>{
 if(typeof a==='number'&&typeof b==='number')return Math.abs(a-b)<1e-6;
 if(a&&b&&typeof a==='object'&&typeof b==='object'){const keys=new Set([...Object.keys(a),...Object.keys(b)]);return [...keys].every(key=>near(a[key],b[key]));}
 return a===b;
};
const expectationsOf=(expect,name)=>{
 if(!expect)return {expected:undefined,overridden:false};
 const common=Object.fromEntries(Object.entries(expect).filter(([key])=>!LIBRARIES.includes(key)));
 const own=expect[name]??{};
 return {expected:{...common,...own},overridden:Object.keys(own).length>0};
};

/** Run every fixture against an adapter. Returns `{ id, status: 'pass' | 'fail' | 'na', failures, differs, missing }` for each.
 * `na` means the adapter lacks a capability the fixture needs: it is never a pass. `differs` marks a fixture where this library's expectation overrides the common one. */
export const runFixtures=async(fixtures,adapter)=>{
 const results=[];
 for(const fixture of fixtures.fixtures){
  const missing=(fixture.needs??[]).filter(cap=>!adapter.caps.includes(cap));
  if(missing.length){results.push({id:fixture.id,status:'na',missing,failures:[],differs:false});continue;}
  const failures=[];let differs=false;
  const session=await adapter.create(fixture.setup??{});
  try{
   for(const [index,step] of fixture.steps.entries()){
    let result={};
    try{result=(await session.run(step))??{};}catch(error){failures.push({step:index,op:step.op,problem:`threw ${error?.message??error}`});break;}
    const {expected,overridden}=expectationsOf(step.expect,adapter.name);
    if(overridden)differs=true;
    if(!expected)continue;
    const seen={...(await session.observe()),...result};
    for(const [key,want] of Object.entries(expected)){
     const ok=key==='values'?Object.keys(want).every(cell=>near(seen.values?.[cell],want[cell])):near(seen[key],want);
     if(!ok)failures.push({step:index,op:step.op,key,expected:want,actual:seen[key]});
    }
   }
  }finally{await session.close?.();}
  results.push({id:fixture.id,status:failures.length?'fail':'pass',failures,differs,missing:[]});
 }
 return results;
};

/** Throw with a readable report if any fixture failed. `na` results are allowed only for the ids in `allowedNa`. */
export const assertFixtures=(results,{allowedNa=[]}={})=>{
 const failed=results.filter(r=>r.status==='fail');
 assert.deepEqual(failed.map(r=>({id:r.id,failures:r.failures})),[],'fixtures failed');
 const unexpected=results.filter(r=>r.status==='na'&&!allowedNa.includes(r.id)).map(r=>r.id);
 assert.deepEqual(unexpected,[],'fixtures reported not-applicable without being declared');
};
