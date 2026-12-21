# Azure Environments Runbook

## ⚠️ CRITICAL: PRODUCTION AND STAGING USE DIFFERENT AZURE TENANTS

**DO NOT run `az` CLI commands against production resources without first switching to the production subscription. The local CLI defaults to the staging tenant. Querying without switching gives empty or wrong results and will mislead you.**

| Environment | Azure Tenant ID | Subscription ID | Subscription Name |
|-------------|-----------------|-----------------|-------------------|
| **staging** | `<STAGING_TENANT_ID>` | `<STAGING_SUBSCRIPTION_ID>` | Betale for forbruk |
| **production** | `<PROD_TENANT_ID>` | `<PROD_SUBSCRIPTION_ID>` | <PROD_SUBSCRIPTION_NAME> |

Switch before querying production:
```bash
az account set --subscription <PROD_SUBSCRIPTION_ID>
# ... az commands ...
az account set --subscription <STAGING_SUBSCRIPTION_ID>  # back to staging
```

Verify current tenant: `az account show --query "{subscription:id,tenantId:tenantId}" -o table`

Also see `CLAUDE.md` at the repo root for the full context on this — including the ACS email provisioning delay (20–40 min) that can look like a hang.

## Scope
Automated provisioning and deployment for:
- `staging`
- `production`

Each environment must use a dedicated resource group and be deployable via CI/CD.

## Staging is passive in Azure (since 2026-11-22)

The staging **app layer** was removed to save cost: the three App Services, the B1 plan, the PostgreSQL server, the
log and metric alerts and the two availability tests. Before that, staging cost about 570 kr a month: availability
tests 208, PostgreSQL 174, plan 121, log alerts 54, OpenAI ~10. What remains in the staging resource group is used by
the self-hosted stage and costs about 10 kr a month: Blob Storage (`course-assets`, through an app registration with
Storage Blob Data Contributor on that container only), Azure OpenAI, ACS e-mail, Key Vault, Log Analytics and the
action group.

- Stage itself runs on a self-hosted server. Its address and access are only in `doc/ENVIRONMENTS.local.md`.
- **Every prod deploy passes `skip_staging=true`** to `deploy-app.yml` or `deploy-azure.yml`. Without it,
  `deploy-app.yml` fails in the stage job and skips prod, and `deploy-azure.yml` recreates the Azure stage.
- The staging Bicep what-if on PRs still runs against the resource group; it now shows the app layer as new resources.
- To bring the Azure stage back: `activate-staging-app-layer` (not tried since; the database starts empty).

## Artifacts
- Infrastructure template: `infra/azure/main.bicep`
- Deployment script: `scripts/azure/deploy-environment.ps1`
- App-layer deactivation script: `scripts/azure/deactivate-app-layer.ps1`
- PostgreSQL compute state script: `scripts/azure/set-postgres-compute-state.ps1`
- Cost guardrails script: `scripts/azure/configure-cost-guardrails.ps1`
- CI/CD workflow: `.github/workflows/deploy-azure.yml`
- App-layer activation workflow: `.github/workflows/activate-staging-app-layer.yml`
- App-layer deactivation workflow: `.github/workflows/deactivate-staging-app-layer.yml`
- Observability runbook: `doc/OBSERVABILITY_RUNBOOK.md`
- Restore runbook: `doc/PRODUCTION_RESTORE_RUNBOOK.md`
- Logical export runbook: `doc/PRODUCTION_LOGICAL_EXPORT_RUNBOOK.md`
- Environment variable templates:
- `.azure/environments/staging.env.example`
- `.azure/environments/production.env.example`

## Architecture (cost-optimized baseline)
- Azure App Service Linux (Node 22) on small SKU (`B1` default).
- Azure Database for PostgreSQL Flexible Server as the runtime datastore.
- Workspace-based Application Insights + Log Analytics workspace.
- Azure Monitor alerts baseline:
- latency metric alert (App Service)
- LLM failure log alert
- assessment queue backlog log alert
- appeal overdue escalation log alert
- Single-instance non-critical app tier with one managed PostgreSQL server per environment.
- App startup runs `scripts/runtime/startup.mjs`, which prefers `prisma migrate deploy` against the injected `DATABASE_URL`.

Current baseline note:
- Azure runtime uses password-based PostgreSQL authentication wired from GitHub Environment secrets into App Service settings.
- Non-production environments may temporarily allow a `prisma db push` compatibility fallback while already-provisioned databases are converged onto the new PostgreSQL migration baseline.
- Microsoft Entra database authentication is still a follow-up hardening step, not part of the current automated baseline.
- Production backup and recovery target architecture is documented in `doc/design/PRODUCTION_POSTGRES_BACKUP_AND_RECOVERY.md`.
- Current production decision: prioritize backup/recovery hardening ahead of PostgreSQL HA; HA is intentionally deferred while the service remains a non-critical internal application.
- Current production PostgreSQL profile should be represented explicitly in environment variables/IaC rather than portal-only drift.
- Production Azure Backup vault is now codified in `infra/azure/backup-vault.bicep` and deployed to the isolated resource group `rg-a2-assessment-backup` (separate from `<PROD_RESOURCE_GROUP>` so it survives app infra teardown). The vault uses a daily backup policy (`P1D`) with 3-month retention and `LocallyRedundant` storage.
- Current production logical pre-change exports use storage account `a2prdrestorehea5kl` and container `logical-exports`; this is an operator-run fallback path, not an automatic backup layer.
- `PROCESS_ROLE`, `PORT`, and `DATABASE_URL` are platform-managed at deploy/runtime and are not expected as user-managed GitHub Environment variables.

## Environment separation
- Staging resource group example: `<STAGING_RESOURCE_GROUP>`
- Production resource group example: `<PROD_RESOURCE_GROUP>`
- Production backup vault resource group: `rg-a2-assessment-backup` (persistent; not torn down with app infra)
- No shared resource group between environments.

## GitHub setup requirements
Create GitHub Environments:
- `staging`
- `production` (configure required reviewers for manual approval)

For each environment, define variables/secrets used by workflow:
- Secrets:
- `AZURE_CLIENT_ID`
- `AZURE_TENANT_ID`
- `AZURE_SUBSCRIPTION_ID`
- `POSTGRES_ADMIN_PASSWORD`
- `PARTICIPANT_NOTIFICATION_WEBHOOK_URL` (optional; required when channel=`webhook`)
- `AZURE_OPENAI_API_KEY` (required when `LLM_MODE=azure_openai`)
- Variables:
- `AZURE_LOCATION`
- `AZURE_RESOURCE_GROUP`
- `AZURE_APP_NAME_PREFIX`
- `AZURE_APP_SERVICE_SKU`
- `AZURE_COST_CENTER`
- `AZURE_OWNER`
- `POSTGRES_ADMIN_USERNAME` (optional, default `a2platformadmin`)
- `POSTGRES_DATABASE_NAME` (optional, default `a2assessment`)
- `POSTGRES_VERSION` (optional, default `16`)
- `POSTGRES_SKU_NAME` (optional, default `Standard_B1ms`)
- `POSTGRES_SKU_TIER` (optional, `Burstable` | `GeneralPurpose` | `MemoryOptimized`, default `Burstable`)
- `POSTGRES_STORAGE_SIZE_GB` (optional, default `32`)
- `POSTGRES_BACKUP_RETENTION_DAYS` (optional, default `7`)
- `POSTGRES_GEO_REDUNDANT_BACKUP` (optional, `Disabled` | `Enabled`, default `Disabled`)
- `POSTGRES_HIGH_AVAILABILITY_MODE` (optional, `Disabled` | `SameZone` | `ZoneRedundant`, default `Disabled`)
- `AUTH_MODE`
- `ENTRA_TENANT_ID`
- `ENTRA_CLIENT_ID`
- `ENTRA_AUDIENCE`
- `ENTRA_SYNC_GROUP_ROLES`
- `ENTRA_GROUP_ROLE_MAP_JSON`
- `LLM_MODE`
- `LLM_STUB_MODEL_NAME`
- `AZURE_OPENAI_ENDPOINT`
- `AZURE_OPENAI_DEPLOYMENT` (base deployment — used by both authoring and assessment if specific ones are not set)
- `AZURE_OPENAI_AUTHORING_DEPLOYMENT` (optional — overrides `AZURE_OPENAI_DEPLOYMENT` for module-draft and MCQ generation)
- `AZURE_OPENAI_ASSESSMENT_DEPLOYMENT` (optional — overrides `AZURE_OPENAI_DEPLOYMENT` for practical assessment scoring)
- `AZURE_OPENAI_API_VERSION` (optional, default `2024-10-21`)
- `AZURE_OPENAI_TIMEOUT_MS` (optional, default `120000`)
- `AZURE_OPENAI_TEMPERATURE` (optional, default `0` — base temperature, used as assessment fallback)
- `AZURE_OPENAI_AUTHORING_TEMPERATURE` (optional, default `0.4` — creative temperature for content generation)
- `AZURE_OPENAI_ASSESSMENT_TEMPERATURE` (optional, default: falls back to `AZURE_OPENAI_TEMPERATURE`)
- `AZURE_OPENAI_MAX_TOKENS` (optional, default `1200`)
- `AZURE_OPENAI_TOKEN_LIMIT_PARAMETER` (optional, `max_tokens` | `max_completion_tokens` | `auto`, default `auto`)
- `DEFAULT_LOCALE` (optional, default `en-GB`)
- `ASSESSMENT_JOB_POLL_INTERVAL_MS`
- `ASSESSMENT_JOB_MAX_ATTEMPTS`
- `ASSESSMENT_JOB_LEASE_DURATION_MS` (optional, default `300000`)
- `ASSESSMENT_JOB_STUCK_THRESHOLD_MS` (optional, default `600000`)
- `APPEAL_FIRST_RESPONSE_SLA_HOURS` (optional, default `24`)
- `APPEAL_RESOLUTION_SLA_HOURS` (optional, default `72`)
- `APPEAL_AT_RISK_RATIO` (optional, default `0.75`)
- `OBSERVABILITY_ALERT_EMAIL` (optional)
- `QUEUE_BACKLOG_ALERT_THRESHOLD` (optional, default `5`)
- `LATENCY_ALERT_THRESHOLD_SECONDS` (optional, default `3`)
- `APPEAL_OVERDUE_ALERT_THRESHOLD` (optional, default `1`)
- `APPEAL_SLA_MONITOR_INTERVAL_MS` (optional, default `600000`)
- `PARTICIPANT_NOTIFICATION_CHANNEL` (optional, `disabled` | `log` | `webhook` | `acs_email`, default `log`)
- `PARTICIPANT_NOTIFICATION_WEBHOOK_TIMEOUT_MS` (optional, default `5000`)
- `ACS_EMAIL_SENDER_DISPLAY_NAME` (optional, default `A-2 læringsplattform`; used when `PARTICIPANT_NOTIFICATION_CHANNEL=acs_email`)
- `PUBLIC_APP_BASE_URL` (optional, default empty; the platform's own https address. Turns on the link in e-mails, and empty means e-mails go without one. Set it as a GitHub Actions variable for the environment: an infra deploy writes it to both the app and the worker, and overwrites a value set by hand)
- `PARTICIPANT_CONSOLE_CONFIG_FILE` (optional, default `config/participant-console.json`)
- `PARTICIPANT_CONSOLE_DEBUG_MODE` (optional, `auto` | `true` | `false`, default `auto`)
- `PARTICIPANT_COURSE_ONLY` (optional, `true` | `false`, default `true`) — når `true` når deltakere moduler KUN gjennom kurs; den frittstående modul-lista og -innleveringen er gated av (SMO/ADMIN unntatt). Sett `false` for å gjenåpne frittstående modul-tilgang for deltakere.
- `BUDGET_CONTACT_EMAIL`
- `MONTHLY_BUDGET_AMOUNT`

Worker-only settings that are **not** in the Bicep template yet (set by hand on the worker App Service; an infra
deploy rewrites the worker's app settings and removes them):
- `COURSE_MAJOR_EMAIL_ENABLED` (#934 slice 4b, `true` | `false`, default `false`) — the job that e-mails participants
  when a course gets a new major version. The rows are created regardless; while it is off they wait, and nothing of
  type `course_major_version_notification` is put in the outbox. Turn it on only after the web app AND the worker both
  report the new version on `/version`. Needs `PARTICIPANT_NOTIFICATION_CHANNEL` to be on.
- `COURSE_MAJOR_EMAIL_INTERVAL_MS` (optional, default `60000`) — how often the job runs; each run queues at most 20
  e-mails, three seconds apart.
- `COURSE_MAJOR_EMAIL_DELAY_MS` (optional, default `3600000`, #1201) — how long the e-mail about a new major version
  waits after the publish, so a major version published by mistake can be undone before anyone is e-mailed. The same
  value is the time limit for the undo itself (2.222.0): the web app reads it for the limit, the worker for the send. Not a
  switch and not in Bicep; it exists for the tests. If set, set it on BOTH the web app and the worker.

Worker settings for the weekly e-mail from the boat (#1139, `doc/design/PLAN_1139.md`). They ARE in the Bicep template and come
from the GitHub Environment variables of the same name, so an infra deploy keeps them:
- `WEEKLY_EMAIL_ENABLED` (`true` | `false`, default `false`) — the job (Monday 07:00–12:00 Oslo) and the outbox handler. Turn it on
  only after the web app AND the worker both report the new version on `/version`. Turning it off is the emergency stop: the
  handler skips what is queued (`disabled`). Needs `PARTICIPANT_NOTIFICATION_CHANNEL` to be on.
- `WEEKLY_EMAIL_RECIPIENTS` (default empty) — who gets it: e-mail addresses separated by commas, or `*` for everyone. Empty
  means NOBODY. Matched without case against `User.email`. Stage keeps a list for good; prod starts with the product owner only.
  The pace is at most 5 e-mails an hour (the ACS quota on the Azure-managed domain is 10 an hour for the whole subscription).

Do not set these manually in GitHub Environment variables:
- `PROCESS_ROLE` - injected separately for web and worker apps
- `PORT` - provided by App Service
- `DATABASE_URL` - composed and injected by the deployment
- `AZURE_COMMUNICATION_SERVICES_CONNECTION_STRING` / `ACS_EMAIL_SENDER` - provisioned and injected automatically when ACS email notifications are enabled

## One-time SP bootstrap (before first deploy of a new environment)

Before the first deploy of a new environment, OR after the resource group is deleted
and recreated, run the bootstrap script from an account with `Owner` on the target
subscription. The script is idempotent — running it again on a fully-bootstrapped
environment is a no-op.

```powershell
./scripts/azure/bootstrap-sp-permissions.ps1 `
  -SubscriptionId <PROD_SUBSCRIPTION_ID> `
  -ResourceGroupName <PROD_RESOURCE_GROUP> `
  -BackupResourceGroupName rg-a2-assessment-backup `
  -ServicePrincipalObjectId <DEPLOY_SP_OBJECT_ID> `
  -TenantId <PROD_TENANT_ID>
```

What this grants:
- Main RG: `Role Based Access Control Administrator` (so Bicep can create Key Vault
  role assignments for managed identities — see #404).
- Backup RG: `Contributor` (so the deploy can create the backup vault and PostgreSQL
  backup policy — see #439). The backup RG must be SEPARATE from the main RG due to
  Azure Backup Vault's "different RG from protected workload" constraint.

Without this bootstrap step, the deploy fails with `AuthorizationFailed` partway through.

## Deployment flow

Both staging and production require **manual `workflow_dispatch`** — push to `main` does *not* auto-deploy. See `.claude/skills/deploy-runbook/SKILL.md` → "Which deploy workflow to use" for the choice between `deploy-app.yml` (code-only, ~16 min) and `deploy-azure.yml` (full Bicep + app, ~22 min).

1. **Staging only:** dispatch `deploy-azure.yml` (or `deploy-app.yml`) with defaults. Verify staging `/healthz` green before considering prod.
2. **Production:** dispatch `deploy-azure.yml` with `deploy_production=true`. If staging is already verified green on the same `main` HEAD, also set `skip_staging=true` to bypass the redundant staging redeploy. The production GitHub environment has the approval gate.

### Deploy-window policy (interim, until #808) — production has user-facing downtime on every deploy

Production runs on a **single-instance B1 plan with no deployment slots** (#808), so **every** production
deploy restarts the one web instance: **~5–8 min** cold start for `deploy-app.yml`, **~10–16 min** for a
full `deploy-azure.yml` (two restarts for the KV-reference refresh). During that window, in-flight and
new requests get resets / 5xx / timeouts.

**Decision (2026-07-19):** rather than pay for the slot-capable tier now, we **schedule production
deploys off-hours** and avoid deploying while candidates may be mid-assessment. This is a *process*
mitigation, not a fix — #808 (slots + tier, true zero-downtime) remains the tracked infra item to do
**before** the platform is in active use with real candidates. Staging has no such constraint; deploy it
freely.

The full deploy (`deploy-azure.yml` → `deploy-environment.ps1`) does several **idempotency-preserving checks** before invoking Bicep. Knowing what they print helps diagnose deploys quickly.

**PostgreSQL pre-flight (#411).** Resolves the existing PG server name independently of App Service existence, then compares server properties (SKU/version/storage/HA/backup) against desired. If they match, sets `skipPostgresUpdate=true` to avoid `ServerIsBusy` control-plane locks on the unchanged server. Look for `PostgreSQL server properties match desired state - skipping ARM server update.`

**Credential-drift guard (#410).** When the property pre-flight wants to skip, the script also compares the current `DATABASE-URL` Key Vault secret password against the desired `POSTGRES_ADMIN_PASSWORD`. Three outcomes (logged with `kvRead=` tag):
- `Credential-drift check (#410): existing DATABASE-URL password matches desired - skip is safe (kvRead=secret-read).` → skip stays true, no PG update this deploy.
- `Credential-drift check (#410): existing DATABASE-URL password DIFFERS from desired - password rotation intended. Forcing ARM server update so server and Key Vault change atomically.` → expected on a deliberate password rotation.
- `WARNING: Credential-drift check (#410): could not verify the existing password (kvRead=<status>). Forcing ARM server update as the safe default. If this recurs on every deploy, the deploy identity likely lacks Key Vault data-plane read on DATABASE-URL …` → the deploy SP cannot read the secret. With #470 in place this should only occur on the *first* deploy of a recreated environment (self-heals on the next deploy when Bicep has created the grant).

**App Service settings as child resources (#416).** `appSettings` for web, worker, and parser are deployed as separate `Microsoft.Web/sites/config@2023-12-01` ('appsettings') resources with explicit `dependsOn` on the bundled KV secret + the app's MSI read-role assignment. This is what makes KV references resolvable at first boot — the May 2026 incident root cause. Do *not* re-introduce inline `appSettings` in `siteConfig`; the child resource is authoritative and any inline list would race-conflict.

**Deploy-SP Key Vault Secrets User grant (#470).** Bicep creates a `Microsoft.Authorization/roleAssignments` granting the deploy service principal `Key Vault Secrets User` on the `DATABASE-URL` secret (least-privilege). Driven by the `DEPLOY_PRINCIPAL_ID` environment variable per env (staging `36b2fabb-…`, production `cba285e6-…`). Self-heals: on the *first* deploy of a new RG the grant doesn't exist yet when the pre-flight runs, so the credential guard forces a PG update that deploy; subsequent deploys read and skip. If the env var is unset the grant is silently skipped and #410 falls back to safe-but-noisier behavior (forces PG update every deploy).

## Redeploy runbook
Redeploy staging:
1. Push the desired commit to `main` or trigger `.github/workflows/deploy-azure.yml`.
2. Confirm the `deploy-staging` job completes.
3. Verify the workflow logs include both `PostgreSQL server` and `PostgreSQL database` outputs.
4. Verify `/healthz`, `/version`, and a minimal participant flow in staging.
5. If `/healthz` is green but `/version` still shows the previous release, restart the staging web app once and re-check `/version` before treating the deploy as failed. This has happened intermittently on App Service even when the workflow deployed the correct package.

## Staging app-layer pause / resume
Use this mode when you want to remove staging App Service compute cost while preserving the staging database and supporting Azure resources.

What deactivation does:
- Deletes the staging web, worker, and parser App Services.
- Deletes the staging App Service plan.
- Disables staging metric alerts and scheduled query rules so they do not keep evaluating against a missing app layer.
- Stops staging PostgreSQL compute while preserving PostgreSQL storage and database contents.
- Preserves PostgreSQL, Key Vault, App Insights, Log Analytics, Communication Services, and other non-App-Service resources in the staging resource group.

What activation does:
- Starts staging PostgreSQL compute and waits for the server to become ready.
- Re-runs the normal staging deployment path.
- Recreates the App Service plan and the three staging apps.
- Reapplies the Bicep-managed alert rules in their enabled state.
- Rebuilds and deploys the selected Git ref, then runs the usual health checks.

Workflows:
1. Deactivate app layer: trigger `.github/workflows/deactivate-staging-app-layer.yml` and type `DEACTIVATE_STAGING_APP_LAYER` as confirmation.
2. Activate app layer: trigger `.github/workflows/activate-staging-app-layer.yml` and optionally choose which `ref` to deploy.

Operational note:
- This is staging-only by design. The deactivation script refuses to run against production.
- Activation time is similar to a normal staging redeploy because the plan and apps are recreated before the package deploy and health verification complete.

Redeploy production:
1. Trigger `.github/workflows/deploy-azure.yml` with `deploy_production=true` and the desired `ref`.
2. Wait for `deploy-staging` to complete first.
3. Approve the `production` GitHub Environment gate.
4. Verify the workflow logs include both `PostgreSQL server` and `PostgreSQL database` outputs.
5. Record the workflow run URL and deployed commit SHA.
6. Verify web `/healthz` and `/version`.
7. Verify worker `/healthz`.
8. Verify one real Entra sign-in on a production route.
9. Verify one production LLM-backed path when `LLM_MODE=azure_openai`.
10. Verify one participant notification path when notification settings changed.
11. Check recent logs for `unhandled_error`, `llm_evaluation_failed`, `assessment_job_stuck_alert`, and notification failures before declaring the deploy complete.

## Production rollback runbook
Production rollback uses the same GitHub workflow path as deploy. Avoid portal-only fixes unless they are part of an explicitly documented incident response.

### Safe rollback case: app/config regression only
Use this path when:
- the issue is isolated to application code or runtime configuration
- there is no evidence of destructive schema or data change

Steps:
1. Identify the last known good commit.
2. Trigger `.github/workflows/deploy-azure.yml` with:
   - `deploy_production=true`
   - `ref=<last-known-good-ref>`
3. Wait for `deploy-staging` to complete.
4. Approve the `production` environment gate.
5. Re-run the same post-deploy verification checklist.

### Unsafe rollback case: schema/data uncertainty
Do not do a blind application rollback when any of these are true:
- a Prisma migration has already applied and backward compatibility is unclear
- participant results or certification state may already be written incorrectly
- destructive or corrupt writes may have reached production data

Use the database recovery track instead:
- consult `doc/design/PRODUCTION_POSTGRES_BACKUP_AND_RECOVERY.md`
- use PITR or the appropriate restore path
- treat the incident as a recovery operation, not a simple redeploy

### Minimum rollback evidence
Capture at least:
- triggering incident or reason for rollback
- affected workflow run
- rollback workflow run
- chosen rollback boundary:
  - app/config redeploy
  - database recovery
- verification outcome after rollback

## Teardown runbook
Teardown should remove the whole environment resource group to avoid orphaned cost.

Staging example:
```powershell
az group delete --name <STAGING_RESOURCE_GROUP> --yes --no-wait
```

Production example:
```powershell
az group delete --name <PROD_RESOURCE_GROUP> --yes --no-wait
```

After teardown:
1. Confirm the resource group no longer exists.
2. Confirm budget/alert objects tied to the deleted scope are removed.
3. Recreate the environment only through `deploy-environment.ps1` or the GitHub Actions workflow, never by manual portal drift.

## Azure OpenAI runtime profiles
Use environment variables to switch model cost/quality profile without code changes.

### Recommended staging profile (`gpt-5-nano`)
- `LLM_MODE=azure_openai`
- `AZURE_OPENAI_DEPLOYMENT=a2-assessment-stage-gpt-5-nano` (base fallback)
- `AZURE_OPENAI_AUTHORING_DEPLOYMENT=a2-assessment-stage-gpt-5-nano` (or a creative model)
- `AZURE_OPENAI_ASSESSMENT_DEPLOYMENT=a2-assessment-stage-gpt-5-nano` (or a deterministic model)
- `AZURE_OPENAI_TOKEN_LIMIT_PARAMETER=auto`
- `AZURE_OPENAI_TEMPERATURE=1`
- `AZURE_OPENAI_AUTHORING_TEMPERATURE=0.4`
- `AZURE_OPENAI_MAX_TOKENS=4000`
- `AZURE_OPENAI_TIMEOUT_MS=45000`

Why:
- `gpt-5-nano` may reject `temperature=0` and require default behavior.
- Larger token limit avoids empty assistant content on long structured prompts.
- `auto` token parameter supports both `max_completion_tokens` and `max_tokens` model families.

### Recommended production baseline (`balanced`)
- `LLM_MODE=azure_openai`
- `AZURE_OPENAI_TOKEN_LIMIT_PARAMETER=auto`
- `AZURE_OPENAI_TEMPERATURE=1` (or model-supported value)
- `AZURE_OPENAI_MAX_TOKENS=2500`
- `AZURE_OPENAI_TIMEOUT_MS=45000`
- `AZURE_OPENAI_DEPLOYMENT=<prod-balanced-deployment>`

### Recommended production high-quality profile (`quality`)
- `LLM_MODE=azure_openai`
- `AZURE_OPENAI_TOKEN_LIMIT_PARAMETER=auto`
- `AZURE_OPENAI_TEMPERATURE=1` (or model-supported value)
- `AZURE_OPENAI_MAX_TOKENS=5000`
- `AZURE_OPENAI_TIMEOUT_MS=90000`
- `AZURE_OPENAI_DEPLOYMENT=<prod-quality-deployment>`

## Activating ACS email notifications

When `PARTICIPANT_NOTIFICATION_CHANNEL=acs_email` is set, the Bicep template automatically provisions:
- An Azure Communication Services resource
- An Email Communication Service with AzureManagedDomain (`dataLocation: Europe`)
- The domain's `DoNotReply` sender, whose display name is what recipients see (`acsEmailSenderDisplayName`, from the GitHub variable `ACS_EMAIL_SENDER_DISPLAY_NAME`). A name changed in the portal is overwritten by the next infra deploy.
- App settings: `AZURE_COMMUNICATION_SERVICES_CONNECTION_STRING`, `ACS_EMAIL_SENDER`, `ACS_EMAIL_SENDER_DISPLAY_NAME`

No manual resource creation is required. To activate:
1. Set GitHub Actions variable `PARTICIPANT_NOTIFICATION_CHANNEL=acs_email` for the target environment.
2. Optionally set `ACS_EMAIL_SENDER_DISPLAY_NAME` (default: `A-2 læringsplattform`).
3. Set `PUBLIC_APP_BASE_URL` to the environment's https address, or the e-mails go without a link.
4. Trigger a deploy. ACS resources will be provisioned on the first run.

**A new setting or package is not live until the worker process has restarted, and on B1 that takes ~15 minutes or may not happen at all** (measured 2026-11-07; the old process keeps answering health checks meanwhile). Compare `startedAt` on `https://<worker>/version` before and after; if it is still unchanged after ~20 minutes, run `az webapp restart` on the worker, and on the web app if the setting is read there. `deploy-environment.ps1` does this for the worker on every deploy (`Assert-WorkerRestarted`: waits 20 min, restarts, waits 20 more, then fails the run).

Note: AzureManagedDomain uses an auto-generated `azurecomm.net` sender address. To use a custom verified domain, replace the domain resource in `infra/azure/main.bicep`.

## Production onboarding checklist for Azure OpenAI
1. Create production GitHub environment (`production`) if missing.
2. Add required environment secrets:
- `AZURE_CLIENT_ID`
- `AZURE_TENANT_ID`
- `AZURE_SUBSCRIPTION_ID`
- `AZURE_OPENAI_API_KEY`
3. Add production variables:
- `LLM_MODE=azure_openai`
- `AZURE_OPENAI_ENDPOINT`
- `AZURE_OPENAI_DEPLOYMENT`
- `AZURE_OPENAI_API_VERSION=2024-10-21`
- `AZURE_OPENAI_TOKEN_LIMIT_PARAMETER=auto`
- `AZURE_OPENAI_TEMPERATURE` (model-compatible)
- `AZURE_OPENAI_MAX_TOKENS` (profile-dependent)
- `AZURE_OPENAI_TIMEOUT_MS` (profile-dependent)
4. Trigger `workflow_dispatch` deploy with production approval.
5. Verify:
- `/version` and `/healthz`
- end-to-end submission -> MCQ -> assessment -> result
- `llmEvaluation.modelName` references expected deployment
- no sustained `llm_evaluation_failed` alerts

## Production user access (Entra) — consent, group claim, roles

How a real user gets into prod (`AUTH_MODE=entra`). Established 2026-06-29 when onboarding the first
external user. There is **no in-app "assign role" UI** — roles come only from the two mechanisms below
(`src/auth/authenticate.ts`: token `roles` claim is merged with DB roles from group-sync).

**Prod app IDs (tenant `<PROD_TENANT_ID>`, domain `a-2.no`):**
- Client SPA `a2-assessment-client-prod`: `<PROD_CLIENT_APP_ID>`
- API `a2-assessment-api-prod`: appId `<PROD_API_APP_ID>`, SP `<PROD_API_SP_OBJECT_ID>`
- App role IDs (on the API app): `ADMINISTRATOR=<APP_ROLE_ID_ADMINISTRATOR>`, `SUBJECT_MATTER_OWNER=<APP_ROLE_ID_SUBJECT_MATTER_OWNER>`

**One-time setup (done):**
1. **Admin consent** for the client app (`User.Read` + the `access_as_user` API scope). Application
   Administrator is sufficient (these are not privileged permissions). Portal: Enterprise applications
   → `a2-assessment-client-prod` → Permissions → *Grant admin consent*; or `az ad app permission
   admin-consent --id <PROD_CLIENT_APP_ID>`.
2. **Groups claim** must be emitted or group-sync sees nothing: `groupMembershipClaims=All` on BOTH
   apps (`az ad app update --id <appId> --set groupMembershipClaims=All`).
   - **Use `All`, not `SecurityGroup`** — the participant group "Alle i A-2 Norge" is a **mail-enabled
     distribution group** (`securityEnabled=false`), which `SecurityGroup` **excludes** from the token.
     With `SecurityGroup` the group was missing from the access token → group-sync assigned no role →
     every participant got 403 on `/api/courses`. `All` includes security + distribution + M365 groups.
     Verify a group's type with `az ad group show --group <id> --query securityEnabled`. (Incident 2026-06-29.)

**Role model:**
- **PARTICIPANT (everyone):** Entra group-sync. Prod vars `ENTRA_SYNC_GROUP_ROLES=true` +
  `ENTRA_GROUP_ROLE_MAP_JSON={"<ENTRA_SYNC_APP_OBJECT_ID>":"PARTICIPANT"}` (the existing
  "Alle i A-2 Norge" group → PARTICIPANT). These are **app settings applied by Bicep**, so changing
  them requires a **full `deploy-azure.yml` deploy** (not code-only `deploy-app.yml`) before they take
  effect. `syncEntraGroupRoles` runs on each login and writes `roleAssignment` rows.
- **ADMINISTRATOR / SUBJECT_MATTER_OWNER (few individuals):** per-user **app-role assignment** on the
  API enterprise app — no group, no deploy needed (read live from the token `roles` claim). Portal:
  Enterprise applications → `a2-assessment-api-prod` → Users and groups → Add user/group. Or CLI:
  ```bash
  OID=$(az ad user show --id person@a-2.no --query id -o tsv)
  az rest --method POST --url "https://graph.microsoft.com/v1.0/users/$OID/appRoleAssignments" \
    --headers "Content-Type=application/json" \
    --body "{\"principalId\":\"$OID\",\"resourceId\":\"<PROD_API_SP_OBJECT_ID>\",\"appRoleId\":\"<ROLE_ID>\"}"
  ```
- `appRoleAssignmentRequired=false` on the API SP — keep it false, otherwise group-sync participants
  (who are NOT app-role-assigned) would be blocked from getting a token.
- **Permissions caveat:** the tenant disallows non-admins creating security groups, and Application
  Administrator cannot create groups or manage group membership. So dedicated role-groups need a
  **Groups Administrator**. Until then: PARTICIPANT via the existing all-staff group, elevated roles
  per-user via app-role assignment. Switch to dedicated groups once volume grows.

**After any change, the user must sign in again** (fresh token: new groups/roles claim). Verify a
PARTICIPANT login lands on the participant console and an elevated login sees admin-content.

## Cost guardrails
- Resource tags: `environment`, `costCenter`, `owner`.
- Optional monthly budget + alert via `configure-cost-guardrails.ps1`.
- Budget setup requires suitable billing permissions.

## PostgreSQL SKU decision and scale-up path

### Current decision (updated: 2026-04-28)
Production PostgreSQL is running on `Standard_B1ms` (Burstable tier), matching the staging profile.

**Reason:** Traffic is not yet significant. The `Standard_D2ds_v5` (GeneralPurpose, 2 vCores) that was originally configured costs approximately 10× more per month (~$145 vs ~$15 in Norway East). At negligible load that difference is pure waste with no reliability benefit.

**What was changed:**
- `POSTGRES_SKU_NAME`: `Standard_D2ds_v5` → `Standard_B1ms`
- `POSTGRES_SKU_TIER`: `GeneralPurpose` → `Burstable`
- `POSTGRES_BACKUP_RETENTION_DAYS`: `35` → `14`

Note: 14-day retention still satisfies the operational recovery window for the current service phase. The original 35-day value should be reinstated when the service moves to a higher reliability posture.

### When to scale up
Revisit the SKU if any of the following conditions are met:
- Sustained CPU credit exhaustion visible in Azure Monitor (Burstable B1ms has a fixed credit budget)
- P95 query latency increases unexpectedly under real load
- Production handles externally-facing users or SLA commitments beyond internal use
- HA or read-replica capability is required

### How to scale up
1. Update the GitHub `production` environment variables:
   - `POSTGRES_SKU_NAME=Standard_D2ds_v5`
   - `POSTGRES_SKU_TIER=GeneralPurpose`
   - `POSTGRES_BACKUP_RETENTION_DAYS=35`
2. Trigger a production deploy via workflow dispatch.
3. Azure Flexible Server supports in-place compute tier changes with minimal downtime (brief connection interruption).

## Cost review runbook
Run cost review at least monthly and after any SKU/config change.

Checklist:
1. Review current spend and forecast for each environment resource group.
2. Confirm budget still matches intended non-critical baseline.
3. Confirm App Service SKU and PostgreSQL SKU/storage are still the intended low-cost tier.
4. Confirm no unexpected always-on, premium, or duplicate resources have appeared.
5. Confirm resource tags (`environment`, `costCenter`, `owner`) remain present for chargeback filtering.
6. If cost drift is found, update environment variables or Bicep parameters and redeploy rather than editing resources manually.

## Manual verification checklist
1. Confirm RG exists per environment.
2. Confirm Web App, App Service Plan, PostgreSQL Flexible Server, and PostgreSQL database deployed in correct RG.
3. Open app URL from workflow logs.
4. Call `/healthz` and `/api/me`.
5. Validate the Web App `DATABASE_URL` app setting points to the provisioned PostgreSQL server.
6. Validate budget object exists (if budget email configured).
7. Validate production deploy is blocked until manual approval.
8. Validate alerts exist in Azure Monitor for latency, LLM failures, queue backlog, and overdue appeals.
