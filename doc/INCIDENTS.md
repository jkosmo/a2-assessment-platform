# Incident Log

This document records notable staging/production incidents so symptoms, root causes, mitigations, and follow-up actions remain discoverable after the immediate fix.

## Incident Template
- Date:
- Environment:
- Symptom:
- Impact:
- Root cause:
- Mitigation:
- Recovery verification:
- Follow-up:
- References:

## 2026-12-27 - PROD database out of connections, held by Azure's own user (#1219)
- Date: `2026-12-27`
- Environment: `production`
- Symptom:
  - `remaining connection slots are reserved for roles with the SUPERUSER attribute`; web `/healthz` 503; the worker failed to start twice.
- Impact:
  - 20:22–20:28: ten 500 responses. 20:34–20:55 and 21:04–21:08: web down. 20:54–21:10: worker stopped. No data lost.
- Root cause:
  - 37 of 39 connections belonged to `azuresu`, Azure's own user, and had piled up since 17:51. Why Azure did this is unknown.
    Azure reported no incident. Not caused by 2.230.0 or 2.231.0; both were blamed at first, before anyone had looked in the database.
- Mitigation:
  - stopped the worker (web recovered within a minute), then stopped and started the database. Restart had failed three times.
- Recovery verification:
  - web 200 from 21:08, worker healthy 21:10, 13–20 connections, `active_connections` measured again.
- Follow-up:
  - alerts for missing measurement and for a high number (`infra/azure/postgres-alerts.bicep`). The measurement disappeared 2.5 hours
    before users noticed anything.
- References: #1219, OPERATIONS_RUNBOOK.md «Database connections are used up»

## 2026-07-25 - PROD deploy smoke-test failed on worker wedge (zombie-connection lock) — self-recovered
- Date: `2026-07-25`
- Environment: `production`
- Symptom:
  - the v2.5.5 prod promotion (run 30160925066, tag v2.5.5, deploy_production=true skip_staging=true) finished
    with GitHub conclusion=**failure**. The failing step was **"Post-deploy /healthz smoke test"**.
  - web `/healthz` = 200 on attempt 1; **worker `/healthz` = 503 on all 6 attempts** (14:18:52→14:22:40Z),
    so the smoke gate failed. parser 401 (expected). Deploy of the code itself SUCCEEDED.
- Impact:
  - deploy run marked failed (false negative on the gate). Prod app healthy throughout: web `/version`=2.5.5,
    `/healthz` ok. Worker background processing stalled only for the ~10–20 min wedge window after boot.
- Root cause:
  - SAME recurring class as the 2.5.0 outbox wedge, #856, and the 2026-07-25 stage 2.5.4 wedge: the killed
    pre-deploy worker container left an `idle in transaction` connection holding a row lock; the new worker's
    first DB query blocked at the DB (not the LLM). NOT the v2.5.5 code (SMO capability fix, code-only).
- Mitigation:
  - **NONE taken — it self-recovered.** Unlike the stage cases (which needed `az webapp restart`), here the
    zombie connection was reaped by Postgres TCP keepalive after ~10–15 min and the blocked query cleared on
    its own. Worker `startedAt`=14:10:16Z stayed unchanged (no restart), healthy by 14:27Z.
- Recovery verification:
  - worker `/healthz` 200, all 7 monitors `ok` (assessmentWorker + outboxDeliveryWorker + courseReminderMonitor
    reason=ok, runningMs=null), verified twice 12 min apart (14:27Z, 14:39Z); web `/version`=2.5.5 + `/healthz` ok.
- Follow-up:
  - **A failed post-deploy smoke test does NOT mean the prod deploy failed** — verify `/version` + web/worker
    `/healthz` before concluding. Self-recovery here confirms keepalive eventually reaps the zombie lock, but
    the wedge window is still ~10–20 min. Real fix stays #856: worker DB `statement_timeout`/`lock_timeout` so a
    blocked query aborts+retries instead of wedging, and a pre-swap graceful shutdown that commits/rolls back the
    old worker's transactions before the new worker starts. First PROD occurrence → raises #856 priority.
- References: `#856`, run 30160925066, the two 2026-07-25 stage entries below, `batch-prod-releases` memory.

## 2026-07-25 - Staging worker wedged after 2.5.4 deploy (zombie-connection lock)
- Date: `2026-07-25`
- Environment: `staging`
- Symptom:
  - the 2.5.4 stage deploy's post-deploy smoke test failed on the worker `/healthz` returning 503
  - BOTH `assessmentWorker` AND `outboxDeliveryWorker` reported `wedged`, with `runningMs` climbing 1:1
    with wall-clock from process boot for ~15 min — i.e. each worker's very FIRST tick hung and never
    returned. Did not self-clear (Azure does not liveness-restart the worker on /healthz 503).
- Impact:
  - worker role unhealthy → background assessment-job processing + outbox delivery stalled on staging.
  - web role unaffected: `/version` = 2.5.4, `/healthz` ok throughout. No production impact.
- Root cause:
  - NOT the 2.5.4 change — 2.5.4 was frontend-only (participant.js/html accordion + module-section FOUC
    fix); the worker code was byte-identical to the healthy 2.5.3.
  - Both workers hung on their FIRST DB query from boot (assessmentWorker: the stale-lock scan on
    `AssessmentJob`; outbox: the `claimNextOutboxEvent` `findFirst` on `OutboxEvent`). `runningMs` climbing
    1:1 with no Prisma pool timeout means the query got a connection but blocked at the DB — consistent
    with a zombie `idle in transaction` connection left by the abruptly-killed pre-deploy worker container
    holding a row lock, not yet reaped by Postgres (TCP keepalive). Same class as the 2.5.0 outbox wedge
    and #856. NB: #795/2.5.1's per-DELIVERY timeout does not help — the hang is in the CLAIM query, before
    delivery.
- Mitigation:
  - `az webapp restart` on the stg worker (staging sub `<STAGING_SUBSCRIPTION_ID>`, RG `<STAGING_RESOURCE_GROUP>`, host
    `a2-assessment-platform-stg-worker-x6eyx4`). The restart took ~2–3 min to cycle the process; the fresh
    worker acquired clean DB connections and the blocked queries cleared.
- Recovery verification:
  - worker `/healthz` 200, all 7 monitors `ok` (`assessmentWorker` + `outboxDeliveryWorker` reason=ok,
    runningMs=null), new `startedAt` 13:21:23Z; web `/version`=2.5.4 + `/healthz` ok.
- Follow-up:
  - RECURRING class (2.5.0, #856, this). A wedged-worker smoke-test failure on deploy does NOT mean the
    deploy failed — the app deploys fine; the worker needs a restart. Real root-cause defense (tracked in
    #856): give the worker DB connection a `statement_timeout`/`lock_timeout` so a blocked query aborts
    (tick fails+retries instead of wedging forever) rather than relying on a manual restart; and ensure the
    deploy's pre-swap graceful shutdown commits/rolls back the old worker's transactions before the new
    worker starts so no lock is orphaned.
- References: `#856`, `#795`, the `batch-prod-releases` operator memory (recovery recipe + host names).

## 2026-07-19 - DR Restore Drill (planned exercise, not an incident)
- Date: `2026-07-19`
- Environment: `production` (isolated throwaway restore; live runtime never touched)
- Type: scheduled disaster-recovery drill (#403, EPIC #443)
- Summary:
  - Native PITR restore of production PostgreSQL executed end-to-end to a new isolated server; data
    verified coherent (User 61, Submission 6, decision/certification/appeal lineage intact, 90 audit
    events); throwaway server torn down and prod RG lock verified restored.
  - Vaulted-backup and logical-export paths verified available (recovery points + export script
    present); full reconstruct of those two paths deferred to the next quarterly drill.
- Runbook weaknesses found and fixed: retention stated 35d vs actual 7d; broken drill-doc reference;
  added notes for Windows az quoting/pathconv and prod-RG-lock teardown.
- References: `doc/design/PRODUCTION_RESTORE_DRILL_2026-07-19.md`, `doc/PRODUCTION_RESTORE_RUNBOOK.md`,
  #403, #443. Next drill target: 2026-10 (quarterly).

## 2026-03-18 - Staging SQLite Corruption (Recurrence) — Container Timeout
- Date: `2026-03-18`
- Environment: `staging`
- Symptom:
  - manual review queue showed 0 entries despite having cases visible earlier the same day
  - appeal queue dropped from 4 open appeals to 0 with no manual resolution
  - logging gap of ~47 minutes (11:48 → 12:35 UTC) with no `appeal_sla_backlog` events
- Impact:
  - all runtime test data lost: submissions, manual reviews, and appeals wiped
  - staging environment effectively reset to seed-only state mid-session
- Root cause:
  - Azure App Service container failed to start at `2026-03-18T12:29:28Z` with `ContainerTimeout` (did not start within 230s limit)
  - Azure recycled the container and started a fresh one at `2026-03-18T12:35:02Z`
  - on restart, the SQLite database was re-initialised by bootstrap seed, wiping all runtime data
  - underlying cause is the same as 2026-03-12: SQLite on Azure App Service persistent storage is unreliable under container restarts
  - confirmed via `az webapp log download` + docker log analysis; no code regression involved
- Mitigation:
  - none required — app recovered automatically after container restart
  - test data was re-created through a new participant flow session
- Recovery verification:
  - `appeal_sla_backlog` resumed at `2026-03-18T12:35:54Z` with `openAppeals: 0`
  - new submission, assessment, and appeal created successfully after restart
- Follow-up:
  - this is the second SQLite corruption/data-loss incident in 6 days on staging
  - `#91` (Postgres migration) must be prioritised — SQLite is not viable for persistent staging data
  - consider whether staging needs a "do not rely on persistent test data" policy until Postgres is in place
- References:
  - docker log: `ContainerTimeout` at `2026-03-18T12:29:28Z`
  - app log gap: `2026-03-18T11:48Z` → `2026-03-18T12:35Z`
  - previous incident: 2026-03-12 below
  - [INCIDENTS.md — 2026-03-12 entry](#2026-03-12---staging-sqlite-corruption)
  - [#91 Postgres migration issue]

## 2026-03-12 - Staging SQLite Corruption
- Date: `2026-03-12`
- Environment: `staging`
- Symptom:
  - `/api/modules` and `/api/me` returned `401 unauthorized`
  - participant workspace could not load modules
- Impact:
  - manual workspace verification in staging was blocked
  - the error presented as auth failure even though the underlying problem was data/runtime related
- Root cause:
  - the staging SQLite database at `/home/site/data/app.db` became corrupt
  - App Service logs showed `database disk image is malformed`
  - auth middleware hit the database during role lookup and masked the backend failure as `401`
- Mitigation:
  - downloaded App Service logs and confirmed the SQLite corruption
  - backed up the corrupt `app.db`
  - deleted the active SQLite database file from staging
  - restarted the app so runtime migrations and bootstrap seed recreated the database
- Recovery verification:
  - `GET /healthz` returned `200`
  - `GET /api/me` returned `200` with mock headers
  - `GET /api/modules` returned `200` with seeded modules after bootstrap completed
- Follow-up:
  - changed auth middleware so backend/runtime failures are surfaced as `500 internal_error` instead of `401`
  - keep monitoring for further SQLite disk I/O or corruption symptoms as part of deferred Postgres decision `#91`
- References:
  - Release `0.3.114`
  - Commit `a3838d3`
  - [authenticate.ts](/C:/Users/JoakimKosmo/a2-assessment-platform/src/auth/authenticate.ts)
  - [VERSIONS.md](/C:/Users/JoakimKosmo/a2-assessment-platform/doc/VERSIONS.md)
