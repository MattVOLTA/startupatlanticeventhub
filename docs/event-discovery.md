# Event discovery private comparison

The private comparison leaves the current homepage and public interests in place. The new filters and the public switch require a separate release. During the comparison, keep publication off and verify that the public label count stays at zero.

## Operating sequence

1. Follow [issue 7](https://github.com/MattVOLTA/startupatlanticeventhub/issues/7) before any release. Inventory all holders of privileged access. Isolate any other privileged application first. Record security and performance advisors and grants before applying the additive migration. Confirm anonymous and signed-in readers can only read eligible labels, and compare advisors after migration. Only the event processor may see working scores or publish. Local comparison uses the public Supabase key and server-side OpenAI credentials.
2. Source the processor's Eventbrite token, scheduled secret, Supabase service credentials and Gemini key from Vault. Keep the OpenAI key available for trial and rollback. Never prefix server secrets with VITE. Leave the daily schedule unchanged. It must send the matching scheduled secret. A dry run imports nothing and spends no model quota. The former `analyzeRecentEventsLimit` option is rejected with HTTP 400 before any provider call. Omit it and send `{"dryRun":true}` for a no-charge import preview.
3. The database begins in trial. The first snapshot preserves existing categories. Each eligible occurrence is assessed against 19 interests and eight formats. A changed listing, organizer or rules revision requires reassessment. A failed group retains its last successful public labels. On the next UTC day the processor retries only groups still due. A complete group replaces all its labels, including when none reach 80%. The legacy batch limit does not apply to Gemini. The processor retains valid numeric scores from complete and incomplete attempts privately in `discovery_scores`, linked by occurrence, revision, group and attempt. Deleting a listing removes the working results and public labels while preserving that evidence.
4. Check `discovery_report()` as the authorized service. Complete and pending count groups, so their sum must equal twice the eligible count. Check failed groups, oldest retry, valid empty groups and save errors. If `importFailed` is true, investigate Eventbrite and the import separately. The daily process still checks saved, eligible listings and retries outstanding groups. A continuation request does not establish completion. If interrupted, invoke the same authenticated processor with `{"sync":false}` to pick up unattempted groups. Missing credentials or quota failures leave work pending.
5. For genuine new arrivals outside the examples, save a human reading of the public agenda before revealing either output. Match the event ID and revision in `discovery_history`. Compare original assignments, fresh baseline and candidate labels using the pinned dictionary. A missing group or null baseline is a gap. A present empty group is a completed negative result. Share only labels and misses with Matt. Check secondary finance, banking appointments and mixed activities. Record his decision and the first confirmed comparison separately. Missing or inconclusive evidence leaves the old site in place.
6. Only after recorded acceptance, reconciled coverage, staging checks and separate authorization may the service call `discovery_switch('live', decision_reference)`. Confirm public labels match the accepted groups before enabling the new build. Verify fresh and returning browsers, registration, deployed revisions and the next daily refresh. Legacy analysis stops in live mode.
7. To reverse with release authority, call `discovery_switch('legacy', rollback_reference)`. This invalidates outstanding attempts and withdraws public labels together. Restore the previous site, ensure the legacy key is available and run the authenticated processor without importing until `discovery_legacy_due()` is empty. Reconcile revisions and check cached clients can browse, clear and register. Preserve history. Returning to trial requires a new decision reference.

## Isolated verification

Use Node from `.nvmrc`, install dependencies and point `PACK` to the approved unpacked inputs. Run `node --test tests/rules.test.mjs`.

Use an empty disposable PostgreSQL database on a private local socket. Run the following in order with standard PostgreSQL client variables set. Only expose its separate test PostgREST process on loopback, assuming the mock service role. Set `TEST_REST` to its loopback origin. Never run these writers on a real database.

```sh
psql -X -v ON_ERROR_STOP=1 -f tests/schema.sql -f supabase/migrations/*event_discovery.sql -f tests/access.sql -f tests/transactions.sql
# Start or reload the disposable PostgREST process before running the following.
node --test tests/service.test.mjs
deno test --no-lock --allow-env --allow-read="$PACK" --allow-net="${TEST_REST#http://}" tests/handler.test.ts
```

The database tests exercise the public projection, role denials, interrupted batches, invalidation and rollback. The scheduled handler uses simulated Eventbrite and model responses. These tests cannot establish quality on unseen listings, provider acceptance, or production access.
