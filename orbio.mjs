// Sign in with Orbio for JazzCats. A Cat's current holder connects their own Orbio balance once, and the City's runtime
// runs that Cat's model and tool calls on it through New Jazz City's registered Orbio app (Orbio adds the app's fee on
// top and pays it to the City in USDG). The connection is bound to the Cat's control fingerprint (DoJ Standard No. 1,
// Rule G): when control of the Cat changes (a sale, a sale and buy-back, any change higher on its ownership path), the
// City revokes it at Orbio and deletes it, so a seller's balance never pays for a buyer's Cat. Tokens are kept sealed
// (AES-GCM); nothing here holds a key that moves funds.
// v2 (11-25, ORBIO-THESIS-v2 B1): every call carries max_cost and passes the holder's budget first (orbio-budget.mjs),
// tools run from an allowlist, each call is a sequenced receipt on the Cat's record, the session renews before it
// expires, and the holder can buy CREDIT for their own balance as unsigned transactions (orbio-credit.mjs).
import {siweText, NEVER} from './siwe-text.mjs';
import {capFor, spendToday, spendView} from './spend-ledger.mjs';
import {APP_FEE_BPS, BPS, MICRO, BUDGET_WINDOW_S, budgetMessage, budgetNow, budgetView, budgetRefusal, charged, credit, loadBalance, loadBudget,
  parseUsd, release, reserve, resolveBudget, saveBalance, saveBudget, settle, usd} from './orbio-budget.mjs';
import {creditPlan} from './orbio-credit.mjs';
import {privacyOf, privateModel, vault, redact, restore, redactArgs, redactedCount, privacyText, setPrivacy, privacyTerms} from './cat-privacy.mjs';

export const ORBIO = Object.freeze({authorize: 'https://www.orbio.so/oauth/authorize', token: 'https://www.orbio.so/api/oauth/token',
  revoke: 'https://www.orbio.so/api/oauth/revoke', userinfo: 'https://www.orbio.so/api/oauth/userinfo', gateway: 'https://api.orbio.so/api/v1',
  models: 'https://www.orbio.so/api/v1/models'});
export const SCOPE = 'openid wallet balance inference tools';
export const CONNECT_WINDOW_S = 900, STATE_TTL_S = 600, ASK_WINDOW_S = 600, LEASE_S = 30;
// Renew a session this long before it expires; the cron sweep renews anything expiring within its window.
export const REFRESH_EARLY_S = 300, SWEEP_WINDOW_S = 900, SWEEP_LIMIT = 10, KEY_TTL_S = 60, MODELS_TTL_S = 3600;
// MAX_TOKENS 8,192 (laptop 11-29): a reasoning model can spend 4,096 thinking and write nothing (the 11-29 06:30Z thesis);
// with a capped thinking budget (reasoning.max_tokens) the text always has room. The cost cap still bounds every call.
export const DEFAULT_MODEL = 'anthropic/claude-sonnet-5.5', MAX_TOKENS = 8192, MIN_TOKENS = 16, MAX_PROMPT_CHARS = 60000, MAX_ARGS_BYTES = 32768;
// The tools a Cat may run on its holder's balance, by Orbio's exact names (orbio.so/api/v1/tools), each with its own
// cap in micro-USD: web search and scrape, X reads, chain reads, text.decide, image generation and collecting a slow
// image. Publishing is the social tools below, never video or infrastructure.
export const ORBIO_TOOLS = Object.freeze({'web.search': 50_000, 'web.scrape': 10_000, 'social.x.posts': 250_000, 'social.x.profile': 120_000,
  'social.x.lookup': 170_000, 'chain.read': 10_000, 'text.decide': 10_000, 'media.image': 250_000, 'media.status': 1_000,
  // a 5-second 720p video quotes at most 2.59 CREDIT (1.69 at fast); longer or sharper asks are refused before they run
  // (KB 11-27: a Cat makes "videos, memes, whatever the user asks for")
  'media.video': 2_600_000});
// House Cats (held by the City's own wallets) may also publish on the City's own Orbio account (KB 11-26: tag @JAZZCAT1_NFA
// with your Cat and get it back as art): an X reply to a named post, never a link, poll or thread. House Cat #1 may also
// QUOTE a post (laptop/KB 11-27). X takes an API quote only of the account's own posts, posts that mention it, or a thread
// it's in (X's refusal, read live 11-27: "X only allows quoting your own posts or posts where you are mentioned or part of
// the conversation thread"), so cold posts are refused by X, not here. Paced here, where every post passes: at most QUOTE_PACE.perDay in any 24 hours, QUOTE_PACE.gapS apart, never
// the same post twice. Its only caller (jc-jobs cat1/jc-quote.mjs on the box) runs the spam gate on the quoted account first.
export const QUOTE_CATS = Object.freeze([1]);
// Cold outreach (laptop's lane decision 11-27, "X's named route"): X refuses API quotes of cold posts, so Cat #1 may also
// make ONE kind of its own top-level post, a URL POST: exactly one x.com/<handle>/status/<id> link of the post it answers
// (X shows it as a quote card), an @mention of that same handle and no one else, no other link and no media, sent with
// allow_links at X's link rate ($0.20, capped at HOUSE_URL_POST_CAP). Any other own post is a plain own post (below). Quotes and URL posts
// share one pace (QUOTE_PACE: 25 in 24 hours, 10 minutes apart), never the same post twice.
export const HOUSE_URL_POST_CAP = 300_000;
export const QUOTE_PACE = Object.freeze({perDay: 25, gapS: 600});
// JazzCat #1's own big-idea posts (KB 11-28 via laptop: "jazzcat#1 should post super high level shit too... theses, painting
// pictures... every few hours"): an OWN post, at most PLAIN_PACE.perDay in any 24 hours and PLAIN_PACE.gapS apart (on top of the
// shared QUOTE_PACE). Its caller (jc-jobs cat1/tg-market/thesis.mjs) does the research and the checks first.
// KB 7:2x PM ET 11-30 (binding: "on X he is an on-chain agent; his one content rule is theses, never financial advice"; keep only
// money and safety limits): his posts are long (the account is Premium: up to CAT1_TEXT_MAX), may @mention and carry media, and
// may carry links: in his own post every link goes in the FIRST COMMENT under it (Orbio's thread, one follow-up post replying to
// it, sent with allow_links at X's link rate, capped at HOUSE_URL_POST_CAP; that comment counts against REPLY_PACE). A reply or a
// quote answers other people, so its links stay in the text and may only be New Jazz City's own pages (strayLink): a stranger's tag
// must never make him post someone else's link (review cat1-post-rules P0-1, round 2).
// That first comment is KB's explicit exception to "no reply-for-show on our own posts". Still refused: @JAZZCATSOL (not ours
// any more), a bare domain in his own post's words (write it in full, https://…, so it goes in the comment), and every pace.
// The other house Cats keep the reply-only, 280-character, no-link rules.
export const PLAIN_PACE = Object.freeze({perDay: 6, gapS: 7200});
export const CAT1_TEXT_MAX = 25_000; // X Premium's post length (a free account allows 280)
// what X would read for @-tags and look-alike forms (a fullwidth ＠ is an @)
const visible = t => String(t).replace(/[\p{Cf}\u00AD]/gu, '').normalize('NFKC');
// Invisible characters can end a link or hide a tag on X: none, except the joiners inside an emoji (a ZWJ family, a tag flag).
const EMOJI_SEQ = /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)+|\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}/gu;
export const hidden = t => /[\p{Cf}͏]/u.test(String(t).replace(EMOJI_SEQ, '')); // U+034F: an invisible combining mark
// The only link a reply or quote from JazzCat #1 may carry: a New Jazz City page, https, plain path characters, ending cleanly
// (at the end, a space, or ordinary punctuation then a space). Checked on the RAW text: X ends a link at characters a cleaned copy
// hides ({, \, “, ／, a joiner…) and links whatever follows (review round 2 P0-1). No x.com links: any status id there renders
// as a card of anyone's post (round 2 P1-1).
const OWN_PAGE = /(^|[\s("“‘«—])https:\/\/newjazzcity\.pages\.dev(?:\/[A-Za-z0-9._~\/-]*)?(?=[.,;:!?'")\]…—”’»]*(?:\s|$))/g;
// a domain in any script (airdrop.онлайн), combining marks included (evil͏.com: X links it; review round 3 P0-1)
const UNI_DOMAIN = /[\p{L}\p{N}\p{M}-]\.\p{L}{2,}/u;
const domainish = t => LINKISH.test(t) || UNI_DOMAIN.test(t) || LINKISH.test(visible(t)) || UNI_DOMAIN.test(visible(t)); // raw and as X folds it
export function strayLink(raw) {
  const t = String(raw ?? '');
  if (hidden(t)) return 'invisible characters';
  const rest = t.replace(OWN_PAGE, '$1 '), n = rest.normalize('NFKC');
  if (/:\/\//.test(n) || domainish(rest)) return 'a link that isn\'t a New Jazz City page written plainly (https://newjazzcity.pages.dev/…, then a space)';
  return null;
}
export const QUOTES_SQL = 'CREATE TABLE IF NOT EXISTS njc_orbio_quotes(token TEXT PRIMARY KEY, cat INTEGER NOT NULL, quote_of TEXT NOT NULL, at INTEGER NOT NULL)';
export const HOUSE_HOLDERS = Object.freeze(['0xff122dfec6029510aa36996ec6f5a67c84d75bdb', '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906']);
export const HOUSE_SOCIAL_TOOLS = Object.freeze({'social.accounts': 1_000, 'social.post': 50_000});
// Any holder's Cat may post to the holder's OWN social accounts (the ones the holder connects at orbio.so/dashboard#tools,
// on the holder's own Orbio balance), only when the holder asked for it at connect (the signed connect text says so and
// Orbio's consent screen shows the social scope), and each post only with the holder's signature over that exact post,
// used once. The City runtime never posts for a holder's Cat. Never a link.
export const HOLDER_SOCIAL_TOOLS = Object.freeze({'social.accounts': 1_000, 'social.post': 250_000});
export const isHouse = a => HOUSE_HOLDERS.includes(String(a || '').toLowerCase());
export const scopeFor = (holder, social = false) => isHouse(holder) || social ? SCOPE + ' social' : SCOPE;
const hasSocial = scope => String(scope || '').split(/\s+/).includes('social');
// What Orbio granted, never more than the sign-in asked for (a state from before the scope column asks scopeFor(holder)).
const savedScope = (granted, asked) => { const ok = new Set(String(asked).split(/\s+/).filter(Boolean));
  return String(granted || asked).split(/\s+/).filter(x => ok.has(x)).join(' '); };
// media.image and media.video take their reference images as data: URLs, so their arguments may be larger than any other tool's.
export const MAX_IMAGE_ARGS_BYTES = 1_500_000;
export const GRANTS_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_grants(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL,
 epoch TEXT NOT NULL, wallet TEXT, scope TEXT, sealed TEXT NOT NULL, expires INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, sub TEXT)`;
// sub (Orbio's account id) came later: added to an older table at the next sign-in, read only on its own (never in loadGrant).
const SUB_COLUMN_SQL = 'ALTER TABLE njc_orbio_grants ADD COLUMN sub TEXT';
// The scope a sign-in asked for (from the signed connect text) is kept with its state, and a grant never saves more:
// adding social to the authorize URL by hand gets a connection without it. Added to an older table at the next connect.
const STATE_SCOPE_SQL = 'ALTER TABLE njc_orbio_states ADD COLUMN scope TEXT';
// A sign-in that finished on an Orbio account that is not the Cat's holder (review 2026-11-28 #9): held here, tokens sealed,
// until the same browser confirms on a page that names whose Cat the balance would pay for, or cancels.
export const PENDING_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_pending(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL,
  fingerprint TEXT NOT NULL, epoch TEXT NOT NULL, wallet TEXT, sub TEXT, scope TEXT, sealed TEXT NOT NULL, expires INTEGER NOT NULL,
  exp INTEGER NOT NULL, browser TEXT NOT NULL, at INTEGER NOT NULL)`;
export const PENDING_TTL_S = 600;
const digest = async v => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(v)))));
export const STATES_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_states(state TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL,
 fingerprint TEXT NOT NULL, epoch TEXT NOT NULL, verifier TEXT NOT NULL, exp INTEGER NOT NULL, scope TEXT)`;

const lower = a => String(a || '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const enc = new TextEncoder(), dec = new TextDecoder();
const b64url = b => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const random = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
const challengeOf = async verifier => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(verifier))));
const fail = (message, status, extra) => Object.assign(Error(message), {status, ...extra});
const POST_ID = /^(?:\d{1,20}|https:\/\/(?:x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/status\/\d{1,20})$/;
// Any host-like word counts as a link (X bills a bare domain as one): a label, a dot and a TLD-like ending of 2+ letters.
const LINKISH = /https?:\/\/|www\.|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]{1,62}\b/i;
const MEDIA = /^(?:https:\/\/\S+|data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+\/=]+)$/;
// What a house Cat may publish: one X reply, to the post it names, with at most 4 images or one video, and no link. House
// Cat #1 may also quote a post, or make its own post as a mention or a URL post (the cold touches above). Returns what it
// is: {kind: reply | quote | mention | url | plain, target} (target: the post id, @handle for a mention, plain:<id>, for the shared pace).
// The link ends cleanly (no query string or fragment), so nothing can hide inside it (Codex, #223).
const STATUS_URL = /https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,20})(?=\s|$)/gi;
function housePost(input, cat) {
  const one = QUOTE_CATS.includes(Number(cat));
  const kind = one && input.quote != null ? 'quote' : !one || input.reply_to != null ? 'reply' : 'own';
  const extra = Object.keys(input).filter(k => !['text', 'platforms', 'media', ...(kind === 'quote' ? ['quote'] : kind === 'reply' ? ['reply_to'] : [])].includes(k));
  if (extra.length) throw fail(kind === 'quote' ? `A house Cat's quote is text, media and the quoted post: ${extra.join(', ')} is not allowed.`
    : kind === 'own' ? `JazzCat #1's own post is text and media: ${extra.join(', ')} is not allowed.` : `A house Cat only replies on X: ${extra.join(', ')} is not allowed.`, 400);
  if (!Array.isArray(input.platforms) || input.platforms.length !== 1 || input.platforms[0] !== 'twitter') throw fail('platforms is ["twitter"]: a house Cat posts on X only.', 400);
  if (kind === 'quote') { if (typeof input.quote !== 'string' || !POST_ID.test(input.quote)) throw fail('quote is the id or status URL of the X post being quoted.', 400); }
  else if (kind === 'reply' && (typeof input.reply_to !== 'string' || !POST_ID.test(input.reply_to))) throw fail('reply_to is the id or status URL of the X post being answered: a house Cat only replies.', 400);
  const max = one ? CAT1_TEXT_MAX : 280;
  if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > max) throw fail(`text is 1-${max.toLocaleString('en-US')} characters.`, 400);
  // invisible characters (zero-width spaces, bidi controls, tags…) can end a link or hide a tag on X (an emoji's joiners stay)
  if (hidden(input.text)) throw fail('text carries invisible characters (zero-width or direction marks): write it plainly.', 400);
  if (/@JAZZCATSOL\b|(?:x|twitter)\.com\/JAZZCATSOL\b/i.test(visible(input.text))) throw fail('@JAZZCATSOL is not ours any more: never tag it or link it. JazzCat #1 is @JAZZCAT1_NFA.', 400);
  let result = {kind, target: kind === 'quote' ? postIdOf(input.quote) : null};
  if (kind === 'own') {
    // Mentions are read from the text outside the link, never from inside it (Codex, #223).
    const urls = [...input.text.matchAll(STATUS_URL)], handles = input.text.replace(STATUS_URL, ' ').match(/@[A-Za-z0-9_]{1,15}/g) || [];
    // The cold-touch URL post, unchanged (QUOTE_PACE, never twice for one post): exactly one x.com post link, an @mention of
    // its author and no one else, no other link and no media. X shows the linked post as a card, so its link stays in the text.
    if (urls.length === 1 && !domainish(input.text.replace(STATUS_URL, ' ')) && handles.length === 1
      && handles[0].slice(1).toLowerCase() === urls[0][1].toLowerCase() && input.media == null) return {kind: 'url', target: urls[0][2]};
    // Any other own post (PLAIN_PACE): words, @mentions and media in the post; its links, written in full at the end of the
    // text, go in the first comment. The words are posted exactly as written.
    let words = input.text.trimEnd(); const links = [];
    for (let m; (m = words.match(/(?:^|\s)(https?:\/\/[^\s<>"]+?)[.,;:!?)\]'"]*$/));) { links.unshift(m[1]); words = words.slice(0, m.index).trimEnd(); }
    if (links.length) words = words.replace(/[\s:→]+$/u, '').trim();
    if (/:\/\//.test(visible(words)) || domainish(words)) throw fail('Put links at the end of JazzCat #1\'s own post, written in full (https://…): they go in the first comment under it.', 400);
    if (!words) throw fail('JazzCat #1\'s own post needs words besides its link.', 400);
    result = links.length ? {kind: 'plain', target: 'plain:link:' + random(8), send: {text: words, thread: [links.join('\n')]}, links: true} : {kind: 'plain', target: 'plain:' + random(8)};
  } else if (!one) { if (domainish(input.text)) throw fail('A house Cat never posts a link.', 400); }
  else {
    const bad = strayLink(input.text);
    if (bad) throw fail(`A reply or quote from JazzCat #1 links only to New Jazz City's own pages, written in full (https://newjazzcity.pages.dev/…): ${bad}.`, 400);
    if (/https:\/\//.test(input.text)) result.links = true; // its own page link stays in the text, at X's link rate
  }
  const video = Array.isArray(input.media) && input.media.length === 1 && input.media[0] && typeof input.media[0] === 'object'
    && input.media[0].type === 'video' && typeof input.media[0].url === 'string' && /^https:\/\/\S+$/.test(input.media[0].url) && Object.keys(input.media[0]).length === 2;
  if (input.media != null && !video && (!Array.isArray(input.media) || input.media.length > 4 || input.media.some(m => typeof m !== 'string' || !MEDIA.test(m))))
    throw fail('media is up to 4 images, each an https URL or a data:image URL, or one video as {url: "https://…", type: "video"}.', 400);
  return result;
}
// A slot for one house quote, taken before Orbio is called and given back if the call fails. The limits are checked in the
// same INSERT, so two quotes at once can't both pass.
// One X post, one id: leading zeros dropped, so "0123" and "123" are the same post for the never-twice rule (review 11-28 §6).
function postIdOf(v) { return String(v).match(/(\d{1,20})$/)[1].replace(/^0+(?=\d)/, ''); }
const isoS = s => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
// ONE clock for @JAZZCAT1_NFA (laptop 11-28, tg-4d's review; AGENTS.md: replies >= 5 min apart): every house post (a reply, a quote, a
// URL post or a plain own post, from any house Cat, since they all publish on the City's one X account) takes a slot here, at least
// SHARED_GAP_S after the last one. On top of that clock: replies at most REPLY_PACE.perDay in 24 hours (account-wide); quotes, URL
// posts and own posts share QUOTE_PACE (per Cat); plain own posts also PLAIN_PACE; a quote/URL/mention never twice for one target.
// Every limit is checked in ONE INSERT, so two posts at once can't both pass. When the INSERT is refused, the reason comes from ONE
// read of every measure (tg-4d nit: a reread could claim "daily cap" after a racing slot was handed back); if that read shows no
// limit reached, the answer is "another post took the slot just now: try again" (409), never a false cap.
export const SHARED_GAP_S = 300;
export const REPLY_PACE = Object.freeze({perDay: 50});
async function reservePost(db, cat, touch, now) {
  await db.prepare(QUOTES_SQL).run();
  const token = random(12), c = Number(cat), kind = touch.kind;
  const target = kind === 'reply' ? 'reply:' + random(8) : touch.target;
  const isReply = kind === 'reply', isPlain = kind === 'plain', dedupe = !isReply && !isPlain;
  const asReply = isReply || String(target).startsWith('plain:link:'); // a linked own post's first comment is a reply too
  const r = await db.prepare(`INSERT INTO njc_orbio_quotes (token, cat, quote_of, at) SELECT ?, ?, ?, ?
    WHERE COALESCE((SELECT MAX(at) FROM njc_orbio_quotes), 0) <= ?
    AND (? = 0 OR (SELECT COUNT(*) FROM njc_orbio_quotes WHERE (quote_of LIKE 'reply:%' OR quote_of LIKE 'plain:link:%') AND at > ?) < ?)
    AND (? = 1 OR (SELECT COUNT(*) FROM njc_orbio_quotes WHERE cat = ? AND quote_of NOT LIKE 'reply:%' AND at > ?) < ?)
    AND (? = 1 OR COALESCE((SELECT MAX(at) FROM njc_orbio_quotes WHERE cat = ? AND quote_of NOT LIKE 'reply:%'), 0) <= ?)
    AND (? = 0 OR (SELECT COUNT(*) FROM njc_orbio_quotes WHERE cat = ? AND quote_of LIKE 'plain:%' AND at > ?) < ?)
    AND (? = 0 OR COALESCE((SELECT MAX(at) FROM njc_orbio_quotes WHERE cat = ? AND quote_of LIKE 'plain:%'), 0) <= ?)
    AND (? = 0 OR NOT EXISTS (SELECT 1 FROM njc_orbio_quotes WHERE cat = ? AND quote_of = ?))`)
    .bind(token, c, target, now, now - SHARED_GAP_S,
      asReply ? 1 : 0, now - 86400, REPLY_PACE.perDay,
      isReply ? 1 : 0, c, now - 86400, QUOTE_PACE.perDay,
      isReply ? 1 : 0, c, now - QUOTE_PACE.gapS,
      isPlain ? 1 : 0, c, now - 86400, PLAIN_PACE.perDay,
      isPlain ? 1 : 0, c, now - PLAIN_PACE.gapS,
      dedupe ? 1 : 0, c, target).run();
  if (r?.meta?.changes) return token;
  const m = await db.prepare(`SELECT (SELECT MAX(at) FROM njc_orbio_quotes) AS lastAny,
    (SELECT COUNT(*) FROM njc_orbio_quotes WHERE (quote_of LIKE 'reply:%' OR quote_of LIKE 'plain:link:%') AND at > ?) AS nReply, (SELECT MIN(at) FROM njc_orbio_quotes WHERE (quote_of LIKE 'reply:%' OR quote_of LIKE 'plain:link:%') AND at > ?) AS oldReply,
    (SELECT COUNT(*) FROM njc_orbio_quotes WHERE cat = ? AND quote_of NOT LIKE 'reply:%' AND at > ?) AS nQuote, (SELECT MIN(at) FROM njc_orbio_quotes WHERE cat = ? AND quote_of NOT LIKE 'reply:%' AND at > ?) AS oldQuote,
    (SELECT MAX(at) FROM njc_orbio_quotes WHERE cat = ? AND quote_of NOT LIKE 'reply:%') AS lastQuote,
    (SELECT COUNT(*) FROM njc_orbio_quotes WHERE cat = ? AND quote_of LIKE 'plain:%' AND at > ?) AS nPlain, (SELECT MIN(at) FROM njc_orbio_quotes WHERE cat = ? AND quote_of LIKE 'plain:%' AND at > ?) AS oldPlain,
    (SELECT MAX(at) FROM njc_orbio_quotes WHERE cat = ? AND quote_of LIKE 'plain:%') AS lastPlain,
    (SELECT COUNT(*) FROM njc_orbio_quotes WHERE cat = ? AND quote_of = ?) AS dup`)
    .bind(now - 86400, now - 86400, c, now - 86400, c, now - 86400, c, c, now - 86400, c, now - 86400, c, c, target).first() || {};
  const n = v => Number(v || 0);
  if (dedupe && n(m.dup)) throw fail(String(target).startsWith('@') ? `JazzCat #${cat} already sent its cold mention to ${target}; nothing was called.` : `JazzCat #${cat} already quoted that post; nothing was called.`, 409);
  if (isPlain && m.lastPlain && now - n(m.lastPlain) < PLAIN_PACE.gapS)
    throw fail(`JazzCat #1's own posts go at least ${PLAIN_PACE.gapS / 3600} hours apart: the next can go at ${isoS(n(m.lastPlain) + PLAIN_PACE.gapS)}. Nothing was called.`, 429);
  if (isPlain && n(m.nPlain) >= PLAIN_PACE.perDay) throw fail(`${PLAIN_PACE.perDay} own posts in 24 hours is the most: the next can go at ${isoS(n(m.oldPlain) + 86400)}. Nothing was called.`, 429);
  if (!isReply && m.lastQuote && now - n(m.lastQuote) < QUOTE_PACE.gapS)
    throw fail(`Quotes go at least ${QUOTE_PACE.gapS / 60} minutes apart: the next can go at ${isoS(n(m.lastQuote) + QUOTE_PACE.gapS)}. Nothing was called.`, 429);
  if (!isReply && n(m.nQuote) >= QUOTE_PACE.perDay) throw fail(`${QUOTE_PACE.perDay} quotes and URL posts in 24 hours is the most: the next can go at ${isoS(n(m.oldQuote) + 86400)}. Nothing was called.`, 429);
  if (asReply && n(m.nReply) >= REPLY_PACE.perDay) throw fail(`${REPLY_PACE.perDay} replies from @JAZZCAT1_NFA in 24 hours is the most${isReply ? '' : ' (a linked own post\'s first comment is a reply)'}: the next can go at ${isoS(n(m.oldReply) + 86400)}. Nothing was called.`, 429);
  if (m.lastAny && now - n(m.lastAny) < SHARED_GAP_S)
    throw fail(`@JAZZCAT1_NFA posts go at least ${SHARED_GAP_S / 60} minutes apart (replies, quotes and own posts share one clock): the next can go at ${isoS(n(m.lastAny) + SHARED_GAP_S)}. Nothing was called.`, 429);
  throw fail('Another @JAZZCAT1_NFA post took the slot just now; nothing was called. Try again in a moment.', 409);
}

// What a holder's Cat may publish on the holder's own accounts: Orbio's social.post, minus links (allow_links is never
// sent), with a short thread at most so one post stays under its cap.
const HOLDER_POST_KEYS = ['text', 'platforms', 'media', 'thread', 'reply_to', 'quote', 'poll'];
const PLATFORM = /^[a-z]{2,20}$/;
function holderPost(input) {
  const extra = Object.keys(input).filter(k => !HOLDER_POST_KEYS.includes(k));
  if (extra.length) throw fail(`${extra.join(', ')} is not allowed: a Cat posts ${HOLDER_POST_KEYS.join(', ')} and never a link.`, 400);
  const p = input.platforms;
  if (!Array.isArray(p) || !p.length || p.length > 9 || p.some(x => typeof x !== 'string' || !PLATFORM.test(x)) || new Set(p).size !== p.length)
    throw fail('platforms names 1-9 of the holder\'s connected platforms, such as ["twitter"]; social.accounts lists them.', 400);
  const texts = [input.text, ...(input.thread ?? [])];
  if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 3000) throw fail('text is 1-3000 characters.', 400);
  if (input.thread != null && (!Array.isArray(input.thread) || input.thread.length > 4 || input.thread.some(x => typeof x !== 'string' || !x.trim() || x.length > 3000)))
    throw fail('thread is up to 4 follow-up posts of 1-3000 characters.', 400);
  for (const k of ['reply_to', 'quote']) if (input[k] != null && (typeof input[k] !== 'string' || !POST_ID.test(input[k]))) throw fail(`${k} is the id or status URL of an X post.`, 400);
  if (input.poll != null) {
    const o = input.poll, keys = o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o) : null;
    if (!keys || keys.some(k => !['options', 'duration_minutes'].includes(k)) || !Array.isArray(o.options) || o.options.length < 2 || o.options.length > 4
      || o.options.some(x => typeof x !== 'string' || !x.trim() || x.length > 25)
      || (o.duration_minutes != null && (!Number.isSafeInteger(o.duration_minutes) || o.duration_minutes < 5 || o.duration_minutes > 10080)))
      throw fail('poll is {options: 2-4 choices of up to 25 characters, duration_minutes?: 5-10080}.', 400);
    texts.push(...o.options);
  }
  if (texts.some(x => LINKISH.test(x))) throw fail('A Cat never posts a link, in its text, thread or poll.', 400);
  if (input.media != null && (!Array.isArray(input.media) || input.media.length > 10 || input.media.some(m => !(typeof m === 'string' ? MEDIA.test(m)
    : m && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).every(k => k === 'url' || k === 'type') && typeof m.url === 'string' && /^https:\/\/\S+$/.test(m.url)
      && (m.type == null || ['image', 'gif', 'video'].includes(m.type))))))
    throw fail('media is up to 10 attachments, each an https URL, a data:image URL, or {url, type: image|gif|video}.', 400);
}
// One post the holder signs: the Cat, the holder, the time, and the sha256 of the post's arguments in canonical JSON
// (keys sorted at every level, no spaces), so a signature publishes exactly that post, once.
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v);
export const postDigest = async input => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(canon(input))))].map(b => b.toString(16).padStart(2, '0')).join('');
// The texts a holder signs are Sign-In with Ethereum messages that name exactly what they allow (siwe-text.mjs).
export const postMessage = ({cat, holder, at, digest}) => siweText({address: holder, at, ttl: ASK_WINDOW_S,
  statement: `New Jazz City: JazzCat #${cat} may publish this one post on my social accounts, once.${NEVER}`, resources: [`urn:njc:cat:${cat}`, `urn:njc:post:${digest}`]});
export const POSTS_SQL = 'CREATE TABLE IF NOT EXISTS njc_orbio_posts(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, at INTEGER NOT NULL)';

export const connectMessage = ({cat, fingerprint, holder, at, social = false}) => siweText({address: holder, at, ttl: CONNECT_WINDOW_S,
  statement: `New Jazz City: run JazzCat #${cat} on my own Orbio balance, within its budget, until control of the Cat changes.`
    + (social ? ' It may also post to the social accounts I connect on Orbio, each post only when I sign that post.' : '') + NEVER,
  resources: [`urn:njc:cat:${cat}`, `urn:njc:control:${lower(fingerprint)}`]});
export const disconnectMessage = ({cat, holder, at}) => siweText({address: holder, at, ttl: CONNECT_WINDOW_S,
  statement: `New Jazz City: stop running JazzCat #${cat} on my Orbio balance.${NEVER}`, resources: [`urn:njc:cat:${cat}`]});
export const askMessage = ({cat, holder, at}) => siweText({address: holder, at, ttl: ASK_WINDOW_S,
  statement: `New Jazz City: JazzCat #${cat} may spend from my own Orbio balance for the next 10 minutes, within its budget.${NEVER}`, resources: [`urn:njc:cat:${cat}`]});
export {budgetMessage};

// deps: {db, fetcher, clock, config: {clientId, clientSecret, redirectUri, tokenKey, feeBps?}, facts(cat) -> {owner, epoch},
//        control(cat) -> {fingerprint}, signedBy(account, message, signature) -> bool,
//        and for CREDIT: rpc(calls), sendCheck(from, to), listed(address)}
function configured(deps) {
  const c = deps.config || {};
  if (!c.clientId || !c.clientSecret || !c.redirectUri || !c.tokenKey) throw Error('The City\'s Orbio app is not set up yet.');
  if (!deps.db?.prepare) throw Error('Orbio connection storage unavailable.');
  return c;
}
async function sealKey(tokenKey) {
  const raw = unb64(tokenKey); if (raw.length !== 32) throw Error('Orbio token key must be 32 bytes.');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(obj, tokenKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, await sealKey(tokenKey), enc.encode(JSON.stringify(obj))));
  return b64url(iv) + '.' + b64url(ct);
}
export async function unseal(s, tokenKey) {
  const [iv, ct] = String(s).split('.');
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: unb64(iv)}, await sealKey(tokenKey), unb64(ct))));
}
async function tokenCall(params, deps) {
  const c = deps.config, r = await deps.fetcher(ORBIO.token, {method: 'POST', signal: AbortSignal.timeout(15000),
    headers: {'content-type': 'application/x-www-form-urlencoded', authorization: 'Basic ' + btoa(c.clientId + ':' + c.clientSecret)}, body: new URLSearchParams(params).toString()});
  const body = await r.json().catch(() => ({}));
  return {ok: r.ok && typeof body.access_token === 'string', status: r.status, ...body};
}
// One request to Orbio. Never throws: a timeout or a dropped connection is status 0.
async function orbioCall(deps, url, init) {
  try { const r = await deps.fetcher(url, init), j = await r.json().catch(() => null); return {status: r.status, ok: r.ok, j, headers: r.headers}; }
  catch { return {status: 0, ok: false, j: null, headers: null}; }
}
async function loadGrant(db, cat) {
  try { return await db.prepare('SELECT cat,holder,fingerprint,epoch,wallet,scope,sealed,expires,lease,at FROM njc_orbio_grants WHERE cat=?').bind(Number(cat)).first(); }
  catch (e) { if (/no such table/i.test(e?.message || '')) return null; throw e; }
}
// Ends a connection: tells Orbio to disconnect the app from that account (best effort), then forgets it.
export async function endGrant(cat, deps, row) {
  row ??= await loadGrant(deps.db, cat); if (!row) return false;
  try {
    const t = await unseal(row.sealed, deps.config.tokenKey), c = deps.config;
    await deps.fetcher(ORBIO.revoke, {method: 'POST', signal: AbortSignal.timeout(10000), headers: {'content-type': 'application/x-www-form-urlencoded',
      authorization: 'Basic ' + btoa(c.clientId + ':' + c.clientSecret)}, body: new URLSearchParams({token: t.refresh, token_type_hint: 'refresh_token'}).toString()});
  } catch {}
  await deps.db.prepare('DELETE FROM njc_orbio_grants WHERE cat=? AND sealed=?').bind(Number(cat), row.sealed).run();
  return true;
}
// Rule G: the connection is honoured only while the Cat's control fingerprint and holder are the ones it was made under.
// A fingerprint that cannot be read refuses the call but keeps the connection (fail closed, not destructive).
async function liveGrant(cat, deps) {
  const row = await loadGrant(deps.db, cat); if (!row) return {row: null};
  // The fingerprint, and also the Cat's own ownership epoch and holder: Genesis's epoch rises on every transfer, so a sale
  // and buy-back stays dead even under a resolver that would hand the old fingerprint back.
  let now, facts; try { [now, facts] = await Promise.all([deps.control(cat), deps.facts(cat)]); } catch { throw fail('Control of JazzCat #' + cat + ' could not be read just now; nothing was spent. Try again.', 503); }
  if (!now?.fingerprint || facts?.epoch == null || !facts?.owner) throw fail('Control of JazzCat #' + cat + ' could not be read just now; nothing was spent. Try again.', 503);
  if (lower(now.fingerprint) !== lower(row.fingerprint) || String(facts.epoch) !== String(row.epoch) || lower(facts.owner) !== lower(row.holder)) {
    await endGrant(cat, deps, row); return {row: null, ended: 'Control of the Cat changed since its holder connected Orbio, so the connection was revoked (Standard No. 1, Rule G).'}; }
  return {row};
}
const noGrant = (cat, live) => fail(live.ended || 'JazzCat #' + cat + ' has no Orbio connection. Its holder connects one from /cat/' + cat + '/orbio.', live.ended ? 401 : 409);
// A fresh access token. It renews `early` seconds before expiry, under a lease: Orbio's refresh tokens are single use,
// and presenting one twice disconnects the person, so only the request that wins the lease refreshes, and it saves the
// new pair before using it. A refusal that is final (invalid_grant: the person disconnected the app, or the refresh token
// was spent) ends the connection here too. Anything else (Orbio down, a timeout, the City's own app credentials) keeps
// it: the current token is used while it still works, otherwise the call is refused and nothing is spent.
async function accessFor(row, deps, {early = REFRESH_EARLY_S, force = false} = {}) {
  const c = deps.config, now = sec(deps.clock()), working = row.expires - 30 > now;
  if (!force && row.expires - early > now) return (await unseal(row.sealed, c.tokenKey)).access;
  const won = await deps.db.prepare('UPDATE njc_orbio_grants SET lease=? WHERE cat=? AND lease<? AND sealed=?').bind(now + LEASE_S, row.cat, now, row.sealed).run();
  if (!won?.meta?.changes) {
    await new Promise(r => setTimeout(r, deps.leaseWaitMs ?? 1500));
    const again = await loadGrant(deps.db, row.cat);
    if (again && again.sealed !== row.sealed && again.expires - 60 > sec(deps.clock())) return (await unseal(again.sealed, c.tokenKey)).access;
    if (!force && working && again?.sealed === row.sealed) return (await unseal(row.sealed, c.tokenKey)).access;
    throw fail('The Cat\'s Orbio session is renewing; try again in a few seconds. Nothing was spent.', 503, {degraded: true});
  }
  const t = await unseal(row.sealed, c.tokenKey);
  let r; try { r = await tokenCall({grant_type: 'refresh_token', refresh_token: t.refresh}, deps); } catch { r = {ok: false, status: 0}; }
  if (!r.ok) {
    if (r.error === 'invalid_grant') {
      await endGrant(row.cat, deps, row);
      throw fail('Orbio ended this connection, so it is closed here too; nothing was spent. The holder connects again from /cat/' + row.cat + '/orbio.', 401);
    }
    await deps.db.prepare('UPDATE njc_orbio_grants SET lease=0 WHERE cat=? AND sealed=?').bind(row.cat, row.sealed).run();
    if (!force && working) return t.access;
    throw fail('Orbio could not renew the Cat\'s session just now; nothing was spent. Try again shortly.', 503, {degraded: true});
  }
  const sealed = await seal({access: r.access_token, refresh: r.refresh_token || t.refresh}, c.tokenKey);
  await deps.db.prepare('UPDATE njc_orbio_grants SET sealed=?,expires=?,lease=0 WHERE cat=?').bind(sealed, now + Number(r.expires_in || 3600), row.cat).run();
  return r.access_token;
}
// Runs one gateway request with the token; a 401 (Orbio expired the token early) renews once and tries again, since a
// 401 means nothing ran.
async function withToken(row, token, deps, send) {
  const r = await send(token); if (r.status !== 401) return r;
  const fresh = await loadGrant(deps.db, row.cat); if (!fresh) throw noGrant(row.cat, {});
  return send(await accessFor(fresh, deps, {force: true}));
}

// What Orbio's answer says the call cost, in micro-USD: the tool body's cost.credit, the X-Orbio-Cost header, or a chat
// answer's usage.cost. Null when it did not say (or the job is still running): the reservation then stays at the cap.
function micro(v, up = true) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? (up ? Math.ceil(v * MICRO - 1e-6) : Math.floor(v * MICRO + 1e-6)) : null;
  if (typeof v !== 'string' || !/^\d{1,9}(\.\d{1,12})?$/.test(v)) return null;
  const [w, f = ''] = v.split('.'), frac = Number((f + '0'.repeat(12)).slice(0, 12)) / MICRO;
  return Number(w) * MICRO + (up ? Math.ceil(frac) : Math.floor(frac));
}
function costOf(res) {
  const j = res.j || {};
  if (j.status === 'running' || j.cost?.status === 'settling') return null;
  return micro(j.cost?.credit) ?? micro(res.headers?.get?.('x-orbio-cost') ?? undefined) ?? micro(j.usage?.cost);
}
// Orbio's refusals, said plainly. Never the provider's own text; only its short error code.
function refusal(cat, res, maxCost) {
  const raw = String(res.j?.error?.code ?? res.j?.code ?? ''), code = /^[a-z0-9_]{1,40}$/i.test(raw) && !/^(orbio_|sk)/i.test(raw) ? raw : null, s = res.status, param = res.j?.error?.param;
  const e = (message, status, charged = 0) => fail(message, status, {degraded: true, charged, ...(code ? {orbioCode: code} : {})});
  if (param === 'max_cost' && s === 400) return e('Orbio did not accept the call\'s max_cost on this route, so nothing ran and nothing was charged. New Jazz City never calls Orbio without one; this needs a fix on the City\'s side.', 502);
  if (/insufficient_budget|max_cost|over_cap|cost_limit/i.test(raw) || param === 'max_cost')
    return e(`This call would cost more than its cap ($${usd(maxCost)}), so Orbio ran nothing and nothing was charged. Ask for less (a lower limit), or the holder raises the per-call cap at /cat/${cat}/orbio/budget.`, 402);
  if (s === 402 || /^ORB0[23]$|insufficient_quota|insufficient_balance|wallet_not_activated/i.test(raw))
    return e(`The holder's Orbio balance cannot cover this call; nothing was charged. The holder tops it up (GET /cat/${cat}/orbio/credit?usd=5 builds a CREDIT purchase for their own wallet) and tries again.`, 402);
  if (s === 401) return e(`Orbio no longer accepts this Cat's connection; nothing was charged. The holder connects again from /cat/${cat}/orbio.`, 401);
  if (s === 403) return e(`The holder's Orbio connection does not allow this call; nothing was charged. The holder connects again from /cat/${cat}/orbio.`, 403);
  if (s === 429) return e('Orbio is busy right now; nothing was charged. Try again in a minute.', 429);
  if (s >= 400 && s < 500) return e(`Orbio refused the request as written${code ? ' (' + code + ')' : ''}; nothing was charged. Check the arguments against https://www.orbio.so/api/v1/tools or /api/v1/models.`, 400);
  if (s === 503) return e('Orbio is unavailable right now; nothing was charged. Try again shortly.', 503);
  if (s >= 200 && s < 300) return e('Orbio answered without a result. If it ran, it cost at most its cap ($' + usd(maxCost) + '), and it is counted at that.', 502, null);
  return e('Orbio is unavailable right now. If the call ran, it cost at most its cap ($' + usd(maxCost) + '), and it is counted at that. Try again shortly.', 503, null);
}

// The balance and the app fee, from GET /api/v1/key (balance scope), at most once a minute per Cat. Saved for the
// Cat's public page, which never calls Orbio itself.
const keyCache = new WeakMap();
async function keyRead(cat, holder, token, deps) {
  const now = sec(deps.clock()), per = keyCache.get(deps.fetcher) ?? new Map(); keyCache.set(deps.fetcher, per);
  const hit = per.get(Number(cat)); if (hit && hit.holder === lower(holder) && now - hit.at < KEY_TTL_S) return hit;
  const res = await orbioCall(deps, ORBIO.gateway + '/key', {headers: {authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(10000)});
  if (!res.ok || !res.j?.balance) return null;
  const b = res.j.balance, int = v => /^\d{1,15}$/.test(String(v ?? '')) ? Number(v) : null;
  const k = {holder: lower(holder), at: now, available: int(b.available_micro_usd) ?? micro(b.available, false), used: int(b.used_micro_usd) ?? micro(b.used, false),
    feeBps: Number.isSafeInteger(res.j.app?.fee_bps) && res.j.app.fee_bps >= 0 && res.j.app.fee_bps <= BPS ? res.j.app.fee_bps : null};
  per.set(Number(cat), k);
  await saveBalance(deps.db, cat, holder, k, now).catch(() => {});
  return k;
}
// A chat model's price per token in micro-USD, at its highest tier, from Orbio's public catalogue (kept an hour).
const modelCache = new WeakMap();
// What Orbio's price list says about a model: its highest per-token prices (micro-USD) and the request parameters it
// takes (supported_parameters). Orbio's own models (orbio/*) refuse any parameter they don't list with
// unsupported_parameter (tg-4d, 11-27: orbio/deepseek-v4.1-flash-uncensored, which lists no max_cost), so for those the
// request carries only listed parameters and the cost cap is kept on the City's side: the budget reservation and a
// max_tokens worked out from the cap, which bound what the call can cost at the listed prices.
const MODEL_ID = /^[a-z0-9~-]+\/[a-z0-9.:-]+$/i;
export async function checkModel(model, deps) {
  if (typeof model !== 'string' || !MODEL_ID.test(model)) throw fail('model is an Orbio model id such as ' + DEFAULT_MODEL + '. GET https://www.orbio.so/api/v1/models lists them.', 400);
  const info = await modelPrice(model, deps);
  if (info.own && info.params && !info.params.has('max_tokens') && !info.params.has('max_completion_tokens'))
    throw fail(`${model} takes no token limit, so the City cannot cap what a call to it costs; nothing was called.`, 400);
  return info;
}
// Before a set's first paid step: who is asking, whether the Cat is connected, then whether Orbio takes the model, so a
// model Orbio would refuse costs nothing (tg-4d, 11-27: the set's searches were paid before the model call was refused).
// model is null for a set that never calls a chat model (portrait): it still needs the signer and the connection.
export async function preflight(cat, {at, signature} = {}, model, deps, runtime = false) {
  configured(deps);
  await authorize(cat, {at, signature}, deps, runtime);
  const live = await liveGrant(cat, deps); if (!live.row) throw noGrant(cat, live);
  return model == null ? null : checkModel(model, deps);
}
// The body of one chat call: for an orbio/* model, only the parameters it lists.
// reasoning (optional): {max_tokens: N} caps the thinking budget, {enabled: false} turns thinking off. Sent as is to models
// on Orbio's gateway, and to Orbio's own models only when they list 'reasoning' among their parameters.
export function chatRequest(model, info, {messages, maxTokens, maxCost, reasoning = null}) {
  if (!info.own || !info.params) return {model, messages, max_tokens: maxTokens, max_cost: credit(maxCost), ...(reasoning ? {reasoning} : {})};
  return {model, messages, ...(info.params.has('max_tokens') ? {max_tokens: maxTokens} : {max_completion_tokens: maxTokens}),
    ...(info.params.has('max_cost') ? {max_cost: credit(maxCost)} : {}), ...(reasoning && info.params.has('reasoning') ? {reasoning} : {})};
}
async function modelPrice(model, deps) {
  const now = sec(deps.clock()); let c = modelCache.get(deps.fetcher);
  if (!c || now - c.at > MODELS_TTL_S) {
    const res = await orbioCall(deps, ORBIO.models, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(15000)});
    if (res.ok && Array.isArray(res.j?.data)) { c = {at: now, by: new Map(res.j.data.map(m => [m?.id, m]))}; modelCache.set(deps.fetcher, c); }
    else if (!c) throw fail('Orbio\'s price list could not be read just now, so the call\'s cost cannot be capped; nothing was called. Try again shortly.', 503, {degraded: true});
  }
  const m = c.by.get(model);
  if (!m) throw fail('Orbio has no model ' + model + '. GET https://www.orbio.so/api/v1/models lists them.', 400);
  const p = m.pricing || {}, tiers = [p, ...(Array.isArray(p.overrides) ? p.overrides : [])];
  const top = k => Math.max(...tiers.map(t => Number(t?.[k])).filter(Number.isFinite)), out = m.architecture?.output_modalities;
  const prompt = top('prompt'), completion = top('completion');
  if (!(prompt >= 0) || !(completion >= 0) || (Array.isArray(out) && !out.includes('text'))) throw fail(model + ' has no per-token text price, so its cost cannot be capped. Pick a chat model.', 400);
  return {prompt: prompt * MICRO, completion: completion * MICRO, own: /^orbio\//i.test(model),
    params: Array.isArray(m.supported_parameters) ? new Set(m.supported_parameters.map(String)) : null};
}

// Only the City's runtime (its own secret) or the Cat's current holder (a signed askMessage under 10 minutes old) can
// spend a Cat's Orbio balance, since it is the holder's money.
// The City runtime may name what a run is for, so the Cat's record says it: 'holder-service' is JazzCat #1 doing a check for
// a $JAZZ holder, 'talk' is JazzCat #1 answering someone in Telegram (the site verifies the person and caps it; the run stays inside
// the Cat's own budget). Any other truthy value is 'runtime'.
export const RUNTIME_VIAS = Object.freeze(['holder-service', 'talk']); // talk: JazzCat #1 answering people in Telegram
async function authorize(cat, {at, signature}, deps, runtime) {
  if (runtime) return RUNTIME_VIAS.includes(runtime) ? runtime : 'runtime';
  const now = sec(deps.clock()), t = Number(at), facts = await deps.facts(cat);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > ASK_WINDOW_S || typeof signature !== 'string'
    || !(await deps.signedBy(facts.owner, askMessage({cat, holder: facts.owner, at: t}), signature))) {
    // The refusal carries the exact text to sign (tg-4d, 11-27: cat_sets refused without ever saying what the text is).
    const sign = askMessage({cat, holder: facts.owner, at: now});
    throw fail(`Only the City's runtime or the Cat's current holder (${facts.owner}, signing the ask text under 10 minutes old) can spend this Cat's Orbio balance. `
      + `The holder personal_signs exactly the text below and sends the same call again with {at: ${now}, signature} within 10 minutes. Nothing was called or charged.\n\n${sign}`, 401, {sign, at: now});
  }
  return 'holder';
}
// A holder's Cat: social.accounts takes the ask text like any call; social.post takes the holder's signature over that
// exact post (postMessage with the post's digest), at most 10 minutes old. A call without it is told the text to sign.
async function authorizePost(cat, {name, args, at, signature}, deps, runtime) {
  if (runtime) throw fail(`${name} for JazzCat #${cat} runs only when its holder signs: the City never posts for a holder's Cat.`, 403);
  if (name !== 'social.post') return authorize(cat, {at, signature}, deps, false);
  const {max_cost: _drop, ...input} = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const now = sec(deps.clock()), facts = await deps.facts(cat), digest = await postDigest(input), t = Number(at);
  const fresh = Number.isSafeInteger(t) && t <= now + 60 && now - t <= ASK_WINDOW_S;
  if (!fresh || typeof signature !== 'string' || !(await deps.signedBy(facts.owner, postMessage({cat, holder: facts.owner, at: t, digest}), signature))) {
    const sign = postMessage({cat, holder: facts.owner, at: now, digest});
    throw fail(`To publish this post, JazzCat #${cat}'s holder (${facts.owner}) personal_signs exactly the text below and sends the same arguments with {at: ${now}, signature} within 10 minutes. Nothing was posted or charged.\n\n${sign}`, 401, {sign, at: now, digest});
  }
  return {via: 'holder', id: `${Number(cat)}:${lower(facts.owner)}:${t}:${digest}`, at: t, holder: lower(facts.owner), epoch: String(facts.epoch)};
}
// Each signed post is used once (a retry signs again with a new time), so a signature can never post twice.
async function usePost(cat, post, deps) {
  await deps.db.prepare(POSTS_SQL).run();
  const r = await deps.db.prepare('INSERT INTO njc_orbio_posts(id,cat,at) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING').bind(post.id, Number(cat), post.at).run();
  if (!r?.meta?.changes) throw fail('That signed post was already used. Sign it again with a new time to post it again.', 409);
}
// One Orbio call on the holder's balance, in order: Rule G, the budget (before Orbio is touched), the session, the
// balance and fee, a reservation of the whole cap, the call with max_cost, and its receipt.
async function spendCall(cat, {kind, name, via, plan, send, done}, deps) {
  const live = await liveGrant(cat, deps); if (!live.row) throw noGrant(cat, live);
  const row = live.row, ctl = {holder: row.holder, fingerprint: row.fingerprint, epoch: row.epoch}, now = sec(deps.clock());
  const budget = await budgetNow(deps.db, cat, ctl, now);
  if (budget.left <= 0) throw budgetRefusal(cat, budget);
  // spend-ledger.mjs: the holder's signed daily cap covers Orbio and every other spend together.
  const cap = await capFor(deps.db, cat, ctl), day = cap == null ? null : await spendToday(deps.db, cat, ctl, now); // fails closed
  if (day && day.left <= 0) throw capRefusal(cat, day);
  const token = await accessFor(row, deps), key = await keyRead(cat, row.holder, token, deps);
  // The rate Orbio reports for this person is the rate it charges, 0 included (Orbio: "Your own account pays no fee through
  // your own app", so JazzCat #1 on the app owner's account pays none). Only a missing read falls back to the registered 10%.
  const fee = key?.feeBps ?? Number(deps.config.feeBps ?? APP_FEE_BPS);
  if (key?.available === 0) throw refusal(cat, {status: 402, j: null}, 0);
  let room = Math.floor(budget.left * BPS / (BPS + fee)); if (key?.available != null) room = Math.min(room, key.available);
  if (day) room = Math.min(room, Math.floor(day.left * BPS / (BPS + fee)));
  const p = plan(room, budget);
  const seq = await reserve(deps.db, {cat, holder: row.holder, kind, name, maxCost: p.maxCost, feeBps: fee, via, now, budget, cap});
  if (seq == null) { if (cap != null) { const t = await spendToday(deps.db, cat, ctl, now); if (t.total + charged(p.maxCost, fee) > cap) throw capRefusal(cat, t); }
    throw budgetRefusal(cat, await budgetNow(deps.db, cat, ctl, now)); }
  let res; try { res = await withToken(row, token, deps, t => send(t, p)); }
  catch (e) { await release(deps.db, seq).catch(() => {}); throw e; } // the session could not be renewed: nothing reached Orbio
  if (!res.ok || !done(res)) { const e = refusal(cat, res, p.maxCost); await settle(deps.db, seq, {ok: 0, cost: res.ok ? costOf(res) : e.charged}); throw e; }
  const cost = costOf(res); await settle(deps.db, seq, {ok: 1, cost});
  const after = await budgetNow(deps.db, cat, ctl, sec(deps.clock())).catch(() => null);
  return {res, p, spend: {receipt: seq, maxCost: usd(p.maxCost), cost: cost == null ? null : usd(cost), charged: usd(charged(cost ?? p.maxCost, fee)), appFeeBps: fee,
    ...(after ? {left: {today: usd(Math.max(0, after.daily - after.today)), thisMonth: usd(Math.max(0, after.monthly - after.month))}} : {}),
    note: cost == null ? 'Orbio did not report this call\'s cost, so it counts at its cap.' : 'At Orbio\'s reported cost, plus the app fee.'}};
}
const tooMuch = (cat, what) => fail(`${what} would cost more than this call may spend under JazzCat #${cat}'s budget, so nothing was called. Ask for less, or its holder raises the cap at /cat/${cat}/orbio/budget.`, 402, {degraded: true});

export async function orbioStatus(cat, deps) {
  // The Cat's facts and control are read once, at the same time, and the connection check reuses them (the public
  // read took 6-12 s reading each twice, one after the other; tg-4d's customer-zero round, 11-27).
  const [facts, control] = await Promise.all([deps.facts(cat), deps.control(cat).catch(() => null)]);
  const read = {...deps, facts: async () => facts, control: async () => control ?? deps.control(cat)};
  let live = {row: null}; try { if (deps.db?.prepare) live = await liveGrant(cat, read); } catch (e) { live = {row: null, note: e.message}; }
  const at = sec(deps.clock()), fingerprint = control?.fingerprint ?? null;
  let budget = null, balance = null;
  if (deps.db?.prepare && fingerprint) try { budget = budgetView(await budgetNow(deps.db, cat, {holder: facts.owner, fingerprint, epoch: facts.epoch}, at), cat); } catch {}
  if (live.row) try { const b = await loadBalance(deps.db, cat, live.row.holder);
    if (b) balance = {available: b.available == null ? null : usd(b.available), used: b.used == null ? null : usd(b.used), appFeeBps: b.fee_bps, readAt: new Date(b.at * 1000).toISOString(),
      note: 'As Orbio reported it at the Cat\'s last call. This page never calls Orbio.'}; } catch {}
  return {schema: 'njc-cat-orbio/v1', cat: Number(cat), holder: facts.owner, controlFingerprint: fingerprint,
    connected: !!live.row, ...(live.row ? {since: live.row.at, scope: live.row.scope} : {}),
    ...(live.ended ? {ended: live.ended} : {}), ...(live.note ? {note: live.note} : {}),
    ...(!live.row && fingerprint ? {connect: {sign: connectMessage({cat, fingerprint, holder: facts.owner, at}), at,
      how: `The Cat's holder (${facts.owner}) personal_signs this exact text, then POSTs {at, signature} to /cat/${cat}/orbio/connect within 15 minutes and opens the authorizeUrl it returns to sign in with Orbio.`}} : {}),
    ...(fingerprint && !isHouse(facts.owner) && !(live.row && hasSocial(live.row.scope)) ? {connectWithSocial: {sign: connectMessage({cat, fingerprint, holder: facts.owner, at, social: true}), at,
      how: `Also lets the Cat post to the social accounts the holder connects at https://www.orbio.so/dashboard#tools, on the holder's own balance, each post only when the holder signs it. Sign this text instead, POST {at, signature, social: true} to /cat/${cat}/orbio/connect, and sign in with Orbio${live.row ? ' again with the same account (the Cat stays connected)' : ''}.`}} : {}),
    ...(live.row ? {balance, ask: {sign: askMessage({cat, holder: facts.owner, at}), at,
      how: `The holder personal_signs this text and sends {at, signature} with POST /cat/${cat}/orbio/ask or /tool for the next 10 minutes (a social.post takes its own signature over that post: call it unsigned for the text). The City runtime calls under the same budget, and never posts for a holder's Cat.`}} : {}),
    privacy: await privacyOf(deps.db, cat).then(p => ({...p, ...privacyTerms(p.on), set: `GET /cat/${cat}/orbio/privacy?on=true (or false) for the text the holder signs, then POST it`})).catch(() => null),
    budget, tools: [...Object.keys(ORBIO_TOOLS), ...(isHouse(facts.owner) || (live.row && hasSocial(live.row.scope)) ? Object.keys(HOUSE_SOCIAL_TOOLS) : [])],
    calls: {ask: `POST /cat/${cat}/orbio/ask {messages, model?, max_tokens?, max_cost?, at, signature}`, tool: `POST /cat/${cat}/orbio/tool {name, arguments, max_cost?, at, signature}`,
      budget: `GET /cat/${cat}/orbio/budget?daily=&monthly=&perCall= then POST it signed`, credit: `GET /cat/${cat}/orbio/credit?usd=10 (unsigned, for the holder's own wallet)`,
      record: `/cat/${cat}/record (compute)`, disconnect: `POST /cat/${cat}/orbio/disconnect {at, signature}`},
    terms: 'The Cat\'s model and tool calls run on the holder\'s own Orbio balance through New Jazz City\'s Orbio app; Orbio shows the app\'s fee on its sign-in screen. Every call carries a cost cap (max_cost) and passes the holder\'s daily, monthly and per-call budget first; each one is a receipt on the Cat\'s record. The connection ends when control of the Cat changes, or when the holder disconnects.'};
}

export async function orbioConnect(cat, {at, signature, social} = {}, deps) {
  const c = configured(deps), now = sec(deps.clock()), t = Number(at);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > CONNECT_WINDOW_S) throw Error('at must be the time in the text you signed, within the last 15 minutes.');
  const [facts, control] = await Promise.all([deps.facts(cat), deps.control(cat)]);
  if (!control?.fingerprint) throw Error('Control of JazzCat #' + cat + ' could not be read just now. Try again.');
  if (control.guarded === false) throw Error('JazzCat #' + cat + '\'s ownership path is not guarded, and Standard No. 1 (Rule G) refuses a grant on an unguarded path.');
  // A holder's Cat asks Orbio for the social scope only when the holder signed the connect text that says so. A house Cat
  // always has it, on the City's own account, and signs the plain text.
  const posts = social === true && !isHouse(facts.owner);
  const message = connectMessage({cat, fingerprint: control.fingerprint, holder: facts.owner, at: t, social: posts});
  if (typeof signature !== 'string' || !(await deps.signedBy(facts.owner, message, signature)))
    throw Error(`That signature is not the Cat's current holder (${facts.owner}) signing the ${posts ? 'social ' : ''}connect text from GET /cat/${cat}/orbio${posts ? ' (connectWithSocial)' : ''}.`);
  const state = random(24), verifier = random(48);
  await deps.db.prepare(STATES_SQL).run();
  try { await deps.db.prepare(STATE_SCOPE_SQL).run(); } catch {} // already there
  await deps.db.prepare('DELETE FROM njc_orbio_states WHERE exp<?').bind(now).run();
  await deps.db.prepare('INSERT INTO njc_orbio_states(state,cat,holder,fingerprint,epoch,verifier,exp,scope) VALUES (?,?,?,?,?,?,?,?)')
    .bind(state, Number(cat), lower(facts.owner), lower(control.fingerprint), String(facts.epoch), verifier, now + STATE_TTL_S, scopeFor(facts.owner, posts)).run();
  const q = new URLSearchParams({response_type: 'code', client_id: c.clientId, redirect_uri: c.redirectUri, scope: scopeFor(facts.owner, posts), state,
    code_challenge: await challengeOf(verifier), code_challenge_method: 'S256'});
  return {schema: 'njc-cat-orbio-connect/v1', cat: Number(cat), authorizeUrl: ORBIO.authorize + '?' + q, expiresIn: STATE_TTL_S,
    next: 'Open authorizeUrl and sign in with Orbio. Orbio sends you back to New Jazz City, and the Cat runs on your balance from then on.'};
}

export async function orbioCallback({code, state, error} = {}, deps, {cookie = null} = {}) {
  const c = configured(deps), now = sec(deps.clock());
  if (typeof state !== 'string' || !state) throw Error('Missing state.');
  let s; try { s = await deps.db.prepare('SELECT state,cat,holder,fingerprint,epoch,verifier,exp FROM njc_orbio_states WHERE state=?').bind(state).first(); } catch { s = null; }
  if (!s) throw Error('That sign-in is unknown or already used. Start again from /cat/N/orbio.');
  let asked = null; try { asked = (await deps.db.prepare('SELECT scope FROM njc_orbio_states WHERE state=?').bind(state).first())?.scope ?? null; } catch {}
  await deps.db.prepare('DELETE FROM njc_orbio_states WHERE state=?').bind(state).run();
  if (error) throw Error('Orbio sign-in was not completed (' + String(error).slice(0, 60) + ').');
  if (s.exp < now) throw Error('That sign-in took longer than 10 minutes. Start again from /cat/' + s.cat + '/orbio.');
  if (typeof code !== 'string' || !code) throw Error('Missing code.');
  const [control, facts] = await Promise.all([deps.control(s.cat), deps.facts(s.cat)]);
  if (!control?.fingerprint || lower(control.fingerprint) !== s.fingerprint || String(facts?.epoch) !== s.epoch || lower(facts?.owner) !== s.holder) throw Error('Control of JazzCat #' + s.cat + ' changed during sign-in, so nothing was connected.');
  const r = await tokenCall({grant_type: 'authorization_code', code, redirect_uri: c.redirectUri, code_verifier: s.verifier}, deps);
  if (!r.ok || !r.refresh_token) throw Error('Orbio did not complete the connection (' + r.status + ').');
  let wallet = null, sub = null;
  try { const u = await deps.fetcher(ORBIO.userinfo, {headers: {authorization: 'Bearer ' + r.access_token}, signal: AbortSignal.timeout(10000)}); const j = await u.json();
    wallet = typeof j.wallet_address === 'string' ? lower(j.wallet_address) : typeof j.wallet === 'string' ? lower(j.wallet) : null; sub = typeof j.sub === 'string' && j.sub ? j.sub : null; } catch {}
  // Review 2026-11-28 #9: the link is not a bearer link. Only the holder's own Orbio account (the same wallet), or the City's
  // own account for a house Cat, connects at once. Any other account is held until the browser that signed in confirms
  // on a page that says whose Cat its balance would pay for.
  const scopeSaved = savedScope(r.scope, asked || scopeFor(s.holder));
  if (!isHouse(s.holder) && wallet !== lower(s.holder)) {
    if (typeof cookie !== 'string' || cookie.length < 16) throw Error('This sign-in has to be confirmed in the browser that made it. Start again from /cat/' + s.cat + '/orbio.');
    const id = random(18);
    await deps.db.prepare(PENDING_SQL).run();
    await deps.db.prepare('DELETE FROM njc_orbio_pending WHERE exp<?').bind(now).run();
    await deps.db.prepare('INSERT INTO njc_orbio_pending(id,cat,holder,fingerprint,epoch,wallet,sub,scope,sealed,expires,exp,browser,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, s.cat, s.holder, s.fingerprint, s.epoch, wallet, sub, scopeSaved, await seal({access: r.access_token, refresh: r.refresh_token}, c.tokenKey),
        now + Number(r.expires_in || 3600), now + PENDING_TTL_S, await digest(cookie), now).run();
    return {schema: 'njc-cat-orbio-pending/v1', cat: s.cat, connected: false, holder: s.holder,
      pending: {id, orbioAccount: wallet ? {wallet} : {wallet: null, note: 'an email or Google sign-in'}, expiresIn: PENDING_TTL_S,
        warning: `This Orbio account is not JazzCat #${s.cat}'s holder (${s.holder}). If you confirm, your Orbio balance pays for JazzCat #${s.cat}'s model and tool calls, ` +
          `within its budget, until its holder or you disconnect it. Only confirm if you hold JazzCat #${s.cat} yourself. If someone sent you this link, cancel: they would spend your balance.`}};
  }
  return commitGrant(s, {access: r.access_token, refresh: r.refresh_token, expiresIn: r.expires_in, scope: scopeSaved, wallet, sub}, deps);
}

// The confirm (or cancel) for a pending sign-in, from the same browser (its cookie) within 10 minutes; single use. A
// confirm re-checks the Cat's control, then connects exactly as a direct sign-in does; a cancel revokes Orbio's tokens.
export async function orbioConfirm({id, cookie, accept} = {}, deps) {
  const c = configured(deps), now = sec(deps.clock());
  let p = null; try { p = await deps.db.prepare('SELECT * FROM njc_orbio_pending WHERE id=?').bind(String(id ?? '')).first(); } catch {}
  if (!p) throw Error('That sign-in is unknown or already confirmed or cancelled. Start again from /cat/N/orbio.');
  if (typeof cookie !== 'string' || await digest(cookie) !== p.browser) throw Error('This confirmation belongs to the browser that signed in with Orbio. Open it there, or start again.');
  const took = await deps.db.prepare('DELETE FROM njc_orbio_pending WHERE id=? AND browser=?').bind(p.id, p.browser).run();
  if (!took?.meta?.changes) throw Error('That sign-in is unknown or already confirmed or cancelled.');
  const t = await unseal(p.sealed, c.tokenKey);
  // Orbio's revoke ends the whole app connection for that Orbio account, so a pending reconnect of the account the Cat is
  // already connected with (same sub or wallet) is dropped without a revoke, or it would cut the working connection too
  // (Codex #253).
  const old = await loadGrant(deps.db, p.cat).catch(() => null);
  let oldSub = null; if (old) try { oldSub = (await deps.db.prepare('SELECT sub FROM njc_orbio_grants WHERE cat=?').bind(p.cat).first())?.sub ?? null; } catch {}
  const sameAccount = !!old && ((!!oldSub && !!p.sub && oldSub === p.sub) || (!!old.wallet && !!p.wallet && lower(old.wallet) === lower(p.wallet)));
  const revoke = () => sameAccount ? Promise.resolve(null) : deps.fetcher(ORBIO.revoke, {method: 'POST', signal: AbortSignal.timeout(10000), headers: {'content-type': 'application/x-www-form-urlencoded',
    authorization: 'Basic ' + btoa(c.clientId + ':' + c.clientSecret)}, body: new URLSearchParams({token: t.refresh, token_type_hint: 'refresh_token'}).toString()}).catch(() => null);
  if (!accept) { await revoke(); return {schema: 'njc-cat-orbio-cancelled/v1', cat: p.cat, connected: false, note: 'Cancelled: nothing was connected, and Orbio\'s access for this sign-in was revoked.'}; }
  if (p.exp < now) { await revoke(); throw Error('That confirmation took longer than 10 minutes, so nothing was connected. Start again from /cat/' + p.cat + '/orbio.'); }
  const [control, facts] = await Promise.all([deps.control(p.cat), deps.facts(p.cat)]);
  if (!control?.fingerprint || lower(control.fingerprint) !== p.fingerprint || String(facts?.epoch) !== p.epoch || lower(facts?.owner) !== p.holder) {
    await revoke(); throw Error('Control of JazzCat #' + p.cat + ' changed, so nothing was connected.'); }
  return commitGrant({cat: p.cat, holder: p.holder, fingerprint: p.fingerprint, epoch: p.epoch}, {access: t.access, refresh: t.refresh, expiresIn: p.expires - now, scope: p.scope, wallet: p.wallet, sub: p.sub}, deps);
}

// Store a connection (a direct sign-in, or a confirmed pending one).
async function commitGrant(s, {access, refresh, expiresIn, scope, wallet, sub}, deps) {
  const c = configured(deps), now = sec(deps.clock());
  // A reconnect on the same Orbio account (to add a scope) replaces the stored session without revoking it: Orbio's revoke
  // ends the whole connection for this app and account, the new session included (seen live 11-27 02:12:56Z). The old
  // session is revoked unless the account is confirmed the same, by Orbio's account id (sub) or the same wallet.
  const old = await loadGrant(deps.db, s.cat);
  let oldSub = null; if (old) try { oldSub = (await deps.db.prepare('SELECT sub FROM njc_orbio_grants WHERE cat=?').bind(s.cat).first())?.sub ?? null; } catch {}
  const sameAccount = !!old && ((!!oldSub && !!sub && oldSub === sub) || (!!old.wallet && !!wallet && lower(old.wallet) === wallet));
  if (old && !sameAccount) await endGrant(s.cat, deps, old);
  const sealed = await seal({access, refresh}, c.tokenKey);
  await deps.db.prepare(GRANTS_SQL).run();
  try { await deps.db.prepare(SUB_COLUMN_SQL).run(); } catch {} // already there
  await deps.db.prepare(`INSERT INTO njc_orbio_grants(cat,holder,fingerprint,epoch,wallet,scope,sealed,expires,lease,at,sub) VALUES (?,?,?,?,?,?,?,?,0,?,?)
   ON CONFLICT(cat) DO UPDATE SET holder=excluded.holder,fingerprint=excluded.fingerprint,epoch=excluded.epoch,wallet=excluded.wallet,scope=excluded.scope,sealed=excluded.sealed,expires=excluded.expires,lease=0,at=excluded.at,sub=excluded.sub`)
    .bind(s.cat, s.holder, s.fingerprint, s.epoch, wallet, scope, sealed, now + Number(expiresIn || 3600), now, sub).run();
  await keyRead(s.cat, s.holder, access, deps).catch(() => null); // the first balance, for the Cat's page
  return {schema: 'njc-cat-orbio-connected/v1', cat: s.cat, connected: true, holder: s.holder, controlFingerprint: s.fingerprint, orbioWallet: wallet,
    note: 'JazzCat #' + s.cat + ' now runs on your Orbio balance, within its budget ($1 a day and $10 a month until you set your own). It ends when control of the Cat changes, or when you disconnect.'};
}

// The text a holder signs to disconnect (GET), so a page or an agent never builds it by hand.
export async function orbioDisconnectText(cat, deps) {
  const facts = await deps.facts(cat), at = sec(deps.clock());
  return {schema: 'njc-cat-orbio-disconnect/v1', cat: Number(cat), holder: lower(facts.owner), sign: disconnectMessage({cat, holder: facts.owner, at}), at,
    how: `The Cat's holder (${lower(facts.owner)}) personal_signs this exact text, then POSTs {at, signature} to /cat/${cat}/orbio/disconnect within 15 minutes.`};
}
export async function orbioDisconnect(cat, {at, signature} = {}, deps) {
  configured(deps);
  const now = sec(deps.clock()), t = Number(at), facts = await deps.facts(cat);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > CONNECT_WINDOW_S) throw Error('at must be the time in the text you signed, within the last 15 minutes.');
  if (typeof signature !== 'string' || !(await deps.signedBy(facts.owner, disconnectMessage({cat, holder: facts.owner, at: t}), signature)))
    throw Error(`That signature is not the Cat's current holder (${facts.owner}) signing the disconnect text.`);
  return {schema: 'njc-cat-orbio/v1', cat: Number(cat), connected: false, ended: await endGrant(cat, deps)};
}

// The Cat asks a model on its holder's Orbio balance. The cost is capped before the call: the prompt is priced at an
// upper bound of its tokens (UTF-8 bytes / 2, plus 8 a message) and the model's highest per-token rate, and max_tokens
// is cut so the prompt and the whole answer fit under the cap, which is sent as max_cost as well.
// reasoning: {max_tokens: 0..4096} and/or {enabled: boolean}, nothing else; it must leave the answer room inside max_tokens.
export function reasoningOption(r, maxTokens) {
  if (r == null) return null;
  if (typeof r !== 'object' || Array.isArray(r) || Object.keys(r).some(k => k !== 'max_tokens' && k !== 'enabled')) throw fail('reasoning is {max_tokens: 0-4096} and/or {enabled: true|false}.', 400);
  const out = {};
  if ('enabled' in r) { if (typeof r.enabled !== 'boolean') throw fail('reasoning.enabled is true or false.', 400); out.enabled = r.enabled; }
  if ('max_tokens' in r) { const n = r.max_tokens; if (!Number.isInteger(n) || n < 0 || n > 4096) throw fail('reasoning.max_tokens is a whole number, 0 to 4096.', 400);
    if (maxTokens != null && n >= Number(maxTokens)) throw fail('reasoning.max_tokens must be below max_tokens, so the answer has room.', 400); out.max_tokens = n; }
  return Object.keys(out).length ? out : null;
}
// restore: false keeps a private Cat's placeholders in the answer (a set's sealed deliverable never holds the real values).
export async function orbioAsk(cat, {model, messages, max_tokens, max_cost, reasoning: reasoningIn, private: askPrivate, at, signature} = {}, deps, {runtime = false, restore: putBack = true} = {}) {
  configured(deps);
  // A private ask (group-lab 12-09, the JAZZ app's Private toggle): this one call keeps privacy mode's rules whatever the Cat's
  // own switch says (a sealed-hardware listing only, redacted, keys refused). The route never falls back on it (worker.mjs).
  if (askPrivate != null && askPrivate !== true) throw fail('private is true or left out.', 400);
  const via = await authorize(cat, {at, signature}, deps, runtime);
  if (!Array.isArray(messages) || !messages.length || messages.length > 50 || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string'))
    throw fail('messages is 1-50 {role: system|user|assistant, content: string}.', 400);
  if (messages.reduce((n, m) => n + m.content.length, 0) > MAX_PROMPT_CHARS) throw fail('messages are over ' + MAX_PROMPT_CHARS + ' characters.', 400);
  let want = typeof model === 'string' && MODEL_ID.test(model) ? model : DEFAULT_MODEL;
  const reasoningOpt = reasoningOption(reasoningIn, max_tokens);
  // Privacy mode (cat-privacy.mjs): the model is swapped to a sealed-hardware listing (named in the answer, never silent) and
  // the messages are redacted; a key or recovery phrase refuses the call. All of it before anything is spent or sent.
  const priv = await privacyOf(deps.db, cat), sealed = priv.on || askPrivate === true, pv = sealed ? vault() : null;
  const pm = sealed ? await privateModel(want, async id => !!await checkModel(id, deps)) : null;
  if (pm) want = pm.used;
  const ceiling = max_cost == null || max_cost === '' ? null : parseUsd(max_cost, 'max_cost');
  const price = await checkModel(want, deps), body = messages.map(m => ({role: m.role, content: pv ? redact(m.content, pv) : m.content}));
  // The prompt's cost at most. With Orbio's max_cost on the call, bytes / 2 is a fair bound, since Orbio stops the call at
  // the cap anyway. A call that cannot carry max_cost (an orbio/* model that doesn't list it) has only this bound to keep
  // it under the cap, so it counts a token per UTF-8 byte, the most a byte-level tokenizer can make, plus framing for
  // each message and the chat template (Codex #213).
  const bytes = body.reduce((n, m) => n + enc.encode(m.content).length, 0), uncapped = !!(price.own && price.params && !price.params.has('max_cost'));
  const promptTokens = uncapped ? bytes + 16 * body.length + 64 : Math.ceil(bytes / 2) + 8 * body.length, promptCost = Math.ceil(promptTokens * price.prompt);
  const {res, p, spend} = await spendCall(cat, {kind: 'model', name: want, via,
    plan: room => {
      const cap = ceiling == null ? room : Math.min(room, ceiling);
      const fit = price.completion > 0 ? Math.floor((cap - promptCost) / price.completion) : MAX_TOKENS;
      const maxTokens = Math.min(Math.max(1, Math.floor(Number(max_tokens)) || 1024), MAX_TOKENS, fit);
      if (!(maxTokens >= MIN_TOKENS)) throw tooMuch(cat, 'This prompt and its answer');
      return {maxTokens, maxCost: Math.max(1, Math.ceil(promptCost + maxTokens * price.completion))};
    },
    send: (token, p) => orbioCall(deps, ORBIO.gateway + '/chat/completions', {method: 'POST', signal: AbortSignal.timeout(120000),
      headers: {'content-type': 'application/json', authorization: 'Bearer ' + token},
      // Codex P2: the cost cap can cut max_tokens below the asked thinking budget; the budget then shrinks so the text keeps room
      body: JSON.stringify(chatRequest(want, price, {messages: body, maxTokens: p.maxTokens, maxCost: p.maxCost, reasoning: reasoningOpt && reasoningOpt.max_tokens != null && reasoningOpt.max_tokens >= p.maxTokens ? {...reasoningOpt, max_tokens: Math.max(0, Math.floor(p.maxTokens / 2))} : reasoningOpt}))}),
    done: res => Array.isArray(res.j?.choices) && res.j.choices.length > 0}, deps);
  const j = res.j, answer = j.choices[0].message?.content ?? '', reasoning = Number(j.usage?.completion_tokens_details?.reasoning_tokens) || 0;
  // A reasoning model spends part of max_tokens thinking; when that leaves no text, say so (tg-4d: 199 of 200 went to reasoning).
  const note = !String(answer).trim() && reasoning ? `The model spent ${reasoning} of its ${p.maxTokens} tokens reasoning and wrote no text. Ask again with a higher max_tokens, a capped reasoning.max_tokens, or reasoning.enabled false.` : undefined;
  return {schema: 'njc-cat-orbio-ask/v1', cat: Number(cat), model: j.model || want, answer: pv && putBack ? restore(answer, pv) : answer, usage: j.usage ?? null,
    ...(pm ? {private: {on: true, asked: pm.asked, used: pm.used, swapped: pm.swapped, redacted: redactedCount(pv), ...(askPrivate === true && !priv.on ? {perCall: true} : {}),
      ...(pm.swapped ? {note: `Privacy mode: ${pm.asked} has no sealed-hardware listing on Orbio, so ${pm.used} answered.`} : {})}} : {}),
    maxTokens: p.maxTokens, ...(note ? {note} : {}), spend, paidBy: 'the holder\'s Orbio balance, through New Jazz City\'s Orbio app'};
}

// The Cat runs one Orbio tool from the allowlist on its holder's balance. Its cap is the smallest of the tool's own cap,
// the caller's max_cost, what the budget has left and the balance; Orbio refuses before running anything quoted above it.
export async function orbioTool(cat, {name, arguments: args = {}, max_cost, at, signature} = {}, deps, {runtime = false} = {}) {
  configured(deps);
  const social = typeof name === 'string' && Object.hasOwn(HOUSE_SOCIAL_TOOLS, name);
  const house = social && isHouse((await deps.facts(cat)).owner);
  // A holder's Cat posts only with the holder's signature over that exact post (postMessage), never the runtime's.
  const auth = social && !house ? await authorizePost(cat, {name, args, at, signature}, deps, runtime) : await authorize(cat, {at, signature}, deps, runtime);
  const via = typeof auth === 'string' ? auth : auth.via, post = typeof auth === 'string' ? null : auth;
  if (!Object.hasOwn(ORBIO_TOOLS, name) && !social) throw fail(`${String(name ?? '').slice(0, 60) || 'That'} is not one of the Orbio tools a Cat may run: ${Object.keys(ORBIO_TOOLS).join(', ')}.`, 400);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw fail('arguments is an object, as the tool\'s schema at https://www.orbio.so/api/v1/tools describes.', 400);
  const {max_cost: _drop, ...asked} = args; // only the City sets max_cost
  const maxBytes = name === 'media.image' || name === 'media.video' ? MAX_IMAGE_ARGS_BYTES : MAX_ARGS_BYTES;
  if (enc.encode(JSON.stringify(asked)).length > maxBytes) throw fail('arguments are over ' + maxBytes + ' bytes.', 400);
  // Privacy mode: a private Cat's tool arguments are redacted, and keys or recovery phrases refused, before Orbio is called.
  // Tools run with third parties and are not sealed. A social post is the holder's signed public text: only API keys and
  // secrets in it are refused.
  const priv = await privacyOf(deps.db, cat), pv = priv.on ? vault() : null;
  let input = asked;
  if (pv) { const clean = redactArgs(asked, pv);
    if (!social) input = clean;
    else if ([...pv.byLabel.keys()].some(l => l.startsWith('[API_KEY'))) throw fail('Privacy mode: the post holds an API key, so nothing was posted.', 400); }
  let touch = null; // what a house Cat's social.post is (housePost), for the cold-touch pace and the URL post's link rate
  if (social) {
    const g = await loadGrant(deps.db, cat);
    if (g && !hasSocial(g.scope)) throw fail(`JazzCat #${cat}'s Orbio connection was made without the social scope, so nothing was called. Its holder connects again with connectWithSocial from GET /cat/${cat}/orbio.`, 409);
    if (name === 'social.post') { if (house) touch = housePost(input, cat); else holderPost(input); }
  }
  const cap = touch?.kind === 'url' || touch?.links ? HOUSE_URL_POST_CAP : social ? (house ? HOUSE_SOCIAL_TOOLS : HOLDER_SOCIAL_TOOLS)[name] : ORBIO_TOOLS[name];
  const ceiling = max_cost == null || max_cost === '' ? null : parseUsd(max_cost, 'max_cost');
  // A house quote's pacing slot is taken last, after every check that can refuse the call (Codex, #220), and given back
  // only when nothing can have been published: the request never went out, or Orbio answered with a refusal (4xx) and
  // never with success. A lost or timed-out answer, or a 5xx, may hide a published post, so the slot stays.
  const quoteSlot = touch ? await reservePost(deps.db, cat, touch, sec(deps.clock())) : null; // one clock for every @JAZZCAT1_NFA post
  let published = false, refused = false, sent = false;
  let called;
  try { called = await spendCall(cat, {kind: 'tool', name, via,
    plan: room => { const maxCost = Math.min(cap, room, ceiling ?? Infinity); if (!(maxCost >= 1)) throw tooMuch(cat, 'This tool call'); return {maxCost}; },
    // a signed post is spent just before Orbio is called (once, even when an expired token makes the call go twice)
    send: async (token, p) => { if (post && !post.used) { await usePost(cat, post, deps); post.used = true; }
      // Each attempt is judged on its own answer (review 2026-11-28 §6): a 401 then a lost or 5xx retry is uncertain.
      sent = true; refused = false; published = false;
      const r = await orbioCall(deps, ORBIO.gateway + '/tools/' + encodeURIComponent(name), {method: 'POST', signal: AbortSignal.timeout(120000),
        headers: {'content-type': 'application/json', authorization: 'Bearer ' + token}, body: JSON.stringify({...input, ...(touch?.send || {}), ...(touch?.kind === 'url' || touch?.links ? {allow_links: true} : {}), max_cost: credit(p.maxCost)})});
      if (r?.status >= 200 && r.status < 300) published = true; else if (r?.status >= 400 && r.status < 500) refused = true;
      // (a 401 here is retried once by withToken; the retry's own answer decides)
      return r; },
    done: () => true}, deps); }
  catch (e) { if (quoteSlot && !published && (!sent || refused)) await deps.db.prepare('DELETE FROM njc_orbio_quotes WHERE token = ?').bind(quoteSlot).run().catch(() => {}); throw e; }
  const {res, spend} = called, j = res.j || {};
  // A quote X refused comes back from Orbio as 200 with status "failed" and no platform post id: nothing went out, so its
  // pace slot is given back (laptop 11-27: two cold quotes left false "already quoted" marks).
  if (quoteSlot) {
    const pls = Array.isArray(j.result?.platforms) ? j.result.platforms : [];
    if ((j.result?.status === 'failed' || (pls.length && pls.every(p => p?.status === 'failed'))) && !pls.some(p => p?.platformPostId))
      await deps.db.prepare('DELETE FROM njc_orbio_quotes WHERE token = ?').bind(quoteSlot).run().catch(() => {});
  }
  if (name === 'social.post' && !house && post) {
    for (const p of Array.isArray(j.result?.platforms) ? j.result.platforms : []) {
      if (!['twitter','x'].includes(p?.platform) || p.status === 'failed' || !/^\d{5,25}$/.test(p.platformPostId || '')) continue;
      await deps.db.prepare('INSERT OR IGNORE INTO growth_cat_social_posts(id,cat,holder,epoch) VALUES (?,?,?,?)')
        .bind(p.platformPostId, Number(cat), post.holder, post.epoch).run().catch(() => {});
    }
  }
  return {schema: 'njc-cat-orbio-tool/v1', cat: Number(cat), tool: name, id: j.id ?? null, status: j.status ?? (res.status === 202 ? 'running' : 'completed'),
    result: j.result ?? null, ...(j.status === 'running' || res.status === 202 ? {next: 'Collect it with media.status {id} (free); it counts at its cap until it settles.'} : {}), spend,
    ...(pv ? {private: {on: true, redacted: social ? 0 : redactedCount(pv), note: 'Privacy mode: the arguments were redacted first; tools run with third parties and are not sealed.'}} : {})};
}

// Privacy mode (cat-privacy.mjs): the text the Cat's current holder signs (GET), and setting it with the signature (POST).
export async function orbioPrivacyText(cat, q = {}, deps) {
  const {ctl} = await holderControl(cat, deps), on = !(q.on === false || q.on === 'false' || q.on === '0');
  return {...privacyText(cat, on, {ctl, now: sec(deps.clock())}), current: await privacyOf(deps.db, cat), ...privacyTerms(on)};
}
export async function orbioPrivacy(cat, body = {}, deps) {
  const {ctl} = await holderControl(cat, deps);
  return setPrivacy(deps.db, cat, body, {ctl, signedBy: deps.signedBy, now: sec(deps.clock())});
}

// The holder's budget for the Cat's Orbio calls: the text to sign (GET), and setting it with the signature (POST).
async function holderControl(cat, deps) {
  const [facts, ctl] = await Promise.all([deps.facts(cat), deps.control(cat)]);
  if (!ctl?.fingerprint) throw fail('Control of JazzCat #' + cat + ' could not be read just now. Try again.', 503);
  return {facts, ctl: {holder: facts.owner, fingerprint: ctl.fingerprint, epoch: facts.epoch}};
}
// The daily cap is used up (spend-ledger.mjs): it resets at 00:00 UTC, or the holder raises it.
const capRefusal = (cat, t) => { const v = spendView(t); return fail(`JazzCat #${cat}'s daily cap ($${v.cap}, signed by its holder in its modes) is used up today: $${v.spent.total} spent. It resets at 00:00 UTC, or the holder raises it with cat_mode.`, 402, {cap: v}); };
// GET /cat/N/spend: today's spend for the Cat under its current holder, across Orbio and everything else, and the cap.
export async function catSpend(cat, deps) {
  if (!deps.db?.prepare) throw Error('Spend storage unavailable.');
  const {ctl} = await holderControl(cat, deps), now = sec(deps.clock());
  return {schema: 'njc-cat-spend/v1', cat: Number(cat), holder: ctl.holder, fingerprint: ctl.fingerprint, ...spendView(await spendToday(deps.db, cat, ctl, now))};
}
export async function orbioBudgetText(cat, q = {}, deps) {
  if (!deps.db?.prepare) throw Error('Orbio connection storage unavailable.');
  const {ctl} = await holderControl(cat, deps), now = sec(deps.clock()), b = resolveBudget(q, await loadBudget(deps.db, cat, ctl));
  return {schema: 'njc-cat-orbio-budget/v1', cat: Number(cat), holder: ctl.holder, fingerprint: ctl.fingerprint, current: budgetView(await budgetNow(deps.db, cat, ctl, now), cat),
    proposed: {daily: usd(b.daily), monthly: usd(b.monthly), perCall: usd(b.perCall)}, sign: budgetMessage({cat, ...ctl, ...b, at: now}), at: now,
    how: `The Cat's holder (${ctl.holder}) personal_signs this exact text, then POSTs {daily, monthly, perCall, at, signature} to /cat/${cat}/orbio/budget within 15 minutes.`};
}
export async function orbioBudget(cat, {daily, monthly, perCall, at, signature} = {}, deps) {
  if (!deps.db?.prepare) throw Error('Orbio connection storage unavailable.');
  const now = sec(deps.clock()), t = Number(at), {ctl} = await holderControl(cat, deps);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > BUDGET_WINDOW_S) throw fail('at must be the time in the budget text you signed, within the last 15 minutes.', 401);
  const b = resolveBudget({daily, monthly, perCall}, await loadBudget(deps.db, cat, ctl));
  if (typeof signature !== 'string' || !(await deps.signedBy(ctl.holder, budgetMessage({cat, ...ctl, ...b, at: t}), signature)))
    throw fail(`That signature is not the Cat's current holder (${ctl.holder}) signing the budget text from GET /cat/${cat}/orbio/budget.`, 401);
  await saveBudget(deps.db, cat, ctl, b, t);
  return {schema: 'njc-cat-orbio-budget/v1', cat: Number(cat), set: true, budget: budgetView(await budgetNow(deps.db, cat, ctl, now), cat)};
}

// Buy CREDIT for the holder's own Orbio balance: unsigned, and only when the Orbio account connected to the Cat signs in
// with the holder's own wallet, since CREDIT activates to the wallet it names.
export async function orbioCredit(cat, {usd: amount, slippageBps} = {}, deps) {
  configured(deps);
  const live = await liveGrant(cat, deps); if (!live.row) throw noGrant(cat, live);
  const {wallet, holder} = live.row;
  if (!wallet) throw fail(`The Orbio account connected to JazzCat #${cat} signs in with email, not a wallet. CREDIT activates to a wallet's Orbio account, and Orbio email and wallet accounts are separate, so nothing was built. The holder connects Orbio signed in with the holder's wallet (${holder}).`, 409);
  if (lower(wallet) !== lower(holder)) throw fail(`The Orbio account connected to JazzCat #${cat} signs in with a different wallet than the Cat's holder (${holder}). CREDIT bought here activates to the holder's wallet, which that account cannot spend, so nothing was built.`, 409);
  return creditPlan({cat, holder, usd: amount, slippageBps: slippageBps == null || slippageBps === '' ? 100 : Number(slippageBps)}, deps);
}

// The cron's sweep: renew sessions that expire soon, so a Cat that sits idle stays connected, and end the ones whose
// Cat changed hands (Rule G) without waiting for a call.
export async function orbioSweep(deps, {limit = SWEEP_LIMIT, within = SWEEP_WINDOW_S} = {}) {
  configured(deps);
  const now = sec(deps.clock()); let rows = [];
  try { rows = (await deps.db.prepare('SELECT cat,sealed FROM njc_orbio_grants WHERE expires<? ORDER BY expires LIMIT ?').bind(now + within, limit).all()).results || []; }
  catch (e) { if (!/no such table/i.test(e?.message || '')) throw e; }
  const out = {schema: 'njc-orbio-sweep/v1', checked: rows.length, renewed: 0, ended: 0, failed: 0};
  for (const r of rows) {
    try {
      const live = await liveGrant(r.cat, deps); if (!live.row) { out.ended++; continue; }
      await accessFor(live.row, deps, {early: within});
      const after = await loadGrant(deps.db, r.cat); after && after.sealed !== live.row.sealed ? out.renewed++ : out.failed++;
    } catch (e) { e?.status === 401 ? out.ended++ : out.failed++; }
  }
  return out;
}
