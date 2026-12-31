# Admission and daily refresh

The public calendar and list keep registration available even when ticket terms are missing. A visitor sees Free, Paid, Free and paid options, or Check tickets. A paid event flag alone cannot exclude free tickets. Guest admission counts. Extras and inventory do not determine the price. The state expires every day at 00:05 UTC. Older writers and missed imports cannot extend its lifetime.

## Reproduce the release checks

Use Node from `.nvmrc`, installed dependencies, Chromium for Playwright, Deno with the processor's imports cached, PostgreSQL server and client tools, and PostgREST on PATH. Set `PACK` to the unpacked approved issue 7 inputs and `REFERENCE` to the unpacked issue 11 inputs. Keep both outside the checkout. Set `CAPTURE` to an existing private directory for browser traces and screenshots.

```sh
npm run verify:offline
```

The command verifies both manifests before running. It creates isolated local databases, runs both release orders and removes only its own temporary cluster. Browser requests to registration destinations, artwork and analytics are intercepted. Eventbrite and both classifiers are simulated. Use a normal release build with the intended public configuration for publication. The verification build points to loopback.

For a read-only comparison use the existing authenticated processor with `{"dryRun":true}`. Inspect the proposed event IDs in `preview.saves`, `preview.moves`, `preview.expiries` and `preview.cancellations`. Moves are also saves. Actual write counts stay zero. Missing preview data means the comparison could not run. When a feed is incomplete, an unseen page could contain an organizer transfer. Absence cleanup waits until all feeds are checked. An invalid registration link leaves the last usable listing in place for retry.

## Private readback

Use operator access to Supabase Cron history to list the scheduled UTC dates, including missed slots. In the same project, export only sync-events structured refresh messages from Edge Function Logs, in time order through the following run. Save the JSON value of each event_message as one line in a private file. Include starts, handoffs, final results and any multipart entries. Include the entire slot, even if Cron says dispatch succeeded. Supply each expected date. For example, using the reference date and the next day, run

```sh
node scripts/read-refresh.mjs 2026-12-30 2026-12-31 < private-refresh.jsonl
```

Each slot follows its scheduled run ID, trial epoch and consecutive steps. Missing starts, broken chains, conflicting reports and missing finishes are unconfirmed. Check the original chain before any manual recovery. A manual or preview run cannot close a scheduled run. The start time is in Unix milliseconds. The duration covers the entire chain. A null count means unknown. No successful organizer checks means failed. Otherwise an incomplete import, unknown count or pending assignment means partial. Only zero outstanding work means complete.

A failed page counts as one unresolved organizer check. Known detail, save and blocked cancellation gaps count by occurrence. Inspect the affected organizer and listing IDs privately. Public work counts listings without a current valid assignment, including missing snapshots. Private interests and Event Types count unfinished groups, even before a retry is due. Preserve the prior result and reconcile pending work after the next run. Do not copy private exports into issues or client assets.

## Release records and reversal

Keep separate release records for A and B on [issue 11](https://github.com/MattVOLTA/startupatlanticeventhub/issues/11). Record deployed versions, timings, observed checks, reversals and remaining gaps. Before either release, recheck privileged consumers, existing job and provider access, grants, exposed schemas, realtime, triggers, dependencies and both advisor baselines. Compare proposed removals with a read-only replay before activation. Block new advisor findings. Keep the [existing comparison](event-discovery.md) and its release decision unchanged.

- Both orders require the shared event_admission migration before its compatible processor. It handles the daily write and guarded cancellation. Keep the existing Vault-backed schedule in place until B is ready. The compatibility processor can refresh admissions before the new reporting support is installed. A missing backlog report is unknown.
- **A** waits for a normal successful import. Compare admission evidence with current eligible IDs, then publish and check fresh and cached clients, times and registration. For reversal withdraw the admission column grants from anonymous and signed-in readers and restore the prior site. Verify registration and the fallback on cached builds. Keep the processor and evidence in place.
- **B** applies the refresh migration before enabling the stamped request. Preserve the same job name, 00:05 UTC trigger, secrets and single schedule. After release confirm the first real scheduled result using the private readback and independent saved counts. Verify recovery on the next run if needed. For reversal restore the prior schedule body and compatible admission writer. Retain the revision mapping. If that mapping itself is wrong, pause affected assessments, reconcile against retained history and repair only affected revisions. Never requeue the full catalogue.
- Stop a faulty rollout. For wrong removals, reconcile affected IDs, links and prior assignments using confirmed organizer evidence before restarting cleanup. Recheck actual role access and the next scheduled result. A dispatch receipt alone cannot close the milestone.
