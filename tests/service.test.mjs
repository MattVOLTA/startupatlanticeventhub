// Execute against a disposable PostgREST database with tests/schema.sql and migration applied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const base = process.env.TEST_REST;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || !process.env.PGHOST?.startsWith('/tmp/'))
  throw Error('Only disposable loopback fixtures allowed');
const sql = (q) =>
  execFileSync('psql', ['-XAt', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
const db = createClient(base, 'local-test-only', {
  global: {
    fetch: (url, init) =>
      fetch(String(url).replace('/rest/v1/', '/'), {
        ...init,
        headers: { 'Content-Type': 'application/json' },
      }),
  },
});
const keys = Object.keys(JSON.parse(readFileSync(process.env.PACK + '/labels.json')));
let calls = [];
let reply;
const fake = async (url, init) => {
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/decisions');
  const body = JSON.parse(init.body);
  calls.push(body);
  if (reply === 'timeout') throw new DOMException('timeout', 'TimeoutError');
  const answers = Object.fromEntries(
    Object.keys(body.questions).map((key) => [
      key,
      { noul: reply === 'low' ? 0.5 : key === 'interest_6' || key === 'format_1' ? 0.8 : 0.7999 },
    ]),
  );
  if (reply === 'partial') delete answers.format_0;
  return Response.json({ answers });
};
test('interruption, exact coverage, retries, old answers, publication and rollback', async () => {
  assert.equal(sql('select count(*) from discovery_test_fixture'), '0');
  assert.equal(sql('select count(*) from events'), '0');
  assert.deepEqual((await db.from('discovery_test_fixture').select('id')).data, []);
  const { processDiscovery } = await import('../supabase/functions/sync-events/decision.ts');
  const run = (opts = {}) => processDiscovery(db, { key: 'fake', send: fake, ...opts });
  sql(
    "insert into events(id,name,organization_id,is_shareable,end_date) select n::text,'Same',id,true,now()+interval '1 day' from organizations,generate_series(1,57)n",
  );
  const first = await run({ limit: 4 });
  assert.equal(first.pending, 106);
  const end = await run();
  assert.equal(calls.length, 57);
  assert.equal(end.complete, 114);
  assert.equal(sql('select count(*) from event_labels'), '0');
  assert.equal(
    sql('select count(distinct event_id) from discovery_assessments where scores is not null'),
    '57',
  );
  assert.equal(
    sql(
      "select count(*) from discovery_assessments a where (select count(*) from jsonb_object_keys(a.scores)) <> case when kind='interest' then 19 else 8 end",
    ),
    '0',
  );
  sql("select discovery_switch('live','local test approval')");
  assert.equal(sql('select count(*) from event_labels'), '114');
  await run();
  assert.equal(calls.length, 57);
  sql('update events set updated_at=now()');
  await run();
  assert.equal(calls.length, 57);
  sql("update events set venue_city='new' where id='1'");
  reply = 'partial';
  await run();
  assert.equal(calls.length, 58);
  assert.equal(sql("select count(*) from event_labels where event_id='1'"), '2');
  await run();
  assert.equal(calls.length, 58);
  sql("update discovery_assessments set attempted_at=now()-interval '1 day'");
  reply = 'low';
  await run();
  assert.deepEqual(
    Object.keys(calls.at(-1).questions),
    keys.filter((k) => k.startsWith('format')),
  );
  assert.equal(sql("select label_id from event_labels where event_id='1'"), 'interest_6');
  assert.equal((await run()).pending, 0);
  sql("update organizations set name='other'");
  reply = 'timeout';
  assert.equal((await run()).pending, 114);
  assert.equal(calls.length, 116);
  sql("update discovery_assessments set attempted_at=now()-interval '1 day'");
  const task = JSON.parse(sql('select discovery_claim()'));
  sql("select discovery_switch('legacy','local rollback')");
  assert.equal(sql('select count(*) from event_labels'), '0');
  const late = await db.rpc('discovery_finish', {
    attempt: task.attempt,
    which: 'format',
    valid: true,
    returned: {},
  });
  assert.equal(late.data, false);
  sql("delete from events where name='Same'");
  assert.equal(sql('select count(*) from discovery_assessments'), '0');
  assert.ok(+sql('select count(*) from discovery_history') >= 57);
});
