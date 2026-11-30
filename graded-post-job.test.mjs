// post_job keeps legacy signed grade fields and directs new code work to tests and open audit.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
const env={USAGE:{get:async()=>null,put:async()=>{}},QDB:{prepare:()=>({bind:()=>({first:async()=>null,run:async()=>({})}),all:async()=>({results:[]})})}};
const ctx={waitUntil:()=>{}};
const rpc=(name,args)=>worker.fetch(new Request('https://example.com/mcp',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}),env,ctx).then(r=>r.json());
const list=()=>worker.fetch(new Request('https://example.com/mcp?actions=on',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})}),env,ctx).then(r=>r.json());
test('post_job sends graded and judge to the site, unsigned and signed',async t=>{
 const seen=[],real=globalThis.fetch;t.after(()=>{globalThis.fetch=real;});
 globalThis.fetch=async(u,o)=>{u=String(u);if(u.startsWith('https://newjazzcity.pages.dev/api/jobs')){const b=JSON.parse(o.body);seen.push({u,b});
  return Response.json(u.endsWith('/message')?{message:'New Jazz City job\n\nJudge: BrainChain grade',at:1}:{ok:true,job:'abc123abc123'},{status:u.endsWith('/message')?200:201});}
  return real(u,o);};
 const args={poster:'0x'+'1'.repeat(40),title:'Review',spec:'Find and reproduce flaws.',amount:'25',graded:true};
 const a=await rpc('post_job',args);assert.ok(!a.result.isError,JSON.stringify(a));
 assert.equal(seen[0].u,'https://newjazzcity.pages.dev/api/jobs/message');assert.equal(seen[0].b.kind,'post');assert.equal(seen[0].b.graded,true);assert.equal(seen[0].b.judge,undefined);
 await rpc('post_job',{...args,at:1,signature:'0x'+'ab'.repeat(65)});
 assert.equal(seen[1].u,'https://newjazzcity.pages.dev/api/jobs');assert.equal(seen[1].b.graded,true);
 await rpc('post_job',{...args,judge:'poster'});assert.equal(seen[2].b.judge,'poster');
 await rpc('post_job',{...args,graded:undefined});assert.equal('graded' in seen[3].b,false,'no graded unless asked');
});
test('tool descriptions direct code to tests and preserve existing grade fields',async()=>{
 const tools=(await list()).result.tools,post=tools.find(x=>x.name==='post_job'),del=tools.find(x=>x.name==='deliver_job');
 assert.match(post.description,/tests or CI checks at the delivered commit/);assert.deepEqual(post.inputSchema.properties.judge.enum,['brainchain','poster']);
 assert.equal(post.inputSchema.properties.graded.type,'boolean');assert.match(del.description,/existing grade requirement/);
 const llms=await (await worker.fetch(new Request('https://example.com/llms.txt'),env,ctx)).text();
 assert.match(llms,/Legacy swarm jobs keep their recorded grade and payout terms/);
 assert.doesNotMatch(llms,/brain\.usebrainchain\.com\/x402\/grades/);
});
