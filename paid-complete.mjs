// A paid read that comes back incomplete is never charged (HEY Research review, 11-26: "partial reads still settle").
// full_check returns complete:false with the reads that failed; income_read names unread parts in a partial list; a budgeted read names what is still running in `pending`
// or marks itself partial. x402 (USDG / USDC), token pay ($FLOW, $RCPT, any coin) and Raeto Pay all release the payment
// on an incomplete read and say which part failed, so the buyer calls again and pays once, for a whole read.
export const incompleteRead = r => !!r && typeof r === 'object' && (r.complete === false || r.partial === true || (Array.isArray(r.partial) && r.partial.length > 0) || (Array.isArray(r.pending) && r.pending.length > 0));
export const missingParts = r => [...(Array.isArray(r?.failedReads) ? r.failedReads : []), ...(Array.isArray(r?.partial) ? r.partial : []), ...(Array.isArray(r?.pending) ? r.pending : [])].map(String).slice(0, 10);
export const incompleteText = r => { const m = missingParts(r); return `Part of this read did not come back${m.length ? ' (' + m.join(', ') + ')' : ''}; nothing was charged. Call again.`; };
