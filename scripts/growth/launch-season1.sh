#!/usr/bin/env bash
set -euo pipefail
set +x
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
post_id="${1:-}"
[[ "$post_id" =~ ^[0-9]{5,25}$ ]] || { printf '%s\n' 'Pass the published Season 1 launch post ID.' >&2; exit 1; }
base=https://njc-tx-explain.departmentofjazz.workers.dev/growth/season/1
live="$(curl --fail --silent --show-error --max-time 8 "$base")"
jq -e '.season.id == 1 and .season.opensAt == null and .season.status == "pending"' <<< "$live" >/dev/null ||
  { printf '%s\n' 'The live Worker is not pending. No launch marker was written.' >&2; exit 1; }
exec 9>/srv/njc/tg/.season1-launch.lock
flock -n 9 || { printf '%s\n' 'A launch command is already running.' >&2; exit 1; }
set -a
. /srv/njc/private/ops/cf-wrangler.env
set +a
at="$(node --input-type=module - "$post_id" <<'JS'
import {readFile} from 'node:fs/promises';
import {readX} from './scripts/growth/read-x.mjs';
const draft = process.env.NJC_SEASON_LAUNCH_PLAN || '/srv/njc/tg/drafts/plan-season1-live.json';
const approved = JSON.parse(await readFile(draft,'utf8')).posts?.[0]?.text;
const urlPattern = /(?:https?:\/\/|newjazzcity\.pages\.dev\/)\S+/gi;
const comparable = s => s.normalize('NFKC').replace(urlPattern,'<link>').replace(/\s+/g,' ').trim();
const linkKey = raw => {
  const url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://'+raw);
  if (url.protocol === 'http:' && url.host === 'newjazzcity.pages.dev') url.protocol = 'https:';
  return url.href;
};
const post = await readX('post',process.argv[2]);
const approvedLinks = (approved?.match(urlPattern) || []).map(linkKey);
const visibleLinks = (post.text?.match(urlPattern) || []).map(linkKey);
const expandedLinks = new Map((post.urlEntities || []).map(({short,expanded}) => [linkKey(short),expanded]));
const publishedLinks = visibleLinks.map(link => new URL(link).host === 't.co' ?
  linkKey(expandedLinks.get(link) || link) : link);
const now = Date.now();
const at = Number((BigInt(post.id) >> 22n) + 1288834974657n);
if (post.author !== '1446844674036092930' || typeof approved !== 'string' || !/\bseason\s*1\b/i.test(approved) || !/\bis live\b/i.test(approved) ||
    typeof post.text !== 'string' || comparable(post.text) !== comparable(approved) ||
    JSON.stringify(publishedLinks) !== JSON.stringify(approvedLinks) ||
    post.replyTo || /\b(?:starts soon|coming soon)\b/i.test(post.text || '') ||
    !Number.isSafeInteger(at) || Math.floor(at/1000)*1000 !== post.at ||
    at > now || at < Date.parse('2026-11-30T05:00:00Z') || at >= Date.parse('2026-12-21T00:00:00Z'))
  throw Error('The published New Jazz City post must match the approved Season 1 launch plan.');
console.log(at);
JS
)"
iso="$(date -u -d "@${at:0:10}.${at:10:3}" '+%Y-%m-%dT%H:%M:%S.%3NZ')"
[[ "$at" =~ ^[0-9]{13}$ ]]
wrangler d1 execute njc-quest --remote --json --command "INSERT INTO growth_season_launch(season, opens_at, post_id) VALUES (1,$at,'$post_id') ON CONFLICT(season) DO NOTHING" >/dev/null
for ((i=0;i<18;i++)); do
  live="$(curl --fail --silent --show-error --max-time 5 "$base" || true)"
  if jq -e --arg iso "$iso" '.season.opensAt == $iso' <<< "$live" >/dev/null; then
    TZ=America/New_York date -d "@${at:0:10}" '+Season 1 opened at %-I:%M:%S %p ET.'
    exit 0
  fi
  sleep 4
done
printf '%s\n' 'The launch marker could not be confirmed. Check the live board before retrying.' >&2
exit 1
