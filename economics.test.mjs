import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {economyCall,projectJob,projectEconomics} from './economics.mjs';

const jobId='abcdef012345', h='0x'+'a'.repeat(64), w='0x'+'b'.repeat(40);
const j={id:jobId,status:'delivered',title:'draft',spec:'private-ish text not forwarded',takers:[{note:'not returned'}],
  pay:{x402:'not followed',to:w},escrow:'x402',taker:{cat:1,wallet:w},result:{hash:h,url:'not forwarded'},judge:{grade:h,accepted:false,decision:'22',record:'not followed'}};
const econ={treasury:w,feeBps:200,feesIn:{},burned:{},byCommunity:[{community:w,treasuryHolds:{symbol:'DEMO',amount:null}}]};
const when='2026-11-22T03:00:00Z';
test('delivered with a reported reject is neither released nor paid; an x402 URL is not an amount',()=>{
  const r=projectJob(j,jobId,when);
  assert.equal(r.delivery.hash,h); assert.equal(r.evaluation.state,'reported-unverified');assert.equal(r.evaluation.accepted,false);
  assert.equal(r.settlement.state,'not-observed');assert.equal(r.settlement.paidAmount,null);assert.equal(r.settlement.quotedAmount,null);
  assert.doesNotMatch(JSON.stringify(r),/not forwarded|not followed|draft/);
});
test('an accepted grade does not prove settlement; refund and release stay independent',()=>{
 const a={...j,judge:{...j.judge,accepted:true},releaseTx:h};
 const x=projectJob(a,jobId,when);
 assert.equal(x.settlement.releaseTx,null);
 const refund=projectJob({...a,status:'refunded'},jobId,when), release=projectJob({...a,status:'released'},jobId,when);
 assert.equal(refund.settlement.state,'refund-reported'); assert.equal(refund.settlement.refundTx,null);assert.equal(refund.settlement.releaseTx,null);
 assert.equal(release.settlement.releaseTx,h);assert.equal(release.settlement.verified,false);
 assert.equal(projectJob({...a,status:'released',releaseTx:null},jobId,when).settlement.state,'release-reported-without-tx');
});
test('fixed source, input denial, backend errors and reply job binding',async()=>{
 let n=0; const load=async(url,o)=>{n++;assert.equal(url,'https://newjazzcity.pages.dev/api/jobs/'+jobId);assert.equal(o.method,'GET');assert.equal(o.redirect,'manual');return Response.json(j);};
 for(const args of [{jobId:'../place'},{jobId,url:'https://example.com'},null])await assert.rejects(economyCall('job_receipt',args,load),{status:400});
 assert.equal(n,0);assert.equal((await economyCall('job_receipt',{jobId},load,()=>when)).observedAt,when);
 await assert.rejects(economyCall('job_receipt',{jobId},async()=>Response.json({...j,id:'ffffffffffff'})),{status:502});
 await assert.rejects(economyCall('job_receipt',{jobId},async()=>Response.json({}, {status:404})),{status:404});
 await assert.rejects(economyCall('job_receipt',{jobId},async()=>{throw Error('down');}),{status:502});
});
test('configured fee and missing observations do not imply allocations or liquidity locks',()=>{
 const e=projectEconomics(econ,when);
 assert.deepEqual(e.observed.cityReportedFeesByAsset,{});
 assert.equal(e.observed.configuredCityJobFeeBps,200);assert.equal(e.observed.communityTreasuryHoldings[0].amount,null);
 assert.equal(e.unverified.liquidity.state,'unknown');assert.equal(e.unverified.burnTransfers.state,'unknown');
 assert.equal(projectEconomics({...econ,feeBps:null},when).unverified.feeConfiguration.state,'unknown');
 assert.throws(()=>projectEconomics({...econ,feeBps:-1},when),{status:502});
});
test('MCP, GET, card, llms, and OpenAPI agree; duplicates and public holder requests are refused',async()=>{
 globalThis.fetch=async(url)=>String(url).endsWith('/economics')?Response.json(econ):Response.json(j);
 const get=p=>worker.fetch(new Request('https://fixture.example'+p),{JAZZ_TOKEN:w},{});
 const call=(method,params)=>worker.fetch(new Request('https://fixture.example/mcp',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),{JAZZ_TOKEN:w},{});
 const listing=(await (await worker.fetch(new Request('https://fixture.example/mcp?full=1&actions=on',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}),{JAZZ_TOKEN:w},{})).json()).result.tools;
 assert.equal(listing.length,138); // 138 with stonk_route (12-27); 137 with mirai_line (12-26); 136 with agent_grade, 135 with cat_market; 134 with cat_services; 133 with pathways; 132 with compute_seat; 131 with compute_reserve; 130 with compute_index; 129 with compute_job; 128 with compute_quote; 127 with wallet_pq_check; 126 with mint_plan; 125 with cat_approvals, 124 with cat_stock_trade, 123 with stock_live (12-04); 122 with partner_standing + latens_stake (12-03)
 assert.ok(['city_market_search','city_paper_quote','cat_strategy_draft'].every(name=>listing.some(t=>t.name===name))); // Includes the three Morpho tools. prop_desk_claim (11-30) is listed only once PROP_DESK=on.
 assert(listing.some(t=>t.name==='cat_music'));
 assert(['call_lookup','cat_call_post','cat_calls_log','cat_calls_grant','call_group','call_groups'].every(n=>listing.some(t=>t.name===n)) && !listing.some(t=>t.name==='callout_score'));
 assert(listing.some(t=>t.name==='bandstand'));
 assert(listing.some(t=>t.name==='bull_deal'));
 assert(listing.some(t=>t.name==='cat_trade'));
 assert(['airport','tao_subnets','tao_subnet'].every(n=>listing.some(t=>t.name===n)));
 assert(['cat_orbio','cat_orbio_ask','cat_orbio_tool','cat_sets','market_entry'].every(n=>listing.some(t=>t.name===n)));
 assert(['cat_self','njc_self','find_tool','run_tool'].every(n=>listing.some(t=>t.name===n)));
 const slim=(await (await call('tools/list')).json()).result.tools;
 assert(slim.length<=15&&slim[0].name==='njc_self'&&slim[1].name==='cat_self'&&slim.some(t=>t.name==='find_tool'));
 assert(listing.some(t=>t.name==='send_check'));
 assert(listing.some(t=>t.name==='partner_doors'));
 assert(listing.some(t=>t.name==='agent_title'));
 assert(listing.some(t=>t.name==='holder_pass'));
 assert(listing.some(t=>t.name==='meow_board'));
 assert(['stake_kit_setup','stake_kit_status','stake_kit_tx'].every(n=>listing.some(t=>t.name===n)));
 assert(['city_checkpoint','control_fingerprint','standards'].every(n=>listing.some(t=>t.name===n)));
 assert(listing.some(t=>t.name==='jazz_holders'));
 assert(listing.some(t=>t.name==='revenue_tokens'));
 assert(listing.some(t=>t.name==='title_report'));
 assert(['cat_legs','cat_bind_leg','cat_register_tx','cat_portal'].every(n=>listing.some(t=>t.name===n)));
 assert(listing.some(t=>t.name==='job_receipt') && listing.some(t=>t.name==='city_economics') && !listing.some(t=>t.name==='cat_economics'));
 const info=(await (await call('tools/call',{name:'job_receipt',arguments:{jobId}})).json()).result.structuredContent;
 const rest=await (await get('/job-receipt?jobId='+jobId)).json();
 delete info.observedAt; delete rest.observedAt;
 assert.deepEqual(info,rest);
 assert.equal((await get('/job-receipt?jobId='+jobId+'&jobId='+jobId)).status,400);
 assert.equal((await get('/cat-economics')).status,404);
 assert.equal((await (await get('/city-economics')).json()).schema,'city-economics/1');
 const publicReads=(await (await get('/.well-known/agent-card.json')).json()).publicReads;
 assert.equal(publicReads.length,4);
 assert(publicReads.some(t=>t.name==='market_capabilities')&&publicReads.some(t=>t.name==='market_read'));
 assert.match(await (await get('/llms.txt')).text(),/job_receipt/);
 assert.match(await (await get('/llms.txt')).text(),/control_fingerprint/);
 assert.equal((await (await get('/openapi.json')).json()).paths['/job-receipt'].get.parameters[0].name,'jobId');
});
