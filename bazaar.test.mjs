// x402 v2 `bazaar` discovery (x402-foundation/x402 specs/extensions/bazaar.md). The spec's rule that matters most:
// a facilitator MUST validate `info` against `schema` (JSON Schema draft 2020-12) before cataloging, and must not resolve
// external $ref/$id. These tests run that exact check with a real 2020-12 validator, on the builders and on a live 402.
import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv2020 from 'ajv/dist/2020.js';
import worker, {bazaarOf, bazaarCertificate, bazaarMcp, v2Resource, clampDescription, BAZAAR_SERVICE, PAID_TOOLS} from './worker.mjs';

const ajv = new Ajv2020({strict: false, allErrors: true});
const check = ext => {
  assert.ok(ext?.bazaar?.info && ext?.bazaar?.schema, 'extensions.bazaar carries info and schema');
  assert.equal(ext.bazaar.schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.ok(ext.bazaar.schema.required.includes('input'), 'schema requires input');
  assert.doesNotMatch(JSON.stringify(ext.bazaar.schema), /"\$(ref|id)"\s*:\s*"(?!#)/, 'no external $ref/$id');
  const validate = ajv.compile(ext.bazaar.schema);
  assert.ok(validate(ext.bazaar.info), 'info validates against its own schema: ' + JSON.stringify(validate.errors));
  return ext.bazaar.info;
};
const b64json = s => JSON.parse(Buffer.from(s, 'base64').toString('utf8'));

test('http read: GET discovery whose info validates, required inputs carried as examples', () => {
  const r = {resource: 'https://njc.example/x402/income-read', outputSchema: {input: {type: 'http', method: 'GET', queryParams: {
    agent: {type: 'string', description: 'ERC-8004 agent id, or a wallet 0x…'}, days: {type: 'number', description: 'days back, max 60'}}}}};
  const info = check(bazaarOf(r));
  assert.equal(info.input.type, 'http'); assert.equal(info.input.method, 'GET');
  assert.equal(typeof info.input.queryParams.agent, 'string'); assert.equal(typeof info.input.queryParams.days, 'number');
  assert.deepEqual(bazaarOf(r).bazaar.schema.properties.input.properties.queryParams.required, ['agent']);
  assert.equal(bazaarOf({resource: r.resource}), null, 'no outputSchema, no discovery block');
  assert.equal(bazaarOf({outputSchema: r.outputSchema}), null, 'no resource, no discovery block');
});

test('credit certificate: the cat form validates', () => {
  const info = check(bazaarCertificate());
  assert.equal(info.input.queryParams.cat, '1');
});

test('every paid MCP tool advertises a valid mcp discovery block keyed by toolName', () => {
  assert.ok(PAID_TOOLS.length >= 10);
  for (const t of PAID_TOOLS) {
    const info = check(bazaarMcp(t));
    assert.equal(info.input.type, 'mcp'); assert.equal(info.input.toolName, t.name);
    assert.ok(info.input.inputSchema && typeof info.input.inputSchema === 'object', t.name + ' has inputSchema');
    assert.ok(info.input.description.length <= 500, t.name + ' description fits 500');
    for (const k of t.inputSchema.required || []) if (k in info.input.example) assert.equal(typeof info.input.example[k], t.inputSchema.properties[k].type === 'number' ? 'number' : 'string');
  }
});

test('v2 resource: url, description clamped to 500 on a word, and the service metadata', () => {
  const long = 'word '.repeat(200);
  const r = v2Resource('https://njc.example/x402/income-read', long);
  assert.equal(r.url, 'https://njc.example/x402/income-read'); assert.ok(r.description.length <= 500); assert.ok(r.description.endsWith('...'));
  assert.equal(r.serviceName, BAZAAR_SERVICE.serviceName); assert.ok(Array.isArray(r.tags) && r.tags.length); assert.match(r.iconUrl, /^https:\/\//);
  assert.equal(clampDescription('  a   b  '), 'a b');
});

test('a real 402 from the worker carries the same bazaar block in the v1 body and the v2 payment-required header', async () => {
  const res = await worker.fetch(new Request('https://x.example/x402/income-read?agent=26026'), {}, {waitUntil() {}});
  assert.equal(res.status, 402);
  const body = await res.json(); const v2 = b64json(res.headers.get('payment-required'));
  const info = check(body.extensions); check(v2.extensions);
  assert.deepEqual(v2.extensions, body.extensions);
  assert.equal(info.input.queryParams.agent, '26026');
  assert.equal(v2.x402Version, 2); assert.ok(v2.resource.description.length <= 500); assert.equal(v2.resource.serviceName, 'New Jazz City');
});

test('ERC-8004 endpoint-domain verification file lists our agents on the RH registry', async () => {
  const res = await worker.fetch(new Request('https://x.example/.well-known/agent-registration.json'), {}, {waitUntil() {}});
  assert.equal(res.status, 200);
  const d = await res.json();
  assert.equal(d.type, 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1');
  assert.deepEqual(d.registrations.map(r => r.agentId).sort(), [26026, 26063, 26221]);
  for (const r of d.registrations) assert.equal(r.agentRegistry, 'eip155:4663:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432');
});
