const jobId = /^piece:(tx_[a-f0-9]{24})$/;
const trackId = /^track:([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const stableXId = /^\d{1,25}$/;
const postId = /^\d{5,25}$/;
const CITY_TAG = /(?:^|[^a-z0-9_])(?:#jazzbot|#newjazzcity|@jazzworldpeace)(?![a-z0-9_])/i;
const digest = /^[a-f0-9]{64}$/;
const address = /^0x[a-f0-9]{40}$/i;
const tx = /^0x[a-f0-9]{64}$/i;
const enc = new TextEncoder();

const fail = (status, message) => Object.assign(Error(message), {status});

// The authenticated scorer attests the X post it read, including the stable author
// and that the post links the exact work. The Worker verifies the Cat receipt and
// the author's enrolled identity independently of the scorer's claimed entrant.
export async function ownCatPiece(db, secret, body, {controlOf, catWalletOf, paymentTime, isHouse = () => false}, opensAt) {
  if (typeof secret !== 'string' || secret.length < 32) throw fail(503, 'Art scoring identity is unavailable.');
  const job = typeof body.receipt === 'string' && jobId.exec(body.receipt)?.[1];
  const track = typeof body.receipt === 'string' && trackId.exec(body.receipt)?.[1];
  const id = job || track;
  const post = body.post;
  if (!id || !Number.isInteger(body.cat) || body.cat < 1 || body.cat > 5678 ||
      !postId.test(String(post?.id || '')) || !stableXId.test(String(post?.author || '')) ||
      typeof post.id !== 'string' || typeof post.author !== 'string' || post.receipt !== body.receipt ||
      typeof post.text !== 'string' || post.text.length > 4000 || !CITY_TAG.test(post.text) ||
      !Number.isSafeInteger(post.at) || post.at !== body.at)
    throw fail(400, 'Use the verified X post that links this Cat art receipt.');
  const linkedAuthor = post.orbio === true ? post.linkedAuthor : post.author;
  if (typeof linkedAuthor !== 'string' || !stableXId.test(linkedAuthor))
    throw fail(400, 'The post needs a linked holder.');
  const sql = db.withSession?.('first-primary') || db;
  let row = job ? await sql.prepare(`SELECT w.cat,w.holder,w.epoch,w.kind,w.via,w.sha256,w.paid_at,w.done_at,w.pay_tx,
      x.at AS linked_at, x.wallet AS link_wallet, x.cat_holder AS link_cat_holder
    FROM njc_texel_works w JOIN xlinks x ON x.x_user_id=? AND lower(COALESCE(x.cat_holder,x.wallet))=lower(w.holder)
    WHERE w.id=? AND w.cat=? AND w.status='proven' AND (w.pay_checked=1 OR w.via IN ('proved','proved-runtime'))
      AND length(w.proof_id)>0
      AND lower(w.payer)=lower(w.holder)`).bind(linkedAuthor, id, body.cat).first() : await sql.prepare(`SELECT m.payer AS holder,m.started,m.work_id,m.payment AS pay_tx,
      x.at AS linked_at,x.wallet AS link_wallet,x.cat_holder AS link_cat_holder
    FROM cat_music_jobs m JOIN xlinks x ON x.x_user_id=? AND lower(COALESCE(x.cat_holder,x.wallet))=lower(m.payer)
    WHERE m.id=? AND m.cat=? AND m.state='complete' AND m.payment IS NOT NULL AND length(m.work_id)>0`)
      .bind(linkedAuthor,id,String(body.cat)).first();
  if (track && row) {
    if (typeof row.work_id !== 'string' || row.work_id.length > 256 || !tx.test(row.pay_tx || '')) row = null;
    else {
      const bytes = await crypto.subtle.digest('SHA-256',enc.encode('NJC music creation\n'+row.work_id));
      const paid = await paymentTime(row.pay_tx);
      if (!Number.isSafeInteger(paid)) throw fail(503, 'The track payment time could not be verified.');
      row = {...row,kind:'music',sha256:Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join(''),
        paid_at:new Date(paid).toISOString(),done_at:Math.ceil(paid/1000),via:'proved'};
    }
  }
  const paid = Date.parse(row?.paid_at || ''), done = row?.done_at * 1000;
  if (!row || isHouse(row.holder) || !['image','clip','voice','music'].includes(row.kind) || !address.test(row.holder) ||
      !digest.test(row.sha256) || !tx.test(row.pay_tx) || !Number.isSafeInteger(row.done_at) ||
      !Number.isSafeInteger(row.linked_at) || row.linked_at > post.at ||
      !(paid >= opensAt && paid <= post.at && done >= paid && (done <= post.at || ['proved','proved-runtime'].includes(row.via))))
    throw fail(409, 'The linked author and paid, proven Cat receipt could not be verified.');
  if (post.orbio === true) {
    const social = await sql.prepare('SELECT holder,epoch FROM growth_cat_social_posts WHERE id=? AND cat=?')
      .bind(post.id,body.cat).first();
    if (!social || social.holder.toLowerCase() !== row.holder.toLowerCase() || (job && String(social.epoch) !== String(row.epoch)))
      throw fail(409, 'This X post was not verified from the Cat’s Orbio account.');
  }
  const control = await controlOf(body.cat);
  if (row.link_cat_holder && (await catWalletOf(body.cat))?.toLowerCase() !== row.link_wallet?.toLowerCase())
    throw fail(409, 'Link your holder wallet or the Cat wallet on this receipt.');

  if (control?.owner?.toLowerCase() !== row.holder.toLowerCase() || (job && String(control?.epoch) !== String(row.epoch)))
    throw fail(409, 'This is not a receipt from the linked holder’s current Cat.');
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, enc.encode('njc-growth-x-v1\n' + linkedAuthor));
  const entrant = Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2,'0')).join('');
  if (body.entrant !== entrant) throw fail(409, 'The X author does not match this enrollment.');
  if (body.lane === 'remix') {
    if (typeof post.sourceReceipt !== 'string' || !(jobId.test(post.sourceReceipt) || trackId.test(post.sourceReceipt)) || !postId.test(post.sourcePost || ''))
      throw fail(400, 'The remix post needs a link to the original scored piece.');
    const original = await sql.prepare(`SELECT entrant,at,json_extract(body,'$.work') AS media,
      json_extract(body,'$.postId') AS post, json_extract(body,'$.eligible') AS eligible FROM growth_effort WHERE id=?`)
      .bind('piece:' + post.sourceReceipt).first();
    const sourceJob = jobId.exec(post.sourceReceipt)?.[1];
    const maker = sourceJob ? await sql.prepare('SELECT holder FROM njc_texel_works WHERE id=?').bind(sourceJob).first() :
      await sql.prepare('SELECT payer AS holder FROM cat_music_jobs WHERE id=?').bind(trackId.exec(post.sourceReceipt)[1]).first();
    if (!original?.eligible || !address.test(maker?.holder || '') || maker.holder.toLowerCase() === row.holder.toLowerCase() ||
        original.entrant === entrant || original.media === row.sha256 || original.at >= post.at || original.post !== post.sourcePost)
      throw fail(409, 'A remix needs an earlier original by a different linked holder.');
  }
  return {...body, entrant, media:row.sha256, postId:post.id, sourceReceipt:post.sourceReceipt,
    reason:body.eligible === true ? (body.lane === 'remix' ? 'A different linked holder posted their own verified remix with the original source.' :
      'The linked holder posted a verified piece made with their own Cat.') : body.reason};
}
