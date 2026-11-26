// Validates every recipe against Oak's own JSON schema (shipped with @oakagentkit/addon) and CONTRIBUTING.md §2's package
// rules: EIP-55 addresses, slugs, inputs matching function.inputs by position and type, <= 64 KiB each, oakProject set.
//   OAK_SCHEMA=<path to recipe.schema.json> node oak-recipes/tools/validate.mjs
import {readFileSync, readdirSync, statSync} from 'node:fs';
const AJV = process.env.AJV || 'ajv', VIEM = process.env.VIEM || 'viem';
const {default: Ajv} = await import(AJV), {getAddress} = await import(VIEM);
const schema = JSON.parse(readFileSync(process.env.OAK_SCHEMA, 'utf8'));
const ajv = new Ajv({allErrors: true, strict: false});
ajv.addFormat('eip55', a => { try { return /^0x[0-9a-fA-F]{40}$/.test(a) && getAddress(a) === a; } catch { return false; } });
const check = ajv.compile(schema);
const dir = new URL('../recipes/', import.meta.url), pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const problems = [];
if (!/^[a-z0-9-]{1,40}$/.test(pkg.oakProject || '')) problems.push('package.json oakProject');
const files = readdirSync(dir).filter(f => f.endsWith('.recipe.json'));
for (const f of files) {
  const path = new URL(f, dir), size = statSync(path).size, r = JSON.parse(readFileSync(path, 'utf8'));
  if (size > 64 * 1024) problems.push(`${f}: ${size} bytes`);
  if (!check(r)) problems.push(`${f}: ${ajv.errorsText(check.errors)}`);
  if (r.project !== pkg.oakProject) problems.push(`${f}: project ${r.project} != oakProject`);
  if (`${r.name}.recipe.json` !== f) problems.push(`${f}: name ${r.name}`);
  if (r.inputs.length !== r.function.inputs.length || r.inputs.some((x, i) => x.type !== r.function.inputs[i].type)) problems.push(`${f}: inputs do not match function.inputs`);
  if (r.approve && !r.inputs.some(x => x.name === r.approve.amountFromInput && /^uint/.test(x.type))) problems.push(`${f}: approve.amountFromInput must name a uint input`);
  if (r.kind === 'read' && !['view', 'pure'].includes(r.function.stateMutability)) problems.push(`${f}: read recipe is not view`);
  if (r.kind === 'tx' && ['view', 'pure'].includes(r.function.stateMutability)) problems.push(`${f}: tx recipe is view`);
}
console.log(JSON.stringify({recipes: files.length, oakProject: pkg.oakProject, problems}, null, 1));
if (problems.length) process.exitCode = 1;
