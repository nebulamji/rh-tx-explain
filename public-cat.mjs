// Public projection of chain observations and house-reported work records.
// No holder session, control grant, complete portfolio or payment instruction.
const escape=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const addr=x=>typeof x==='string'&&/^0x[0-9a-f]{40}$/i.test(x)&&BigInt(x)!==0n;
const tx=x=>typeof x==='string'&&/^0x[0-9a-f]{64}$/i.test(x);
const short=x=>x.slice(0,6)+'…'+x.slice(-4);
const explorers={4663:'https://robinhoodchain.blockscout.com',8453:'https://basescan.org'};
// officialName: the holder-set name, shown beside the number (never in its place); anything not a clean name is ignored.
const cleanName=x=>typeof x==='string'&&/^[A-Za-z0-9 '.&-]{2,32}$/.test(x)&&/[A-Za-z]/.test(x)&&!/0x[0-9a-f]/i.test(x.replace(/\s/g,''))?x:null;
export function renderPublicCat({cat,wallet,holder,balanceAtoms,rows,inKind=[],origin,officialName=null}){
 const named=cleanName(officialName);
 if(!/^[1-9]\d{0,3}$/.test(cat)||Number(cat)>5678||!addr(wallet)||holder!==null&&!addr(holder)||!Array.isArray(rows)||rows.length>10000)throw Error('Public Cat observation unavailable.');
 const o=new URL(origin);if(o.protocol!=='https:'||o.username||o.password||o.pathname!=='/'||o.search||o.hash)throw Error('Exact public origin required.');
 const cash=typeof balanceAtoms==='string'&&/^(0|[1-9][0-9]{0,77})$/.test(balanceAtoms)?
  `${BigInt(balanceAtoms)/1000000n}.${String(BigInt(balanceAtoms)%1000000n).padStart(6,'0')} USDG`:'Not observed';
 const table=rows.map(r=>{
  const explorer=explorers[r.chainId];
  const reference=explorer&&tx(r.payTx)?`<a href="${explorer}/tx/${r.payTx}">inspect reference</a>`:`<code>${escape(r.payTx??'Not recorded')}</code>`;
  return `<tr><td>${escape(r.label)}</td><td>${escape(r.amount)} reported</td><td>${escape(r.chainId)}</td><td>${reference}</td></tr>`;
 }).join('')||'<tr><td colspan="4">No work rows in this read. Not proof of no obligations or earnings.</td></tr>';
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${named?escape(named)+' (JazzCat #'+cat+')':'JazzCat #'+cat} · New Jazz City</title>
<style>:root{--bg:#0b0b10;--fg:#e9e6ff;--mute:#aaa5c8;--line:#2a2840;--acc:#6ee7ff}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 ui-sans-serif,system-ui,sans-serif}main{max-width:860px;margin:auto;padding:32px 20px}h1{font-size:30px;margin-bottom:8px}h2{font-size:21px;margin:32px 0 10px}p,li,dt{color:var(--mute)}a{color:var(--acc);overflow-wrap:anywhere}a:focus-visible{outline:3px solid currentColor;outline-offset:4px}dd{margin:6px 0 18px;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse}th,td{padding:10px 8px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}code{overflow-wrap:anywhere}.records{overflow-x:auto}img{width:120px;height:120px}nav{display:flex;gap:16px;flex-wrap:wrap}</style></head><body><main>
<img src="https://jazzcatsfun.pages.dev/agents/${cat}.svg" alt="JazzCat #${cat}"><h1>${named?`${escape(named)} <small>JazzCat #${cat}</small>`:`JazzCat #${cat}`}</h1>${named?'<p>Official name, set by its holder. The number is the Cat\'s identifier.</p>':''}<p>A jazz musician and asset-owning Cat in New Jazz City. Public chain observations below are not a private holder portfolio or a spending grant.</p>
<h2>Observed assets</h2><dl><dt>RH identity wallet—not a payment instruction</dt><dd><a href="https://robinhoodchain.blockscout.com/address/${wallet}">${escape(wallet)}</a></dd><dt>USDG balance observed in this read</dt><dd>${cash}</dd><dt>Current plain-wallet holder</dt><dd>${holder?escape(holder):'Not observed as a plain wallet'}</dd></dl>
<p>Other assets, debt, reserves, costs and net earnings are not established by this balance. A recorded work row is not independently verified income or profit.</p>
<h2>Put a JazzCat to work</h2><p>Bring one transaction, token or agent-income question. Read the service terms and unpaid payment challenge before buying; asset, chain and receiver are specified there, not by the identity wallet above.</p>
<nav><a href="${origin}/agents/cat/${cat}">Inspect this Cat’s service card</a><a href="${origin}/buy?read=ledger">Choose a chain read</a><a href="${origin}/jobs">Find City work</a></nav>
<h2>Build across chains</h2><p>Free market reads connect RH, Base and Solana through the same API/MCP. That does not bridge this Cat or enable native trading.</p><nav><a href="${origin}/markets/capabilities">Inspect exact coverage</a><a href="${origin}/mcp?cat=${cat}">MCP endpoint</a><a href="https://github.com/nebulamji/rh-tx-explain/blob/main/examples/city-market-client.mjs">Run the example</a></nav>
<h2>Recorded work history</h2><p>${rows.length} house-recorded rows: ${rows.filter(r=>Number(r.amount)>0).length} paid work, ${rows.filter(r=>!(Number(r.amount)>0)).length} anchors (verdict roots and checkups, zero amount)—not a count of independently verified paid jobs or customers. References may repeat one payment. Inspect the original chain and terms; no total net earnings is inferred here.</p>
<div class="records"><table><thead><tr><th>Recorded label</th><th>Reported amount</th><th>Chain</th><th>Recorded reference</th></tr></thead><tbody>${table}</tbody></table></div>
${inKind.length?`<h2>Paid in other tokens</h2><p>House-recorded settlements in a token other than USDG. A token is not counted in USDG unless a pool could pay it.</p><div class="records"><table><thead><tr><th>Recorded label</th><th>Amount</th><th>Chain</th><th>Reference</th></tr></thead><tbody>${inKind.map(x=>`<tr><td>${escape(x.label)}<br><small>${escape(x.note||'')}</small></td><td>${escape(Number(x.amount).toLocaleString('en-US'))} ${escape(x.token)}</td><td>${escape(x.chainId)}</td><td>${explorers[x.chainId]&&tx(x.tx)?`<a href="${explorers[x.chainId]}/tx/${x.tx}">inspect reference</a>`:'proof pending'}</td></tr>`).join('')}</tbody></table></div>`:''}
<p><a href="${origin}/cat/${cat}/record">This Cat's record as JSON</a> · <a href="${origin}/chain">Inspect the receipt chain</a>. A committed record preserves what was reported; it does not by itself verify the underlying payment.</p></main></body></html>`;
}
