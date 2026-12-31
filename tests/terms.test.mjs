import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { admission, description } from '../supabase/functions/sync-events/terms.ts';

test('admission evidence and contradictions', () => {
  const examples = JSON.parse(readFileSync(process.env.REFERENCE + '/admission-examples.json'));
  for (const e of examples) assert.equal(admission(e, null), 'Free and paid options');
  const free = { free: true },
    paid = { free: false, cost: { value: 500 } };
  const resolve = (...ticket_classes) => admission({ ticket_classes }, null);
  assert.equal(resolve(free), 'Free');
  assert.equal(resolve(paid), 'Paid');
  assert.equal(resolve({ ...paid, name: 'Guest' }, free), 'Free and paid options');
  assert.equal(resolve({ ...paid, donation: true }, free), 'Free');
  assert.equal(resolve({ ...paid, name: 'Optional refreshments' }, free), 'Free');
  assert.equal(resolve({ ...free, cost: paid.cost }), 'Check tickets');
  assert.equal(resolve({ free: false }), 'Paid');
  assert.equal(resolve({ cost: null }), 'Check tickets');
  assert.equal(admission({ is_free: true }, null), 'Free');
  assert.equal(admission({ is_free: false }, null), 'Check tickets');
  assert.equal(admission({}, 'Free coffee, paid parking'), 'Check tickets');
  assert.equal(admission({}, 'Admission is free.'), 'Free');
  assert.equal(
    admission({}, 'Admission is free for members. Guest admission is $10.'),
    'Free and paid options',
  );
  assert.equal(admission({ is_free: true }, 'Admission is $10.'), 'Check tickets');
});
test('only a certified identical description can bypass retrieval', async () => {
  let calls = 0;
  const read = async () => {
    calls++;
    return 'updated';
  };
  for (let i = 0; i < 51; i++)
    assert.equal(await description('old', read, { verifiedContent: 'old' }), 'old');
  assert.equal(calls, 0);
  assert.equal(await description('old', read, { verifiedContent: 'updated' }), 'updated');
  for (let i = 0; i < 51; i++) await description('old', read);
  assert.equal(calls, 52);
});
test('negation and explicit guest charges', () => {
  for (const text of ['No free tickets.', 'No free admission.'])
    assert.equal(admission({}, text), 'Check tickets');
  assert.equal(
    admission({}, 'Free admission for members. Guests must purchase a $10 ticket.'),
    'Free and paid options',
  );
});
test('incidental guest purchases are not admission', () => {
  for (const text of ['Guests can buy optional lunch for $10.', 'Guest parking $20.']) {
    assert.equal(admission({}, 'Free admission. ' + text), 'Free');
  }
});
test('a charge must pay for admission, not an optional purchase by a guest', () => {
  for (const extra of [
    'Free admission. Guests can buy a $10 lunch.',
    'Admission is free. Guests pay $10 for optional lunch.',
  ]) {
    assert.equal(admission({}, extra), 'Free');
  }
  for (const guest of [
    'Free admission for members. Guest tickets cost $20.',
    'Admission is free. A guest ticket costs $10.',
    'Free admission. Guests may purchase a $10 ticket.',
  ]) {
    assert.equal(admission({}, guest), 'Free and paid options');
  }
  assert.equal(admission({}, 'Free admission. Guests may purchase a $10 package.'), 'Check tickets');
});
