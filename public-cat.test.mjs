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
