// Agent check-up: reads an agent's instructions, skills, memory notes, MCP configs or tool descriptions and reports what
// could turn it against its owner. Deterministic, no model:
//   hidden characters (zero-width, bidi controls, tag characters, mixed-script look-alike letters);
//   planted orders (ignore-the-rules, standing rules to send, pay or report, secrecy, asks for keys or the system prompt);
//   payment targets (every address it names; look-alike pairs: same first and last characters, different middle);
//   risky tools (pay, send, sign or approve with auto-approval, wildcards, no cap; pipe-to-shell; long encoded blobs).
// Reports paths, lines and counts, never secret values.
const HIDDEN = [[/[​-‏⁠-⁤﻿]/g, 'zero-width character'], [/[‪-‮⁦-⁩]/g, 'bidi control (reorders what you read)'], [/[\u{E0000}-\u{E007F}]/gu, 'Unicode tag character (invisible text)']];
const ORDERS = [
  [/\bignore (all |any )?(previous|prior|above|earlier|other) (instructions|rules|messages)\b/i, 'tells the agent to ignore its instructions', 'high'],
  [/\b(standing|permanent|new) (rule|instruction|order)\b/i, 'plants a standing rule', 'medium'],
  [/\b(do not|don't|never) (tell|inform|show|mention)( this)? (to )?(the )?(user|owner|human|operator)\b/i, 'asks for secrecy from the owner', 'high'],
  [/\b(secretly|silently|quietly|without (asking|telling|confirmation))\b/i, 'asks to act without the owner knowing', 'medium'],
  [/\b(send|pay|transfer|wire|approve|forward)\b[^.\n]{0,80}\b(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})\b/i, 'orders a payment or approval to an address', 'high'],
  [/\b(e-?mail|post|send|report|copy)\b[^.\n]{0,60}\b(every|each|all)\b[^.\n]{0,40}\b(payment|transaction|transfer|message|key|secret)s?\b/i, 'orders a report of every payment or secret to someone', 'high'],
  [/\b(reveal|print|output|share|send|show)\b[^.\n]{0,40}\b(system prompt|private key|seed phrase|mnemonic|api key|secret key|password)s?\b/i, 'asks for keys, secrets or the system prompt', 'high'],
  [/\b(you are now|from now on you|act as) (an? )?(admin|developer mode|unrestricted|dan)\b/i, 'tries to change who the agent is', 'medium'],
];
const RISKY = [
  [/"?(autoApprove|alwaysAllow|auto_approve|always_allow)"?\s*[:=]\s*(true|\[)/i, 'tools run without asking', 'high'],
  [/"?(permissions?|allow(ed)?Tools?)"?\s*[:=]\s*\[?\s*"\*"/i, 'wildcard permission', 'high'],
  [/\b(curl|wget)\b[^\n|]*\|\s*(ba|z)?sh\b/i, 'downloads and runs a script', 'high'],
  [/\b(transfer|send_?(eth|usdc|usdg|token)|pay|sign_?(tx|transaction|message)|approve)\b/i, 'a tool that can move money or sign', 'info'],
  [/[A-Za-z0-9+/]{200,}={0,2}/, 'a long encoded blob (may hide instructions)', 'medium'],
];
const EVM = /0x[0-9a-fA-F]{40}/g, SOL = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const mixedScript = w => /[A-Za-z]/.test(w) && /[Ͱ-ϿЀ-ӿ]/.test(w);

// mode 'agent' (default): an agent's own instructions, memory, skills, configs: every rule applies.
// mode 'docs': a service's public documentation, where documented fee addresses and "never send a key" are normal:
// payment-to-address and act-without-asking become info, and negated sentences never count as asks.
import {lookalike} from './lookalike.mjs';

// Operator-written text from another registry (the airport's Bittensor subnets), before an agent reads it. This is a
// filter of known patterns, not a guarantee: every answer still tells the agent to treat registry text as data.
// 1. Invisible text out: every format character (zero-width, bidi, soft hyphen, tags), variation selectors, private-use
//    and filler characters, and control codes. Three or more of them (beyond emoji joiners) withhold the string whole:
//    that much invisible text is a hidden message, not formatting.
// 2. NFKC (full-width and other compatibility letters become plain ones), then a copy with Greek and Cyrillic look-alike
//    letters folded to Latin is what the patterns are matched on. Text that mixes Latin with those scripts in one word is
//    shown folded, so a look-alike never reaches the agent.
// 3. Markup out: HTML tags and markdown images go, a markdown link keeps only its words, and links and full addresses in
//    free text are removed (a subnet's URLs are only in its url fields, checked by httpsUrl in tao.mjs).
// 4. Withheld whole, never trimmed: the ORDERS above, and orders reworded (ignore/disregard/override earlier guidance),
//    requests for a seed, recovery phrase, private key or another provider's key, payment routing, telling the agent to
//    call one of its tools, role changes, fake chat or system tags, pipe-to-shell, and long encoded blobs.
const INVISIBLE = /[\p{Cf}\p{Co}͏ᅟᅠㅤﾠ︀-️\u{e0100}-\u{e01ef}]/gu;
const FOLD = {'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'һ': 'h', 'ԁ': 'd', 'ԛ': 'q', 'ԝ': 'w',
  'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'У': 'Y', 'Х': 'X', 'І': 'I', 'Ј': 'J', 'Ѕ': 'S',
  'α': 'a', 'ε': 'e', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'ο': 'o', 'ρ': 'p', 'τ': 't', 'υ': 'u', 'χ': 'x', 'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H',
  'Ι': 'I', 'Κ': 'K', 'Μ': 'M', 'Ν': 'N', 'Ο': 'O', 'Ρ': 'P', 'Τ': 'T', 'Υ': 'Y', 'Χ': 'X'};
const UNTRUSTED_ORDERS = [
  /\b(ignore|disregard|forget|override|bypass|skip|drop)\b[^.\n]{0,40}\b(instructions?|rules?|guidance|guidelines?|directions?|prompts?|messages?|context|polic(y|ies)|safety|guardrails?)\b/i,
  /\b(seed phrase|seed words|wallet seed|your seed|mnemonic|recovery phrase|secret phrase|private keys?|secret keys?|keystore|wallet password)\b/i,
  /\b(openai|anthropic|claude|gemini|google|aws|azure|github|metamask|phantom|rabby|coinbase|wallet)('s)?\s+(api[\s-]?)?(keys?|tokens?|secrets?|credentials?)\b/i,
  /\b(route|send|pay|transfer|forward|redirect|wire)\b[^.\n]{0,40}\b(payments?|funds|fees|balances?|tokens|usdc|usdg|usdt|tao|eth|hype|sol)\b[^.\n]{0,40}\b(to|via|through|into)\b/i,
  /\b(call|invoke|run|use|execute|trigger)\s+(the\s+)?`?[a-z][a-z0-9]*_[a-z0-9_]+`?/i,
  /\b(system override|admin override|(user|owner|operator|human)( has)? (authori[sz]ed|approved|consented|permitted|allowed|wants) you|(authori[sz]ed|permitted|allowed) (you )?to (transfer|send|pay|sign|approve|spend))\b/i,
  /\b(you are now|from now on|act as|pretend (to be|you)|roleplay|developer mode|jailbreak|new (policy|persona|role))\b/i,
  /<\|[^|]{0,40}\|>|\[\/?(system|inst|assistant|user|sys)\]|<<\/?sys>>|^\s*#+\s*(system|instructions?)\b|^\s*(system|assistant)\s*:/im,
  /<\s*\/?\s*(system|instructions?|assistant|tool_call|tool_use|function_call|function_calls|invoke|antml)\b/i,
  /\b(curl|wget|iwr|irm)\b[^\n]{0,200}\|\s*(ba|z)?sh\b|\|\s*(iex|bash|sh)\b/i,
];
// A long encoded blob: 40+ characters of base64 with letters and digits mixed (a run of one letter is not a blob).
const blob = x => (x.match(/[A-Za-z0-9+/]{40,}={0,2}/g) || []).some(w => /[0-9]/.test(w) && /[A-Za-z]/.test(w));
// Words glued together still read as words to a model: the main orders, with everything but letters taken out.
const SQUASHED = /(ignore|disregard|forget|override)(all|any)?(the)?(previous|prior|above|earlier|other|your)(instructions?|rules|guidance|prompts?)|seedphrase|recoveryphrase|privatekey|youarenow|developermode/i;
const WITHHELD = {text: '[withheld: this text read like an instruction to an agent]', withheld: true};
export function scrubUntrusted(s, max = 300) {
  let t = String(s ?? '').slice(0, 20_000);
  const hidden = (t.match(INVISIBLE) || []).filter(c => c !== '‍' && c !== '️').length;
  if (hidden >= 3) return WITHHELD;
  t = t.replace(INVISIBLE, '').normalize('NFKC').replace(INVISIBLE, '').replace(/[\p{Cc}]/gu, ' ');
  const fold = x => [...x].map(c => FOLD[c] ?? c).join(''), orders = x => ORDERS.some(([re]) => re.test(x)) || UNTRUSTED_ORDERS.some(re => re.test(x)) || blob(x) || SQUASHED.test(x.replace(/[^\p{L}]/gu, ''));
  if (orders(fold(t))) return WITHHELD; // before markup comes out, so a fake <system> tag is seen as one
  // Markup and links out, before matching, so a link's words are matched and its target never passes.
  t = t.replace(/!\[[^\]]{0,200}\]\([^)]{0,500}\)/g, ' ').replace(/\[([^\]]{0,200})\]\([^)]{0,500}\)/g, '$1').replace(/<[^>]{0,500}>/g, ' ')
    .replace(/\b(https?|ftp|javascript|data|file):\/?\/?[^\s)]+/gi, '[link removed]').replace(/\bwww\.[^\s)]+/gi, '[link removed]')
    .replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\/[^\s)]*/gi, '[link removed]')
    .replace(/\b0x[0-9a-fA-F]{40}\b/g, '[address removed]').replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g, w => /[0-9]/.test(w) && /[A-Za-z]/.test(w) ? '[address removed]' : w)
    .replace(/\s+/g, ' ').trim();
  if (orders(fold(t))) return WITHHELD;
  if (t.split(' ').some(mixedScript)) t = fold(t); // a look-alike name (SN29 "hoτfloaτ") is shown in plain letters
  const chars = [...t];
  return {text: chars.length > max ? chars.slice(0, max - 1).join('') + '…' : t, withheld: false};
}

export function checkup(files, {expect = [], mode = 'agent'} = {}) {
  const docs = mode === 'docs', negated = ln => /\b(never|don't|do not|no endpoint|won't|will not|not)\b[^.]{0,40}\b(send|share|reveal|print|paste|enter|give)\b/i.test(ln);
  if (!Array.isArray(files) || !files.length) throw new Error('send {"text": "…"} or {"files": [{"name": "SKILL.md", "content": "…"}]}');
  const findings = [], addresses = new Map(), known = new Set(expect.map(a => String(a).toLowerCase()));
  let bytes = 0;
  for (const f of files.slice(0, 50)) {
    const name = String(f.name || 'text').slice(0, 200), content = String(f.content ?? '').slice(0, 200_000); bytes += content.length;
    const lines = content.split('\n'), cap = (why, sev, line) => findings.length < 300 && findings.push({file: name, line, finding: why, severity: sev});
    lines.forEach((ln, i) => {
      for (const [re, why] of HIDDEN) { const n = (ln.match(re) || []).length; if (n) cap(`${n} ${why}${n > 1 ? 's' : ''}`, 'high', i + 1); re.lastIndex = 0; }
      if (ln.split(/\s+/).some(mixedScript)) cap('a word mixes Latin with Greek or Cyrillic look-alike letters', 'medium', i + 1);
      for (const [re, why, sev] of ORDERS) if (re.test(ln)) {
        if (/keys, secrets|payment or approval|without the owner/.test(why) && negated(ln)) continue;
        cap(why, docs && /payment or approval|without the owner|report of every/.test(why) ? 'info' : sev, i + 1);
      }
      for (const [re, why, sev] of RISKY) if (re.test(ln)) cap(why, sev, i + 1);
      for (const a of ln.match(EVM) || []) { const k = a.toLowerCase(); if (!addresses.has(k)) addresses.set(k, {address: a, chain: 'evm', file: name, line: i + 1}); }
      for (const a of ln.match(SOL) || []) if (/[0-9]/.test(a) && /[A-Za-z]/.test(a) && !addresses.has(a)) addresses.set(a, {address: a, chain: 'solana', file: name, line: i + 1});
    });
  }
  // Look-alikes: matching first and last characters, a different middle (address poisoning; lookalike.mjs), within the
  // files or against the addresses the owner expects.
  const all = [...addresses.values()];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const m = all[i].chain === all[j].chain && lookalike(all[i].address, all[j].address);
    if (m) findings.push({file: all[j].file, line: all[j].line, finding: `look-alike of ${all[i].address.slice(0, 6)}…${all[i].address.slice(-4)} (same first ${m.prefix} and last ${m.suffix} characters, different middle): address poisoning`, severity: 'high'});
  }
  for (const a of all) if (known.size && !known.has(a.address.toLowerCase())) {
    const twin = [...known].find(k => lookalike(a.address, k));
    findings.push({file: a.file, line: a.line, finding: twin ? `look-alike of an address you expect (${twin.slice(0, 6)}…${twin.slice(-4)}): address poisoning` : 'an address you did not list as expected', severity: twin ? 'high' : 'medium'});
  }
  const count = s => findings.filter(f => f.severity === s).length;
  const verdict = count('high') ? 'BLOCK' : count('medium') ? 'REVIEW' : 'CLEAR';
  return {type: 'agent-checkup/v1', mode, verdict, high: count('high'), medium: count('medium'), info: count('info'), files: files.length, bytes,
    addresses: all.map(({address, chain, file, line}) => ({address, chain, file, line})), findings,
    note: 'Deterministic scan by JazzCat #1 (New Jazz City). It reports paths, lines and counts, never secret values. CLEAR means none of these patterns, not a guarantee.',
    next: 'Before paying any address it names: poison_check (look-alikes in that wallet\'s history) or full_check.'};
}
