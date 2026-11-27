import test from 'node:test';
import assert from 'node:assert/strict';
import {renderPublicCat} from './public-cat.mjs';
const fixture=()=>({cat:'1',wallet:'0x'+'a'.repeat(40),holder:null,balanceAtoms:'14770536',origin:'https://public.example',rows:[{label:'One report',amount:3,chainId:4663,payTx:'0x'+'b'.repeat(64)}]});
test('one public Cat entry connects actual assets, services, City work and the common multichain interface',()=>{
 const html=renderPublicCat(fixture());assert.match(html,/14\.770536 USDG/);for(const path of ['/agents/cat/1','/jobs','/markets/capabilities','/mcp\?cat=1'])assert(html.includes(path));
 assert.match(html,/house-recorded rows/);assert.match(html,/not a count of independently verified paid jobs/);assert.doesNotMatch(html,/Paid jobs:|<h2>Paid jobs/);
});
test('unavailable cash never becomes zero and amounts preserve integer precision',()=>{
 const html=renderPublicCat({...fixture(),balanceAtoms:null});assert.match(html,/<dd>Not observed<\/dd>/);assert.doesNotMatch(html,/0\.000000 USDG/);
 assert.match(renderPublicCat({...fixture(),balanceAtoms:'9007199254740993000001'}),/9007199254740993\.000001 USDG/);
});
test('recorded references use their own chain, not the RH explorer for everything',()=>{
 const f=fixture();f.rows.push({...f.rows[0],chainId:8453},{...f.rows[0],chainId:999});const h=renderPublicCat(f);
 assert.match(h,/https:\/\/basescan.org\/tx\//);assert.match(h,/https:\/\/robinhoodchain.blockscout.com\/tx\//);assert.equal((h.match(/inspect reference/g)||[]).length,2);
});
test('untrusted labels and reference bytes are escaped, not clickable executable URLs',()=>{
 const h=renderPublicCat({...fixture(),rows:[{label:'<script>alert(1)</script>',amount:1,chainId:999,payTx:'javascript:alert(1)'}]});
 assert.doesNotMatch(h,/<script>|href="javascript:/);assert.match(h,/&lt;script&gt;/);
});
test('coins the Cat names on chain are listed with their venue links; untrusted coin text is escaped; no section without coins',()=>{
 const coins={agent:26026,coins:[{symbol:'JAZZCAT',caip2:'eip155:4663',address:'0x623bd60147c0369599016c8bb1592f5f5722acd8',chain:'Robinhood Chain',venue:'Pons (v2)',page:'https://robinhoodchain.blockscout.com/token/0x623bd60147c0369599016c8bb1592f5f5722acd8',launchTx:'0x'+'c'.repeat(64)},
  {symbol:'<b>X</b>',caip2:'eip155:1',address:'javascript:alert(1)',page:'javascript:alert(1)'}],delivered:'https://public.example/coins/jazzcat/result.json',job:'https://newjazzcity.pages.dev/api/jobs/56f7e3ad02f8'};
 const h=renderPublicCat({...fixture(),coins});
 assert.match(h,/<h2>Coins it launched<\/h2>/);assert.match(h,/agent #26026/);assert.match(h,/href="https:\/\/robinhoodchain.blockscout.com\/token\/0x623bd601/);
 assert.match(h,/\/coins\/jazzcat\/result.json/);assert.match(h,/separate from \$JAZZ/);assert.doesNotMatch(h,/href="javascript:|<b>X<\/b>/);
 assert.doesNotMatch(renderPublicCat(fixture()),/Coins it launched/);assert.doesNotMatch(renderPublicCat({...fixture(),coins:{agent:5,coins:[]}}),/Coins it launched/);
});
