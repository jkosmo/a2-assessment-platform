# Pilot Route and Workspace Map

This map covers all admin-content entry points and their status for pilot. Use it for support, testing, and onboarding.

## Admin content workspaces

| Route | Workspace | HTML file | Status |
|---|---|---|---|
| `/admin-content` | Module library (the «Moduler» tab). Archived rows show «Slettes <dato>» / «Beholdes: <grunn>» (#1152, 2.162.0) | `admin-content-library.html` | **Canonical** |
| `/admin-content/courses` (nav entry) | «Innholdsforvaltning» lander her by default (#705-UX/E) | `admin-content-courses.html` | **Canonical** |
| `/admin-content/module/:moduleId/conversation` | Module — conversational editor | `admin-content.html` | **Canonical** |
| `/admin-content/module/:moduleId/advanced` | **Retired (#896 S3c, v2.19.0)** — 301-redirects to `…/conversation`. The advanced editor is deleted; the workspace tabs replaced it | — | Legacy redirect |
| `/admin-content/courses` | Course list (incl. ADMINISTRATOR-only «Slett kurs og ubrukt innhold» cascade delete, #762). Archived rows show «Slettes <dato>» / «Beholdes: <grunn>» (#1152, 2.162.0) | `admin-content-courses.html` | **Canonical** |
| `/admin-content/courses/new` | New course (conversational flow) | `admin-content-courses.html` | **Canonical** |
| `/admin-content/courses/:courseId` | Course detail (builder: mixed modules + sections). #934 (2.129.0): shows the version («v3.2»), and asks «Hva slags endring er dette?» (minor or major version) when content changes in a course someone has a certificate for. #934 (2.131.0): an existing course is always saved in one `PUT …/content` call with `expectedRevision` — see `FEATURE_SURFACE_MAP` §6b | `admin-content-courses.html` | **Canonical** |
| `/admin-content/sections` | Learning sections library + editor (#476). Archived rows show «Slettes <dato>» / «Beholdes: <grunn>» (#1152, 2.162.0) | `admin-content-sections.html` | **Canonical** |
| `/admin-content/sections?id=<id>` or `?new` | Section editor (open existing / new). #1163: «Lagre» is one `PUT /api/admin/content/sections/:id` with `expectedVersionNo` (a draft; figures translated with `sourceLocale`); «Døp om» in the list is `PATCH …/:id/title` with a required `expectedVersionNo` (2.168.0). The old `PUT …/:id/content` and `POST …/:id/assets/localize` were removed in 2.168.0 — see `API_REFERENCE` | `admin-content-sections.html` | **Canonical** |
| `/admin-content/classes` | **Moved (#765)** — 301-redirects to `/deltakere/klasser` (now under the «Deltakere» area) | — | Legacy redirect |
| `/admin-content/calibration` | «Vurderingskvalitet» workspace (rebranded from Calibration, #836) | `admin-content-calibration.html` | **Canonical** |

### Legacy routes (present during pilot, not primary)

| Route | Notes |
|---|---|
| `/admin-content?moduleId=...` | Opens conversational editor. Retained for deep links from notifications. Canonical form is `/admin-content/module/:moduleId/conversation`. |
| `/admin-content/advanced` | **Retired (#896 S3c, v2.19.0)** — 301-redirects to `/admin-content` (the module library). It never had a module context to carry. |

### One authoring surface (#896 S3c, v2.19.0)

There is no longer a "mode relationship" to describe. The conversational and advanced editors used
to be two modes of the same workspace; **Avansert is deleted**, and everything it did lives in the
tabs: **Rediger** (content), **Innstillinger** (setup), **Forhåndsvisning** (the participant's view).
Both `/advanced` routes survive only as permanent redirects, because they sit in bookmarks.

The active tab is reflected in the URL as `?tab=preview` / `?tab=settings` — Rediger is the default
and stays out of the query, so the plain route is canonical. `replaceState` is used, so browser Back
still means previous page rather than previous tab.

**#926 (v2.19.1):** a generated result no longer overwrites unsaved field edits. When the edit form
holds typing, the conversation parks the result as a **proposal** with «Bruk»/«Forkast» instead of
writing it into the draft, and a tab that receives content while the author is looking elsewhere is
marked. See `doc/FEATURE_SURFACE_MAP.md` § 22.

**#896 S4 — publish gate.** Publishing from **Rediger** blocks when a participant-facing field is
missing one of the three locales, and the block carries an action («Oversett det som mangler») that
fills only the gaps. Same gate on the course cascade (`/admin-content/courses`) and on import
auto-publish. No new route; the behaviour is on
`POST .../module-versions/:id/publish`. See `doc/API_REFERENCE.md` → "Publish translation gate".

**#1217 — criteria in three languages (2.236.0).** No new page. The gate above also covers the assessment criteria. New route:
`POST /api/admin/content/generate/rubric/localize`, used by «Fyll inn det som mangler» and when criteria are saved. The course publish
dialog links to the module that is missing a language.

**#1168 — «Arkiver» asks first (2.178.0 modules, 2.179.0 sections).** No new page. New read-only routes
`GET /api/admin/content/modules/:moduleId/archive-preview` and `GET /api/admin/content/sections/:sectionId/archive-preview`
(owner-guarded, the same rule as the block in `POST …/archive`); the library, the module page, the section list and the section
editor show a page dialog instead of the browser's confirm. See `doc/API_REFERENCE.md` and `doc/FEATURE_SURFACE_MAP.md` §33d-2.
2.181.0: `GET /api/admin/content/themes/:themeId/delete-preview` (administrator only) gives the theme's delete dialog a fresh
count of all courses that lose the theme, archived ones separately. No new page.

**#1140 etappe 3b — «Ta i bruk» and the course's one «Publiser» (2.208.0).** No new page or route. On `/admin-content/courses/:courseId` a module row can say «Ny hovedversjon tilgjengelig» with «Ta i bruk» / «Avbryt», and «Publiser utkastet» is «Publiser», also for a course without a draft that has new versions (`POST …/draft/publish` with `{ expectedRevision }`). «Publiser nye versjoner» and `?publishPending=1` are gone; `POST …/publish-pending` and `…/publish-pending-versioned` answered `409 client_outdated` until they were removed in 2.211.0 (#1140 3d), together with `GET …/pending-versions`. See `doc/API_REFERENCE.md` and `doc/COURSE_DRAFTS_GUIDE.md`.

**#1140 etappe 2, skive 2c — the course builder saves a published course to a draft (2.157.0).** No new page. On `/admin-content/courses/:courseId` «Lagre» on a published course writes the draft; «Publiser utkastet» and «Forkast utkast» are new buttons; the course list shows «Publisert» + «Nyere utkast». Author guide: `doc/COURSE_DRAFTS_GUIDE.md`.

**#1140 etappe 2, skive 2b — publish the draft (2.156.0).** No new page. New route `POST /api/admin/content/courses/:courseId/draft/publish`; `DELETE …/draft` now takes `?draftId=…&revision=…`.

**#1140 etappe 2, skive 2a — course drafts (2.155.0).** No new page; the course builder is unchanged until slice 2c. New routes: `GET|PUT|DELETE /api/admin/content/courses/:courseId/draft`. Saving (`PUT`) needs the switch `course_drafts` (off); reading and discarding always work. See `doc/API_REFERENCE.md` and `doc/FEATURE_SURFACE_MAP.md` §32.

**#934 slice 5b — the dialogs (2.136.0).** No new page or route. The module page and the course page use the routes below when the switch is on, and the old ones when it is off. See `doc/FEATURE_SURFACE_MAP.md`.

**#934 slice 5a-3 — versioned publishing (2.135.0).** No new page; the dialogs come in 5b. New routes behind the switch `module_pass_per_course`, `409 module_versioning_not_active` until it is on:
`GET /api/admin/content/modules/:moduleId/module-versions/:moduleVersionId/publish-preview-versioned`,
`POST /api/admin/content/modules/:moduleId/module-versions/:moduleVersionId/publish-versioned` and
`POST /api/admin/content/courses/:courseId/publish-pending-versioned` (removed in 2.211.0, #1140 3d). See `doc/API_REFERENCE.md`.

**#1140 etappe 5b — sections follow modules (2.219.0).** No new page. The section publish dialog asks minor or major version
(`admin-content-sections.html`, `#sectionPublishKind`), and the course builder shows «Ta i bruk» on section rows. New route:
`POST /api/admin/content/sections/:sectionId/publish-versioned`. Section items in `GET/PUT …/courses/:courseId/items` and
`…/draft` carry `shownMajor`. See `doc/API_REFERENCE.md` and `doc/COURSE_DRAFTS_GUIDE.md`.

**#1201 — undo a course's major version (2.222.0).** No new page. For one hour after a course is published as a major version,
the course builder's header says when the e-mail goes out and shows «Angre hovedversjon» (owner or administrator). New route:
`POST /api/admin/content/courses/:courseId/undo-major-version`; the course detail carries `majorUndo`. See
`doc/API_REFERENCE.md` and `doc/COURSE_DRAFTS_GUIDE.md`.

**#896 S5 — version history.** **Innstillinger** lists the module's saved versions with a
«Gjenopprett» action on each one that is not currently loaded. Restoring copies that version
forward as a new **draft** — history is append-only — and the workspace switches to **Rediger** so
the author sees the restored content. New route:
`POST /api/admin/content/modules/:moduleId/module-versions/:moduleVersionId/restore`.

**#896 S6 — export/import.** Both live on **Rediger**, in the module-actions menu. Export
downloads the `a2-content-export/v1` envelope from `GET .../export-package`. Import takes a package
**into the module you are in**, as a new unpublished version — creating a new module is the module
list's job, and publishing stays an explicit act.

**#916 — a section can now travel on its own.** `/admin-content/sections` gains two deliberately
thin actions: **Eksporter** per row (open to every author since the read decision of 2026-09-08;
lifecycle and write actions are hidden where `canManage` is false, in the list and — since 2.89.0 — in
the editor) and **Importer seksjons-pakke** in the page header.
No new page and no route change; both call the new
`GET|POST /api/admin/content/sections/:id/export-package | /sections/import`. Kept minimal on
purpose — #925 will rebuild this page, and the weight of the feature is in the API and the service
layer, which survive that. An imported section always lands as **Utkast**, and publishing it runs
the same translation gate as a module (see `doc/FEATURE_SURFACE_MAP.md` § 23).

**2.225.0 — an export package can be incomplete, and says so.** `GET /courses/:id/export-package` and
`GET /sections/:id/export-package` answer `200` also when a picture is missing from image storage: the package is made without
it, and each section lists what it left out in `missingAssets`. Every page that makes or takes a package shows the file names
in a warning (`public/static/export-missing-assets.js`): the two exports and «Dupliser» on a section, and the course import,
the section import and «Erstatt fra fil». A new consumer of a package must do the same (`doc/FEATURE_SURFACE_MAP.md` § 43).

## Participant, «Deltakere» and review workspaces

The **«Deltakere»** top-nav area (#765) groups the participant-/outcome-oriented surfaces —
`/deltakere/klasser`, `/deltakere/status`, `/deltakere/aktivitet`, `/review`, `/results` — behind one menu item, with a shared,
role-gated sub-navigation bar (`public/static/deltakere-subnav.js`). `/review` and `/results` keep their
URLs; only Klasser moved (from `/admin-content/classes`).

| Route | Workspace |
|---|---|
| `/participant` | «Mine kurs»: deltakerens kurs, kursbevis og innleveringsflyt; siste resultat og anke i modulen (#767, 2.126.0) |
| `/participant?courseId=<id>` | Opens the course. With `&threadId=<id>` also the discussion and the thread (link in discussion e-mails, 2.138.0). #1216 (2.233.0): is the course not in the reader's «Mine kurs», but the server lets them read the thread (course owner, SMO, administrator), the page shows the discussion alone, with the course title, and the address keeps `threadId` |
| `/participant?courseId=<id>&sectionId=<id>` | #1158: the course with that section open in the reader. Written by the page when the participant opens a section; a reload or bookmark opens it again. A section that is not in the course, or not available, gives the course with «Vi fant ikke denne seksjonen i kurset» and drops the parameter |
| `/participant?courseId=<id>&moduleId=<id>` | #1158: the course with that module's workspace open. Same rules as the section form (unavailable → «Vi fant ikke denne modulen …»). Back (browser or the app's «← Tilbake til kurset») returns to `?courseId=<id>`: the history holds at most one item entry above the course entry, opening another item replaces it, and «Lukk» steps back. A direct link or bookmark places the course entry under the item |
| `/participant?moduleId=<id>` | Finds the course the module is in, preferring one that requires a retake, opens the module and rewrites the address to `?courseId=<course>&moduleId=<id>` (link in result and appeal e-mails, 2.138.0; the module part kept since #1158, so a reload keeps it open) |
| `/participant/completed` | 301 → `/participant` (2.126.0: «Fullførte» fjernet; kursbevis står på kurskortet, anke i modulen) |
| `/certificate?id=<certificateId>` | Printable course certificate view (#550). Opened in the same tab (#1162); the page's link back says «← Tilbake til Mine kurs» (`/participant`) |
| `/certificate?id=<certificateId>&fra=profil` | Same, opened from the profile: the link back says «← Tilbake til profilen» (`/profile`) (#1162) |
| `/deltakere/klasser` | Classes (cohorts) admin — list, create, members, course assignment (#645/CL-3; moved here in #765) |
| `/deltakere/status` | Teacher/SMO cohort-status dashboard — enrollment status counts per course (#498) |
| `/deltakere/aktivitet` | Administrator only (from 2.128.0): activity across all courses over time, and who is active (#1099) |
| `/review` | Manual review queue and workspace (a «Deltakere» sub-tab) |
| `/calibration` | **Retired (#836)** — 301-redirects to `/admin-content/calibration` |
| `/results` | Results / history view (a «Deltakere» sub-tab). A course row opens its participants, sorted on status with Completed first and then latest activity. «Eksporter denne listen (CSV)» downloads that table, made in the browser for Excel (2.139.0) |
| `/profile` | User profile. 2.141.0 (#1138): account first, then three tabs — «Statistikk» (the boat, last four weeks, 12 weeks as bars with a screen-reader table, totals; only for the user, from `GET /api/me/stats`), «Beståtte kurs» (link «Vis kursbevis», no certificate id) and «Beståtte moduler» (passed only) — then rights and agent access |
| `/static/mascot/<pack>/<file>` | Files in the selected mascot pack (`mascots/<pack>/`, chosen in `mascot.config.json`): the images from the e-mails and the profile, the progress-bar figure, the favicon (doc/design/MASKOTPAKKE.md) |
| `/static/boat/<file>.jpg` | Alias for `/static/mascot/<pack>/images/<file>.jpg` (slice 1), so an open, old tab keeps its images |
| `/static/mascot/moods.json` | Made from the pack: per mood, the image address and the line in nb/nn/en-GB, read by the profile. `Cache-Control: no-cache` |
| `/static/mascot/figure.js` | Made from the pack: the progress-bar figure as a JS module (SVG per state, measures), imported by `course-progress-boat.js`. `Cache-Control: no-cache` |
| `/static/mascot/figure.css` | The figure's stylesheet from the pack, linked by `participant.html` |
| `/static/favicon.svg`, `/static/favicon-32.png`, `/static/favicon-16.png`, `/static/apple-touch-icon-180.png` | Fixed addresses every page links to; the files come from the mascot pack |
| `/admin-platform` | Platform administration |

## API base paths

| Prefix | Auth | Purpose |
|---|---|---|
| `/api/submissions` | Participant | Submit work, view results, file appeals |
| `/api/assessments` | Participant | Trigger assessment, poll job status |
| `/api/modules` | Participant | Browse available modules, run MCQ |
| `/api/courses` | Participant | Browse courses; read learning sections + mark read (#476); discussion/Q&A threads + replies (#495) |
| `/api/me` | All | Current user identity and roles. `GET /api/me/stats` (2.141.0, #1138): the caller's own statistics; never takes a user id |
| `/api/reviews` | Reviewer / Admin | Manual review queue and override |
| `/api/cohort-status` | SMO / Admin / Report reader | Cohort enrollment-status aggregate per course (#498) |
| `/api/appeals` | Appeal Handler / Admin | Appeal queue and resolution |
| `/api/admin/content` | SMO / Admin | Module, course, and learning-section content management |
| `/api/admin/content-owners` | SMO / Admin (+ per-object owner check) | Manage the owner set of a content object — `GET/POST/DELETE /:contentType/:contentId[/:userId]` (#787) |
| `/api/admin/platform` | Admin | Platform administration |
| `/participant/config` | Public (rate-limited) | Participant console bootstrap config |
| `/healthz` | Public | Health check (no version info) |

### Agent Authoring (EPIC #647) — under `/api/admin/content`

Draft-only content authoring by AI agents. Full details: `doc/API_REFERENCE.md`,
`doc/AGENT_ACCESS_GUIDE.md` (SMO/user flow), `doc/design/AGENT_AUTHORING_647.md`.

| Route | Auth | Purpose |
|---|---|---|
| `POST /api/admin/content/agent-authoring/validate` | SMO / Admin (or agent token) | Dry-run an `a2-authoring-package/v1` — no DB writes; returns report + execution plan (AA-1) |
| `POST /api/admin/content/agent-authoring/tokens` | SMO / Admin (user auth only) | Issue a short-lived `aat_` agent token; secret shown once (AA-3) |
| `GET /api/admin/content/agent-authoring/tokens` | SMO / Admin | List own tokens (never the secret) |
| `POST /api/admin/content/agent-authoring/tokens/:id/revoke` | SMO / Admin (owner or Admin) | Revoke a token immediately |

Agent tokens (`Authorization: Bearer aat_…`) are scope-limited to the draft-authoring
operations in `src/auth/agentTokenScope.ts` (the list there is the source of truth): validate,
`POST modules/import`, `POST modules/:id/mcq-questions`, `POST sections`, `POST courses`,
`PUT courses/:id/items`, and from 2.215.0 `POST courses/import` as `updateExisting` with a
`targetId` only (#1140 etappe 4c). Every other route returns `403 agent_token_scope`.

**User surface:** the **«Agent-tilgang»** section on `/profile` (issue/copy-once/list/revoke)
is role-gated to SUBJECT_MATTER_OWNER / ADMINISTRATOR (#731). No new page/route — it is a
section on the existing profile page.
