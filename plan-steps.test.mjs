// Customer zero (11-27): one plan field across tools. Plans in qHooks' format (`transactions`) also carry `steps`, the same
// array, in the structured result; text content is left as it came; plans that already say `steps` are untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {plansNamed, withSteps} from './worker.mjs';

test('a plan that says transactions also says steps (same array); one that says steps is unchanged', () => {
  const txs = [{to: '0x1', data: '0x', value: '0'}], plan = {kind: 'cat_trade', transactions: txs};
  const r = plansNamed({content: [{type: 'text', text: JSON.stringify(plan)}], structuredContent: plan});
  assert.deepEqual(r.structuredContent.steps, txs); assert.deepEqual(r.structuredContent.transactions, txs);
  assert.equal(r.content[0].text, JSON.stringify(plan), 'text passes through unchanged');
  const bull = {steps: [{name: 'approve'}]}; assert.equal(withSteps(bull), bull);
  const err = {content: [{type: 'text', text: 'not json "transactions"'}], isError: true}; assert.deepEqual(plansNamed(err), err);
  assert.equal(plansNamed(null), null);
});
