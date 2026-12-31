import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSlot } from '../supabase/functions/sync-events/outcome.ts';

test('operator must follow a complete, unambiguous scheduled chain', () => {
  const slot = '2026-12-30';
  const entry = { slot, source: 'pg_cron', runId: 'one', epoch: 'trial', step: 0 };
  const start = { ...entry, phase: 'start' },
    handoff = { ...entry, phase: 'handoff' };
  const final = { ...entry, phase: 'final', step: 1, outcome: 'complete' };
  for (const entries of [
    [],
    [start],
    [start, handoff],
    [handoff, final],
    [start, final],
    [start, handoff, { ...final, step: 2 }],
    [start, handoff, { ...final, epoch: 'new' }],
    [start, handoff, final, { ...final, outcome: 'failed' }],
    [start, handoff, final, { ...final, phase: 'handoff' }],
  ])
    assert.equal(readSlot(slot, entries).outcome, 'unconfirmed');
  assert.deepEqual(
    readSlot(slot, [
      start,
      handoff,
      handoff,
      final,
      final,
      { ...final, source: 'manual', outcome: 'failed' },
      { ...final, runId: 'two', outcome: 'partial' },
      { ...handoff, slot: 'yesterday' },
    ]),
    final,
  );
});
test('scheduled status counts unknown, duplicate or stale work conservatively', async () => {
  const { outcome } = await import('../supabase/functions/sync-events/outcome.ts');
  const gaps = { attempted: 2, failed: 2, saved: 0, removed: 0, pending: 2, listings: [], organizers: [] };
  assert.equal(outcome(gaps, null).outcome, 'failed');
  assert.equal(outcome({ ...gaps, failed: 1 }, null).outcome, 'partial');
  const start = { phase: 'start', source: 'pg_cron', runId: 'one', slot: 'today', epoch: 'trial', step: 0 };
  const final = { ...start, phase: 'final', outcome: 'complete', durationMs: 1 };
  assert.equal(readSlot('today', [start, final, { ...final, durationMs: 2 }]).outcome, 'complete');
  assert.equal(readSlot('today', [start, { ...final, outcome: 'garbage' }]).outcome, 'unconfirmed');
});
test('competing starts and large known backlogs', async () => {
  const { outcome } = await import('../supabase/functions/sync-events/outcome.ts');
  const start = { phase: 'start', source: 'pg_cron', runId: 'one', slot: 'today', epoch: 'trial', step: 0 };
  const final = { ...start, phase: 'final', outcome: 'complete' };
  const rows = [start, final, { ...start, runId: 'two' }, { ...final, runId: 'two', outcome: 'failed' }];
  for (const entries of [rows, rows.toReversed()])
    assert.equal(readSlot('today', entries).outcome, 'unconfirmed');
  const ids = Array.from({ length: 51 }, (_, i) => String(i));
  assert.deepEqual(
    outcome({ attempted: 2, failed: 0, pending: 0 }, { public: ids, interests: [], types: [] }).affected
      .public,
    ids,
  );
});
test('large private reports remain bounded and recover every ID through next slot', async () => {
  const { logLines } = await import('../supabase/functions/sync-events/outcome.ts');
  const start = { phase: 'start', source: 'pg_cron', runId: 'one', slot: 'today', epoch: 'trial', step: 0 };
  const final = {
    ...start,
    phase: 'final',
    outcome: 'partial',
    affected: { public: Array.from({ length: 3000 }, (_, i) => String(i)) },
  };
  const lines = logLines(final);
  assert.ok(lines.length > 1 && lines.every((l) => l.length < 10000));
  const records = lines.map((l) => JSON.parse(l));
  assert.deepEqual(readSlot('today', [start, ...records, { ...start, slot: 'tomorrow' }]), final);
  assert.equal(readSlot('today', [start, ...records.slice(1)]).outcome, 'unconfirmed');
});
test('a scheduled slot has one origin and fixed committed import results', () => {
  const imports = {
    attempted: 10,
    failed: 2,
    saved: 3,
    removed: 1,
    pending: 2,
    listings: [],
    organizers: ['one', 'two'],
  };
  const start = { phase: 'start', source: 'pg_cron', runId: 'one', slot: 'today', epoch: 'trial', step: 0 };
  const handoff = { ...start, phase: 'handoff', imports };
  const final = { ...handoff, phase: 'final', step: 1, outcome: 'partial' };
  assert.equal(
    readSlot('today', [
      start,
      handoff,
      { ...final, imports: { ...imports, failed: 0, pending: 0 }, outcome: 'complete' },
    ]).outcome,
    'unconfirmed',
  );
  const other = { ...start, epoch: 'other', runId: 'two' };
  const conflict = [start, handoff, final, other, { ...other, phase: 'final', outcome: 'failed' }];
  for (const entries of [conflict, conflict.toReversed()])
    assert.equal(readSlot('today', entries).outcome, 'unconfirmed');
  assert.equal(readSlot('today', [start, start, handoff, handoff, final, final]).outcome, 'partial');
});
