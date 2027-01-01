# AGENTS.md — Critical context for Codex and other AI agents

> This file is the Codex equivalent of CLAUDE.md. The two files share the same critical constraints.
> If you are Claude Code, read CLAUDE.md instead — it contains additional orchestration detail.
>
> **Maintained in sync with `CLAUDE.md`.** Any change to the invariants, tenant-split table,
> deploy discipline, or QA checklist sections MUST be applied to both files in the same commit.

---

## ⚠️ CRITICAL: PRODUCTION AND STAGING USE DIFFERENT AZURE TENANTS

**THIS IS THE SINGLE MOST IMPORTANT THING TO KNOW BEFORE TOUCHING ANY AZURE OR INFRA CODE.**

| Environment | Azure Tenant ID | Subscription |
|-------------|-----------------|--------------|
| **staging** | `<STAGING_TENANT_ID>` | `<STAGING_SUBSCRIPTION_ID>` |
| **production** | `<PROD_TENANT_ID>` | `<PROD_SUBSCRIPTION_ID>` |

> ⚠️ **The concrete values are NOT in this repository.** It is public (GPL-3), and tenant +
> subscription + resource-group names + production hostnames + the operator account together
> describe the target precisely enough to make a phishing message read like it came from inside.
> No single one of them is a credential; the aggregate is the risk.
>
> Maintainers: `doc/ENVIRONMENTS.local.md` (gitignored). Everyone else: copy
> `doc/ENVIRONMENTS.example.md` and fill in your own.
>
> `test/environment-identifier-guard.test.js` fails the build if a real identifier reappears in a
> tracked file.

The local Azure CLI defaults to the **staging tenant**. Always switch subscription before querying production:

```powershell
az account set --subscription <PROD_SUBSCRIPTION_ID>  # production
# ... run az commands ...
az account set --subscription <STAGING_SUBSCRIPTION_ID>  # back to staging
```

**Prod human account:** `<PROD_ADMIN_UPN>` · **Staging/personal account:** `<STAGING_ADMIN_UPN>`

---

## ⛔ NEVER RUN THE DEPLOY SCRIPT LOCALLY ON WINDOWS

`scripts/azure/deploy-environment.ps1` must only run on Linux (GitHub Actions).

On Windows, the zip is built with .NET `ZipArchive` which Azure App Service cannot mount — every request returns "Application Error" with no obvious error in deploy logs. The script now throws immediately on Windows.

**To deploy:** `gh workflow run deploy-azure.yml --ref main -f deploy_production=true`

---

## ACS EMAIL PROVISIONING IS SLOW

`Microsoft.Communication/emailServices/domains` takes **20–40 minutes** on first creation. Do not cancel long-running deploys — check ARM operations first.

---

## ⛔ Infra hard invariants — NEVER violate

These rules exist because their violation caused or worsened the May 2026 production incident. Violating any of these can silently break production.

1. **Never** change `enableRbacAuthorization` based on `skipRoleAssignments` or any deploy flag. Key Vault must always use RBAC authorization (`enableRbacAuthorization: true`).
2. **Never** make production deployability depend on deleting or recreating managed identities.
3. **Never** update a credential secret (e.g. `DATABASE-URL`) unless the underlying resource (e.g. PostgreSQL server) is updated with the same credential in the same deploy — or the existing credential is explicitly read and reused.
4. **Never** make a Bicep resource conditional (`= if (condition)`) without adding `dependsOn: [conditionalResource]` to all child resources that previously used it as `parent:`. Switching `parent:` from a deployed resource to an `existing` reference silently removes ARM ordering guarantees.
5. **Never** seed role assignment GUIDs on `App.id` or other mutable values — seed on `principalId` so GUIDs are stable across App Service recreations.
6. **Never** suppress `az role assignment` failures in production.
7. **Never** treat successful ARM validation or a green deploy step as proof of runtime correctness — the MSI sidecar and KV reference resolution can still fail at runtime.
8. **Never** run prod-destructive scripts without asserting the correct subscription and resource group first.
9. **Always** include rollback notes for infra changes in the PR description.
10. **Always** confirm staging `/healthz` is healthy before a production deploy. Stage is self-hosted since 2026-11-22, so it cannot prove Azure-only behaviour (MSI, KV references, Bicep); for those, see «Stage is not in Azure» below.
11. **Always** propose `az deployment group what-if` output for prod (`bicep-whatif-prod.yml`) before implementing non-trivial Bicep changes. ARM what-if is the only check that catches schema drift before deploy.
12. **Always** apply credential changes atomically: a KV secret and the underlying resource (PostgreSQL server, Storage account, etc.) must be updated in the same deploy, or one must explicitly re-read the existing value. Drift between KV and the underlying resource is silent until the next app restart.
13. **Always** keep DB migrations expand/contract-safe (#811). Both web and worker run `prisma migrate deploy` on startup (`SKIP_MIGRATE=false`), so during a rollout old containers run against the new schema and new code runs briefly against the old schema. **Expand within a deploy** (additive only); **contract in a follow-up deploy** (drop/rename only after all code using the object is gone). Never combine an additive and a destructive change to the same object in one deploy. See `doc/OPERATIONS_RUNBOOK.md` → "Migrations and Schema Changes".

---

## Codex behavior rules

- **Always create a PR against `main`** — never push directly to `main`.
- **Always bump `package.json` version and `doc/VERSIONS.md`** in the same commit as code changes.
- **Documentation is a MANDATORY step (standing order):** a feature is not "done" until its
  docs are updated. Any change to user-facing behavior or API/route surface MUST update **both**
  technical docs (`doc/API_REFERENCE.md`, `doc/route-map.md`, arch notes) **and** user/author
  docs under `doc/`. If they can't land in the same PR, open tracking doc issues (technical +
  user) in the same milestone before the feature is complete.
- **Tests are written WITH the feature, run locally BEFORE deploy (standing order):** retroactive
  tests are only regression guards. A user-facing change MUST ship a Playwright browser e2e
  (`test/e2e/`) of its primary flow in the same PR — the client layer (i18n keys, fetch/header
  behavior incl. multipart, CSP, `<img>`/auth, rendering, CSS) is invisible to supertest and is
  where the costly bugs hide. Exercise the real client→server flow locally (`npm run dev`, local
  Postgres + `AUTH_MODE=mock`) before deploying; staging is an acceptance gate, not a debugger.
  Not "done" until the e2e passes locally + in CI.

### Pre-flight: fem oppslag FØR koden skrives (standing order, 2026-08-25)

⚠️ Innført etter en dag med **fire QA-runder og fire NO-GO**. Gjennomgangen av alle tolv funnene ga
ett mønster, ikke tolv:

> **Ingen av feilene var i selve endringen.** Endringene var riktige isolert sett. Feilene lå i
> sømmene — hvem kaller dette, hvem leser det jeg skriver, hva skjer med det jeg ikke listet.

⚠️ Og derfor er dette **ikke** en oppfordring til å tenke lenger. Ville mer grubling avdekket at
ingen klient kaller `/api/modules` uten `includeCompleted`? Nei. Det krever å **se etter**. Alle
fem punktene under er oppslag som tar under et minutt, og de ville fanget ni av tolv.

**1. Hvem kaller det jeg endrer?**

```bash
grep -rn "funksjonsnavn" src/ public/ test/ --include=*.ts --include=*.js
```

Fant du null kallere utenfor fila selv, endrer du død kode. #952 var en fiks i en gren ingen klient
treffer; #948 laget en «kanonisk regel» som mistet sin eneste kaller senere samme dag.

**2. Hvem leser tilstanden jeg skriver?**

Skriver du en ny status, et nytt felt eller en ny rad: finn konsumenten og les hva den gjør med den.
#953 satte `UNDER_REVIEW` og opprettet en køsak — men `finalizeManualReviewOverride` krever et
foreldrevedtak, så vurdereren kunne kreve saken og aldri løse den. Én evig tilstand byttet mot en
annen.

**3. Hva skjer med tilfellene jeg IKKE listet?**

⚠️ Hvitliste, ikke svarteliste, når regelen handler om hva som er *endelig* eller *tillatt*.
`deriveOutcome` listet `UNDER_REVIEW` og `SCORED` som uavklarte og regnet alt annet som avgjort — så
`PROCESSING` med `passFailTotal: true` ble vist som bestått, med konfetti. En svarteliste antar at
alt ukjent er trygt; for denne regelklassen er det feil vei.

**4. Sier fiksturen ALT regelen leser?**

⚠️ Seks fiksturer på én dag var stumme om et felt, og festet dermed stilltiende at standardverdien
var regelen. `profile-locale-switch` satte `passFailTotal: true` uten `latestStatus`;
`mcq-service` satte ingen `assessmentMode`. Skriv hvert felt regelen slår opp, også der verdien
«åpenbart» ikke betyr noe.

**5. Er påstandene jeg allerede har lukket, fortsatt sanne?**

Etter en senere endring i samme runde: sjekk sakene du lukket tidligere. #948 ble lukket med
«serversiden er løst» — sant da det ble skrevet, ugyldiggjort en time senere av min egen fjerning i
#952. Å lukke en sak midt i en release og så endre koden som gjorde den sann er en egen feilklasse.

⚠️ **Hvorfor sjekkliste og ikke prinsipper:** lærdommene ble skrevet ned gjennom hele dagen, og
fellene ble gjentatt etterpå — importen inn i en flerlinjes importblokk tre ganger, den stumme
fiksturen seks. En stående ordre man LESER er ikke det samme som en sjekk man KJØRER.

- **Test- og releasemetodikk (standing order, 2026-08-19):** `doc/TEST_AND_RELEASE_PLAYBOOK.md`
  fanger arbeidsmåten fra release 2.22.x, med **hva hver teknikk faktisk fanget** som begrunnelse.
  Les den før du planlegger en runde. De fire som sparer mest tid: **(1) mutasjonsverifisering** —
  reverser fiksen, se testen bli rød på riktig assertion; en test som er grønn både med og uten
  fiksen er verre enn ingen. **(2) kontrollcase** — en test som bekrefter blokkering trenger en
  makker som bekrefter at det riktige slipper gjennom, ellers vet du ikke hvilken regel du målte.
  **(3) dekningsvakt slår hardkodet liste** — en liste over «alle stedene som må gjøre X» kan ikke
  oppdage stedet ingen tenkte på; la testen finne kallerne. **(4) tre testlag** — mocket e2e,
  `npm run test:stage` (utrullet artefakt), og autentisert mot reelle data; **en mocket e2e kan
  aldri fange at mocken er feil**, så manuell test hører hjemme nøyaktig der.
- **Cross-model QA gate before every stage deploy (standing order, 2026-08-13):** a stage round
  costs a deploy plus a manual test round, and the bugs that survive the automated suites are the
  ones they were not written for. After the suites are green and **before** the stage deploy, run
  `.\scripts\ai-qa.ps1 [-Issue <n>] [-Uncommitted] [-SkipTests]`. It runs `lint` + `test:unit` +
  `test:dom`, refuses to review red code, then runs `codex exec review` with the repo's standing
  orders as the checklist, adds a second pass for the verdict + manual-test list, and writes both
  to `.ai-qa/qa-<timestamp>.md` (gitignored). Exit codes: `0` GO, `1` could not review, `2` review
  incomplete (not a pass), `3` NO-GO. NO-GO
  means fix before deploying, and is reserved for what is likely in normal use and does real harm,
  or rare but serious and hard to repair; the rest is listed as known gaps (2026-11-06). A GO is a
  review verdict, **not** a substitute for the e2e. The
  review's closing "Ikke verifiserbart statisk" list is the manual test plan for that stage round.
- **Map the full UI surface before building/fixing (standing order):** most of our deploy→bug→deploy
  churn is *"correct fix, incomplete surface"* — fixing the one path in the screenshot while sibling
  paths break next. Before coding a UI feature/fix: (1) **check `doc/FEATURE_SURFACE_MAP.md`** (a
  catalogue of the known distributed behaviours with every surface + guard test) — change all listed
  surfaces in the same PR; if the behaviour isn't there, `grep` the feature/i18n label across **all**
  pages, enumerate every entry point + surface (e.g. module creation has two entries; a certificate
  shows in three places), fix them in the same PR, and **add the entry to the map**; (2) write the e2e for the
  **documented/recommended user journey**, not the code path you built; (3) for "move/reorder a step"
  changes, grep where else that sequence occurs; (4) for conditional visibility use
  `setHidden(el, on)` (`public/static/dom-visibility.js`) / inline `style.display` — **never** the
  `.hidden` class or `[hidden]` on an element with a `display`-setting class
  (`.row`/`.card`/`.content-card`/`.module-brief`/grid…), since `.hidden` (no `!important`) loses the
  cascade and the element never hides. Recurring trap.
- **Use deploy-wait time to improve test coverage (standing order, 2026-06-22):** while waiting for
  any deploy or long-running background job, default to improving test coverage unless told
  otherwise. Tests are safe/additive (no runtime change, can't destabilise the in-flight deploy).
  Prefer **characterization tests** that pin current behaviour on the highest-risk *untested*
  surfaces — especially the client layer (invisible to supertest), per
  `doc/design/TEST_COVERAGE_BASELINE_599.md` (EPIC #595). Test-only changes need no version bump and
  land in their own small PR (still must pass CI). Do **not** start a refactor/behavioural change as
  a wait-filler — only tests reintroduce zero risk.
- **For infra changes**, include in the PR description:
  - Which environments are affected
  - Behavior on first deploy (fresh environment) vs normal deploy
  - Behavior if App Services or Key Vault are recreated
  - Rollback procedure
  - What is no longer IaC-synchronized (if any skip flags are introduced)
- **Never introduce new skip flags** (e.g. `skipRoleAssignments`, `skipPostgresUpdate`) without documenting the drift risk and linking the cleanup issue.
- **Treat ARM validation success as necessary but not sufficient** — always reason about runtime behavior separately.
- **When in doubt about a prod-side constraint**, leave a TODO comment and note it in the PR — do not guess.

---

## Project overview

A2 Assessment Platform — Next.js + Prisma + PostgreSQL on Azure App Service.

- Infrastructure: `infra/azure/main.bicep`
- Deploy script: `scripts/azure/deploy-environment.ps1`
- CI/CD: `.github/workflows/deploy-azure.yml`
- Environments runbook: `doc/AZURE_ENVIRONMENTS.md`

### Rotårsak etter hver runde med feil (standing order, 2026-08-26)

Produkteier 2026-08-26: *«for hver runde der du gjør feil analyseres rotårsak og det vurderes om
rutiner skal justeres for å hindre gjentakelse.»*

Etter hver runde der QA-porten gir NO-GO, en test viser seg å ikke måle noe, eller en feil når
committet kode: **skriv rotårsaken, og ta stilling til om en rutine skal endres.** Ikke bare «hva
var galt», men *hvorfor slapp det gjennom det som skulle fanget det*.

Tre spørsmål, i denne rekkefølgen:

1. **Hvilken eksisterende sjekk skulle fanget dette, og hvorfor gjorde den det ikke?**
   Fantes den ikke, ble den ikke kjørt, eller kjørte den og målte feil ting?
2. **Er det en NY regel som trengs, eller en sjekk som må KJØRE?**
   Standardsvaret er det siste. Se advarselen over: lærdommene fra 2026-08-25 ble skrevet ned samme
   dag og fellene gjentatt etterpå.
3. **Kan sjekken gjøres mekanisk?**
   En sjekk som spør om jeg husket noe, har allerede feilet. En som kjører uansett, har ikke.

Rotårsaken hører hjemme i `doc/VERSIONS.md` under releasen, ikke bare i samtalen — samtalen
forsvinner.

⚠️ **Det som beviselig har fanget feil i dette repoet er mekanisk, ikke hukommelse:** QA-porten (en
annen modell leser diffen) og mutasjonstesting (reverser fiksen, krev at testen blir rød). Da 2.33.0
ble bygget fanget de to til sammen seks feil jeg selv hadde lest over flere ganger — deriblant en
knapp som ikke kunne virke, og tre tester som var grønne uten å måle noe. Foretrekk å legge en ny
lærdom inn som en sjekk som kjører, framfor som en setning som skal huskes.

### Stage is not in Azure (since 2026-11-22)

The Azure stage app layer (App Services, plan, PostgreSQL, alerts, availability tests) was removed to save cost; Blob,
OpenAI, ACS and Key Vault remain and the self-hosted stage uses them. Stage runs on a self-hosted server and is deployed
with `srv utrull` over SSH. Its address and access are ONLY in `doc/ENVIRONMENTS.local.md`, never in tracked files
(`test/environment-identifier-guard.test.js` checks it). `deploy-app.yml` deploys only prod and has no `skip_staging`
input (#1205). `deploy-azure.yml` still has it: always pass `skip_staging=true` there, or it would recreate the Azure stage.

### Promoting a verified version to prod while `main` advances

Both deploy workflows accept a `git_ref` input. The workflow is still triggered from `main` (gating + prod
approval gate intact), but checkout/build uses the pinned ref instead of `main` HEAD — so prod can be
promoted to a stage-verified tag without dragging unverified `main` commits along:

1. `git tag v1.3.67 <sha> && git push origin v1.3.67`
2. `gh workflow run deploy-app.yml --ref main -f git_ref=v1.3.67 -f deploy_production=true`

`main`/stage keep moving (empty `git_ref` = `main` HEAD). Use `deploy-app.yml` for code-only promotions; for
infra leave `git_ref` empty (an old tag would re-apply that ref's Bicep). Verify `/version` on prod after.

### Pre-merge Bicep what-if (production)

Before merging a PR that touches `infra/azure/*.bicep` or `scripts/azure/deploy-environment.ps1`, run a production what-if to see the ARM diff:

```bash
gh workflow run bicep-whatif-prod.yml -f pr_number=<PR_NUMBER>
```

The diff is posted as a PR comment. Nothing runs it automatically: the production GitHub environment has approval gates that would block PR-time runs (#419), and the staging what-if is deleted (#1205).

---

## Beslutninger som ikke kan leses ut av koden

`doc/DECISIONS.md` — regler der et annet valg ville vært like forsvarlig, og som derfor ikke kan
utledes fra implementasjonen. Skriv beslutningen dit **når den tas**, ikke etterpå.

Dette er en peker, ikke en ny regel: #938 tok en hel kveld fordi ingen kunne si hva regelen var
*ment* å være, og da måtte diskusjonen starte med å rekonstruere hensikten fra koden.

⚠️ **Revisjonssporet har med vilje ingen hash-kjede og ikke noe annet manipulasjonsvern** (#1203, produkteier 2026-12-21;
`doc/DECISIONS.md`, «Revisjonssporet har ingen hash-kjede»). Plattformen er intern, og ingen krever at sporet skal kunne vises å
være urørt. Det er en avgjørelse, ikke en mangel:

- Ikke før det opp som funn i QA-porten, kompleksitetsskanningen eller en arkitekturgjennomgang.
- Ikke bygg det inn igjen som «herding». Det kommer først tilbake når noen kan si hvem som krever det, og hva sporet skal
  kunne bevise overfor hvem. Da er det en ny sak med nytt design (nøkkel utenfor databasen), ikke en gjeninnføring av #804.
- Sporet selv er ikke svekket: en hendelse som hører til en endring, skrives i samme transaksjon som endringen.

## Parallelle agenter: ikke på tilgrensende flater (standing order, 2026-08-23)

Fire agenter jobbet parallelt på #941-epicen 2026-08-23, hver i egen worktree, hver med en eksplisitt
sperreliste over de andres filer. **Sperrelistene virket** — ingen kollisjon i arbeidstreet, og da én
agent trengte en linje i en sperret fil, rapporterte den nøyaktig hvilken i stedet for å gjette.

⚠️ **Det som IKKE virket var semantisk nærhet.** Agent 4 skrev i rapporten sin at
`resolveCourseAudience` hopper over ENTRA-klasser. Jeg leste det, integrerte arbeidet, og koblet
likevel ikke det til at nevneren i rapporten dermed krymper for Entra-tildelte kurs. QA-porten fant
regresjonen i neste runde.

**Regelen:** to agenter skal ikke samtidig endre **betydningen av samme begrep**, selv når de rører
ulike filer. «Hvem er med i kurset», «kan deltakeren bruke dette», «er dette bestått» — dette er
begreper, ikke filer, og en sperreliste over filer fanger dem ikke.

Praktisk:

1. **Del opp etter begrep, ikke etter mappe.** Overlapper to saker i begrep, kjør dem etter
   hverandre — også når filene er disjunkte.
2. **Maks to agenter som kjører tester samtidig.** De deler én lokal Postgres, og utover to bruker
   du tiden på å avkrefte tilfeldige røde tester.

   ⚠️ **Rettet 2026-08-23:** denne linja begrunnet seg opprinnelig med #994, og den begrunnelsen
   var feil. #994 var ikke databasekontanse — det var kald lesing av modulgrafen som ble belastet
   den første testens `testTimeout` (51 903 ms kald, 1 395 ms varm, med prisma mocket hele veien).
   OneDrive gjorde det akutt, og arbeidskopien ble flyttet til lokal disk samme dag; kuren i
   `test/support/moduleGraphWarmup.ts` gjelder uansett disk. Ordren står fortsatt, men på egne
   ben. Poenget generalisert: **en stående ordre som
   bærer en gjettet årsak er verre enn en uten**, fordi neste feilsøking starter i gjetningen. Det
   var nøyaktig det som skjedde her.
3. **Flaskehalsen er gjennomgangen, ikke agentene.** Fire leveranser skal rebases, forenes,
   integrasjonstestes og gjennom QA-porten av én person. Fem agenter gir fem bunter i kø.
4. **Les agentenes «funnet, men ikke fikset»-liste som en risikoliste**, ikke som en restanse. Det
   er der neste regresjon står beskrevet før den skjer — den sto der denne gangen.

## Når QA-porten går i løkke

Finner porten funn i fiksen mot forrige runde, er det sjelden porten som tar feil. Sjekk i stedet om
endringene **endrer betydningen av et delt felt**: da må hver leser gjennomgås, og «rett utregningen
der den er» vil fortsette å feile.

Kuren som har holdt i dette repoet er #958-formen: flytt avgjørelsen til skriveren, slik at leserne
ikke *kan* avvike. Kuren som har feilet tre ganger er å rette utregningen på stedet som feilet.

Porten merker hvert funn etter hvor det kommer fra (`[REGRESJON]`, `[UFULLSTENDIG]`, `[EKSISTERENDE]`,
`[DOKUMENTASJON]`) og vurderer sannsynlighet og konsekvens. Bare de to siste avgjør om en utrulling
stopper. Regelen står i `scripts/ai-qa.ps1`. Alt annet føres som kjent mangel eller blir en sak.

## Kompleksitetsskanning — MÅNEDLIG (standing order, 2026-08-21)

`doc/COMPLEXITY_SCAN.md` — seks agenter, seks områder, seks mønstre. Måler om kodebasen samler opp
slitasje: divergerende definisjoner, ueid policy, lag på lag, unåbare vakter, servertekst vist rått,
og løfter som ikke holdes.

Verdien er **trenden**, ikke funnene alene: gikk «hvor mange steder svarer på dette spørsmålet» opp
eller ned siden sist? Nullpunktet fra første kjøring (2026-08-21) står i fila.

⚠️ **Datoen for sist kjørt bor KUN i `doc/COMPLEXITY_SCAN.md`.** Ikke gjenta den her — to kopier av
samme faktum som må oppdateres i takt er nøyaktig feilklassen skanningen leter etter.
`scripts/ai-qa.ps1` leser datoen og sier fra når skanningen forfaller. Den blokkerer ikke.

Etter en kjøring: verifiser de tyngste funnene for hånd (agentene leser koden, de kjører den ikke),
skill defekt fra beslutning — beslutninger hører i `doc/DECISIONS.md` — og **oppdater datoen og
loggen**. Det siste er resetten; uten den finnes ingen trend.

## Agent skills (repo-canonical)

Repo-canonical agent skills live under `skills/`. If a user request matches a skill's
description, read its `SKILL.md` and follow it before improvising.

- **`skills/a2-authoring-api/`** — build draft courses/modules/sections on the platform from
  conversation context via the Agent Authoring API (EPIC #647). Validate-first, draft-only,
  returns admin-UI links; NEVER calls publish endpoints. For ChatGPT/Codex this file is the
  skill; Claude Code additionally discovers it via the `.claude/skills/a2-authoring-api/`
  pointer. The canonical `skills/` copy is the source of truth — regenerate pointers from it,
  never fork the content. Distributable zip (ChatGPT institution deploy / claude.ai upload):
  `npm run skill:package` → `dist/skills/a2-authoring-api-v<version>.zip`.
  The skill's version is never edited by hand: `scripts/sync-skill-version.mjs` copies it from
  `package.json` into `SKILL.md` (first in `description`, and in the body) and into `SKILL_VERSION`,
  before every build and before packaging. `test/unit/skill-version-sync.test.ts` fails CI on a mismatch.
