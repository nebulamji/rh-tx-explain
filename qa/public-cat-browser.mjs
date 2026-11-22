// Dedicated, sandboxed, loopback-only public renderer QA. Fixture economics are
// synthetic; this is NOT a holder session, paid customer or native portfolio test.
import {chromium} from '@playwright/test';
import {createServer} from 'node:http';
import {mkdtemp, mkdir, readFile, realpath, rm, statfs, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {renderPublicCat} from '../public-cat.mjs';
const VERSION='158.0.8127.36',ARCHIVE_SHA='dba9cc838e1ce269c33ea68170881127bd15d078fc3ca5891c90802819a4d7c7';
const ART_SHA='8934acee36956a9e76041d383e569e2ec8c66f1c69ff7e08422d988f56f75506';
const sha=x=>createHash('sha256').update(x).digest('hex');
const root=await realpath(process.env.NJC_QA_BROWSER_ROOT??'missing-dedicated-qa-browser');
const manifest=JSON.parse(await readFile(join(root,'install.json'),'utf8'));
assert.deepEqual(manifest,{version:VERSION,platform:'linux64',source:`https://storage.googleapis.com/chrome-for-testing-public/${VERSION}/linux64/chrome-linux64.zip`,archiveSha256:ARCHIVE_SHA,provenance:'official-google-chrome-for-testing',signatureStatus:'upstream-unsigned-localhost-only',executable:'chrome-linux64/chrome'});
const executablePath=await realpath(join(root,manifest.executable));assert(executablePath.startsWith(root+sep));
assert.equal(process.platform,'linux');assert.equal(process.arch,'x64');
const stat=await statfs(tmpdir());assert(stat.bavail*stat.bsize>=2*1024**3,'Keep the dedicated-browser disk floor.');
const art=await readFile(join(root,'cat-one.svg'));assert.equal(sha(art),ART_SHA);
const address=n=>'0x'+String(n).repeat(40);
const input={cat:'1',wallet:address(1),holder:address(2),balanceAtoms:'1500000',origin:'https://njc-tx-explain.departmentofjazz.workers.dev',
 rows:[{label:'SYNTHETIC QA RECORD <script>window.__unexpected=true</script>',amount:'1',chainId:4663,payTx:'0x'+'3'.repeat(64)}]};
const pages={'/known':renderPublicCat(input),'/unknown':renderPublicCat({...input,balanceAtoms:null,holder:null,rows:[]})};
const server=createServer((req,res)=>{
 if(!Object.hasOwn(pages,req.url)){res.writeHead(404);return res.end();}
 res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'private, no-store'});res.end(pages[req.url]);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const home=await mkdtemp(join(tmpdir(),'njc-public-render-qa-'));
const artifacts=resolve(process.env.NJC_QA_OUTPUT??'qa-artifacts');await mkdir(artifacts,{recursive:true});
let context;const blocked=[],results=[];
try{
 await mkdir(join(home,'home'));await mkdir(join(home,'tmp'));
 context=await chromium.launchPersistentContext(join(home,'profile'),{executablePath,headless:true,chromiumSandbox:true,
  timeout:60000,env:{HOME:join(home,'home'),TMPDIR:join(home,'tmp'),PATH:'/usr/bin:/bin',LANG:'C.UTF-8'},
  args:['--disable-background-networking','--disable-component-update','--disable-sync','--password-store=basic','--use-mock-keychain']});
 await context.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.href==='https://jazzcatsfun.pages.dev/agents/1.svg')return route.fulfill({status:200,contentType:'image/svg+xml',body:art});
  if(url.origin===origin)return route.continue();
  blocked.push(url.origin);return route.abort('blockedbyclient');
 });
 const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 for(const [name,width,height] of [['desktop',1440,1100],['mobile',390,844]]){
  await page.setViewportSize({width,height});await page.goto(origin+'/known',{waitUntil:'networkidle'});
  assert.equal(await page.title(),'JazzCat #1 · New Jazz City');
  assert((await page.locator('body').innerText()).includes('1.500000 USDG'));
  assert((await page.locator('body').innerText()).includes('SYNTHETIC QA RECORD <script>'));
  assert.equal(await page.evaluate(()=>window.__unexpected),undefined);
  assert(await page.locator('img').evaluate(img=>img.complete&&img.naturalWidth>0));
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No whole-page horizontal overflow.');
  await page.screenshot({path:join(artifacts,`public-cat-fixture-${name}.png`),fullPage:true});
  results.push({name,width,height,fixture:'synthetic economics, original pinned public art',status:'pass'});
 }
 await page.goto(origin+'/unknown',{waitUntil:'networkidle'});
 const text=await page.locator('body').innerText();assert(text.includes('Not observed'));assert(!text.includes('0.000000 USDG'));
 assert(text.includes('No work rows in this read. Not proof of no obligations or earnings.'));assert.deepEqual(errors,[]);
 results.push({name:'unknown-balance-and-empty-work',status:'pass'});
 await writeFile(join(artifacts,'public-cat-browser-proof.json'),JSON.stringify({schema:'njc-public-render-browser-qa/v1',observedAt:new Date().toISOString(),status:'pass',
  browserVersion:await context.browser().version(),chromiumSandboxRequested:true,archiveSha256:ARCHIVE_SHA,artSha256:ART_SHA,
  pageDigests:Object.fromEntries(Object.entries(pages).map(([k,v])=>[k,sha(v)])),blockedOrigins:[...new Set(blocked)],results,
  realHolderSession:false,realCustomerPayment:false,nativePortfolioExecution:false,scope:'Real sandboxed browser, loopback synthetic renderer fixtures; not live holder or financial acceptance.'},null,2)+'\n');
 console.log('Public renderer browser QA PASS: desktop, mobile, unknown balance; no holder or financial acceptance claimed.');
}finally{
 try{await context?.close();await rm(home,{recursive:true,force:true});}
 finally{await new Promise(resolve=>server.close(resolve));}
}
