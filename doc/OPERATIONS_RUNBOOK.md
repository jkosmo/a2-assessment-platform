# Operations Runbook

This runbook covers day-to-day runtime operations for the A2 Assessment Platform:
- startup behavior
- migrations and seed behavior
- web/worker role topology
- assessment job processing health
- stale-lock and stuck-job recovery
- first-response failure diagnosis

Related documents:
- [OBSERVABILITY_RUNBOOK.md](OBSERVABILITY_RUNBOOK.md)
- [AZURE_ENVIRONMENTS.md](AZURE_ENVIRONMENTS.md)
- [PRODUCTION_RESTORE_RUNBOOK.md](PRODUCTION_RESTORE_RUNBOOK.md)
- [PRODUCTION_LOGICAL_EXPORT_RUNBOOK.md](PRODUCTION_LOGICAL_EXPORT_RUNBOOK.md)
- [INCIDENTS.md](INCIDENTS.md)
- [DEPLOY_OPTIMIZATION.md](DEPLOY_OPTIMIZATION.md)
- [pilot/VERIFICATION_CHECKLIST.md](pilot/VERIFICATION_CHECKLIST.md)

**Deploy discipline rules** are authoritative in [../CLAUDE.md](../CLAUDE.md#deploy-discipline--established-2026-05-17). Read those before making any infra/workflow change.

## Production Deployment and Rollback

This section covers the minimum operator runbook for production cutover, post-deploy verification, and rollback decision-making.

Production deploys are executed through GitHub Actions:
- workflow: `.github/workflows/deploy-app.yml` (app only) or `.github/workflows/deploy-azure.yml` (infrastructure and app)
- environment: `production`
- approval gate: GitHub Environment required reviewers

Production configuration is expected to live in GitHub Environment state, not as manual portal drift:
- non-secret runtime/config values: GitHub Environment `production` variables
- secrets: GitHub Environment `production` secrets
- Azure infrastructure shape: `infra/azure/main.bicep`
- deployment orchestration: `scripts/azure/deploy-environment.ps1`

### Pre-deploy checklist

Before approving a production deploy:
1. Confirm the intended commit/ref is the one being deployed.
2. Confirm the same version is verified on the self-hosted stage (`/version` and `/healthz`). GitHub does not deploy stage.
3. Confirm the production GitHub Environment still has the intended runtime values:
   - authentication mode and Entra values
   - LLM runtime values
   - participant notification channel
   - PostgreSQL production profile values
4. Confirm no manual portal changes are being relied on for the deploy to succeed.
5. Confirm there is no active incident that would make production verification ambiguous.
6. If the deploy includes schema/data risk, confirm a pre-change logical export has been taken and recorded.

### Production post-deploy verification

Minimum verification after every production deploy:
1. Verify web `GET /healthz`.
2. Verify web `GET /version`.
3. Verify the worker app responds on `/healthz`.
4. Verify production Entra sign-in succeeds on one real route such as `/participant`.
5. Verify one production assessment path that exercises the currently intended LLM runtime.
6. Verify one participant notification path if the deploy changed notification or communication settings.
7. Check recent logs for:
   - `unhandled_error`
   - `llm_evaluation_failed`
   - `assessment_job_stuck_alert`
   - `participant_notification_failed`
8. Confirm queue backlog is stable or decreasing after startup churn.

Recommended evidence to capture in the deploy record or incident notes:
- workflow run URL
- deployed commit SHA
- web app URL and worker app URL
- version response
- whether LLM and notification smoke paths passed

## Pre-pilot Verification Gate

For a staged pilot candidate, run the dedicated checklist before treating a build as ready:
- [pilot/VERIFICATION_CHECKLIST.md](pilot/VERIFICATION_CHECKLIST.md)

The checklist is intentionally shorter than the full readiness material and focuses on:
- Entra redirect sanity
- admin-content library and mode transitions
- course flow sanity
- review and appeal route sanity
- web and worker health
- minimum alert baseline presence

### Rollback boundary

Application code can be redeployed quickly. Database state cannot be assumed to roll back with the application.

Important boundary:
- App Service code/config rollback is usually a redeploy action.
- PostgreSQL schema/data rollback is a recovery action and may require PITR, vaulted backup restore, or logical export-assisted repair.

Do not assume that re-deploying an older commit will reverse:
- Prisma migrations that already ran
- destructive data writes
- operator/admin changes already committed to the database

**Rollback floor**, by the version the environment has run:

| Has run | Can go back to | Why |
|---|---|---|
| 2.228.0 or newer | **2.227.0** or newer | #1204 dropped the table `ModuleMajorNotice`. Older code writes to it in the same transaction as a new major of a module that sits in someone else's course, so that publish fails, and its worker job fails every minute. |
| 2.226.0 or 2.227.0 | **2.224.0** or newer | #1203 dropped the audit columns `prevHash` and `payloadHash`. Older code writes both and fails on every audit event. See "Audit Trail Maintenance". |

### Production rollback decision guide

Use the simplest safe option that matches the failure mode.

1. Configuration or app-only regression
   - symptoms: startup regression, bad runtime flag, broken route, bad LLM/notification wiring, no evidence of destructive writes
   - action: redeploy the last known good commit through the same GitHub workflow

2. Migration or schema compatibility regression
   - symptoms: web app fails during startup migration, older code cannot safely run against current schema, or new schema caused app breakage
   - action: stop and assess before redeploying older code
   - likely path: corrective forward deploy or explicit database recovery, not blind rollback
   - if the change was classified as high-risk, verify whether a pre-change logical export exists before choosing the recovery path

3. Recent destructive or corrupt writes
   - symptoms: wrong results persisted, damaged certification state, unexpected deletes/updates
   - action: use the recovery decision tree from the PostgreSQL recovery documentation
   - likely path: PITR first, then vaulted backup or logical export where needed

4. Infrastructure/runtime outage without data corruption
   - symptoms: app unavailable but data believed intact
   - action: prefer redeploy/restart/recreate through the standard Azure workflow before escalating to database recovery

### Escalation triggers

Escalate beyond a normal application redeploy when any of the following are true:
- a production migration has already applied and rollback safety is unclear
- participant results or certification status may have been written incorrectly
- appeal state or manual-review data may have been corrupted
- repeated worker failures are causing queue churn or stale-lock resets
- notification delivery failed after a business write and user impact is unclear

When escalating:
1. Preserve evidence first.
2. Record the incident in [INCIDENTS.md](INCIDENTS.md).
3. Use [OBSERVABILITY_RUNBOOK.md](OBSERVABILITY_RUNBOOK.md) for KQL/log confirmation.
4. Use [PRODUCTION_RESTORE_RUNBOOK.md](PRODUCTION_RESTORE_RUNBOOK.md) for restore decision and operator steps.
5. Use [doc/design/PRODUCTION_POSTGRES_BACKUP_AND_RECOVERY.md](design/PRODUCTION_POSTGRES_BACKUP_AND_RECOVERY.md) for database recovery posture and longer-term architecture expectations.

## Runtime Topology

The current runtime no longer assumes a single all-in-one production process.

Application code supports three roles through `PROCESS_ROLE`:

| Role | Starts HTTP app | Starts AssessmentWorker | Starts AppealSlaMonitor | Starts PseudonymizationMonitor | Starts AuditRetentionMonitor |
|---|---|---|---|---|---|
| `web` | yes | no | no | no | no |
| `worker` | minimal listener only | yes | yes | yes | yes |
| `all` | yes | yes | yes | yes | yes |

Current Azure shape:
- one App Service for web traffic with `PROCESS_ROLE=web`
- one App Service for background work with `PROCESS_ROLE=worker`
- both currently share the same App Service Plan
- both have `alwaysOn=true`

The worker app exists so background processing does not depend on the web role staying warm.

## Startup Behavior

Entrypoint:
- `scripts/runtime/startup.mjs`

Built app entrypoint:
- `dist/src/index.js`

### Web role startup

Normal web startup sequence:

1. `startup.mjs` checks that the built app exists
2. unless `SKIP_MIGRATE=true`, it runs:
   - `prisma migrate deploy`
   - optional compatibility fallback to `prisma db push --skip-generate` only when `PRISMA_RUNTIME_ALLOW_DB_PUSH_FALLBACK=true`
3. `startup.mjs` imports `dist/src/index.js`
4. `src/index.ts` starts the Express server and binds the web listener

Important notes:
- bootstrap seeding is NOT part of the normal startup path
- to seed a non-production environment, run explicitly: `npm run bootstrap:seed` (requires `BOOTSTRAP_SEED=true`)

### Worker role startup

Worker startup differs intentionally:

1. `startup.mjs` runs
2. Azure worker app sets `SKIP_MIGRATE=true`, so migrations are skipped
3. `startup.mjs` imports `dist/src/index.js`
4. `src/index.ts` starts a minimal HTTP listener and starts all background loops:
   - `AssessmentWorker`
   - `AppealSlaMonitor`
   - `PseudonymizationMonitor`
   - `AuditRetentionMonitor`

The worker listener is only there so App Service keeps the process alive. It is not a full application surface.

## Health Checks

### Web app

Use:
- `GET /healthz`
- `GET /version`

`/healthz` is a **readiness probe (#809, 2026-07-25):** it returns `200 {status:"ok"}` only when the DB is
reachable (a `SELECT 1` probe, cached 5s, bounded by a 2s timeout), and `503 {status:"degraded"}` when the
DB is unreachable. It was previously a static `200` stub that returned as soon as Express bound the port —
which masked a bound-but-broken web and made the health check / deploy smoke test meaningless. It still
does NOT prove:
- worker health (use the worker `/healthz`)
- queue drain behavior
- that migrations finished (they run before the app starts, so a ready `/healthz` implies they did)

### Worker app

In worker-only mode, `src/index.ts` starts a minimal HTTP server.
The process heartbeat includes last-cycle status for all active background loops:

```json
{
  "status": "ok",
  "role": "worker",
  "startedAt": "<ISO timestamp>",
  "workers": {
    "assessmentWorker": { "instanceId": "<uuid>", "lastCycleAt": "<ISO timestamp or null>" },
    "appealSlaMonitor": { "lastCycleAt": "<ISO timestamp or null>" },
    "pseudonymizationMonitor": { "lastCycleAt": "<ISO timestamp or null>" },
    "auditRetentionMonitor": { "lastCycleAt": "<ISO timestamp or null>" }
  }
}
```

`lastCycleAt: null` means the loop has not yet completed a successful cycle since startup.

This is still a process heartbeat and does not prove that:
- jobs are being picked up
- LLM calls are succeeding
- stale locks are being reset

Use logs and queue signals for deeper worker health assessment.

## Migrations and Schema Changes

### Production and staging

Current expectation (updated by #811, 2026-07-25):
- **both the web AND worker roles run `prisma migrate deploy` on startup** (`SKIP_MIGRATE=false` on
  both). Prisma serializes concurrent migrate deploys with an advisory lock, so web + worker migrating on
  the same deploy is safe (one applies, the other sees "up to date").
- **Why the worker migrates too (#811):** previously the worker had `SKIP_MIGRATE=true` and relied on web
  to migrate first. On a deploy the new worker container could start and process a job *before* web
  applied the migration → a missing column failed/partial-processed the job. Now each role's runtime only
  starts after its own migrate completes, so new code never runs against an un-migrated schema.

Normal deploy path (per role):
- deploy artifact → container starts → `scripts/runtime/startup.mjs` runs `prisma migrate deploy` → app starts.

**Migrations MUST be expand/contract-safe (deploy invariant):**
- **Expand within a deploy** — additive only (add columns/tables/indexes). Old (still-running) containers
  must keep working against the NEW schema during the rollout overlap, and the new code must tolerate the
  OLD schema for the brief window before its own migrate completes.
- **Contract in a FOLLOW-UP deploy** — drop/rename a column or table only after every container running
  code that used it is gone. Never combine an additive change and a destructive change to the same object
  in one deploy.
- A destructive migration bundled with code that still reads the dropped object will error on the old
  containers mid-rollout (this class caused the 2026-05-21 incident).

Compatibility fallback:
- `PRISMA_RUNTIME_ALLOW_DB_PUSH_FALLBACK=true` allows a non-production fallback to `prisma db push`
- production should keep this `false`

### Manual migration commands

Apply pending migrations:

```bash
npm run db:migrate
```

Reset database and skip seed:

```bash
npm run db:reset
```

Generate Prisma client:

```bash
npm run prisma:generate
```

Never edit an already-applied migration in place.

## Audit Trail Maintenance

**#1203 (2.224.0): the audit log is no longer a hash chain.** `recordAuditEvent` writes a plain row in the caller's
transaction, with no lock. The chain from #804 had no key and was broken every night by our own retention job, and its lock
queued every transaction that logged anything (decision in `doc/DECISIONS.md`). The scripts `maint:backfill-audit-chain` and
`maint:verify-audit-chain` are removed.

- `chainSeq` remains and gives a stable order when two events share a timestamp. **Sorting only:** without the lock a row with
  a lower number can become visible after a row with a higher one, so never use it as a "read up to here" cursor.
- **2.226.0 dropped the columns `prevHash` and `payloadHash`** (the second of the two releases; 2.224.0 took them out of the
  code and left them in the table). **Rollback floor:** an environment that has run this migration can only go back to code
  from 2.224.0 or newer. Older code writes both columns and fails on every audit event.
- Run maintenance scripts that write audit events (`maint:scrub-audit-pii`, `assign-owner-to-unowned-content`) from a checkout
  of the version the environment runs: a checkout older than 2.224.0 fails against a database that has the migration.

**Historical PII scrub (#806)** — one-time, removes email/name left in old audit metadata (idempotent;
0 = nothing to clean). It touches only the rows that carried the field:

```bash
dotenv -e .env.<env> -- npm run maint:scrub-audit-pii
```

**Running these against PRODUCTION** needs a temporary Postgres firewall rule for your IP, and the prod RG
has a `CanNotDelete` lock that blocks *deleting* the temp rule. See the operator memory
`prod-db-firewall-lock-gotcha` for the exact create → run → remove-lock → delete-rule → **re-create-lock**
→ verify recipe (and switch subscription: prod sub `<PROD_SUBSCRIPTION_ID>`, KV `<PROD_KEY_VAULT>`). Always re-verify
the RG lock is restored afterward. As of 2026-07-25 the prod scrub found 0 rows.

### Collapse duplicated localized titles (#892)

Renaming a module used to copy the author's one title into `en-GB`, `nb` **and** `nn`. The rename path is
fixed (v2.11.3), but rows written before it still look translated — which is exactly the signal a
translation-status view needs. This collapses such values back to a plain string.

**Dry run by default.** `--apply` is required to write, and the dry run prints the ids it would touch:

```bash
dotenv -e .env.<env> -- npm run maint:collapse-duplicated-titles             # dry run — read the ids
dotenv -e .env.<env> -- npm run maint:collapse-duplicated-titles -- --apply  # write
```

Safe because the change is **display-neutral**: `localizeContentText` resolves
`map[locale] ?? map["en-GB"] ?? first value`, and a plain string is returned verbatim for every locale — so
when every entry holds the same string, both encodings render identically everywhere. Only the false claim
"this has a per-locale translation" goes away. Idempotent; a second run reports 0.

Deliberately does **not** touch genuine translations, partial translations (two equal + one different),
single-locale maps (`{"nb":"…"}` records *which* language the text is in), or values that are already plain
strings. Covers `Module.title`, `CourseSection.title`, `Course.title`, `Course.description`.

**Against staging:** the Azure stage database was deleted 2026-11-22 (`doc/AZURE_ENVIRONMENTS.md`); stage now runs
self-hosted, and the commands for its database are in `doc/ENVIRONMENTS.local.md`. The recipe below is kept for the
day an Azure stage is brought back. That resource group has no lock, so the firewall step is straightforward:

```powershell
az account set --subscription <STAGING_SUBSCRIPTION_ID>
az postgres flexible-server firewall-rule create -g <STAGING_RESOURCE_GROUP> `
  --server-name <STAGING_PG_SERVER> --name tmp-<you> `
  --start-ip-address <your-ip> --end-ip-address <your-ip>
$env:DATABASE_URL = az keyvault secret show --vault-name <STAGING_KEY_VAULT> --name DATABASE-URL --query value -o tsv
npx tsx scripts/maintenance/collapse-duplicated-titles.ts            # dry run
npx tsx scripts/maintenance/collapse-duplicated-titles.ts --apply    # write
az postgres flexible-server firewall-rule delete -g <STAGING_RESOURCE_GROUP> `
  --server-name <STAGING_PG_SERVER> --name tmp-<you> --yes
```

**Against production** the RG carries a `CanNotDelete` lock that blocks *deleting* the temp rule — follow the
create → run → remove-lock → delete-rule → **re-create-lock** → verify recipe in the operator memory
`prod-db-firewall-lock-gotcha`, in small separate steps, and re-verify the lock is restored afterwards.

### Repair SVG figures stored in an unreadable form (#1083)

Before v2.78.2 `sanitizeSvg` wrote the cleaned figure as HTML. A non-breaking space in a label («§ 12»,
«10 %») became `&nbsp;`, which XML does not have, so the stored file could not be shown as an image: the
participant saw no figure, and nothing reported it. The sanitiser now writes XML, but that only covers what
is stored from now on. This script finds the files already in storage — base figure and every locale
variant — that an XML parser rejects, and re-sanitises them **in place** (same blob path, so the row, the
markdown references and the variants are untouched).

**Dry run by default.** `--apply` is required to write; the dry run lists every affected file:

```bash
dotenv -e .env.<env> -- npm run maint:repair-unreadable-svg-assets             # dry run — count and list
dotenv -e .env.<env> -- npm run maint:repair-unreadable-svg-assets -- --apply  # rewrite the repairable ones
```

It needs **both** the database and the asset storage of the same environment: `DATABASE_URL` and
`COURSE_ASSETS_BLOB_ENDPOINT` (your account needs read access to the storage account, and write access for
`--apply`). Without the endpoint the storage layer falls back to the local folder, so the script refuses to
run against a non-local database rather than report every figure as missing. Reach the database with the
same temporary firewall rule as above.

Each line is one file: `repairable: false` means the blob is missing or cannot be saved by re-sanitising —
those need a human. Idempotent; a second run after `--apply` reports 0 unreadable. Browsers cache a figure
for an hour (`Cache-Control: private, max-age=3600`), so a repaired figure can take that long to appear.

### Translating section and module titles in one course

`scripts/maintenance/translate-course-titles.ts` fills **missing** locale values for the titles of
every section and module in a single course, translating from a source locale (default `nb`) with
`localizeSectionContent` — the same service the section editor's "Translate" action calls.

Run it when a course reads as a mix of languages because it was authored before renaming had a
translation step (#892 / v2.11.3). Note the ordering dependency: run
`maint:collapse-duplicated-titles` **first**. Until the fabricated per-locale copies are collapsed,
every title looks translated and this script skips all of them.

```powershell
# Requires real LLM config — with LLM_MODE != azure_openai the script refuses to --apply, because the
# stub localiser returns placeholders like "[nn] Tittel" and writing those is worse than the problem.
$env:LLM_MODE = "azure_openai"
$env:AZURE_OPENAI_ENDPOINT = "<endpoint from the environment's app settings>"
$env:AZURE_OPENAI_DEPLOYMENT = "<deployment>"
$env:AZURE_OPENAI_API_VERSION = "2024-10-21"
$env:AZURE_OPENAI_API_KEY = az keyvault secret show --vault-name <kv> --name AZURE-OPENAI-API-KEY --query value -o tsv
$env:DATABASE_URL = az keyvault secret show --vault-name <kv> --name DATABASE-URL --query value -o tsv

npx tsx scripts/maintenance/translate-course-titles.ts --course "<title fragment>"            # dry run
npx tsx scripts/maintenance/translate-course-titles.ts --course "<fragment>" --apply          # write
```

Flags: `--from <locale>` (source, default `nb`), `--to en-GB,nn` (targets), `--redo-duplicates`
(also refill locales whose value merely repeats the source — the #892 signature).

Two caveats worth knowing before reading the output:

- **`--redo-duplicates` is not idempotent.** A title that is legitimately identical across languages
  (a proper noun such as "Klassisk LLM") comes back from the translator unchanged, so the flag
  re-flags it on every subsequent run. Harmless — it rewrites the same value — but a rerun reporting
  "2 to fill" does not mean the previous run failed.
- **It never overwrites an existing value.** A locale holding a *wrong* translation (e.g. an English
  slot containing Norwegian text) is left alone by design, and the participant still sees the wrong
  language. Those must be fixed by renaming the module in the authoring UI.

Firewall access follows the same recipe as the cleanup script above — including the production
lock dance.

### Kursbevis for kurs tatt utenfor plattformen (#1145)

Kilden er et Excel-ark med navn og kryss per kurs. Ingen database-tilgang trengs: alt går gjennom
`POST /api/admin/platform/course-completions/external` med en ADMINISTRATOR-innlogging. Bakgrunn: `doc/DECISIONS.md`.

1. **Lag inndata utenfor repoet** (navn er personopplysninger):
   `{ "courses": [ { "courseTitle": "<tittel nøyaktig som på plattformen>", "relatedTitles": ["<gammel tittel>"], "reference": "<arket, kolonnen>", "names": [...] } ] }`.
   `relatedTitles` er valgfri: gamle titler på samme kurs, f.eks. en arkivert kopi som beholdt navnet da kurset ble omdøpt. Et
   kursbevis der regnes som at personen har tatt kurset. En gammel tittel som ikke finnes, avbryter kjøringen.
   Referansen lagres på beviset og i revisjonen: bare bokstaver, tall og `.,:()_-`, ingen navn.
2. **Logg inn** som administrator mot miljøet, til en fil utenfor repoet med `{ baseUrl, accessToken, expiresOn }` (tokenet utløper
   etter ~1 time). Ikke skriv ut tokenet.
3. **Prøvekjøring:** `node scripts/maintenance/registerExternalCompletions.mjs --auth <fil> --input <inndata> --report <rapport>`.
   Rapporten har per kurs `people` (navn → e-post → utfall) og `unresolved` (navn uten eksakt treff, med kandidater). Skriptet
   nekter filer inne i repoet.
4. **Produkteier godkjenner** rapporten: e-postene i `people`, og hva som skal gjøres med `unresolved`. Rett navnet i inndata, eller
   bytt det ut med personens e-postadresse (en verdi med `@` matches eksakt på e-post; brukes når to kontoer har samme navn), og kjør
   prøvekjøringen på nytt.
5. **Skriving, om kvelden og først når app og worker kjører 2.149.0 eller nyere:**
   `node scripts/maintenance/registerExternalCompletions.mjs --auth <fil> --write --approved <godkjent rapport> --report <resultat>`.
   Bare `would_create` sendes; plattformen sjekker alt på nytt. `busy`/`not_processed` → kjør samme kommando igjen (idempotent).
   Skriptet nekter når den godkjente rapporten og innloggingen gjelder ulike miljøer (stage har prods id-er med andre navn). Avbrytes
   det midt i, skrives rapporten over det som ble gjort (`incomplete`).
6. Slett inndata og rapporter når jobben er ferdig.

⚠️ Etter første registrering i prod: ikke rull tilbake til en versjon før 2.149.0. Gammel kode viser registrerte bevis med
registreringsdagen som fullføringsdato. Rett framover.

### Prod → stage-kopi: nøytraliser e-post som venter (#1142)

En full kopi av prod tar med e-post som venter: rader i `CourseAssignmentNotice` (nye kurs) og `CourseVersionNotice` (ny
hovedversjon), og hendelser i outboxen. Startes stage på kopien uten dette steget, kan stage sende samme e-post en gang
til, til ekte mottakere. Tabellene skal være med i kopien (uten `CourseAssignmentNotice` ville alle i stage fått e-post om
alle kurs).

Rekkefølgen:

1. Kopier og pseudonymiser databasen som før (tøm `OutboxEvent`, merk ventende `AssessmentJob` som `FAILED`).
2. **Kjør migreringene mot KOPIEN** (`npx prisma migrate deploy` med `DATABASE_URL` mot kopien). Prod ligger ofte bak stage,
   og skriptet bruker kolonner fra stage-versjonen (fra 2.151.0 `settledAt`). Uten migreringene krasjer det.
3. **Før stage startes på kopien**, kjør skriptet mot KOPIEN. I én transaksjon setter det ventende rader om nye kurs og
   par prod-jobben ennå ikke hadde sett, til `baseline`, ventende rader om ny hovedversjon til `skipped`, og outbox-hendelser
   som sender e-post og ikke er levert, til `failed` (`reason`/`lastError` = `copied_from_prod`).
4. Start stage.

```powershell
$env:DATABASE_URL = "<adressen til KOPIEN>"
$env:CONFIRM_STAGE_COPY = "<databasenavnet i adressen over>"
npm run stage-copy:neutralize-email
```

eller i Git Bash: `CONFIRM_STAGE_COPY=<databasenavnet> npx dotenv -e .env.<stage-kopi> -- npm run stage-copy:neutralize-email`.

⚠️ **Skriptet skal aldri kjøres mot prod**: der ville det sette ekte e-post som venter, til `baseline`, `skipped` og
`failed`, og den ville aldri bli sendt. Sperren (`scripts/maintenance/stageCopyGuard.ts`) kjører før noe skrives: den nekter
alltid et vertsnavn som inneholder `-prd-` eller `prod`, også med bekreftelse, krever at vertsnavnet viser stage-serveren
(`-stg-`), og krever at `CONFIRM_STAGE_COPY` er lik databasenavnet i `DATABASE_URL`. Kjør det derfor mot kopien på
stage-serveren etter gjenopprettingen, ikke mot en lokal kopi: tunnel, IP-adresse og alias nektes, fordi de kunne pekt mot
prod uten å vise det. Meldingen skriver aldri ut passordet eller adressen. Utskriften ved suksess er én linje
`stage_copy_email_neutralized` med antallet i hvert steg. Kjørt to ganger gir andre runde 0 overalt, bortsett fra
`settledNow` (#1146), som setter `settledAt` = nå på alle rader i sluttstatus hver gang.

**Slettefristen for arkivert innhold følger med kopien (#1152).** `PlatformConfig` er med i kopien, og med den raden
`archived_content_retention_floor`: dagen slettefristen kom i PROD. Migreringen i steg 2 rører den ikke (`ON CONFLICT DO NOTHING`).
Stage regner da fristen fra prods dag, og sletter tidligst når prod ville gjort det, og kanskje med en gang etter kopien (prod
kan ha hatt regelen lenger enn stage). Det er ufarlig: det er samme innhold, og prod ville slettet det samme. Vil man se lista
over arkiverte uten slettinger på stage en stund, sett raden til kopieringstidspunktet (ISO 8601 i UTC, f.eks.
`2026-12-01T09:00:00.000Z`) før stage startes. Slettes raden, sletter jobben ingenting og listene viser ingen dato.

### Kurs lagt inn igjen: hvor mange får e-post (#1146)

`npm run maint:count-readded-assignment-notices` teller hvor mange som får e-post om et kurs som er lagt inn igjen, første
gang jobben går etter utrullingen av 2.151.0. Skriptet bruker samme spørring som jobben, bare leser (`READ ONLY`), og skriver
ut kurs og antall, ingen navn. Før migreringen regner det `settledAt` som migreringen gjør det. Etter migreringen:
`-- --after-migration`. Kjør det mot prod før utrulling, og vis tallet til produkteier (`doc/design/PLAN_1146.md`, punkt 6).

### Lest seksjon på tvers av kurs: hvor mange kursbevis (#1156)

`npm run maint:count-section-read-certificates` teller, per publisert kurs med seksjoner, hvor mange kursbevis som utstedes når
lesinger begynner å telle i alle kurs med seksjonen (`doc/design/PLAN_1156_LEST_PA_TVERS.md`, «Utrulling»). Kjør det mot prod FØR
utrulling og vis tallet til produkteier:

```powershell
# DATABASE_URL til prod i miljøet (samme som for de andre telleskriptene), så:
npm run maint:count-section-read-certificates
```

Skriptet åpner tilkoblingen med `default_transaction_read_only=on` og stopper hvis den ikke er skrivebeskyttet. Det skriver kurs-id,
tittel, tilgang og antall, ingen navn, e-postadresser eller bruker-id-er. Det virker før migreringen. Feltene: `today` (oppfyller
kravet med dagens regel, får beviset uansett neste gang), `newRule` (med den nye regelen, bare i kurs deltakeren ser), `added`
(forskjellen), `notVisible` (ville fått bevis om lesinger talte også i kurs deltakeren ikke ser; holdes tilbake), og
`coursesGoingFromZeroHolders` (kurs som går fra null til flere bevisinnehavere for nåværende hovedversjon: de får e-post ved neste
hovedversjon, og «kurs fullført» dateres utrullingsdagen i aktiviteten).

**Tilbakerulling etter #1156:** migreringen gjør `CourseSectionRead.courseId` valgfri, og et kurs som slettes, lar lesingene stå uten
kurs. Gammel kode leser feltet som påkrevd. Før koden rulles tilbake: slett radene uten kurs, eller gi dem et kurs
(`DELETE FROM "CourseSectionRead" WHERE "courseId" IS NULL` mister lesingene i de andre kursene; tell dem først).

### Den ukentlige e-posten fra båten (#1139)

Planen: `doc/design/PLAN_1139.md`. To innstillinger på WORKEREN, i Bicep og i GitHub-miljøet (`doc/AZURE_ENVIRONMENTS.md`):
`WEEKLY_EMAIL_ENABLED` (av som standard) og `WEEKLY_EMAIL_RECIPIENTS` (tom = ingen, `*` = alle, ellers adresser skilt med komma).

**Slå den på:**
1. Rull ut. Vent til appen OG workeren viser samme nye versjon på `/version` (sammenlign workerens `startedAt`).
2. Sett `WEEKLY_EMAIL_RECIPIENTS` til produkteiers adresse og `WEEKLY_EMAIL_ENABLED=true` i GitHub-miljøet, og kjør en
   infrastrukturutrulling (eller sett dem på workeren og start den på nytt). Første mandag: bare produkteier får den.
3. Når produkteier har godkjent e-posten: `WEEKLY_EMAIL_RECIPIENTS=*`. **Stage beholder lista for godt.**

**Se e-posten før mandag:** en administrator kan sende ukens e-post til seg selv med en gang: `/admin-platform`, kortet «Ukentlig
e-post fra båten», «Send til meg nå» (2.153.0). Lager ingen rad, så mandagens utsending går som før.

**Kontroll:** `weeklyDigestMonitor` i workerens helsesvar, med `lastSummary` (`weekKey`, `inWindow`, `queued`,
`nothingOutstanding`, `notReached`). Første 15 minutter etter oppstart står det `startup_grace`. Jobben lager rader mandag
07:00–12:00 Oslo; utsendingen spres med høyst 5 i timen (sendekvoten er 10 i timen for hele abonnementet), så 60 mottakere er
ute i løpet av mandagen. En rad som ikke er sendt før tirsdag 17:00 Oslo, hoppes over (`too_late`).

**Nødstopp:** `WEEKLY_EMAIL_ENABLED=false` på workeren. Behandleren hopper da over det som står i kø (`disabled`).
`PARTICIPANT_NOTIFICATION_CHANNEL=disabled` stopper all e-post.

**Prod → stage-kopi:** `npm run stage-copy:neutralize-email` gjør også ventende ukentlige e-poster `skipped` og lager
`skipped`-rader for uka for alle nåbare (`weeklyDigestsPendingSkipped`, `weeklyDigestsWeekSkipped` i utskriften).

### Slettejobben for arkivert innhold (#1152 4c)

Planen: `doc/design/PLAN_1148_ARKIVERING_OG_SLETTING.md`, «Byggenotat for 4c». Workeren sletter arkiverte kurs, moduler og seksjoner
når fristen er nådd: seks kalendermåneder etter det seneste av `archivedAt` og overgangstidspunktet (`PlatformConfig`-raden
`archived_content_retention_floor`, skrevet 14.11.2026 i begge miljøer). **Ingenting kan slettes før 14.05.2027.** Den sletter bare
mellom 02:00 og 05:00 norsk tid, ett element per transaksjon, kurs først, og bare det vaktene i «Slett» slipper gjennom. Datoen
lista viser under «Arkiverte», er datoen jobben bruker.

**I april 2027, i stage og prod: se over lista.** Logg inn som administrator og velg «Arkiverte» i kurslista, modulbiblioteket og
seksjonslista. Hver rad viser «Slettes <dato>» eller «Beholdes: <grunn>», regnet ut av den samme koden som jobben bruker. Listene viser alt
arkivert innhold, også andres. Dette krever ingen tilgang til databasen. Noe som ikke skal slettes, gjenopprettes før datoen. Er det tvil
om mer enn enkelte rader, brukes nødstoppen under.

**Skriptet gir det samme samlet, med antall.** Det trenger en tilkobling til databasen i miljøet. Bare lesing (tilkoblingen nekter skriving):

```
dotenv -e .env.<env> -- tsx scripts/maintenance/archived-retention-preview.ts --as-of 2027-05-20
```

Den lister hva jobben ville slettet natten `--as-of`, hva den beholder og hvorfor. Den vurderer dagens historikk. `--json` gir radene.

**Kontroll:** `archivedContentRetentionMonitor` i workerens helsesvar, med `lastSummary`:
- `skipped`: `startup_grace`, `outside_window`, `stopped` eller `floor_unavailable`;
- ellers `candidates`, `deleted` per type, `kept`, `notDue`, `gone`, `failed` og `stoppedBy`.

`kept` teller det runden vurderte. Et element som beholdes, vurderes én gang per natt, så senere runder samme natt viser 0. `failed` er
alt som ikke er et svar fra vaktene: driftsfeil og uventede feil. Det som feilet, prøves igjen i neste runde, etter alt det andre (#1186).

Revisjonsloggen har `course_deleted`, `module_deleted` og `section_deleted` med `source: "retention"`. «Beholdes» står som
`retention_kept` én gang per element etter siste arkivering.

Overvåkeren gjør aldri workeren usunn fordi en runde feilet. En runde som er ferdig, også med feil, teller som fremdrift. Feilen står i
`lastError`.

**Nødstopp, uten utrulling og uten omstart:** `PUT /api/admin/platform/archived-content-purge` med `{ "enabled": false }`
(administrator). Raden leses før hvert element. En runde som pågår, stopper før neste sletting
(`stoppedBy: "purge_disabled"`), og nye runder gjør ingenting (`skipped: "stopped"`). `{ "enabled": true }` slår jobben på igjen, og `GET` viser
tilstanden. Begge skrives i revisjonsloggen (`archived_content_purge_toggled`). Stoppen er en rad i databasen, ikke en
appinnstilling, så en infrastrukturutrulling skriver den ikke over. En prod → stage-kopi tar med prods rad.

**«Beholdes» i revisjonsloggen** viser grunnen første gang. Endrer grunnen seg senere, for eksempel når kurset en modul lå i
blir slettet og modulen så holdes av egne besvarelser, står den første grunnen der. Hendelsen er bare historikk. Dagens grunn står i
lista under «Arkiverte».

**Kjent:** bildefilene til en slettet seksjon ryddes mot workerens disk. Workeren har ikke blob-endepunktet, så filene i Azure blir
liggende. Det er som før, og logges.

## Seed Behavior

### Bootstrap seed

File:
- `scripts/runtime/bootstrapSeed.mjs`

This seed is:
- idempotent
- intended for non-production environments
- gated by `BOOTSTRAP_SEED=true`
- **not invoked by normal startup** — must be run explicitly

Explicit invocation:

```bash
BOOTSTRAP_SEED=true node scripts/runtime/bootstrapSeed.mjs
```

or via npm script:

```bash
BOOTSTRAP_SEED=true npm run bootstrap:seed
```

Current Azure expectation:
- staging may run bootstrap seed as an explicit deploy/init step
- production should not

### Full local/test seed

Examples:

```bash
npm run postgres:app:seed
npm run postgres:test:seed
```

or

```bash
tsx prisma/seed.ts
```

## Assessment Job Processing

Core files:
- `src/modules/assessment/AssessmentWorker.ts`
- `src/modules/assessment/AssessmentJobRunner.ts`
- `src/modules/assessment/staleLockScanner.ts`

Assessment job statuses:
- `PENDING`
- `RUNNING`
- `SUCCEEDED`
- `FAILED`

Current processing cycle:
1. scan for expired running jobs and reset/fail them
2. emit alerts for long-running stuck jobs
3. find next runnable `PENDING` job
4. attempt to lock it with:
   - `lockedAt`
   - `lockedBy`
   - `leaseExpiresAt`
5. run assessment
6. mark job `SUCCEEDED`
7. on failure, either:
   - return job to `PENDING` with delay
   - mark job `FAILED` if max attempts are exhausted

Relevant env vars:

| Var | Default | Meaning |
|---|---|---|
| `ASSESSMENT_JOB_POLL_INTERVAL_MS` | `4000` | Worker poll interval |
| `ASSESSMENT_JOB_MAX_ATTEMPTS` | `6` | Retry ceiling. Raised from 3 in #953 — three attempts 30 s apart gave a total window under one minute, too tight to survive an LLM outage. |
| `ASSESSMENT_JOB_RETRY_BASE_MS` | `60000` | First wait between retries; doubles each attempt (1+2+4+8+16 = 31 min over six attempts). |
| `ASSESSMENT_JOB_RETRY_CAP_MS` | `1800000` | Ceiling on a single wait. |
| `ASSESSMENT_FAILED_ALERT_THRESHOLD` | `3` | Stuck assessments before an e-mail goes to the addresses under «Driftsvarsler» in the platform settings (#953, #1222). One is a single case; the pile-up is the signal. |
| `ASSESSMENT_FAILED_ALERT_COOLDOWN_MS` | `86400000` | Minimum gap between those e-mails. ⚠️ Raise this during a known outage — without a cap every failing submission would mail every recipient, and a filtered alert is worse than none. Persisted in `PlatformConfig`, so it survives a worker restart. |
| `ASSESSMENT_JOB_LEASE_DURATION_MS` | `300000` | Lease duration before a running job is considered stale |
| `ASSESSMENT_JOB_STUCK_THRESHOLD_MS` | `600000` | Threshold for emitting stuck-job alerts |

## Stale-Lock Recovery

Stale-lock recovery is implemented now.

What happens:
- before processing each job cycle, the worker calls `scanAndResetStaleJobs()`
- jobs whose lease has expired are reset automatically
- if attempts are exhausted, the stale job is marked `FAILED` instead of being re-queued

Observed signals:
- `assessment_job_stale_lock_detected`
- audit events:
  - `assessment_job_stale_lock_reset`
  - `assessment_job_stale_lock_failed`

This means stale `RUNNING` jobs do not normally require immediate manual SQL intervention anymore.

### Manual intervention still needed when

- the same jobs repeatedly go stale
- a job reaches `FAILED` and should be retried after a fix
- a deeper worker/LLM bug is causing repeated lease expiry

Useful SQL:

```sql
SELECT id, "submissionId", status, attempts, "lockedAt", "leaseExpiresAt", "errorMessage"
FROM "AssessmentJob"
WHERE status IN ('PENDING', 'RUNNING', 'FAILED')
ORDER BY "updatedAt" DESC;
```

Re-queue a failed job only after understanding the failure cause:

```sql
UPDATE "AssessmentJob"
SET status = 'PENDING',
    "availableAt" = NOW(),
    "lockedAt" = NULL,
    "lockedBy" = NULL,
    "leaseExpiresAt" = NULL
WHERE id = '<job-id>';
```

## Stuck-Job Alerts

Stuck-job alerts are also implemented.

What they do:
- `alertOnStuckJobs()` scans for jobs running beyond `ASSESSMENT_JOB_STUCK_THRESHOLD_MS`
- each stuck job emits an error-level `assessment_job_stuck_alert`

This is an operational warning, not automatic remediation.
Auto-remediation is handled by stale-lock reset once the lease expires.

Interpretation:
- `assessment_job_stuck_alert` means a worker run is taking unusually long
- repeated alerts for the same job usually indicate:
  - LLM timeouts
  - process stalls
  - unhandled runtime bugs

## Appeal SLA Monitor

Core files:
- `src/modules/appeal/AppealSlaMonitor.ts`
- `src/modules/appeal/appealSlaMonitorService.ts`

What it does:
- runs on the worker role
- scans appeals in `OPEN` and `IN_REVIEW`
- emits queue posture and overdue signals

Relevant env vars:

| Var | Default | Meaning |
|---|---|---|
| `APPEAL_SLA_MONITOR_INTERVAL_MS` | `600000` | Monitor interval |
| `APPEAL_OVERDUE_ALERT_THRESHOLD` | `1` | Threshold for overdue alerting |

Observed signals:
- `appeal_sla_backlog`
- `appeal_overdue_detected`

## Common Failure Modes

### Web app fails during startup

Symptoms:
- App Service restart loop
- `/healthz` unavailable
- startup logs stop before "Starting application runtime..."

Check:
1. migration error output from `startup.mjs`
2. database connectivity
3. whether built artifact contains `dist/src/index.js`
4. whether production accidentally has `PRISMA_RUNTIME_ALLOW_DB_PUSH_FALLBACK=true`

### Worker app is alive but queue does not drain

Symptoms:
- worker process heartbeat is healthy
- `assessment_queue_backlog` keeps rising
- no recent `SUCCEEDED` jobs

Check:
1. `llm_evaluation_failed` events
2. `assessment_job_stuck_alert` events
3. repeated stale-lock detection for same submissions
4. whether worker app is running the intended artifact and env vars

### Repeated stale-lock resets

Symptoms:
- many `assessment_job_stale_lock_detected`
- same submission cycles between `RUNNING` and retry/failure

Check:
1. downstream LLM/API failures
2. process crashes or unhandled errors
3. whether lease duration is too short for the current workload

### Appeal monitor alerts

Symptoms:
- `appeal_overdue_detected`
- high `openAppeals` / `inReviewAppeals` backlog in logs

Check:
1. whether handler capacity is sufficient
2. whether appeal ownership is clear
3. whether queue is moving from `OPEN` to `IN_REVIEW` and `RESOLVED`

### Database connections are used up

Symptoms (#1219, 2026-12-27):
- `remaining connection slots are reserved for roles with the SUPERUSER attribute` in the web or worker log
- web `/healthz` returns 503, while `/version` returns 200
- alert `db-connections-missing` (Azure has not measured the connections for 30 minutes) or `db-connections-high`

The app can use 35 connections, not 50: 15 are reserved. Normal use is 24–28.

Check who holds them before blaming the app or a deploy:
1. Query `pg_stat_activity`, grouped by `usename`. If nobody can log in, stop the worker first. That frees up to ten connections.
2. If `azuresu` (Azure's own user) holds most of them, the app is not the cause, and rolling back does not help.

Recovery:
1. Stop the worker. Web usually recovers within a minute. Waiting assessments and e-mails stay in the database.
2. `az postgres flexible-server restart`. On 2026-12-27 it failed three times with `InternalServerError`.
3. If restart fails: `az postgres flexible-server stop`, wait for `Stopped`, then `start`. This took five minutes. Web is down meanwhile.
   Check Azure Service Health first; a server can get stuck while it stops.
4. Start the worker. Check `/healthz` on web and worker, and that `active_connections` is measured again.

### Participant notification problems

Signals:
- `participant_notification_sent`
- `participant_notification_failed`
- `participant_notification_pipeline_failed`

Check:
1. `PARTICIPANT_NOTIFICATION_CHANNEL`
2. webhook configuration if channel is `webhook`
3. ACS configuration if channel is `acs_email`

### PG deploy hits `ServerIsBusy` or every deploy updates the server

Symptoms:
- `az deployment group create` fails with `ServerIsBusy` on `Microsoft.DBforPostgreSQL/flexibleServers`, or
- every routine deploy logs `Forcing ARM PostgreSQL server update` even when the server properties have not changed

Check (see `doc/AZURE_ENVIRONMENTS.md` → "Deploy mechanics" for the underlying logic):
1. Deploy log: did the PG pre-flight (#411) actually run? Look for `PostgreSQL server properties match desired state - skipping ARM server update.` If absent, the pre-flight skipped — usually because `$existingPgServer` did not resolve (RG empty / fresh deploy / different env-code prefix).
2. Deploy log: what did the credential guard (#410) say? Look for the `Credential-drift check (#410): …` line and the `kvRead=` tag:
   - `kvRead=secret-read` + "skip is safe" → ordinary unchanged deploy; the server update *was* skipped.
   - `kvRead=secret-read` + "DIFFERS … password rotation intended" → the deploy SP read the secret and a rotation is in progress; PG update is expected.
   - `kvRead=secret-read-failed` / `secret-unparseable` / `kv-name-unresolved` → the deploy SP cannot read DATABASE-URL; guard forces the update conservatively. Expected once after a fresh env recreate (#470 grant doesn't exist yet, self-heals on next deploy). If it recurs every deploy, verify the env's `DEPLOY_PRINCIPAL_ID` GitHub variable is set to the deploy SP objectId (staging `<STAGING_DEPLOY_SP_OBJECT_ID>`, production `<DEPLOY_SP_OBJECT_ID>`) and that `Microsoft.Authorization/roleAssignments` for the SP on `DATABASE-URL` was actually created — `az rest` GET at `…/vaults/<kv>/secrets/DATABASE-URL/providers/Microsoft.Authorization/roleAssignments?$filter=atScope()`.

## Correlation IDs

Correlation IDs are attached by:
- `src/middleware/requestObservability.ts`

Behavior:
- request header `x-correlation-id` is propagated when present
- otherwise a UUID is generated
- response always includes `x-correlation-id`
- request completion logs include the correlation ID
- unhandled errors include the correlation ID in `unhandled_error`

Use the correlation ID to reconstruct a request path in logs before jumping to deeper incident hypotheses.

## Operational First Response

1. Confirm whether the problem is on the web side, worker side, or both.
2. Check latest deploy and startup logs.
3. Check `/healthz` and `/version` on the web app.
4. Inspect recent worker signals:
   - `assessment_queue_backlog`
   - `assessment_job_stuck_alert`
   - `assessment_job_stale_lock_detected`
   - `llm_evaluation_failed`
   - `appeal_overdue_detected`
5. Use correlation IDs for request-scoped failures.
6. If participant-impacting, capture:
   - affected module
   - affected submission IDs
   - queue status
   - whether decisions were written
7. Add or update the incident entry in [INCIDENTS.md](INCIDENTS.md).

## Manual Verification Checklist

After a deploy or recovery step:
1. Verify web `/healthz`.
2. Verify web `/version`.
3. Verify worker process is emitting fresh logs.
4. Submit or re-check one known assessment flow if relevant.
5. Confirm queue backlog is stable or decreasing.
6. Confirm no repeated stale-lock or stuck-job alerts remain unexplained.
