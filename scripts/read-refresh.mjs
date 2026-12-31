// Read only a private operator export, one JSON event_message per line.
import { readFileSync } from 'node:fs';
import { readSlot } from '../supabase/functions/sync-events/outcome.ts';

const slots = process.argv.slice(2);
if (!slots.length || slots.some((slot) => !/^\d{4}-\d\d-\d\d$/.test(slot))) {
  throw Error('Supply scheduled UTC dates in YYYY-MM-DD format');
}
const records = readFileSync(0, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line));
for (const slot of slots) console.log(JSON.stringify(readSlot(slot, records)));
