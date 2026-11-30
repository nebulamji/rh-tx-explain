import {execFile} from 'node:child_process';

const ID = /^\d{1,25}$/;
const REMOTE = String.raw`
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {pathToFileURL} from 'node:url';
const [kind, id, handle] = process.argv.slice(2);
const home = homedir(), root = join(home, 'tools/xactions');
const {TwitterHttpClient} = await import(pathToFileURL(join(root,'node_modules/xactions/src/scrapers/twitter/http/client.js')));
const bundle = await readFile(join(root,'jc/main.js'),'utf8');
const raw = JSON.parse(await readFile(join(home,'.xactions-jazzworldpeace','cookies.json'),'utf8'));
const cookies = Array.isArray(raw) ? raw : raw.cookies || Object.entries(raw).map(([name,value])=>({name,value}));
if (decodeURIComponent(cookies.find(cookie=>cookie.name==='twid')?.value || '') !== 'u=1446844674036092930')
  throw Error('Unexpected reader identity.');
const client = new TwitterHttpClient({cookies:cookies.map(({name,value})=>name+'='+value).join('; ')});
const op = kind === 'profile' ? (handle ? 'UserByScreenName' : 'UserByRestId') : 'TweetDetail';
const query = bundle.match(new RegExp('queryId:"([A-Za-z0-9_-]+)",operationName:"'+op+'"'))?.[1];
if (!query) throw Error('Read operation unavailable.');
const variables = kind === 'profile' ? {...(handle ? {screen_name:handle} : {userId:id}),withSafetyModeUserFields:true} :
  {focalTweetId:id,includePromotedContent:false,withCommunity:false,withQuickPromoteEligibilityTweetFields:false,
    withBirdwatchNotes:false,withVoice:false,withV2Timeline:true};
const page = await client.graphql(query, op, variables);
if (!page?.data || page.errors?.length) throw Error('X read did not complete.');
function find(o, predicate) {
  if (!o || typeof o !== 'object') return null;
  if (predicate(o)) return o;
  for (const v of Object.values(o)) { const item = find(v,predicate); if (item) return item; }
  return null;
}
if (kind === 'profile') {
  const user = find(page.data, o=>o.rest_id === id && (o.__typename === 'User' || o.core && o.avatar));
  if (!user) throw Error('Profile did not match.');
  const avatar = user.avatar?.image_url ?? user.legacy?.profile_image_url_https ?? null;
  console.log(JSON.stringify({id,avatar,readAt:Date.now()}));
} else {
  const tweet = find(page.data, o=>o.rest_id === id && o.legacy?.created_at && o.core?.user_results);
  const author = tweet?.core?.user_results?.result?.rest_id;
  const data = tweet?.legacy, long = tweet?.note_tweet?.note_tweet_results?.result;
  if (!author || !data) throw Error('Post or author missing.');
  const entities = (long?.text ? long.entity_set : data.entities)?.urls || [];
  const urlEntities = entities.filter(x=>typeof x.url==='string' && typeof x.expanded_url==='string')
    .map(x=>({short:x.url,expanded:x.expanded_url}));
  const links = urlEntities.map(x=>x.expanded);
  console.log(JSON.stringify({id,author,text:long?.text ?? data.full_text,at:Date.parse(data.created_at),links,urlEntities,replyTo:data.in_reply_to_status_id_str ?? null,quote:data.quoted_status_id_str ?? null,media:(data.extended_entities?.media || data.entities?.media || []).length>0,readAt:Date.now()}));
}
`;

export async function readX(kind, id, handle = '') {
  if (!['profile','post'].includes(kind) || typeof id !== 'string' || !ID.test(id) || (handle && !/^[A-Za-z0-9_]{1,15}$/.test(handle))) throw Error('Use a numeric X ID.');
  // The program and the safe numeric arguments travel to the existing reader. Its cookie never leaves that host.
  const command = 'PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --input-type=module - ' + kind + ' ' + id + (handle ? ' ' + handle : '');
  return new Promise((resolve, reject) => {
    const child = execFile('ssh', ['-o','BatchMode=yes','-o','ConnectTimeout=5','-o','ControlMaster=no','-o','ControlPath=none',
      '-o','LogLevel=ERROR','cleanstart',command], {timeout:16000,maxBuffer:32000}, (error, stdout) => {
      if (error) return reject(Error('The approved X reader did not answer.'));
      try { const row = JSON.parse(stdout.trim()); if (row.id !== id) throw Error(); resolve(row); }
      catch { reject(Error('The approved X reader returned an invalid observation.')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(REMOTE);
  });
}
