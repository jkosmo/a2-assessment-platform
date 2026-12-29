# Feature Surface Map

> **Purpose.** A living lookup of the user-facing behaviours that live in **more than one place**.
> Most of our deploy→bug→deploy churn is *"correct fix, incomplete surface"*: a fix lands in the
> one path in the screenshot while a sibling path breaks next (retrospective: 6 bugs / 5 deploys,
> v1.3.37→1.3.42; the #479 file-size limit that lived in 4 places; the 429 cascade across the LLM
> pipeline). This map is the antidote to grepping from scratch every time.
>
> **How to use.** Before building or fixing any behaviour below, open this entry, change **every**
> listed surface in the same PR, and make the listed guard test(s) green. If the behaviour isn't
> here yet, `grep` the feature/i18n label across all of `public/` + `src/`, list the surfaces, fix
> them together, and **add the entry**.
>
> **How it stays honest.** Each entry names its **guard test(s)**. When a guard test breaks, the
> map is telling you a surface moved — update both. Don't add line numbers that will rot; name
> files + functions + tests (stable) and only pin a line when it genuinely helps.
>
> Maintained as part of EPIC #595. Informed by the architecture review `doc/design/FRONTEND_ARCHITECTURE_REVIEW_598.md`.

---

## 1. Source-material upload size limit (#479)

A single "max upload size" value lived in **four** places; raising it in three and missing one
shipped a 2.6 MB file rejected with a "10 MB" message, then a 5.6 MB file 413'd by the parser.

| Surface | Where | Notes |
|---------|-------|-------|
| File cap (source of truth) | `src/modules/adminContent/sourceMaterialExtractionService.ts` → `SOURCE_MATERIAL_MAX_BYTES` | 10 MB |
| Upload-body limit (derived) | same file → `SOURCE_MATERIAL_UPLOAD_BODY_LIMIT_BYTES` | base64 ×4/3 + headroom; consumed by both servers |
| Main app body parser | `src/app.ts` (`/api/admin/content/source-material/extract`) | uses the derived constant |
| Parser-worker body parser | `src/parserApp.ts` | **separate service** — easy to miss; uses the derived constant |
| Client guard | `public/static/admin-content-shell.js` → `SOURCE_MATERIAL_MAX_BYTES` | comment binds it to the server constant |
| UI text | `public/i18n/admin-content-translations.js` → `shell.source.fileTooLarge` (×3 locales) | must match the cap |

**Guards:** `test/unit/source-material-extraction-service.test.ts` (sync-guard: body limit ≥ max-file base64); `test/e2e/admin-content-workspaces.spec.ts` "accepts a file between 2 and 10 MB".

## 2. Source-material ingest entry points (#454 / #479)

The "source" step in the conversational shell has several ways to add material — a fix to one
(e.g. the size guard, a chip label) usually applies to all.

- **Upload file**, **Fetch from URL**, **Crawl site**, **External-LLM handoff**, and the **notes** textarea — all in `public/static/admin-content-shell.js` (the source-step render + `fetchedUrlSources`/`uploadedFileSources` + `refreshUploadHint`).
- Endpoints: `POST /source-material/extract` (+ `/extract/:jobId` poll), `/fetch-url`, `/crawl-url`, `/condense` in `src/routes/adminContent.ts`.

**Guards (e2e, `test/e2e/admin-content-workspaces.spec.ts`):** "fetches a single URL…", "can crawl a site…", "accepts a file between 2 and 10 MB". User doc: `doc/SOURCE_MATERIAL_INGEST_GUIDE.md`.

## 3. Module creation — four callers of `POST /modules` (#348 / #918)

Creating a module is reachable from **four** places; a flow/step change must cover all of them.

- **Library "create module" dialog** — `public/static/admin-content-library.js` (`createModuleBtn`, `emptyCreateBtn`, `createModuleDialog`, `openCreateDialog`).
- **Conversation new module, free-text** — `confirmAndGenerate` in `public/static/admin-content-shell.js` (and the regen flow, #579).
- **Conversation new module, MCQ-only** — `createMcqOnlyModuleThenGenerate`, same file. A separate function that has repeated the other one's mistakes word for word twice now.
- **External-LLM import** — `applyExternalLlmJsonImport`, same file (#455).

### The title's shape is part of the contract (#918)

`localizedTextSchema` is `string | {all three locales}`, and the two shapes mean different things
(#892/#905): a bare string is «one language, not translated yet»; a full map asserts «this IS
translated». The conversation typed one language and sent three copies of it, so the publish gate
(point 18) found no gap in a title nobody had translated — an English module title reached Norwegian
participants through the gate built to stop exactly that.

So: **send the string as a string.** Only pass an object when the value really is translated — the
external-LLM import is the one caller that can receive one, and it must pass it through unchanged
rather than flattening it. Note that the import is also the only path where the lie survives to the
gate: the other two put a bare string in `sessionDraft.title`, which `normalizeModuleTitlePatch`
carries to the first save, so the module row corrects itself. The import put the map in both places.

**Guards:** `test/e2e/admin-content-module-library.spec.ts` (library dialog → POST → conversation
route); in `test/e2e/admin-content-workspaces.spec.ts`: "shell can create a new module…", "the
conversation creates a module with a one-language title, not three copies of it" (free-text +
MCQ-only), "an external-LLM import carries the title's real language through to the save" (both
directions — bare string stays bare, locale object passes through).

## 4. Module-type (assessment mode) selection — 3-way (#525/#578)

`FREETEXT_PLUS_MCQ` / `MCQ_ONLY` / `FREETEXT_ONLY` is chosen in **two** surfaces (three until
#896 S3c deleted the advanced editor's radio fieldset along with the page):

- Conversation new-module step and conversation **regen** step — `public/static/admin-content-shell.js`.
- **Innstillinger tab (#896 S3b)** — `renderSettingsPanel` / `saveSettingsInBackground` in
  `public/static/admin-content-shell.js`. The only surface that changes the type on an EXISTING
  module. Two rules live here and nowhere else: availability is computed from the module's
  version **history** (not the current version's pointers, or a switch becomes irreversible), and
  the assessment policy is carried whole (sending only the MCQ rule silently reverts totalMin,
  the practical minimum and the borderline window to platform defaults).

**Guards (`test/e2e/admin-content-workspaces.spec.ts`):** "authors a FREETEXT_ONLY module version", "authors an MCQ-only module version", "shell regen flow can switch the module to …".

## 5. Result score-row display per mode (#591)

`renderResultSummary` (`public/participant.js`) shows/hides score rows by mode — each branch is a surface:

- `MCQ_ONLY` → hide practical row · `FREETEXT_ONLY` → hide MCQ row · `FREETEXT_PLUS_MCQ` → show both.

**Guards (`test/e2e/participant-mcq-only.spec.ts`):** the triad — "MCQ-only result … not practical", "FREETEXT_ONLY result hides the MCQ score row", "FREETEXT_PLUS_MCQ result shows both …".

## 6. Course certificate display — multiple places (#550 / #580)

A completed-course certificate surfaces in **three** views (four until 2.126.0 retired `/participant/completed`). All of them fetch
`GET /api/courses/completions` and turn a completion into a link to the printable view — a
change to issuance, fetch-wiring, or rendering must be verified on all three:

| Surface | File | How completions load |
|---------|------|----------------------|
| Result banner and certificate link on the course card in «Mine kurs» | `public/participant.js` (`participantCompletions`, `course-certificate-link`) | `/api/courses` + `/api/courses/completions` together on render (`Promise.all`) |
| `/profile` → fanen «Beståtte kurs» (2.141.0; link only, no certificate id) | `public/profile.js` | on profile render, together with `/api/me/stats` |
| Printable `/certificate?id=…` | `public/certificate.js` | fetches `/api/courses/completions/:id` |

**One name (#1162, 2026-11-21):** the certificate is «Kursbevis» («Course certificate»), and every link to it says
**«Vis kursbevis»** («View certificate» — shortened 2026-11-22, see below), also on a phone: the course row (`courses.certificate.view`), the older-version
note (`courses.certificate.earlier`, «Vis kursbevis for versjon {n}») and the profile (`profile.courses.view`). «Sertifikat» is
not used for it. Guard: `test/e2e/participant-flow-1162.spec.ts` (three languages, 390 and 360 px, in Arial — the widest
font we measured; Windows' Segoe UI hid the problem locally).

English link text shortened in 2.178.1: «View course certificate» left a 360 px course row about 80 px for the title, so a
short title broke mid-word («Personve-rn»). The guard now also asserts that a short title stays on one line.

**Same tab (#1162):** none of the three links has `target="_blank"`, so the browser's Back returns to where the participant was:
the course with the open item (#1158 keeps both in the address), the list, or the profile on the tab «Beståtte kurs» (the profile
keeps its tab in `history.state.profileTab`). The profile link carries `&fra=profil`; `certificate.js` then points the page's own
link to `/profile` with «← Tilbake til profilen» (`certificate.backToProfile`). Without it the link is «← Tilbake til Mine kurs» to
`/participant`. A new way into the certificate that is not «Mine kurs» needs its own `fra` value. Guard: the same spec («skive 3»).

**Issuance gates (server):** a completion is issued when **all modules passed AND all sections
read**, for any course with ≥1 element — including **module-less reading courses** (#476/#580).
`reconcileCourseCompletionsForUser` (run on `GET /api/courses/completions`) backfills any missed
event-driven issuance. See `src/modules/course/courseCompletionService.ts`.

**Guards (all run locally with no DB — static-server + mocked routes):**
`test/e2e/participant-certificate.spec.ts`,
`test/e2e/profile-stats-1138.spec.ts` (the profile link; it replaced `profile-certificate-link.spec.ts` in the
2026-11 test review), `test/e2e/participant-course-banner.spec.ts` (#630 —
result-banner surface), plus server-side `test/m2-course-completions.test.ts` (issuance + reconcile,
incl. module-less). All three surfaces have guards.

**Pre-deploy gate:** run the journey locally before deploying any cert change —
`npx playwright test --config playwright.admin-content.config.ts test/e2e/participant-certificate.spec.ts test/e2e/profile-stats-1138.spec.ts test/e2e/participant-course-banner.spec.ts` (~10s, no Docker/Postgres).

## 6b. Participant course view — opening an item inline (#865)

A course item opens in the SAME inline, in-place model whether it is a **section** or a **module** — a
`.course-inline-panel` under the row in `#courseDetail_<id>`, natural height, one open at a time. There
are two distinct code paths + a relocated singleton to keep in sync when touching this.

| Surface | Where | Notes |
| --- | --- | --- |
| Section open | `public/participant.js` `renderSectionReaderInto(panel, courseId, entry)` | Was the `#sectionReaderOverlay` modal (removed). Fetches `/api/courses/:id/sections/:sid`, hydrates asset images. **No discussion board since #923** (course level only) and **one combined action button since #924**. Reuses ids `#sectionReaderTitle`/`#sectionReaderBody`/`#sectionReaderMarkRead`. |
| Module open | `openInlineItemByEntry` → `openCourseModule` → `renderCourseDetailModules` → `reopenInlineAfterRender` → `buildModuleInlinePanel` | Relocates the singleton `#moduleWorkspace` (wraps `#submissionSection`/`#mcqSection`/`#assessmentSection`/`#appealSection`) into the row's panel. |
| Re-render safety | `restoreModuleWorkspaceHomeIfInside(container)` before every `innerHTML=""` in `renderCourseDetailModules` **and** `renderParticipantCourseAccordion`; `reopenInlineAfterRender` after | The accordion rebuilds via `innerHTML=""` frequently — the workspace MUST be moved back to `#moduleWorkspaceHome` first or it is destroyed. **Was documented but not enforced** — `renderParticipantCourseAccordion` lacked the call, and v2.11.5 routed the language switch through it, turning a hard-to-reach path into a one-click one. Now guarded: `participant-course-sequence.spec.ts` → "switching language while a module is open does not destroy the module workspace". |
| Standalone module path | `renderModules` card click | Non-course-only (dev/test) flow uses the workspace at home; the click first `collapseInlineOpen()` + `restoreModuleWorkspaceHome()`. |
| Home visibility | CSS `body.participant-course-only #moduleWorkspaceHome { display:none }`; set in `applyCourseOnlyMode` | Course-only shows the workspace ONLY inline; standalone keeps the home location. |
| Shared state | `inlineOpen`, `courseSequences`, `collapseInlineOpen`, `nextEntryAfter` | One-open-at-a-time. Since #1162 slice 5 (2.184.0) the module panel has the section reader’s frame: one primary button at the bottom, only when the module is PASSED — «Gå videre», «Avslutt kurset» on the last step (no server call: the pass already completed the course), or what is outstanding (`buildModuleAdvance`). «Gå til neste element» is gone. |
| List vs. course state | `focusedCourseId`, `applyCourseFocusState`, `focusCourse`, `unfocusCourse` (#921/#922) | Opening a course hides every OTHER `.course-accordion-item` and reveals `#courseBackBar`. An inline-open item MUST be collapsed before the course is hidden (`unfocusCourse` → `collapseInlineOpen`) or the singleton workspace ends up inside a `display:none` subtree. |

| Reading mode (#1079) | `openInlineItemByEntry` adds `course-reading` on the `.course-accordion-item` when a SECTION opens, and `reopenInlineAfterRender` for both types (a MODULE since #1162 slice 5, 2.184.0); `collapseInlineOpen` removes it. CSS in `participant.html` («Lesemodus») hides everything in the course that is not the open section (`:has()`, never `.hidden`), restyles the panel as a sheet, and shows the width switch (`.course-reading-width`, `data-reader-width` on the panel, remembered in `localStorage` `participant.readerWidth`). Modules are in reading mode too since 2.184.0, without the width switch (they hold a form, not reading text): header «Test», «Steg n av N», «← Tilbake til kurset» on the right, and the title on the sheet (`.course-reading-title`, shown ≤ 600 px where the header title is hidden). Guard for modules: `test/e2e/participant-module-reading-1162.spec.ts`. | Guard: `test/e2e/reading-mode-1079.spec.ts`. A test that expects the course header, other steps or the discussion toggle to be visible while a section is open must close the reader first (`participant-section-advance.spec.ts` was changed for this). |

**Pre-deploy gate:** `npx playwright test --config playwright.admin-content.config.ts test/e2e/participant-mcq-only.spec.ts test/e2e/participant-inline-open.spec.ts test/e2e/participant-course-sequence.spec.ts test/e2e/participant-course-focus.spec.ts test/e2e/participant-section-advance.spec.ts` (~10s, no Docker/Postgres). `participant-inline-open` is the consistency guard (section + module both inline, one open, workspace relocated); `participant-course-sequence` guards the serial presentation; `participant-course-focus` guards list-vs-course state (#921/#922); `participant-section-advance` guards the combined advance button and the absent item-level discussion (#923/#924), and since the 2026-11 test review also the section reader (image hydrated to `blob:`, «Avslutt kurset», reader closes) that `participant-section-reader.spec.ts` covered.

## 6b. Course versions — minor or major (#934, 2.129.0)

A certificate applies to the course's **major** version (`Course.versionMajor`/`versionMinor`,
`CourseCompletion.versionMajor`); design and decisions in `doc/DESIGN_934.md`. The version rules live
in `src/modules/course/courseVersioning.ts`. **Every** way content goes live in a course, or its version
changes, calls ONE function — `applyCourseVersionChange` (or `applyMinorVersionToCoursesContaining`, which
calls it) — that owns the holder check, the `course_version_required` rule, the row lock, the snapshot and
the bump (product owner 2026-11-02: shared code, not duplicated logic). `test/course-version-write-guard.test.js`
fails if anything else writes `Course.versionMajor/versionMinor` or `CourseVersion` rows. The three dialogs
(form, the course's «Publiser», «Publiser kurs») share one client helper, `mountCourseVersionChoice`. #1140 etappe 3b
(2.208.0): «Publiser nye versjoner» is no longer a step of its own; the new versions go out with the course's «Publiser».

**Ways in:**

| Surface | Code | Version |
|---|---|---|
| Course form, content changed (added / taken out / moved) | `admin-content-courses.js` `saveCourse` → `askCourseVersion` (`#courseVersionDialog`) → `PUT /courses/:id/content` `{ …, items, version }` → `updateCourse` → `setCourseItems` (one transaction) | The author's answer. Asked only when `certificateHolders > 0`; default minor; Cancel/Esc saves nothing. Title and content in ONE call to a separate endpoint (an old server answers 404 during a rollout). #934 (2.131.0): an existing course is ALWAYS saved in that one call, also with unchanged content, with `expectedRevision` (the detail's `contentRevision`); `409 course_changed` keeps the form as written. If `GET …/items` fails the form shows `courses.itemsLoadError` and does not save (no module-only fallback). A new course: `POST` then `PUT …/items` (never been out, no counter needed) |
| Course form, only title/description | The same `PUT /courses/:id/content` call as above (since 2.131.0) | Minor, no question (compared as content, `sameLocalizedText`) |
| The course's «Publiser» (#1140 etappe 3b, 2.208.0; was «Publiser utkastet» and «Publiser nye versjoner») | `publishCourseDraftFromForm` → `askCourseVersion` (`#courseVersionDialog`, the new versions listed in `#courseVersionList`) → `POST …/draft/publish` `{ loaded, versionIds, version }` → `publishCourseEdition` (`courseEditionPublish.ts`) | The author's answer, one for the course. Draft, new versions and ONE version change in ONE transaction (all or nothing); the snapshot is taken before anything is written. «Ta i bruk» alone is changed content |
| Legacy `PUT …/modules` | `setCourseModules` | Minor |
| Import `updateExisting` | `contentImportService.ts` | Published course (2.214.0, #1140 etappe 4b): NO version at import — everything goes to the course's draft, and the version is decided once by «Publiser». Unpublished course that has been out: minor, one bump per import |
| «Publiser kurs» with new (draft) items | `#cascadePublishDialog` (`#cascadePublishVersion`) → `POST …/publish` `{ publishItems, courseVersion }` → `publishCourseCascade` | The author's answer when the course has been out and has certificate holders; one transaction. First publish: 1.0, no question |
| Section published on its own page | `publishSection` → `applyMinorVersionToCoursesContaining` | Minor for every course it is in (design: «Ingen — mindre for kursene»). Saving and renaming are drafts since #1163 and give no version |
| Module published on its own page, module import, calibration thresholds | `publishModuleVersion`, `publishModuleVersionWithThresholds` → `applyMinorVersionToCoursesContaining` | Minor for every course it is in — interim; the per-course major/minor choice is slice 5 |
| Unpublish, archive, restore, plain republish with nothing new | — | No content goes live: no version |

A course that has **never** been published gets no version (it becomes 1.0 at first publish). One that
has been out — published now, has a slug, or has certificates — is versioned also while unpublished.
A major version with nobody holding a certificate for the current major version becomes minor.

**E-mail on a new major version (#934 slice 4b, 2.132.0).** A major version creates one `CourseVersionNotice` row
per recipient inside `applyCourseVersionChange` (so every way in above that can give a major version — the form,
`PUT …/items`, the course's «Publiser», «Publiser kurs», import `replaceExisting` — creates them; the guard test
forbids creating them anywhere else). Recipients: `findMajorVersionRecipients` (certificate for the course, active,
not anonymized, one per person; #1196: the job and the outbox handler also require that the person still sees the course,
with `findLearnersSeeingCourses` — otherwise `skipped`/`not_visible`, so the dialog count can exceed the e-mails sent); the three dialogs show the same count as `majorEmailRecipients` and, over 200,
require a tick (`courseVersionAnswer`) and send `confirmEmailRecipients` — the server recounts and answers `409
major_email_confirm_required` without it. Sending: `CourseMajorEmailMonitor` → `runCourseMajorEmailSchedule` →
outbox `course_major_version_notification` → `deliverCourseMajorVersionNotice` (`courseMajorVersionEmail.ts`), only
with `COURSE_MAJOR_EMAIL_ENABLED=true` on the worker. From 2.221.0 (#1201) the job waits one hour after the publish
(`COURSE_MAJOR_EMAIL_DELAY_MS`) before it queues a row, and the dialogs say so (`courses.version.majorEmailOne/Many`). **Undo (#1201, 2.222.0):** within that hour the course's owner can undo the major version: `POST …/courses/:courseId/undo-major-version` → `undoCourseMajorVersion` (`courseVersioning.ts`, the ONE way back; it deletes the waiting rows, then counts what is left, lowers the raised requirements through `lowerModule/SectionRequirementAfterUndo`, deletes the `CourseVersion` row and handles certificates issued on the undone major). Surfaces: the line and button in the course builder's header (`courseMajorUndoHtml` / `undoCourseMajorFromForm` in `admin-content-courses.js`, fed by `majorUndo` in the course detail from `findMajorUndoOffer`), the sentence in the three version dialogs, and the error texts `errors.api.major_undo_*`. Guards: `test/course-version-write-guard.test.js`; tests: `test/m2-course-major-undo-1201b.test.ts`, `test/e2e/admin-content-course-major-undo-1201b.spec.ts`. The e-mail uses the shared illustrated template
(`renderIllustratedEmail` / `deliverIllustratedEmail`, `src/modules/certification/illustratedEmail.ts`, image
`kurs-ny-versjon.jpg` from the mascot pack, `mascots/seilbat/images/`, as a CID attachment; see §29) that all e-mails to people using the platform go through
(#1141, 2.138.0). The template inserts our own link (`emailLinks.ts`, on when `PUBLIC_APP_BASE_URL` is set on both app
and worker) and neutralizes addresses in other text (`github[.]com`).

**Section rule:** a major version writes `CourseVersion` rows (N−1: the section versions just before
the change; N: just after). Every reader of «which sections has the participant read» goes through
`findSectionReadCredit` (`src/modules/course/sectionReadCredit.ts`, #1156: reads from every course with the section, see §34),
which applies `readCountsForCurrentVersion`: the certificate gate, the course detail's `read`, progress in «Mine kurs» and the
course report must agree. `markSectionRead` gives a read that no longer counts (in any non-archived course with the section) a new
timestamp.
**Learner lock, locked issuance, the version the learner saw (#934 slice 5a-1, 2.133.0).** `src/db/contentLock.ts`:
`runContentReadForLearner(userId, cb)` takes the content lock shared and then the learner lock (submission, section read,
certificate); `runLearnerWrite(userId, cb)` takes only the learner lock (decisions). Order is always content → learner →
audit. The clients are branded (`LearnerContentTx`, `LearnerTx`), and the functions that write what a learner has done
take only them: `submissionRepository.create`, `decisionRepository.createAssessmentDecision`,
`certificationRepository.upsertCertificationStatus`, `courseRepository.markSectionRead` and
`createCourseCompletion`. A certificate is issued in one place, `evaluateCourseCompletionLocked`
(`courseCompletionService.ts`), with three ways in: the worker (outbox `course_completion_check` →
`checkAndIssueCourseCompletions`, one transaction per course), the read route (`checkCourseCompletionForCourse`, the
read's own transaction), and the certificate page (`reconcileCourseCompletionsForUser`, one transaction per course that
looks due, stops on `content_busy`). The participant page sends the version it showed: `moduleVersionId` on `POST
/api/submissions` (`participant.js`, the create-submission handler) and `sectionVersionId` on `POST …/read`
(`postSectionRead`; both reader buttons stay disabled until the text has loaded). `409 module_version_changed`,
`section_version_changed`, `client_outdated`: texts in `participant-translations.js`; the draft stands (autosave and `beforeunload`).
Text in a draft for fields the module no longer has is carried along and shown read-only in `#orphanedDraftTexts`
(`orphanedDraftTexts` in `participant-console-state.js`, 2.133.1) until the learner submits or clears the draft.
`apiFetch` (`api-client.js`) retries `503 content_busy` after 1, 2 and 4 seconds, on every call outside `/api/admin/` and `/api/calibration/`. Guards:
`test/content-lock-write-guard.test.js`, `test/m2-learner-lock-934-5a1.test.ts`,
`test/e2e/participant-seen-version-934-5a1.spec.ts`, `test/dom/api-client-content-busy.dom.test.js`.
**Module version numbers, requirement per course, passes per submission (#934 slice 5a-2, 2.134.0).** Written next to today's rule;
no reader of progress has moved (that is 5a-3). `ModuleVersion.versionMajor`/`versionMinor` are set in one place,
`createAdminContentWriter(tx).publishModuleVersion` (`resolvePublishNumber` in `moduleVersioning.ts`), under the exclusive content
lock, with history lacking numbers numbered first (`numberModuleHistory`). `CourseModuleRequirement` is written only in
`moduleVersioning.ts`: `raiseModuleRequirements` on a major version, `syncModuleRequirements` wherever course items are written
(`writeCourseItems`, `setCourseModules`). `ModulePass` is written by `recordModulePassFromDecision`, called from
`upsertCertificationStatusFromDecision`, before its downgrade guard. `findCreditedModuleIds`/`findCreditedModules`
(`moduleCredit.ts`) is the rule 5a-3 switches on. Backfill `npm run module-credit:backfill` (`moduleCreditBackfill.ts`), comparison
`npm run module-credit:compare` (`moduleCreditComparison.ts`), read-only checks `scripts/maintenance/module-credit-precheck.sql`. `409
module_version_number_fixed` and `409 module_version_outdated`: texts in `participant-translations.js`. Guards:
`test/content-lock-write-guard.test.js` (placement of these writes), `test/m2-module-credit-934-5a2.test.ts`.

**The switch and passes per course (#934 slice 5a-3, 2.135.0).** `module_pass_per_course` in `PlatformConfig` (`modulePassSwitch.ts`), off everywhere, read on the client of the decision, never cached; with it off everything is as in 2.134.0. **Every reader of progress in a course goes through `findModuleProgress`** (`moduleCredit.ts`), which picks the rule: the certificate gate (`courseCompletionService.ts`, all three ways in), «Mine kurs» and the course detail (`routes/courses.ts`), the course report and its CSV (`courseReport.ts`). `CertificationStatus` is still written; from 2.181.7 (#1192) no surface reads its status (the module status report reads `ModulePass`, see below). With the switch on: `SUPERSEDED` is not written and the #997 e-mail is not sent (`publishModuleVersion`: `409 client_outdated`); `POST …/publish-versioned` and `POST …/publish-pending-versioned` (`versionedPublishService.ts`) take an answer per course (both replaced by #1140 stage 3a/3b; the course routes were removed in 2.211.0), and `applyCourseVersionChange` raises the requirement (`raiseModules`) in the same call that makes the major version; `publish-pending` keeps working for an old tab, with modules as minor (removed in 2.211.0); «Publiser kurs» refuses a module that has been published before (`409 course_publish_has_republished_modules`). The participant page opens a module from the course with the course's status: `retakeRequired` on the course detail, only with the switch on, read by `courseRetakeApplies` (`participant-console-state.js`) and `openCourseModule`/`activateParticipantModule` (`participant.js`). The dialogs are 5b. Guards: `test/content-lock-write-guard.test.js` (readers, relations, `SUPERSEDED`, the switch), `test/m2-module-pass-per-course-934-5a3.test.ts`, `test/e2e/participant-course-retake-934-5a3.spec.ts`.

**Only in courses the participant sees (2.192.0; product owner 2026-11-28).** `findModuleProgress` counts a pass in a course only when the participant sees it (open, or restricted and assigned — `findLearnersSeeingCourses`, as section reads since #1156), and in an archived course only a pass on a submission **submitted** up to `archivedAt`. Callers that know the visibility pass `knownVisibleCourseIds` (course detail, «Mine kurs», the gate from reading/reconciliation, the worker after a pass, the archive's issuance); the course report, «midt i kurset» and the delete guard look it up once per call. The module reports with a course selected do NOT apply it (`visibility: "ignore"`). Known gap: the course report's participants and «midt i» still include submitters who do not see a restricted course (Entra classes, #996; safe direction). Guard: `test/unit/module-credit-visibility.test.ts`, `test/m2-module-credit-visibility.test.ts`.

**Passed without a course (#1192 point 1, 2.181.7).** The surfaces that have no course ask **`findModuleStanding`** (`moduleCredit.ts`, same file and rule as `findModuleProgress`): module reports (`completionReport.ts`: `completion`, `pass-rates`, `completion/details`, `module-learners` and their CSV), the recertification report (`reviewAppealReport.ts`, status from `ModulePass`; `CertificationStatus` is only the population), the profile (`myStats.ts`, `passedModules` and totals) and the counts before a publish (`countCurrentModulePasses`: `modules/:id/passed-count`, `passedCount` in `pending-versions` until 2.211.0). «Revised» there means a newer major version of the MODULE (product owner, answer A); with `courseId` the course requirement applies. The person outcome is `personModuleOutcome` (`completionReport.ts`). Not changed: the delete guard on `CertificationStatus` rows (foreign key `Restrict`), the activity log and MCQ analytics (events/attempts), and the participant module card/auto-start (course-only mode; the course context gives `retakeRequired`). Guard: `test/m2-module-standing-reports-1192.test.ts`.

**The deadline and a new major version (#1192 point 2, 2.181.8).** One rule for which deadline applies to a person in a course, **`effectiveDeadline`** (`src/modules/course/effectiveDeadline.ts`): an assignment (`CourseEnrollment` INDIVIDUAL/DEPARTMENT) wins even without a deadline; a SELF enrolment is not an assignment; otherwise the earliest deadline from active classes, and on an equal date the latest `dueSetAt`. Used by `getClassAssignedCourseDeadlines` (classService), Status (`resolveCourseAudience`), the reminders (`gatherCandidates`: the deadline is chosen BEFORE the reminder window, `findAssignmentsForPairs`), the weekly e-mail, `/api/courses/enrollments` (`listParticipantEnrollments`) and the class deadline in the assignment e-mail. Before, these four merges disagreed. **`dueSetAt`** on `CourseEnrollment` and `CourseGroupAssignment` (migration `20261124210000_course_deadline_set_at`) is when the deadline was last set or changed; written only by `enrollmentRepository.assignEnrollment` and `classRepository.assignCourseToClass`, and only when the date changes (`dueAtDiffers`); NULL = before the field existed = old (answer B). **`newVersionDeadline.ts`**: a certificate for an OLDER major version counts as completed unless the effective deadline was set after the course's current major version (`CourseVersion.publishedAt`) — `isCertifiedForDeadline` for `deriveStatuses` (/enrollments, admin list, Status, reminders) and the weekly e-mail, `deadlineReopensCourse` for the course report (detail `NEEDS_NEW_VERSION` and the summary's completed count). The assignment e-mail has the same rule in SQL (`courseAssignmentNotice.ts` condition 8: a path opened after the version AND a class deadline set after it) and says «ny versjon av et kurs du har fullført» (`newVersion`). «Mine kurs» is unchanged: it shows no deadlines, and an older certificate already shows «Ny versjon». Guards: `test/m2-effective-deadline-1192.test.ts`, `test/m2-new-version-deadline-1192.test.ts`, `test/unit/effective-deadline-1192.test.ts`, `test/m2-course-assignment-email-1142.test.ts` (#1192 cases).

**The dialogs and the version number (#934 slice 5b, 2.136.0).** One choice, shared: `public/static/course-version-choice.js` (`mountCourseVersionChoice`; `mountAffectedCourses`, one choice per course, was removed in 2.211.0). **The server decides which dialog is shown:** with the switch off, or against an old server, every dialog below is the old one, unchanged. **Only a course's owners or an administrator choose a major version for it (2.137.0):** `canChooseVersion` per course gives a row without choices, and the server enforces it with `403 course_version_not_owner`.

| Way in | Switch on | Switch off / old server |
|---|---|---|
| Module page, «Publiser» (`admin-content-publish.js` `publishLatestDraftInBackground`) | `GET …/publish-preview-versioned` → `#modulePublishDialog` → `POST …/publish-versioned`. A version with a number, or the first publish: no question, sent as minor. **From 2.207.0 (#1140 stage 3a) no course list:** only minor/major for the module and one sentence on the consequence (`#modulePublishConsequence`, from `coursesOnLine`/`coursesWithModule`); always asked when the module is in a course. Guard: `test/e2e/admin-content-module-publish-934-5b.spec.ts` | The preview answers `409 module_versioning_not_active` or 404 → `passed-count` → #997 question → `POST …/publish` |
| Course, «Publiser» (#1140 etappe 3b, 2.208.0; `openPendingPublishDialog` and the choice per course are gone) | `newVersions` in the detail (no draft) or the draft → `askCourseVersion` → `POST …/draft/publish` | `publish-pending` and `-versioned` answered `409 client_outdated` from 2.208.0; removed in 2.211.0 (#1140 3d) |
| Course, «Publiser kurs» (`commitCoursePublish`) | #1140 etappe 3b (2.208.0): the stop `course_publish_has_republished_modules` is gone. The author's new versions of live items are in the preview (`newVersion: true`) and go out with the cascade. 2.210.0: another author's never-published module stops a non-administrator (`item_not_owned`), another author's never-published section stays hidden (`staysHidden`), as in the course's «Publiser» | — |

Until 2.207.0 (the dialogs with a choice per course), a rejection at sending: `409 module_versioning_not_active` or 404 → the old way. `400 course_version_required`, `403 course_version_not_owner`, `409 affected_courses_changed`, `409 major_email_confirm_required` (and `pending_versions_changed` for the course) → the dialog again with fresh numbers and a notice, every course back on minor. Any other error is shown; nothing is published. The numbers (`certificateHolders`, `majorEmailRecipients`, `published`) come from the server. A course with no certificate holders has no buttons: it gets a minor version whatever is answered, and an answer for it is not sent, so one that gains a holder after the dialog opened is rejected and asked about.

**Version number:** `public/static/version-label.js`. Participant module list (`participant.js`), module library chip (`admin-content-library.js`), module page head and version history. A version never published has no number. The calibration page still shows `versionNo`, and sections have no numbers. **Course export:** `versionMajor`, `versionMinor` as information; the import does not read them.

**Guards (5b):** `test/e2e/admin-content-module-publish-934-5b.spec.ts`, `test/e2e/admin-content-course-pending-934-5b.spec.ts` (both directions of switch and server, what is sent, 390 and 360 px), `test/e2e/module-version-number-934-5b.spec.ts`, `test/unit/version-number-export-934-5b.test.ts`, `test/m2-course-export-version-934-5b.test.ts` (through the routes), `test/stage/release-2-136-dialogene.spec.ts`.

**Guards:** `test/m2-course-versions-934.test.ts` (through the routes),
`test/e2e/admin-content-course-version-934.spec.ts` (dialogs), `test/e2e/course-versions-934.spec.ts`
(participant, certificate, profile, results).

## 6a. Course import — two modes (#433 / #1095 / #1140 etappe 4b)

`POST /api/admin/content/courses/import` (`src/routes/adminCourses.ts` → `importCourseFromEnvelope`
in `contentImportService.ts`): `createNew` (default: a new course, items created, published if the
file says so) and **`updateExisting`** (#1095: new unpublished versions on items the file recognises
by `origin`, unpublished new items placed where the file has them, unlisted items taken out, nothing
published). `replaceExisting` is gone for courses since 2.214.0 (`400 import_mode_unsupported`).
**Since 2.214.0 (#1140 etappe 4b) `updateExisting` on a PUBLISHED course writes to the course's
DRAFT** (`saveCourseDraftLocked` in `courseDraft.ts`, `source: "import"`): fields and item list; the
course row, version and items are untouched until `POST …/draft/publish`. An unpublished course is
written directly. The basis (`readCourseUpdateGround`) is the draft's list when there is a draft,
else the course's; per-item `discussionsEnabled`/`shownMajor` come from it, not from the file.
The export (`adminContentQueries.ts`) writes `origin` on the course (`courseId`, `contentRevision`,
`draft`) and on every item (`versionNo` = the version the file carries); the file must be made from
the current draft/course (`assertFileMadeFromCurrentEdition` → `409 import_course_changed` /
`import_skill_outdated`); the plan is `courseUpdatePlan.ts` (pure); the service rejects a stale item
(`origin_stale`) and CLONES items the author does not own that the file changed — a new unpublished
item with the file's content, `copiedFromId` = the original, owned by the course's owners, in the
original's place; the original is untouched (`assertContentOwnership`, admin bypass;
`summary.clonedIds`). **Producers of course files must carry the course's whole `origin`:** the
skill's `adjust-from-export.mjs` and `export-validate.mjs` do. The
admin dialog `#courseImportChoiceDialog` (`admin-content-courses.js`, `askImportChoice`, texts via
`data-i18n`, translated by `translateStaticText` at init and on language switch) offers update vs
new when the file's course exists;
the summary is shown on the course page after navigation (`queueToast`/`flushQueuedToast` in
`toast.js`).
**Hazard:** a new way to add items to a course must go through `setCourseItems`, and a new way to
write a section version must keep the live version untouched (`appendInactiveSectionVersion`). A
draft module must never be placed in a published course (I1: participants cannot complete it).
After an update, a live section with a newer version shows «Publiser ny versjon» in the sections list
(`data-action="publish-new"`) and in the editor (`#sectionPublishNewBtn`, from `hasUnpublishedChanges`);
both call the ordinary `POST /sections/:id/publish`, which activates the newest version (2.88.3).

## 6b-1. Participant course list — order (#1093)

`GET /api/courses` sorts in `src/modules/course/courseOrdering.ts` (`sortCoursesForParticipant`):
courses with `Course.sortOrder` first, ascending; the rest alphabetically by the title in the
participant's locale (`Intl.Collator`, numeric, case-insensitive). `participant.js` only partitions
into ongoing / completed (#936) and never re-sorts. `sortOrder` is set in the course form
(«Innstillinger» tab, `#sortOrder`), accepted by `POST`/`PUT /api/admin/content/courses` (0–9999 or
null), and carried by course export/import (`courseExportPayloadSchema.course.sortOrder`, optional).
Guard tests: `test/unit/course-ordering-1093.test.ts`, `test/m2-courses-participant-flow.test.ts`,
`test/e2e/admin-content-course-sort-order-1093.spec.ts`. **Hazard:** a new list of courses for
participants must call the same function, or two lists order differently.

## 6b-2. Participant course view — the serial sequence (spine)

`renderCourseDetailModules` renders the course as **one spine with a single focal point**, not a flat
list of equal buttons. Three mutually exclusive row states, driven by `findNextIncompleteEntry`:

| State | Class on the row | Rendered as |
| --- | --- | --- |
| Completed | `.course-step--done` | One quiet line: kind label, title, status pill, «Se igjen» |
| Current (first incomplete) | `.course-step--now` | The only card — position, title, primary CTA |
| Later | `.course-step--ahead` | Dimmed title line. **Still clickable** |

**Invariants to preserve when touching this:**

- `.course-item[data-key][data-type]`, the `.course-module-row` class on the row button, and the
  `.course-inline-panel` sibling are the **stable hooks** for the inline-open machinery (6b) and for
  every participant e2e. Restyle freely; do not rename these.
- Rows live inside `.course-sequence` (which draws the spine), not directly in `#courseDetail_<id>`.
  `restoreModuleWorkspaceHomeIfInside` / `reopenInlineAfterRender` still take the outer container.
- **Type is carried by shape, status by colour** — circle = reading material, rotated square = test
  (`.course-step-mark`, keyed off `[data-type]`). Never encode type in colour: green already means
  "completed" for both kinds. The `.course-sequence-legend` is required, not decoration — a diamond
  means nothing unexplained. Kind is ALSO in text (`.course-step-kind`) for screen readers.
- **Later steps are deliberately not locked.** `available` means "published", not "unlocked"; there is
  no backend sequence gating. This is presentation only — the invitation is removed, the ability is
  not. If real locking is ever added, it belongs in the API, not here.
- Participant vocabulary is **«Lesestoff» / «Test»** (`courses.kind.*`); «seksjon»/«modul» remain
  author/system words. Adding a locale? All three (`en-GB`, `nb`, `nn`) are parity-checked by
  `test/participant-translations.test.js`.
- **Never mute a step with `opacity`.** v2.11.0 shipped `opacity: .72` on later steps and measured
  **2.91:1** — below WCAG AA. Opacity hits title, kind label and status pill alike and is invisible
  to the tokens. Quiet comes from size, weight and chrome; contrast stays ≥ 4.5:1. Guarded by
  `participant-course-sequence.spec.ts` → "every step label meets WCAG AA contrast", which folds in
  inherited opacity when it measures.
- **The course-level discussion is collapsed by default and mounted on first open**
  (`.course-discussion-toggle` / `.course-discussion-body`). Once the sequence went quiet, an
  always-expanded board outweighed the course content. Since **#923 it is the ONLY discussion
  surface** — see entry 16. Guarded by "the course-level discussion stays collapsed until asked
  for"; `participant-discussions.spec.ts` expands it first.
- **The list and the open course are two states, not two panes (#921/#922).** The list auto-loads
  (`loadParticipantConsoleConfig` ends with `loadParticipantCourses()`) and every card is expanded —
  progress bar + certificate are visible without a click. **#939:** a COMPLETED course is one green row instead, and the certificate rides on the row as `.course-certificate-link`, not in a `.course-certificate-banner` in the body. ⚠️ "Completed" here means `isCourseCompleted()` — certificate issued OR status COMPLETED — because a certificate is permanent while a course that gains content falls back to IN_PROGRESS. Reading only the status made the row disagree with the sort order and dropped the certificate link entirely (found in QA, 2026-08-20); **#1137 (2.130.0) overrides #939 on the bar:** a COMPLETED row has a FULL GREEN bar (`.course-progress-fill.completed`, aria-valuenow 100, label «Fullført» — also when progress is e.g. 5/6 after a minor version, 2.130.1) and NO boat; a course in progress has the sailing boat (`.course-boat`, the bar fills from the right); a course not started has an empty bar and no boat. Guarded by `course-progress-boat-1137.spec.ts` and `participant-course-list-grouping.spec.ts`. only `.course-detail-slot` (the
  sequence) waits for the course to be opened. Opening a course hides the other cards entirely
  (`.course-accordion--focused .course-accordion-item:not(.is-focused){display:none}`), hides
  `#loadCoursesBtn`, and shows `#courseBackBar`. **The `.course-accordion-header` is no longer a
  disclosure toggle** — it navigates, and it is idempotent. `?courseId=` + `history.pushState`
  make the browser Back button do the same thing as the back link.
- **The section reader's action is ONE button (#924).** «Marker seksjon lest, og gå videre» marks
  read AND opens the next element in the same click. "Next" is read from `courseSequences`
  (the course's mixed item order) via `nextEntryAfter` — **never from a section-only list**, or a
  module deliberately placed between two sections would be skipped. The label changes when the next
  element is a module (`courses.section.markReadAndTest`). **#1162:** a section that is already read (`read` from the
  server, i.e. a read that counts for the course's current major version) gets **«Gå videre»** / **«Gå til testen»**
  (`#sectionReaderNext`, `courses.section.next` / `.goToTest`) and sends no new `POST …/read`; «Avslutt kurset» still sends it
  (it is the certificate gate). Guard: `participant-flow-1162.spec.ts` («skive 4», with the unread control). **The final element
  shows «Avslutt kurset»** (since #929; it replaced `markFinalSectionReadSilently`), which registers the read, because the
  certificate gate needs every section read (entry 6) and a reading-course's last section would otherwise be unreachable.

## 6c. Section HTML sinks + client/server sanitizer parity (#814)

Server-rendered learning-section HTML is injected via `innerHTML` in **two** places; both re-sanitize
client-side (defense-in-depth). The client policy MUST match the server or allowed embeds get stripped.

| Surface | Where |
| --- | --- |
| Server policy (source of truth) | `src/modules/course/sectionContent.ts` — DOMPurify + `ADD_TAGS:["iframe"]` + embed attrs + `ALLOWED_VIDEO_IFRAME_HOSTS` (youtube×3 + player.vimeo.com, https only) |
| Client sanitizer (mirror) | `public/static/sanitize.js` `sanitizeSectionHtml` — vendored DOMPurify `public/static/vendor/purify-3.4.10.es.js` |
| Sink 1: participant section reader | `public/participant.js` `renderSectionReaderInto` → `bodyEl.innerHTML = sanitizeSectionHtml(body.html)` |
| Sink 2: SMO editor live preview | `public/static/admin-content-sections.js` `refreshPreview` → `pane.innerHTML = sanitizeSectionHtml(data.html)` |

**Maintenance hazard:** if you change the server's allowed tags/attrs or the iframe host allowlist in
`sectionContent.ts`, update `sanitize.js` in the SAME change (the host list is duplicated). Guard test:
`test/e2e/participant-section-sanitize.spec.ts` (strips script/onerror/non-allowlisted iframe, keeps the
YouTube embed). Error strings must never be interpolated raw into `innerHTML` — `escapeHtml(String(err))`
or `showToast` (textContent); see `public/admin-platform.js` / `public/profile.js`.

## 6d. Content blocks in section text (#1079)

Five blocks are ordinary markdown read a second way while `marked` renders it — never a format of
their own: `> **Husk:** …` (highlighted box; the labels Viktig/NB/Advarsel/Important/Warning give
the warning colour), a fenced block marked `prompt` (prompt box with a copy button), `:::kort` …
`:::` around `###` headings (cards; `:::cards` works too), and an image first in a card heading or
in a table cell whose column has no name while another column has one (icon, 24 px; an image in a
named column, or in a table with no named column at all, stays a picture). **#1072:** `:::tenk <question>`
… `:::` (also `:::think`) becomes `<details class="content-think">` with the question in `<summary>`
and the answer inside (opens with click/Enter/Space, no script; the label follows the locale). Frames
cannot be nested — the first `:::` closes whichever frame is open. **#1074:** `:::sjekk <question>`
(also `:::check`), then 2+ options `- [ ]` with exactly one `- [x]`, then an explanation, then `:::`,
becomes `<div class="content-check" data-content-check>` with one `<button data-check-option
data-correct>` per option; `public/static/content-blocks.js` (`answerCheck`) marks right/wrong, shows
the explanation and announces the verdict (`aria-live`). Nothing is sent or stored; the answer key is
in the HTML by design. Fewer than two options or not exactly one `- [x]` → no block (text stays).
**#1110:** an indented line (2+ spaces or a tab) right under an option is that option's feedback →
`<p class="content-check-option-feedback" data-check-feedback="<option index>" hidden>` in the feedback area;
`answerCheck` shows the one for the chosen option. Without feedback lines the HTML is unchanged (pinned:
`test/unit/content-check-characterization-1110.test.ts`). **#1107:** `:::par [instruction]` (also `:::pairs`):
every non-empty line `- term = explanation` (split at the first « = »), 3+ pairs, no repeated term or
explanation — decided from the lines before anything is lexed — or no block. → `<div class="content-pairs"
data-content-pairs>` with a `<ul>` of the pairs (no-script and screen-reader form); `enhancePairs` builds
two columns of buttons (definitions shuffled, never in their own order), `pickPair` matches by
`data-pair-key`; the list stays for screen readers, visually hidden. Section only, like the three below.
**#1075/#1076/#1078:** `:::steg [title]` (also `:::steps`) and `:::repetisjon [title]` (also
`:::flashcards`) split their content at headings with the SAME helper as `:::kort`
(`splitAtHeadings` — a heading at any level starts an item; ≥2 items or no block). `:::steg` becomes
`<div class="content-steps" data-content-steps>` with an `<ol>` of every step (the no-script and
no-JS screen-reader form); `:::repetisjon` becomes `<div class="content-flash" data-content-flash>`
with a `<dl>` of term/explanation pairs. `:::skriv <task>` (also `:::write`): the trailing run of
`- [ ]` lines is the checklist, the rest the example answer (must be non-empty) → `<div
class="content-write" data-content-write data-write-key="<sha256(task+example), 16 hex>">` with a
`<textarea>`, `<details>` for the example and `<input type="checkbox">` per point — all working
without script. Labels per locale go to the client as `data-*` attributes. `content-blocks.js`
(`enhanceContentBlocks`, run at load and by a `MutationObserver` for HTML inserted later) turns the
steps into one-at-a-time with Forrige/Neste (`aria-disabled` at the ends), arrow keys, dots and an
`aria-live` count; builds the flashcard practice from the `<dl>` (the list stays for screen readers,
visually hidden); and keeps the write text in `sessionStorage` (gone when the tab closes — shared PCs) under `a2.skriv.<key>` (every access in
try/catch). Nothing is sent to the server or counted. **2.96.1:** the three are drawn ONLY in sections —
`renderSectionBlocks(markdown, locale, variant)` with `variant: "moduleText"` leaves their extensions out,
so in a module's text (task text, guidance, expected content) they stay plain text. Every server path
for module text goes through `renderModuleTextMarkdown` (`moduleService.briefFields`), and the module
workspace preview asks `POST /api/admin/content/sections/preview` for `variant: "moduleText"`
(`admin-content-preview.js` `hydratePreviewMarkdown`). Guards: `test/unit/module-text-blocks-2-96-1.test.ts`,
`test/module-task-markdown-1051.test.ts`, `test/e2e/module-text-without-practice-2-96-1.spec.ts`. Tables get `data-label` on every cell so the phone stacking rule in `shared.css` shows the
column name.

| Surface | Where |
| --- | --- |
| Rendering (source of truth) | `src/modules/course/contentBlocks.ts` — a `Marked` instance per locale with block extensions (`contentCards`, `contentThink` for #1072, `contentCheck` for #1074, `contentSteps`/`contentWrite`/`contentFlash` for #1075/#1076/#1078) and renderers for `code`, `blockquote`, `table`. Output is plain HTML with classes `content-callout`, `content-prompt`, `content-cards`, `content-card`, `content-icon`, `content-table`; both sanitizers (above) let it through on their default allowlist |
| Styles | `public/static/shared.css`, the block at the end («Innholdsblokker i seksjonstekst») — one place for the reader, the editor preview and module task text |
| Copy button, check yourself, steps, write, flashcards | `public/static/content-blocks.js` — delegated click/keydown/input listeners on the document, plus a `MutationObserver` that enhances steps/write/flashcards when section HTML is inserted. Loaded by `participant.html` (section reader AND module task text, which is rendered by the same `renderSectionMarkdown`), `admin-content-sections.html` (editor preview), and via `import` in `admin-content-preview.js` (module workspace preview) |
| Translator | `buildSectionLocalizationPrompts` in `src/modules/adminContent/llmContentGenerationService.ts` — marker words stay, `- [x]`/`- [ ]` stay, a feedback line stays indented under its option (#1110), `- ` and ` = ` stay in every `:::par` line (#1107), every heading in `:::steg`/`:::repetisjon` stays (guard: `test/unit/llm-content-generation-service.test.ts`). **#1109: and it is checked.** `localizeSectionContent` (also `localizeTitle` and the publish gate's field-by-field gap-fill), `localizeModuleDraft` and `localizeCourseCopy` call `assertTranslationKeepsStructure` (`src/modules/adminContent/translationStructureGuard.ts`) on every text field before answering; a changed frame is `422 translation_structure_changed` and the locale is dropped like any failed translation. Every way a platform translation is saved goes through those three: section editor «Oversett fra dette språket» (`admin-content-sections.js translateFromCurrent` — per locale, says which locale and why, keeps that locale's text), module save from Rediger / title edit / «Be om endring» / «Generer innhold» / «Oversett» in the chat (`admin-content-shell.js` `localizeDraftAcrossLocales*` → «Not translated to: …»), publish gate gap-fill (`admin-content-publish.js`), course title/description (`admin-content-courses.js`), list rename (`titles/localize`). MCQ (`generate/mcq/localize`) has no frames — question and options are plain text, and the answer key is carried by option index (`applyMcqTranslation`). SVG labels (`assets/localize`) are counted by their own rule. Guards: `test/unit/frame-structure-1109.test.ts`, `test/m2-translation-structure-1109.test.ts`, `test/e2e/translation-structure-1109.spec.ts` |
| Frame rule table (#1109) | `skills/a2-authoring-api/scripts/frame-structure.mjs` `FRAME_KINDS` — ONE entry per frame kind: marker words, what the opening line takes, the HTML class it is drawn as, and the shape a translation must keep (`sjekk`: answer pattern with an `f` after an option that has a feedback line (#1110), `steg`/`repetisjon`/`kort`: headings, `skriv`: checklist points, `par`: pairs (#1107)). Read by the skill (`localization-check.mjs`) and by the platform through `#frame-structure` (package.json `imports`). The platform counts headings with marked (`countTopLevelHeadings`, like `countItems`) and also compares the drawn HTML (`renderSectionBlocks`) |
| Skill | `produce-course.mjs` `frameProblems` (blank line above, nesting, unclosed; `FRAME_SHAPE_CHECKS`: 2+ options/one `- [x]`, 2+ steps/cards, a back on every card, an example answer); `localization-check.mjs` `checkAnswerPatterns` (#1074) and `practiceBlockShapes` (same number of steps, checklist points and cards in every language) — since #1109 both read `frame-structure.mjs`, and `checkLocalization` compares every frame kind (a lost `:::tenk` or `:::kort` stops too, and so does a frame that appears only in a translation); `references/section-content.md`, `figure-design.md` («same figure, one step highlighted») |
| Icon library | `![](icon:<name>)` — Lucide's names. `src/modules/course/iconLibrary.ts` reads the vendored bundle `public/static/icons/lucide-icons.json` (made by `scripts/icons/vendor-lucide.mjs`, `npm run icons:vendor`); `src/routes/icons.ts` serves `GET /static/icons/<name>.svg` (open, 404 for unknown); `sectionContent.ts` rewrites `icon:` to the route before sanitising and adds `content-icon`, dropping unknown names; `agentAuthoringValidationService.ts` rejects unknown names (`unknown_icon`). The skill's copy of the name list is `skills/a2-authoring-api/references/icon-names.txt` — regenerate both with the vendor script when the library is upgraded. The e2e static server (`scripts/test/admin-content-static-server.mjs`) mirrors the route |
| Guard tests | `test/unit/content-cards-characterization-1075.test.ts` (`:::kort` HTML pinned character for character from 2.95.0, before the heading rule moved into the shared helper); `test/unit/content-practice-blocks-1075-1076-1078.test.ts` (forms, non-forms, CRLF, nesting, sanitiser keeps textarea/checkbox/details/fieldset/dl/data-*/aria-*); `test/dom/content-practice-blocks.dom.test.js` (client functions, observer, storage errors); `test/e2e/participant-practice-blocks-1075-1076-1078.spec.ts` (reader: buttons + keyboard, write + reload, flashcards mouse + keyboard, 390 px, reduced motion, no-script CSS; editor preview); `test/e2e/participant-check-yourself-1074.spec.ts`; `test/e2e/participant-think-first-1072.spec.ts` (think-first: opens, keyboard, label per locale); `test/unit/section-content-blocks-1079.test.ts` (forms, non-forms, sanitisation inside blocks, `?locale=constructor`), `test/unit/icon-library-1079.test.ts` (library, route, rendering, validation), `test/e2e/content-blocks-1079.spec.ts` (1280/390/360: cards side by side vs stacked, column names on phone, copy, library icons at 24 px) |

**Maintenance hazard:** a new page that shows section HTML needs the `content-blocks.js` script tag
(copy, check yourself, and the steps/flashcards would otherwise stay plain lists); the CSS comes with
`shared.css`. A new frame that splits at headings uses `splitAtHeadings` — not a copy of the loop. The skill (`skills/a2-authoring-api/references/section-content.md`)
writes these forms — change the syntax in both places or courses from the skill stop rendering as
blocks. **A new frame, or a new part of a frame (#1107 `:::par`, #1110 a follow-up line under each
`:::sjekk` option), is one entry or one change in `FRAME_KINDS` (`frame-structure.mjs`)** — otherwise
neither the platform's translator nor the skill notices when a translation breaks it. Until then the
check is blind to that frame, not wrong about it: an unknown frame is not read on either side.

## 7. Conditional visibility — the `.hidden` cascade trap

`.hidden` (`display:none` without `!important`) loses the cascade to `display`-setting classes
(`.row`/`.card`/`.content-card`/`.module-brief`/grid…), so the element never hides. Use
`setHidden(el, on)` / inline `style.display`.

- Helper: `public/static/dom-visibility.js` (`setHidden`).
- Recurring offenders: any `.row`/`.card`/grid element toggled conditionally (e.g. `#selectedModuleBrief`, `#mcqSection`).

**Guard pattern:** assert the element is actually hidden (`toBeHidden()`) in the e2e, not just that a class was toggled.

## 8. Locale resolution + per-page `currentLocale`

Initial-locale resolution is now **single-source** (`public/static/i18n-locale.js` → `resolveInitialLocale(supportedLocales)`), but each page still owns a mutable `currentLocale` that the display formatters read lazily. A locale-handling change touches the shared resolver + each page's `setLocale`/re-render.

**Guard:** `test/unit/i18n-locale.test.js`.

**`nn` in `Intl` (2.210.1):** Chromium does not know `nn` (nor `nn-NO`) and falls back to US English («Dec 11, 2026»,
«1,234.5»). Node knows it, so unit and DOM tests cannot see this. Pass the page locale through `intlLocale` (format-display.js:
`nn` → `nb`) before any `Intl`/`toLocale*String`/`localeCompare` call (sorting too: without it æ, ø and å sort as a, o and
ae). The shared formatters (`createDateFormatter`, `createDateTimeFormatter`, `createNumberFormatter`) do;
`formatRetentionDate` (content-status-badge.js) has its own mapping. #1199 fixed the pages that called `Intl` themselves
(certificate, consent banner, profile, results, activity, profile stats, the course list's themes, list-page sorting).
Guards: `test/intl-locale-guard.test.js` (reads every line in `public/` that calls Intl with the user's locale; one line at a
time, so a locale on the next line is not seen), e2e `admin-content-date-nn-2210-1` and `nn-intl-1199` (certificate date,
sort order). Weekday and month names on nynorsk come out in bokmål («man.», not «må.»); accepted.

**Server-rendered content titles:** a title shown to a reader is localized with `localizeContentText(requestLocale(request), raw)`.
`flattenStoredLocalized` (modulePublishGate.ts) picks English first and is for MEASURING only (length, blueprint). 2.210.1 fixed
the course-publish dialogs, which used it for display (`displayTitle` in coursePublishService.ts). Guard:
`test/m2-course-titles-locale-2210-1.test.ts`.

## 9. Shared display primitives — single source of truth (#596, EPIC #595)

These were each duplicated across many page scripts and are now one module + unit test. **Use the
import; do not re-add a local copy.**

| Primitive | Module | Was duplicated in |
|-----------|--------|-------------------|
| `escapeHtml` | `public/static/html-escape.js` | 6 files (slice 1) |
| `formatNumber` | `public/static/format-display.js` (`createNumberFormatter`) | 7 files (slice 2) |
| `resolveInitialLocale` | `public/static/i18n-locale.js` | 9 files (slice 3) |
| `formatDateTime` | `public/static/format-display.js` (`createDateTimeFormatter`) | 7 files (slice 4) |
| `renderWorkspaceNavigation` | `public/static/workspace-nav.js` (`renderWorkspaceNavigationWithProfile`) | 13 page scripts (slice 5) — all now thin wrappers |

**Guards:** `test/unit/html-escape.test.js`, `test/unit/format-display.test.js`, `test/unit/i18n-locale.test.js`. Nav rendering exercised across e2e page loads. **Rule:** never re-add a local `renderWorkspaceNavigation` body — call the shared helper; pass `localePicker: null` on pages that intentionally omit the profile link (e.g. `profile.js`).

### Intentionally distinct (NOT duplicates — do not force-merge)
`#596` consolidation is complete. The following look similar but are genuinely different and stay
separate:
- **`escapeHtml` in `static/admin-content-sections.js`** also escapes `'` (`&#39;`) for
  attribute-context safety — a real superset, not a copy of the text-escape canonical.
- **Single-of-a-kind date formatters:** `certificate.js` (`dateStyle:"long"`), `profile.js`
  `formatDate` (`dateStyle:"medium"`), `admin-content.js` `formatDateTimeValue` (NaN-guard form).
  Distinct formats, not duplication.

The 3 `String(x)` `escapeHtml` variants (preview/shell/loading) and the 2 identical numeric
`formatDate` copies (courses/library) were consolidated in slice 6 (v1.3.61).

## 10. Assessment LLM pipeline — 429/oversize chain (#479)

The authoring pipeline fans into several large Azure OpenAI calls that share one tokens-per-minute
quota; one un-retried/oversize call cascades.

- Single call + retry/backoff: `src/modules/adminContent/llmContentGenerationService.ts` (`callLlm`, `parseRetryAfterMs`, `computeLlmBackoffMs`).
- Oversize input handling: `condenseSourceMaterial` chunks via `splitIntoChunks`.
- Pipeline order (each a call): condense → blueprint → draft → MCQ.
- **Sibling not yet fixed:** the assessment-side LLM client `src/modules/assessment/llmAssessmentService.ts` lacks the same retry (tracked in #603).
- Deployment TPM capacity is **not** in IaC (#607); current capacity recorded there.

**Guards:** `test/unit/llm-retry.test.ts` (retry + chunked condense), `test/unit/llm-content-generation-service.test.ts` (backoff helpers + `splitIntoChunks`).

## 11. Section SVG assets — sanitisation + localisation (#657)

SVG section drawings touch upload (sanitise), serving (CSP/nosniff + per-locale variant), and
rendering (preview + participant must thread the locale). A fix in one path (e.g. accept SVG in the
upload mime list) silently leaves the others wrong (an unsanitised serve, or a translated variant
that never reaches the viewer because the locale isn't threaded).

| Surface | Where | Notes |
|---------|-------|-------|
| Allowlist + sanitise on upload | `src/modules/course/assetCommands.ts` → `ALLOWED_ASSET_MIME_TYPES`, `createSectionAsset` | SVG sanitised before `putAsset` |
| Sanitiser (source of truth) | `src/modules/course/svgSanitizer.ts` → `sanitizeSvg` + text helpers | strips script/handlers/`foreignObject`/`<a>`; **writes XML** and rejects a result an XML parser cannot read (#1083) — the file is served as `image/svg+xml` |
| Every writer goes through the sanitiser | upload (`createSectionAsset`), import (`stageSectionAssets`), locale variants (`applySvgTextTranslations`), agent validation (`agentAuthoringValidationService`) | four writers, one serialiser — a figure that is unreadable from one of them is unreadable from all |
| Repair of already-stored figures | `assetCommands.ts` → `repairUnreadableSvgAssets`; `npm run maint:repair-unreadable-svg-assets` | dry run by default; rewrites in place |
| Localise on save (#1163, the only path since 2.168.0) | `assetCommands.ts` → `prepareDraftFigureTranslations` / `applyDraftFigureTranslations`, called by `saveSection`; LLM `localizeSvgTexts` | per-locale variants → `localizedBlobPaths`; only the locales a figure lacks |
| Localise trigger | `src/routes/adminSections.ts` `PUT /:sectionId` with `sourceLocale` (the editor's save). The explicit `POST /:sectionId/assets/localize` was removed in 2.168.0 | figures the draft shows and the published version does not |
| Serve (headers + variant) | `src/routes/contentAssets.ts`; `getSectionAssetContent(assetId, locale)` | CSP `sandbox` + nosniff for SVG; `?locale=` picks variant |
| Locale threading (render) | `src/modules/course/sectionContent.ts` → `renderSectionMarkdown(md, locale)` → `resolveAssetUrls` appends `?locale=` | participant: `src/routes/courses.ts`; preview: `adminSections.ts /preview` |
| Client upload + translate trigger | `public/static/admin-content-sections.js` (`accept` incl. svg; the save sends `sourceLocale`; preview sends `locale`) | `hydrateContentAssetImages` preserves the `?locale=` query |

**Guards:** `test/unit/svg-sanitizer.test.ts` (XSS vectors + text round-trip + «what is stored can be read as an image»), `test/unit/svg-text-localization.test.ts` (stub + order/count), `test/m2-section-assets.test.ts` (upload sanitised + serve headers + localise→variant + #1083 upload→serve and the repair), `test/e2e/svg-sanitizer-renders-1083.spec.ts` (Chromium shows the sanitised figure as an `<img>`).

### 11b. A figure in two layouts — wide and narrow (#1079)

An SVG shown as an image cannot re-break itself, so a flow figure exists in a wide layout (the asset
itself: `blobPath` + `localizedBlobPaths`) and, optionally, a narrow one (`layoutVariants.narrow`,
with its own translated variants). **Everything that writes or reads a figure has to know the narrow
layout.** A place that does not, leaves a figure that is whole in one layout and missing,
untranslated or orphaned in the other — and none of those gives an error.

| Surface | Where | Notes |
|---------|-------|-------|
| The shape, and the ONE reader of it | `assetCommands.ts` → `readLayoutVariants`, `assetFiles`, `ASSET_LAYOUTS` | `assetFiles` lists EVERY stored file of an asset; deletion, repair and export are built on it. Do not read `layoutVariants` anywhere else |
| Storage | `prisma/schema.prisma` `SectionAsset.layoutVariants` (JSON, nullable); migration `20261004170000_…` | additive; everything stored before has NULL |
| Every way in | `stageSectionAssets` — called by the file import (`contentImportService`) and by the authoring API (`createSectionWithAssets`, #1089) | one place decodes, sanitises and checks; everything is checked before anything is written, and the section and its asset rows are created in one transaction afterwards |
| The rules for a layout | `prepareLayoutVariants`: SVG only · `narrow`, once · same labels as the wide figure, language by language | codes `asset_layout_not_svg`, `asset_layout_unknown`, `asset_layout_text_mismatch` (+ i18n in `participant-translations.js`) |
| Schemas | `sectionAssetExportSchema` (export/import), `authoringSectionAssetSchema` (agent, strict) | the layout NAME is checked in staging, not in the schema, so every way in refuses it with the same code |
| Dry-run validation of an authoring package | `agentAuthoringValidationService` → `findLayoutVariantProblem` | RUNS the staging rule instead of restating it |
| Serving | `chooseAssetFile` (pure) + `getSectionAssetContent(…, layout)`; `src/routes/contentAssets.ts` `?layout=narrow` | headers `X-Asset-Layout`, `X-Asset-Layouts`; **language before layout** (`doc/DECISIONS.md`) |
| Translation | `prepareDraftFigureTranslations` (on save, since 2.168.0 the only path) | one LLM call per language, written into every layout; a figure lacks a locale until every layout has it (`figureMissingLocales`) |
| Export | `loadSectionAssetsForExport` | carries the layout and its variants; their bytes count towards the 25 MB cap |
| Deletion | `collectSectionAssetBlobPaths` (section delete, course cascade delete) | via `assetFiles` |
| Repair (#1083) | `repairUnreadableSvgAssets` | via `assetFiles`; the report says which layout |
| Client: which layout to show | `public/api-client.js` → `hydrateContentAssetImages`, `ASSET_NARROW_BELOW` (640) | asks for `narrow` when the figure's column is under the threshold; a figure with both layouts follows its column (ResizeObserver) |
| Client call sites | `public/participant.js` (section reader), `public/static/admin-content-sections.js` (editor preview) | the preview replaces its content at every pause — removed images are forgotten |
| Manual upload in the editor | `createSectionAsset` | unchanged: one file, the wide layout |
| The skill: drawing | `skills/a2-authoring-api/scripts/draw-flow-figure.mjs` | one description → both layouts; both go in the package. The narrow one is two steps per row, drawn for the ~200 px column a phone gives, and states its own size (`width`/`height`) so it is never enlarged past it (`doc/DECISIONS.md`) |
| How wide the column really is | `public/participant.html` (the reader sits inside three frames); `test/e2e/figure-legible-on-phone-1079.spec.ts` | measures the LABEL SIZE ON SCREEN in the real reader at 390, 360, 768 and 1280 px — a change to any margin around the reader, or to the narrow drawing, is measured here |
| The skill: checks | `export-validate.mjs` (shape + `ASSET_LAYOUTS`), `localization-check.mjs` (each layout is a figure: variants, label count, `layoutTextMismatches`), `course-state.mjs` (preservation sees the labels) | `ASSET_LAYOUTS` is repeated in the skill; a unit test fails if it differs from the platform's |

**Guards:** `test/m2-section-asset-layouts-1079.test.ts` (import → serve → translate → export → re-import → delete → repair, the refusals, and all combinations of `chooseAssetFile`), `test/unit/asset-layout-variants-1079.test.ts` (schemas, the layout rule, the dry-run validation, the skill's three checks), `test/e2e/asset-layout-by-column-1079.spec.ts` (Chromium: which layout is asked for and shown at 1280 and 390 px, on resize, in the participant reader and the editor preview).

## 12. Admin-content client gating — roles & identity from /api/me, NOT identityDefaults (#690)

Every admin-content page (`/admin-content/*`) decides what to show based on the signed-in user's
**roles**: admin-only buttons, and the top **workspace nav** (items are filtered by `requiredRoles`).
The trap: `participantRuntimeConfig.identityDefaults` is populated **only in mock-role mode** —
`participantConsole.ts` sends it as `undefined` in prod/Entra. So any page that reads roles/identity
from `identityDefaults` works locally and silently shows **nothing** (hidden admin controls, empty
top nav) in prod. The live roles come from `GET /api/me` (`user.roles`, the token's roles). A fix on
one page leaves siblings broken — this bit Klasser + Seksjoner together (v1.3.87→1.3.88).

| Surface | Where | Notes |
|---------|-------|-------|
| Live roles source | `GET /api/me` → `user.roles` (`src/routes/me.ts`) | token roles via `request.context.roles` |
| Roles helper (per page) | `resolveActiveWorkspaceRoles()` in each `admin-content-*.js` | live `/api/me` → identityDefaults → `["SUBJECT_MATTER_OWNER"]` |
| Admin-button gating | `admin-content-classes.js` `isAdministrator` (from `/api/me`) | gates import/sync buttons |
| Workspace nav filter | `resolveWorkspaceNavigationItems(navigation.items, rolesCsv, path)` | empty `navItems` OR empty roles ⇒ `workspaceNav.hidden` |
| Correct reference impls | `admin-content-courses.js`, `-library.js`, `-calibration.js` | already fetch `/api/me` into `activeUserRoles` |
| Was broken (now fixed) | `admin-content-classes.js`, `admin-content-sections.js` | classes passed whole config as navItems; sections passed `roles=""` |

**Guards (must mock the PROD shape — no identityDefaults, roles only via `/api/me`):**
`test/e2e/admin-content-classes.spec.ts` "admin buttons + top nav render in prod-shaped config";
`test/e2e/section-editor.spec.ts` "top workspace nav renders in prod-shaped config". A mock that sets
**both** identityDefaults and `/api/me` hides this class of bug — always include a prod-shape case.

## 13. Content lifecycle — publiser/avpubliser/arkiver/gjenopprett/slett on 3 entities (#705)

Kurs, modul **and** seksjon share one lifecycle: states **Utkast/Publisert/Arkivert**, actions
**Publiser⇄Avpubliser · Arkiver⇄Gjenopprett · Slett**, in that order, with the same four guards.
A change to any rule (a new guard, a label, the auto-unpublish behaviour) must touch all three list
UIs and the three command modules together. The integrity invariant (a published course never holds
an unavailable module/section) is enforced by G2, **not** by the participant-side "Ikke tilgjengelig"
fallback (that is only a safety net, #502-followup). Canonical model: `doc/design/CONTENT_LIFECYCLE.md`.

**Cascade publish (#734):** G2 stops content being *withdrawn* from under a course, but a course could
still be published while its items were never published (draft modules/sections added via API/import).
Course publish now **detects** unpublished items and either cascade-publishes them (items → course) or
blocks with the reasons — a second enforcement point for I1. This spans the publish route, a new
preview endpoint, a course-command service, and a course-list/detail confirm dialog; a change to the
cascade policy (wording, an escape-hatch option, which items count as publishable) must touch all of them.

| Surface | Where | Notes |
|---------|-------|-------|
| Shared guards (source of truth) | `src/modules/course/contentLifecycle.ts` | G2 (#1149, see §33): `assertModuleNotInActiveCourse`/`assertSectionNotInActiveCourse` for unpublish and archive, `describeModuleDeleteBlock`/`assertSectionNotInAnyCourse` for delete; G3 `assertCourseHasNoInProgressParticipants` |
| Cascade-publish service | `src/modules/course/coursePublishService.ts` (`getCoursePublishPreview`, `publishCourseCascade`) | Inspects items + per-item publishability (module→`validateModuleVersionForPublish`, section→has content); publishes items then course; 422 if any item un-publishable (I1) |
| Course publish route | `src/routes/adminCourses.ts` (`GET /:id/publish-preview`, `POST /:id/publish` `{publishItems}`) | 409 needs-confirm / 422 blocked / 200 `{course,publishedItems}`. Agent tokens denied (not in `agentTokenScope` allowlist) |
| Cascade-publish dialog UI | `public/static/admin-content-courses.js` (`publishCourseInAdmin`→preview, `openCascadePublishDialog`) + `#cascadePublishDialog` in `admin-content-courses.html` | Lists unpublished items; confirm cascades; blocked mode hides confirm (`setHidden`). i18n `adminContent.courses.cascadePublish.*` |
| Others' content in the cascade (2.210.0, product owner 2026-12-07) | `applyCascadeOwnership` in `coursePublishService.ts` (preview, and again under the lock) → `renderCascadeItemList` (`data-stays-hidden`) | **The same rule as the course's «Publiser» (`assertDraftItemsUsable`, courseEditionPublish.ts). Change both together.** A never-published module someone else owns: `publishable: false`, `item_not_owned` first (text `errors.api.item_not_owned`, link to the module); the server answers `422 course_publish_blocked_by_items`. A never-published section someone else owns: `staysHidden`, not published, does not stop. Administrators own everything. Guards: `test/m2-course-notice-1140-2210.test.ts`, `test/e2e/admin-content-course-notice-1140-2210.spec.ts` |
| Module commands | `src/modules/adminContent/adminContentCommands.ts` (`unpublishModule`, `archiveModule`) + repo `archiveModule` (auto-unpublish) | G2 on unpublish+archive; delete-in-course guard in `adminContent.ts` route |
| Course commands | `src/modules/course/courseCommands.ts` (`unpublishCourse`, `archiveCourse`) | G3 on both; archive auto-unpublishes (I3); delete blocked by completions (G4) |
| Section commands | `src/modules/course/sectionCommands.ts` (`publishSection`/`unpublishSection`/`archiveSection`/`restoreSection`/`deleteSection`) | G2 on unpublish/archive/delete; archive auto-unpublishes |
| Routes | `adminContent.ts` (modules), `adminCourses.ts` (`/unpublish`), `adminSections.ts` (`/publish,/unpublish,/archive,/restore`) | `ValidationError` → 400 with named courses; module-delete keeps 409/`module_in_use` but reuses the named-courses message (#705); module publish rejects an unknown version 404 (no unguarded fallthrough) |
| Shared status badge | `public/static/content-status-badge.js` (`lifecycleStatusBadge`, `moduleLibraryStatusBadge`) + i18n `adminContent.lifecycle.status.*` | **#705: single source for all three lists.** Course/section/library rows all render it (Utkast/Publisert/Arkivert). The module library's 5-state (`deriveLibraryStatus`) is collapsed to 3 + a «nyere utkast» `.status-chip`. Change the badge in ONE place. **#1171 (2.187.0):** the version is its own chip beside the badge, `versionChipHtml` (same file), for course (`.course-version-chip`), module (`.module-version-chip`, list and header) and section (`.section-version-chip`, list and header; the list's own Versjon column is gone), and no chip before the first publication. One word per state everywhere, also in the module's preview badge and version list: Utkast / Publisert / Nyere utkast / Åpen. The module library's local pill CSS is gone. Guard: `test/e2e/state-words-1171.spec.ts`. |
| Module list UI | `public/static/admin-content-library.js` (`statusBadge` → `moduleLibraryStatusBadge`, row actions) | publish/unpublish/archive/restore + status column; badge now the shared 3-state |
| Course list UI | `public/static/admin-content-courses.js` (`courseStatus`/`courseStatusBadge` → shared, `unpublishCourseInAdmin`, Status column) | Avpubliser + status column; badge was hardcoded Norwegian, now shared i18n |
| Section list UI | `public/static/admin-content-sections.js` (`sectionStatus`/`statusBadge` → shared/`sectionLifecycle`, archived toggle) | status column + all lifecycle actions; badge now shared i18n |
| Shared badge style | `public/static/shared.css` → `.status-badge--{draft,published,archived}` + `.status-chip` | one badge style across all three lists (#705) |
| Course delete audit | `src/modules/course/courseCommands.ts` (`deleteCourse`) | logs `course_deleted` (#705; was mislogged as `course_archived`) |

**Cascade delete (#762, ADMINISTRATOR-only):** the *inverse* of cascade publish — a destructive
cleanup that deletes a course together with the modules/sections it **exclusively** owns, while
never destroying preserved records (submissions/certifications/completions). Shared content is
spared (only unlinked). All-or-nothing: any blocker aborts the whole delete. This spans a course-
command service, two ADMINISTRATOR-gated routes, and a course-list confirm dialog; a change to the
exclusivity/preserved-record policy or the FK deletion order must touch all of them. The service
reuses the proven bulk-purge FK order (`ModuleVersion` before its rubric/prompt/mcq versions).

| Surface | Where | Notes |
|---------|-------|-------|
| Cascade-delete service | `src/modules/course/courseCascadeDeleteService.ts` (`getCourseCascadeDeletePreview`, `cascadeDeleteCourse`) | Exclusivity via `findAllCoursesContainingModule/Section` (archived courses count: this deletes, §33); preserved records via `adminContentRepository.findModuleDeleteSummary` (`_count.submissions`/`certificationStatuses`) + `courseCompletion.count`; one transaction, FK order load-bearing; audit `course_cascade_deleted` + per-module `module_deleted` |
| Cascade-delete routes | `src/routes/adminCourses.ts` (`GET /:id/cascade-delete-preview`, `POST /:id/cascade-delete`) | **ADMINISTRATOR-only** per-route gate (403 otherwise); 400 `validation_error` w/ `details.blockers` when blocked; 200 summary otherwise |
| Cascade-delete dialog UI | `public/static/admin-content-courses.js` (`isAdministrator`, row `data-action="cascade-delete"`, `openCascadeDeleteDialog`, `renderCascadeDeletePreview`) + `#cascadeDeleteDialog` in `admin-content-courses.html` | Row action gated on `/api/me` ADMINISTRATOR role (surface #12, never identityDefaults); dialog lists deleted/spared/blockers; confirm hidden when blockers (`setHidden`); hardcoded-Norwegian labels |

**Guards:** `test/m2-content-lifecycle.test.ts` (G2/G3/I3 across all three); `test/m2-module-archive.test.ts` (archive auto-unpublishes); `test/m2-course-cascade-publish.test.ts` (#734 — preview, cascade, blocked-nothing-half-published); `test/m2-course-cascade-delete.test.ts` (#762 — deletes exclusive modules+sections, spares shared, blocks on submission/completion, preview shape, SMO 403); `test/e2e/admin-content-workspaces.spec.ts` "courses list can unpublish a published course (#705)" + "sections list shows status and runs the lifecycle actions (#705)"; `test/e2e/admin-content-course-cascade-publish.spec.ts` (#734 dialog: cascade confirm, direct-publish, blocked); `test/e2e/admin-content-course-cascade-delete.spec.ts` (#762 — action hidden for SMO / shown for ADMINISTRATOR, dialog lists preview, confirm fires delete, blockers hide confirm).

## 14. Admin-content list pages — shared shape across Kurs/Moduler/Seksjoner/Klasser (#705-UX)

The four admin-content list pages are intentionally aligned so an author recognises the same shape
everywhere. A change to any shared element (filter pills, status badge, action-button row, the
"used in courses" popover, the top-nav i18n, the Kalibrering tab) should be applied to all relevant
pages — they are separate static JS/HTML files, so consistency is by convention, not a component.

| Shared element | Where | Notes |
|----------------|-------|-------|
| Filter pills | `.list-filters`/`.list-filter-btn` in `shared.css`; built per page (`courseFilterBar`/`sectionFilterBar`; modules uses its own `.library-filter-btn`) | Alle/Aktive/Publiserte/Arkiverte |
| Course filter dropdown (#745) | modules: `#libraryCourseFilter` (`.library-course-select`) built by `rebuildCourseFilterOptions`; sections: `#sectionCourseFilter` (`.list-course-select`) built by `sectionCourseFilterBar` | «Alle kurs» / per-course / «Ikke i noe kurs»; client-side, dedupes each item's `courses[]`, composes with status filter + search. NOT on the Kurs list itself. |
| Status badge | `.status-badge--{draft,published,archived}` in `shared.css` (entry #13) | Utkast/Publisert/Arkivert |
| Action row | `.row-actions` in `shared.css` | wraps `.row-action-btn` group |
| "Used in courses" popover | `.course-count-btn`/`.courses-popover` in `shared.css`; `showCoursesPopover` (library), `showSectionCoursesPopover` (sections) | count + click popover |
| Top workspace nav i18n | each page's `renderWorkspaceNavigation` `buildLabel: (item) => tNav/t(item.labelKey)` | **never** render `item.labelKey` raw (was the classes bug, D) |
| Kalibrering tab + reveal | `#navKalibrering` in each `.html` + `renderContentAreaNav()` role-gate in each page JS | role-gated visibility |
| Landing entry | capability `admin-content` path = `/admin-content/courses` (`src/config/capabilities.ts`) | «Innholdsforvaltning» opens on Kurs |

**Guards:** `test/e2e/admin-content-classes.spec.ts` "admin buttons + top nav render in prod-shaped config" (asserts a REAL i18n key resolves, not raw); `test/e2e/admin-content-workspaces.spec.ts` course archive (filter pill), unpublish, sections lifecycle; `test/e2e/admin-content-course-links-library-filter.spec.ts` course filter (modules + sections). When adding a column/filter to one list, mirror it where it applies and update this entry.

**The system class «Alle deltakere» has no member rows (2.186.1).** Membership follows the participant role (`getUserClassIds` adds `cls_all_participants`; `courseReminderService` expands it), so `_count.members` and `/members` are always 0/empty, and the server refuses adding members (`classService`). Every surface that shows class members must special-case `isSystem`: the list's Medlemmer column («Alle», sorted largest), the detail's members section (heading without count + `data-system-members-note`, no member search, also for administrator). Guard: `test/e2e/class-read-by-producers-1198.spec.ts` (system class tests).

### Liste og skjema i samme element (2.157.2)

På **Seksjoner** og **Klasser** tegner lista (`list-page.js`) og skjemaet (`form-page.js`) i samme `pageContent`, og
bytter uten at sida lastes. Begge legger lyttere på elementet én gang, og de blir stående. Kurs og moduler laster sida
mellom liste og skjema.

Alt som venter på tjeneren og så skriver på skjermen eller i sidas felles tilstand, må spørre «er det fortsatt min visning
som står der?». Tre ting spør i dag:

| Oppførsel | Hvor regelen bor | Flatene |
|---|---|---|
| **En jobb skriver bare i visningen den startet i** (#1154, 2.158.1) | `sameView()` og `viewToken` i `admin-content-sections.js`; `viewToken` i `admin-content-classes.js`. Hver jobb tar svaret før den venter, og legger resultatet i SIN seksjon (`session`), ikke i den felles `editing` | Seksjoner: Oversett (tekst og bilder), bildeopplasting, lagring, henting av en seksjon, Erstatt fra fil, arkiver/publiser/avpubliser i skjemaet. Klasser: henting av en klasse |
| **Lista tegnes bare når det er lista som vises** (#1154/#1155) | `renderListView` i begge filene ser på adressen | Jobber startet i lista (Avpubliser, Arkiver, Oversett det som mangler) som blir ferdige etter at et element er åpnet |
| **Fanen starter på første fane når et ANNET element åpnes** (#1155) | `resetTab()` i `form-page.js`, kalt fra rutene (`renderRoute`, `goToClass`), ikke når samme element hentes på nytt | Seksjoner og Klasser |
| **«Ulagrede endringer» gjelder bare mens skjemaet vises** | `isShown` i `form-page.js`; lest av spørsmålet før man forlater og av lukking av fanen | Seksjoner og Klasser (liste og skjema i samme sidelasting) |

**Guards:** `test/e2e/list-not-unsaved-after-form-page.spec.ts` (åpner skjemaet og SÅ lista i samme sidelasting),
`test/e2e/section-jobs-stay-in-their-section-1154.spec.ts` (holder hvert svar tilbake, bytter visning, slipper svaret) og
`test/e2e/form-page-asks-once-1155.spec.ts`.

**Når skjemasida spør før ulagret arbeid går tapt (#1155, 2.158.1):** lenker ut av sida (ett spørsmål: sidas eget, ikke
nettleserens etterpå), «← Tilbake» (også «← Tilbake til kurset», som forlater sida fra kode), handlingene i hodet, lukking av fanen, og nettleserens tilbake- og fram-knapp
(`onPopState`; ved Avbryt settes adressen tilbake). Bytte av menyspråk spør ikke, men beholder det ulagrede; for kurs fra 2.230.0
(#1214, `redrawUnsavedCourseForm`: et nytt felt i kursskjemaet må fanges der også). Klasser: å
legge til eller fjerne en deltaker eller et kurs henter klassen på nytt og beholder ulagret navn og beskrivelse
(`reloadOpenClass`).

### Telefonvisningen og «Mer»-menyen (#1080 / #1081)

Siden #1046 tegnes alle fire listene av `public/static/list-page.js`. To ting er likevel lette å
rette på én liste og glemme på de andre:

| Oppførsel | Hvor regelen bor | Flatene |
|---|---|---|
| **Kort under 600 px:** kolonnenavn foran hver verdi, ingenting utenfor kortet | `data-label` settes i `list-page.js`; telefonregelen for `.list-table` i `shared.css` | Navnekolonnen heter `col-name` i Moduler og Klasser, `col-title` i Kurs og Seksjoner — **to velgere**, og en regel som bare nevner den ene lar to lister stå igjen |
| **«Mer»-menyen klippes ikke** av tabellrammen | `fitOpenMenus` i `row-actions.js` låner luft i bunnen av nærmeste ramme som klipper | Alle som bruker `rowActionsHtml`: de fire listene, `form-page.js`, `admin-content-shell.js`, `results.js` |
| **«Mer» åpner innenfor skjermen** (#1169, 2.188.0) | `fitOpenMenus` gir menyen `row-more-menu--start` (åpner mot høyre) når den ellers går ut til venstre | Samme flater; telefon når raden brekker |
| **Hodets faste plasser** (#1169 skive 2, 2.188.0) | `slotActionsHtml` i `row-actions.js`; `form-page.js` tar `{ primary, tools, more }` og legger `tools` under «Mer» under 700 px | Kurs `courseDetailActions`, modul `moduleHeaderSlots`, seksjon `sectionActions`, klasse (`actions` i `admin-content-classes.js`). Hovedknappen har `is-primary`. Rekkefølgen i «Mer» er sidens: Eksporter · Erstatt fra fil · Forkast utkast · Avpubliser · Arkiver / Slett. Guard: `test/e2e/header-slots-1169.spec.ts` |
| **Radenes faste plasser** (#1169 skive 3, 2.189.0) | `slotActionsHtml` (`after` = «Kun for eier»); `list-page.js` tar `{ primary, more, after }` | Kurs, modul, seksjon, klasse (`actions` i hver side). Åpne · hovedhandlingen (uten fyll) · «Mer» (Døp om · Dupliser · Eksporter · Avpubliser · Arkiver / Slett). En annens klasse har ingen «Mer». Fokus etter en dialog går til «Mer» når knappen ligger i menyen (`returnFocusTo` i kurset, `focusBack` i module-lifecycle-dialogs.js). Guard: `test/e2e/row-slots-1169.spec.ts` |
| **Dupliser modul/seksjon — én kopi** (#1169 skive 4a, 2.190.0) | `public/static/content-duplicate.js` (`duplicateModuleCopy`, `duplicateSectionCopy`: eksportpakken med « (kopi)», importert som nytt) | Modullista (`duplicateModule`), modulens hode (`duplicateModuleFromHeader`, åpner kopien), seksjonslista og seksjonens hode (`duplicateSection(…, { openCopy })`). Ikke for et arkivert element (#1151). Guard: `test/e2e/header-duplicate-archive-1169.spec.ts` |
| **Publiser fra lista = hodets publisering** (#1169 skive 4a) | Lenke med flagg: modul `?publish=1` (`admin-content-shell.js` init), kurs `?publishDraft=1` (`loadCourseDetail`; `?publishPending=1` fra importen før 3b fjernes fra adressen og åpner ingenting). Flagget fjernes med `replaceState` | Modullista (`unpublished_draft` → Publiser, `published_with_draft` → Publiser utkastet), kurslista (`published_with_draft`). Guard: `header-duplicate-archive-1169.spec.ts`, `admin-content-course-draft-1140.spec.ts` (publishDraft) |

**Guards:** `test/e2e/list-mobile-labels-1080.spec.ts` (modullista for `col-name`, kurslista for
`col-title`, omdøpingsfeltet på 390 px, kontroll for skrivebord) og
`test/e2e/row-more-last-row-1081.spec.ts` (nederste rad, 1280 og 390 px, én og to rader). Begge måler
i nettleseren: at en etikett finnes i HTML-en, eller at en meny er «synlig» for DOM-en, sier ikke at
den vises.

**Ikke dekket:** andre tabeller i appen (`results.html`, `profile.html`, `review.html` m.fl.) bruker
samme kortregel uten `data-label` og er ikke målt.

Related (course builder, not a list page): the course builder item list (`renderModuleList` in `admin-content-courses.js`) gives each row an **«Åpne»** link to that item's editor — module → `/admin-content/module/<id>/conversation`, section → `/admin-content/sections?id=<id>`, both with `returnTo` (#744, same guard spec). #1170: same tab, and an unsaved course is saved first (`openCourseItem`).

**Produsentens tilbake og fanen i adressen (#1170).** Appens tilbake og nettleserens tilbake fører til samme sted. Veiene inn til
et element fra et kurs: «Åpne» i kursbyggeren og lenka til en blokkert modul i publiseringsdialogen (begge `buildCourseItemHref`,
med `returnTo`). Elementsidene som leser `returnTo` (seksjonen og modulen) merker oppføringen når kurset ligger rett under
(`markIfOverCourse`, `public/static/return-to.js`), og «← Tilbake til kurset» gjør da `history.back()`. Seksjon og klasse merker
et element åpnet fra lista (`OVER_LIST_KEY`), og «← Tilbake» gjør `history.back()` dit. Kurset og modulen (egne sider) gjør det
samme når kurslista eller modullista ligger rett under (`markIfOverListPage` ved lasting, `backSteps` i form-page.js); lenka er
ekte, så Ctrl-klikk åpner lista i ny fane. Fanen står i adressen (`?tab=`) på kurs,
seksjon, klasse og modul, skrevet av `form-page.js` alene. En ny skriving av `history.state` på disse sidene må beholde merkene
(`history.state`, ikke `{}`/`null`), unntatt en ny oppføring (`pushState`), som ikke ligger rett over noe.
**Guard:** `test/e2e/producer-navigation-1170.spec.ts`, `test/unit/return-to-1170.test.js`.

## 15. Agent Authoring — draft-only invariant across 3 entities + token scope (EPIC #647)

Agents create content through the **same** `admin_content` commands humans use, and the
"agent-created content is never live" guarantee is enforced **per entity + per call**, not in
one place. A change to any create/import path, or to the token scope, must keep all of these true.

| Surface | Where | Draft-only rule |
|---------|-------|-----------------|
| Package contract (source of truth) | `src/modules/adminContent/agentAuthoringSchemas.ts` (`.strict()`, no publish/audit fields) | hallucinated publish fields → `unknown_field` |
| Validation report + plan | `src/modules/adminContent/agentAuthoringValidationService.ts` | no DB writes; plan only when `errors == 0` |
| Module create | `POST /modules/import` (`src/routes/adminContent.ts`) → `importModuleFromEnvelope` | agent tokens forced to `createNew` + `autoPublish:false`; empty `audit` ⇒ never auto-publishes |
| Section create | `POST /sections` (`src/routes/adminSections.ts`) → `createSection({draft})` | agent tokens forced `draft:true` (else section auto-publishes on save) |
| Course create | `POST /courses` (`src/routes/adminCourses.ts`) → `createCourse` | `publishedAt` stays null (no publish call) |
| Course items | `PUT /courses/:id/items` | agent tokens: only on **unpublished** courses |
| Course update from file (2.215.0, #1140 etappe 4c) | `POST /courses/import` (`src/routes/adminCourses.ts`) → `importCourseFromEnvelope` | agent tokens: only `updateExisting` + `targetId` on an owned course (whitelist in the route; everything else `403 agent_token_scope`). Published course → the course's draft; never publishes. Audit rows carry `agentTokenId` |
| Token scope | `src/auth/agentTokenScope.ts` (`enforceAgentTokenScope`) | `aat_` tokens reach ONLY the ops in its allowlist (the rows above plus MCQ top-up, #1062); no publish path, no export, no token self-mint |
| Token roles | `src/auth/agentAuthoringTokenService.ts` + `authenticate.ts` | issuer's effective roles frozen on the token (`rolesJson`) — not re-derived (#651 stage-403 fix) |
| Audit trace | `source: agent_authoring` + `agentRunId` in every write's metadata (AA-5) | reconstruct a run from audit |
| User surface | «Agent-tilgang» section on `/profile` (`public/profile.js`, role-gated via `/api/me` — see entry #12) | issue/copy-once/list/revoke |

**Guards:** `test/agent-authoring-validate.test.ts` (validate + no-writes), `…-orchestration.test.ts`
(drafts + links across all 3 modes, both roles), `…-audit.test.ts` (agentRunId + partial failure),
`…-token.test.ts` (scope, expiry/revoke, role snapshot), `test/m2-course-import-agent-token-1140-e4c.test.ts`
(course update with a token: draft only, other modes 403, audit carries the token), `…-skill-import.test.ts` (fixture through
the skill script), `test/unit/agent-authoring-validation.test.ts` (rules), `test/e2e/profile-agent-tokens.spec.ts`
(token UI). User docs: `doc/AGENT_ACCESS_GUIDE.md`; API: `doc/API_REFERENCE.md`; design: `doc/design/AGENT_AUTHORING_647.md`.

## 16. Module workspace view tabs — audience, visibility and unsaved state (#896 S1)

The module workspace is **three views of one module**, not three pages: Forhåndsvisning, Rediger
(default) and Innstillinger. Forhåndsvisning and Rediger share **one** DOM panel — the tabs only
change what is visible and *who the content is rendered for*. A change to any of the four
behaviours below has to touch every row here, because they are wired in three different files.

| Surface | Where | Notes |
|---------|-------|-------|
| Tab bar + panels | `#tabPreview`/`#tabEdit`/`#tabSettings`, `#tabPanelModule`, `#tabPanelSettings` in `public/admin-content.html` | `role="tablist"`; Forhåndsvisning and Rediger share `#tabPanelModule`, whose `aria-labelledby` follows the active tab |
| Tab state machine | `applyTabState` / `switchToTab` / `bindViewTabs` in `public/static/admin-content-shell.js` | selection, roving `tabindex` (**initialised on mount**, not on first switch), arrow/Home/End, `setHidden` for every pane |
| Tab in the URL | `tabFromUrl` / `syncTabToUrl` (`?tab=preview\|settings`) | the tab survives reload and is shareable; Rediger is the default and stays OUT of the query so the plain route is canonical. `replaceState`, not `push` — Back must mean previous page, not previous tab. `/advanced` 301-redirects here since S3c |
| **Audience filtering** | `audience` option in `public/static/admin-content-preview.js` (`buildPreviewHtml`, `renderPreviewMcqQuestions`, `renderPreviewCriteria`), set from `activeTab` at the shell's call site | `"participant"` withholds assessor expectation, MCQ correct-answer marking **and** the answer meta line, rationale, and `candidateVisible:false` criteria. Any NEW author-only field added to the preview must be gated here too, or it leaks into the tab that promises the learner's view |
| Unsaved-state guard | `unsavedTabSwitchKind` + `#dialogUnsavedTabSwitch` in the shell | Warns on the **same signal as the status rail**: an open direct-edit form (`"form"`) or any `sessionDraft` (`"draft"`). The two cost different things, so the dialog copy and the confirm button switch with the kind — form values are LOST (`Forkast og bytt`, danger), a draft is only unsaved (`Bytt likevel`, primary) and is carried along. Every dismissal path — button, Escape, backdrop — routes through the dialog's `close` event so focus and selection cannot disagree |
| **Same guard on the two language switches** (#920) | `confirmLocaleSwitchDiscard` in the shell, called from the content-language bar (`renderPreviewLocaleBar`) and the UI-language selector (`populateUiLocaleSelect`) | §7 requires the same warning on a language change as on a tab change, and for the same reason: both re-render the pane the edit form is built INTO, so its fields are DOM-only work the re-render destroys. The guard used to cover `activeTab === "settings"` ONLY, so «Rediger direkte» + type + switch language replaced the typed text with the stored text of the new language, silently. One deliberate difference from the tab switch: `"draft"` does not ask, because a language switch re-renders FROM the draft and endangers nothing — asking would put a dialog in front of every language switch for the life of the draft. Dirty, never presence: since v2.18.13 the form is open the whole time Rediger is |
| **Attention marker** (#926) | `markTabAttention` / `clearTabAttention` in the shell, `.module-tab[data-attention]` in `public/admin-content.html` | Set when content lands in a tab the author is not looking at (generated criteria → Innstillinger). Cleared on open — it means «something happened you have not seen», so it must not be able to stick. Double-coded: dot, `aria-label` suffix, live region. The suffix is rebuilt from `t()`, so a UI-language switch has to re-apply it |
| Conditional visibility | `setHidden` from `public/static/dom-visibility.js` | `.workspace-shell` is `display:grid` and the panels are `.card`; note the mirror trap — the `hidden` **attribute** survives `setHidden(el, false)`, so panels must start with inline `style="display:none"` |

**Guards (`test/e2e/admin-content-workspaces.spec.ts`):** "opens on Rediger and the tabs switch
between the three views", "Forhaandsvisning withholds the answer key and assessor-only content",
"leaving Rediger with an open edit form warns…", "Escape on the unsaved-changes dialog behaves like
staying", "the tablist is one tab stop…", "staying after an arrow-key switch returns focus…", "help
on the module route explains the tabs…", "switching language with unsaved edits asks first, and
staying keeps the typed text" (#920 — both switchers), "switching language with an untouched editor
is silent, and keeps the editor open" (the other half: a guard on presence would ask every time).
DOM contract: `test/dom/admin-content-workspaces.dom.test.js`
("exposes the three module views as one tablist"). Docs: `doc/route-map.md`,
`doc/design/ADMIN_CONTENT_IA_ARCHITECTURE.md`, `doc/design/STATUS_896.md`,
`doc/pilot/VERIFICATION_CHECKLIST.md`. **S3 will move the settings fields into the tab and delete
the Avansert page — update every row above in that PR.**

## 17. Direct-edit save — one button, five transactions (#896 S2)

`Lagre` in the direct-edit form translates **and** writes. The order is load-bearing: translate
first (nothing written, abortable), persist second. Three flows now share one piece of state and
must be changed together — three QA rounds found a defect in each pairing.

| Surface | Where | Notes |
|---------|-------|-------|
| Capture + no-change check | `previewEditConfirm` handler in `public/static/admin-content-shell.js` | Baselines are captured when the form OPENS (`existingCriteriaRecord`). No edit ⇒ no LLM call and no version. Optional fields read with `??` where the schema tolerates empty (`candidateTaskConstraints`) and `||` where it does not (MCQ `rationale` — min(1), see below) |
| Busy state | `setFormBusy` | Disables the form buttons **and** the UI/preview locale pickers: a locale switch runs `retranslateChat`, which rebuilds the form under a running save. Must be released on BOTH the success and abort paths — releasing only on abort left the language selector dead for the session |
| Abort | `abort.signal` listener (not the button) | The AbortController is NOT wired to the localize requests, so the call is **orphaned**, not stopped: `commit()` refuses to run once aborted and the response lands nowhere. The LLM call still completes and still costs |
| Interplay with the tab dialog | `pendingSaveCommit` + `unsavedTabSwitchKind` in the shell | A translation that resolves while the discard dialog is open is HELD: «Bli værende» finishes the save, «Forkast» drops it. Aborting on dialog-open threw away a completed translation; committing during it saved values the author was about to discard |
| Persistence | `saveDraftBundleInBackground` | **One composed call** to `POST /modules/:id/versions` since #906 — rename, rubric, prompt, MCQ and the version share a transaction. Untouched criteria are OMITTED from the patch (not sent as `null`, which would wipe draft criteria) so #902 only affects authors who really edited criteria |
| Localization honesty | `dropFailedLocales` / `dropLocale` | Applies to **every** field since #905: a locale whose translation failed is dropped rather than filled with a copy of the source. This is what made the S4 publish gate possible — before it, a failed translation was structurally identical to a real one |

**Guards (`test/e2e/admin-content-workspaces.spec.ts`):** "Lagre translates and saves in one step,
and an untouched form does neither", "cancelling the save writes nothing and hands the fields
back", "discarding while a save is running writes nothing", "a failed translation saves one
language honestly instead of three copies". Also `admin-content-mcq-only-revision.spec.ts` (an
MCQ-only module must make a real edit before it saves).

## 18. Publishing a module version — four doors (#896 S4)

A module version can go live through four different code paths. A gate on one of them is not a
gate; it is a detour sign. When you change what publishing requires, change **all** of these in
the same PR — the participant sees the same module regardless of which door it came through.

| Door | Where | Behaviour under the translation gate |
|------|-------|--------------------------------------|
| Author's publish action | `POST /modules/:id/module-versions/:vid/publish` in `src/routes/adminContent.ts` | 422 `publish_blocked_by_validation` with `translation_incomplete` issues carrying `field` + `missingLocales` |
| Course cascade | `evaluateModule` in `src/modules/course/coursePublishService.ts` | Module reported `publishable: false` in `publish-preview`; cascade returns 422 and publishes **nothing** (not the module, not the course) |
| Import auto-publish | `importModulePayload` in `src/modules/adminContent/contentImportService.ts` | Import **succeeds**, auto-publish is skipped — the module lands as a draft. Failing the transaction would lose the import; leaving it a draft matches the agreed import model. It returns `heldBackByTranslationGate` so `importCourseFromEnvelope` can keep the COURSE a draft too — `publishCourse` only checks that a module item exists, so publishing around a held-back module produces a live course whose module is not available |
| Calibration thresholds | `publishModuleVersionWithThresholds` in `src/modules/adminContent/adminContentCommands.ts` | **Deliberately exempt.** It clones the already-live version and changes only pass thresholds; no new participant-facing text, and gating would block calibration on modules published before the gate existed |

**#1211 (2.230.0): the plan (`assessmentBlueprint`) and the module type go through every door too.** `assessmentMode` is required in
`StoredVersionForGate`. A free-text module is not measured against the plan's question count, and an MCQ module is stopped only when it
has no questions. Guard: `test/m2-blueprint-publish-doors-1211.test.ts`.

**#1217 (2.236.0): the assessment criteria go through every door.** `rubricCriteria` is required in `StoredVersionForGate`, read from the rubric
the published version points at. One issue for all criteria (`field: "rubricCriteria"`). Guard: `test/m2-criteria-three-languages-1217.test.ts`.
How the criteria are stored and translated: §48.

The shared check is `validateTranslationCompleteness` + `validateMcqTranslationCompleteness` /
`missingLocalesFor` in `src/modules/adminContent/contentValidationService.ts`. It reads the
**stored** value (serialized), never a flattened one — flattening picks the first non-empty locale
and hides exactly the gap.

**The field set must be identical on all three enforcing doors** (`title`, `description`,
`taskText`, `assessorExpectedContent`, `candidateTaskConstraints`, MCQ questions — each only when
present). Two gates that disagree about what "complete" means tell the author different things
depending on which button they pressed. The first QA round found exactly this: the module route
gated four fields, the cascade the same four, and import only three.

**The client's `TRANSLATION_GATE_FIELDS`** in `public/static/admin-content-shell.js` mirrors the
same list. The gap-fill offers a fix per field, so a field the server blocks on but the client does
not know about produces an action that cannot resolve the block.

**A bare string is `nb` on both sides.** `missingLocalesFor`'s `sourceLocale` default and the
client's `LEGACY_STRING_LOCALE` are the same claim about the same bytes. Change one and an author
working in a different UI language gets their text relabelled: the second QA round found a
Norwegian legacy title being saved under `en-GB` because the client accepted a bare string as the
source for whatever locale it was asked for. New saves avoid the question entirely by writing a
one-key map.

**Gate messages are rendered from `field` + `missingLocales`, never from `message`.** Three
surfaces show them — the conversational workspace, the advanced editor, and the course cascade
dialog — and each has its own field-label keys. The server's `message` is English on the module
route and Norwegian in the cascade; both read as leaked internal strings in the wrong UI language.
It is the fallback for blockers that carry no structured fields.

**Two localizers, and the gap-fill must pick.** `generate/module-draft/localize` translates the
scenario, answer key and constraints together (coherent, one call) but its schema DEMANDS a
non-empty task text and answer key — so it 400s for `MCQ_ONLY` and for free-text modules with no
answer key. `sections/localize` takes one field at a time (`title` for short text, `bodyMarkdown`
for long) and works everywhere. The description is only ever reachable through the second one: the
draft localizer does not return it. Import surfaces: **both** the library
(`admin-content-library.js`) and the advanced editor (`admin-content.js`) must send
`autoPublish: false`, or the same package goes live or stays a draft depending on which page it was
imported from.

**Guards:** `test/m2-publish-translation-gate-896.test.ts` (door 1 + the locale arithmetic),
`test/m2-publish-gate-surfaces-896.test.ts` (doors 2 and 3, both directions),
`test/unit/content-import-service.test.ts` (door 3 at unit level), and in
`test/e2e/admin-content-workspaces.spec.ts`: "shell publish names the missing languages and offers
to fill only the gaps" (the author-facing message, the gap-fill, and that already-translated
locales survive untouched), "gap-fill works on a FREETEXT_ONLY module…" (the save reads the
**stored** assessment mode — reading only `sessionDraft` made the save demand an MCQ set that
module type does not have), and "gap-fill can source a title-only gap on a module with no task
text" (the source locale comes from the fields the gate named, not a fixed pair).

## 19. Cloning a module version — three callers, one forgotten field (#896 S5)

Three code paths build a new `ModuleVersion` from an existing one. `assessmentMode` has a schema
default of `FREETEXT_PLUS_MCQ`, so a clone that forgets to carry it does not fail — it silently
converts the module to a different type.

| Caller | Where | Carries `assessmentMode`? |
|--------|-------|---------------------------|
| Restore an earlier version | `restoreModuleVersion` in `adminContentCommands.ts` | Yes |
| Calibration threshold publish | `publishModuleVersionWithThresholds` in `adminContentCommands.ts` | Yes — **it did not until #896 S5**; calibrating an MCQ-only module republished it as free-text-plus-MCQ |
| Import | `importModulePayload` in `contentImportService.ts` | Yes — reads it from the envelope |

The shared read is `findActiveModuleVersionForClone`. Anything it does not `select` is silently
absent from every clone, so adding a column to `ModuleVersion` means checking that select too.

**Guards:** `test/m2-restore-module-version-896.test.ts` → "carries the assessment mode, so
restoring an MCQ-only version does not change the module type".

**Restore is append-only.** It copies forward; it never rewinds. The versions created after the
restored one stay in the list, which is what makes restoring the wrong version undoable — and is
the reason the UI can offer the action without a scary confirmation. A restored version is a
DRAFT even when its source was published; publishing stays separate and still passes the #896 S4
translation gate. Guard: same file, "restores a published version as a draft, leaving the live
version untouched".

## 20. Innstillinger-feltene — én liste, seks lesere (#896 S3c)

Hvert felt i Innstillinger må registreres tre steder for å oppføre seg riktig, og hvert av de tre
fantes i flere kopier:

| Leser | Hva som går galt uten | Kopier før v2.18.10 |
|-------|----------------------|---------------------|
| `stampRenderedValues` | Feltet får ingen `renderedValue`, så de to under ser det aldri som endret | 3 (én per seksjon) |
| `captureSettingsDraftValues` / `restoreSettingsDraftValues` | Verdien nullstilles stille når panelet rendres på nytt — og panelet rendres på nytt hver gang en seksjon åpnes | 1 |
| `hasUnsavedSettingsEdits` | Fanebytte forkaster verdien uten advarsel | 1 |
| Selve lagringen | Verdien sendes aldri | 1 |

Feilen dette produserer er **stille**: verdien står på skjermen, forsvinner ved neste re-render, og
ingenting advarer. QA 2026-08-16 fant at de fire poengregelfeltene fra v2.18.9 var registrert i
lagringen, men i **ingen** av de tre andre.

Listen er nå én — `SETTINGS_INPUT_IDS` i `admin-content-shell.js`, gruppert etter hvilken seksjon
som rendrer feltet — og `stampRenderedValues` / `anyFieldDirty` er de eneste leserne. **Et nytt felt
skal legges i den listen, ikke ved siden av den.** Felt i sammenslåtte seksjoner (instruks, skjema)
er ikke i DOM-en før seksjonen åpnes; verdiene deres ligger i `settingsDraftValues` til da, og
`hasUnsavedSettingsEdits` sjekker begge deler.

**Guard:** `test/e2e/admin-content-workspaces.spec.ts` → "every settings field survives a re-render
and is seen by the exit guard" — den går gjennom hvert felt hver for seg, fordi en test som bare
ser på det første feltet er grønn mens resten er stille.

## 21. Lokalisert tekst redigert i ett språk — merge, aldri overskriv (#892/#902/#905)

Komponeringen skriver lokaliserte felt **verbatim**. En editor som viser ett språk og sender
tilbake det den viser, sletter derfor de to andre. Samme feil er nå gjort fire ganger i #896:
tittel (#892), beskrivelse og sertifiseringsnivå (S3b), vurderingsinstruks (S3c) og kriterier
(#902). `mergeLocaleInto` finnes for å gjøre den én gang.

To regler som begge må holde:

1. **Redigert felt flettes.** `mergeLocaleInto(lagret, redigertSpråk, nyTekst)`.
2. **Urørt felt står uendret, byte for byte.** Å flette en uendret verdi gjør en ren streng — «ett
   språk, ikke oversatt ennå» — om til en tolokalers map som påstår at samme tekst er gyldig i
   begge. Det er en oversettelse ingen har gjort. `buildCriteriaRecordFromEditorState` sammenligner
   derfor mot `localizeValueForLocale(lagret, locale)` før den fletter.

Fella i kriterietilfellet: tilstanden går innom `captureLatestCriteriaState`, som bygger hvert
element på nytt fra DOM-kortene. Den må bære `storedLabel` / `storedDescription` / `locale` videre
fra forrige tilstand, ellers er de borte igjen på vei til lagringen — som er nøyaktig hvordan den
rene strengen overlevde første forsøk på å fikse dette.

### Femte gang: drift-dialogen (#919)

Samme feil, ny flate. `/generate/rubric` blir spurt om `contentLocale` og svarer i det;
`llmCriteriaArrayToStorageRecord` merker svaret `{[locale]: tekst}`. Å godta et forslag skrev det
ettspråks-kartet rett over et kriterium som hadde tre — og slettet to oversettelser som aldri ble
vist og aldri redigert. Rettelsen er den samme regelen som over, i `mergeProposedCriterion` /
`mergeProposedLocalizedField` (`public/static/admin-content-shell.js`).

**To knapper, ikke én.** «Godta valgte» går gjennom `mergeProposedCriteria`; «Godta alle» ga
`proposedRecord` rett til lagringen og hoppet over flettingen helt. Den går nå samme vei, med alle
ID-er som «valgte». Et helt nytt kriterium har ingenting å flette mot og lagres som ettspråks-kart —
å finne på de to andre språkene der er nøyaktig løgnen #892 finnes for å stoppe.

**#928 (2.93.0): banneret er fjernet.** Det var ikke synlig i noen fane siden v2.18.13. Inngangen er
nå spørsmålet etter en lagring fra Rediger når oppgaveteksten er vesentlig endret
(`offerCriteriaRefresh`, `public/static/text-drift.js`): «Foreslå nye kriterier» åpner
forskjellsvisningen. ⚠️ **Godta lagrer en NY MODULVERSJON** (kriteriene i utkastet, lagret med
`inlineRubric`). Den gamle veien postet bare en rubrikkversjon; modulversjonen pekte fortsatt på den
gamle, og både Innstillinger og vurderingen brukte de gamle kriteriene. Målingen sammenligner felt for
felt på det eksakte innholdsspråket, og bare felt som hadde tekst før (en første oversettelse spør
ikke).

**Guards:** e2e "editing a criterion in one language keeps the other two", "Innstillinger edits
the assessment instruction in one language and keeps the others", "accepting a drift proposal keeps
the two languages it was not shown in" og "accept-all merges too, and a brand-new criterion is
stored as the one language it has", og #928-testene (spørsmålet, ingen spørsmål ved én rettet
skrivefeil eller første oversettelse).

## 22. Generert innhold som lander i utkastet — seks produsenter, én port (#896 §6 / #926)

Seks funksjoner produserer innhold som skal inn i `sessionDraft`. Alle nås fra samme chat-boks:

| Produsent | Skriver |
|---|---|
| `generateDraftInBackground` | scenario, forventning, rammer |
| `generateMcqInBackground` | MCQ-spørsmål |
| `reviseDraftInBackground` | scenario, forventning, rammer |
| `reviseMcqInBackground` | MCQ-spørsmål |

Alle fire skrev tidligere rett i utkastet med `sessionDraft = buildPreviewCandidate(...)`. Det
brøt §6 — «samtalen foreslår, den overskriver aldri» — men verre: med Rediger-skjemaet åpent ble
feltene **ikke tegnet på nytt**, så forfatteren så sin egen tekst over et utkast som var byttet ut.
Overskrivingen ble først synlig ved lagring.

Alle fire går nå gjennom **`commitOrProposeGenerated`**. Et nytt genereringssteg skal legges der,
ikke ved siden av. Porten avgjør:

- rent skjema → landes som før (et forslag her ville kostet et klikk for det man nettopp ba om)
- skittent skjema → parkeres i samtaleloggen med «Bruk»/«Forkast», og `sessionDraft` **røres ikke**

**Den viktigste detaljen:** dirty-sjekken er `hasOpenEditForm()` — felt som avviker fra det de ble
tegnet med — **ikke** `isEditFormOpen()`. Siden v2.18.13 er skjemaet åpent hele tiden Rediger-fanen
er det, så en vakt på tilstedeværelse gjør hver eneste generering til et forslag.

### Beslektet: hvem andre river skjemaet?

`renderPreview()` skriver rett i `previewContent.innerHTML` og river dermed et åpent
redigeringsskjema. Enhver bakgrunnsjobb som kaller den må sjekke `isEditFormOpen()` først.
`populateSessionDraftCriteriaInBackground` gjorde det på vei UT, men ikke på vei INN — rettet
2026-08-18. Samme spørsmål gjelder neste bakgrunnsjobb noen skriver.

### Fanemerking

Innhold som lander i en fane forfatteren ikke ser på skal merkes: `markTabAttention(tab)`.
Merkingen er dobbelt kodet (prikk, `aria-label`-suffiks, live-region) og fjernes idet fanen åpnes.

**Guards:**
- `test/admin-content-ui-contracts.test.js` → «§6 — generated content goes through the
  propose/commit gate»: én test per produsent, som også avviser en direkte
  `sessionDraft = buildPreviewCandidate(...)` i kroppen. Dette er dekningsvakten — det er *en femte
  produsent lagt til uten porten* som er den sannsynlige regresjonen, ikke at grenen selv blir feil.
- e2e «a revision lands as a proposal when the fields hold unsaved typing» og «an untouched form
  takes the revision straight in, with no extra click». Den andre er ikke pynt: den er vakten mot
  å gate på tilstedeværelse i stedet for på dirty.

## 23. Discussion — course level ONLY, but the item-level data still exists (#923)

Discussion used to exist at three levels (course, module, section). Three places to write split a
conversation that is small to begin with into three half-dead threads, so **from #923 the only
entry point is the course-level board**. What changed is the UI; **nothing was deleted**, and that
distinction is load-bearing for the production check below.

| Surface | Where | State after #923 |
|---------|-------|------------------|
| Course-level board (participant) | `public/participant.js` `renderCourseDetailModules` → `mountDiscussionPanel({courseItemId: null})` | **Kept.** Collapsed by default, mounted on first open. |
| Section-reader board (participant) | `public/participant.js` `renderSectionReaderInto` | **Removed.** No `#sectionReaderDiscussion`, no mount. |
| Module-inline board (participant) | `buildModuleInlinePanel` | Never existed — the module workspace had no board. |
| Per-item «Diskusjon» checkbox (SMO) | `public/static/admin-content-courses.js` `renderModuleList` | **Removed.** The stored `discussionsEnabled` per item is still read on load and written back unchanged by `PUT /courses/:id/items`, so existing values survive a course edit. |
| Course-level «Diskusjon» checkbox (SMO) | `public/static/admin-content-courses.js` (`#discussionsEnabled`) | **Kept** — it still turns the whole course's board off. |
| API | `GET/POST /api/courses/:id/discussions` with `itemId` / `courseItemId` | **Unchanged.** Still accepts item context; still enforces `CourseItem.discussionsEnabled` (`src/modules/discussion/discussionService.ts`). |
| Data | `DiscussionThread.courseItemId` | **Untouched.** No migration, no delete. |

**Why the API and data were left alone:** the product owner's own words (#923, 2026-08-18): *«Jeg
tror ikke dette er i aktivt bruk enda, men jeg kan ved produksjonsetting gå gjennom og verifisere
dette.»* That verification is only possible if the rows are still there. Rolling the UI back
restores the old behaviour with no data work.

**Production checklist for this change (the one irreversible part):**

- [ ] Count threads/posts with a non-null `courseItemId` in **production** before deploying.
- [ ] If the count is not zero: stop, and agree with the product owner what happens to them.

**Guards:** `test/e2e/participant-section-advance.spec.ts` → "seksjonsleseren har ikke lenger sitt
eget diskusjonsboard — kursnivået har det" (asserts the reader has no board *even when the item has
`discussionsEnabled: true`*, and that the course board still mounts);
`test/e2e/participant-discussions.spec.ts` (course-level create/list/reply);
`participant-course-sequence.spec.ts` → "the course-level discussion stays collapsed until asked
for". User docs: `doc/DISCUSSIONS_GUIDE.md`. Design: `doc/DISCUSSIONS_DESIGN.md`.

## 24. Publishing a learning section — four doors (#916)

> **#1163 (2.166.0): saving no longer publishes.** The «Content save» row below is gone: `saveSection`,
> `updateSectionTitle` and the legacy `updateSectionContent` (removed in 2.168.0) all write an unpublished version (§ 38), so the gate applies only
> to `publishSection` and the course cascade — and it measures **the version being published** (its `title` and
> `bodyMarkdown`), not the working title. «Create with auto-publish» is unchanged (the API default; the editor now sends
> `draft: true`). The text below is the #916 history.

The section counterpart to § 18. Same rule, different mechanics: a module has a draft-save that is
separate from publishing, while **saving a section publishes it** (latest-wins). So the gate cannot
simply refuse every door — refusing a save would mean an author writing in one language could not
store their work at all, trading a language bug for lost text.

| Door | Where | Behaviour under the translation gate |
|------|-------|--------------------------------------|
| Author's publish action | `POST /sections/:id/publish` → `publishSection` in `src/modules/course/sectionCommands.ts` | 422 `publish_blocked_by_validation` with `translation_incomplete` issues carrying `field` + `missingLocales` |
| Course cascade | `evaluateSection` in `src/modules/course/coursePublishService.ts` (preview) + `publishSection` (the publish step) | Section reported `publishable: false` in `publish-preview`; cascade returns 422 and publishes **nothing** |
| Create with auto-publish | `createSection` (no `draft: true`) | The section is created as a DRAFT. Response carries `translationGate: { heldBack: true, issues[] }`; the audit event records `heldBackByTranslationGate` |

The last two mirror § 18's **import door**, which resolves the identical conflict the same way: the
write succeeds, the activation does not. Standalone section import (#916) never reaches the gate at
all — it always lands unpublished by decision, so there is nothing to hold back.

**Gated fields: `title` and `bodyMarkdown` — that is the section's entire participant-visible
surface.** `bodyMarkdown` only when present, matching § 18's "an absent optional field is not an
untranslated one". Deliberately NOT gated: the localized SVG variants of a section's figures (#657).
They are generated from the text rather than authored, they have a documented fallback (an
untranslated drawing renders in its source language rather than not at all), and gating them would
hold a section with figures to a standard a section without figures is not held to.

**Two consequences worth knowing before changing this:**

1. **A held-back save must stay visible to its author.** `GET /sections/:id` reads the **newest**
   version, not only the active one, and reports `hasUnpublishedChanges`. Reading `activeVersion`
   alone would make the author's own text vanish on reload, which reads as data loss.
2. **Export must read the newest version too.** `buildSectionExportPayload` falls back from
   `activeVersion` to the newest version. Before the gate a section was live the moment it was
   saved, so "active" was always there; now a draft section in a course would otherwise export with
   an empty body and the file would silently lose the content it exists to carry.

**Not covered (known, and identical for modules):** `PATCH /sections/:id/title` can introduce a gap
in an already-live section's title without passing a gate, exactly as `PATCH /modules/:id/title`
can. The title is not versioned, so there is no activation to hold back, and blocking the write
would make a legacy single-language section's title uneditable. The gap is caught the next time the
section is published or its content saved.

**Guards:** `test/m2-section-export-import-916.test.ts` (all four doors, both directions),
`test/unit/section-export-envelope-916.test.ts` (the field set and the locale arithmetic),
`test/m2-course-cascade-publish.test.ts` (the cascade with complete sections still publishes), and
`test/e2e/section-portability-916.spec.ts` for the client half — the gate messages must be rendered
from `field` + `missingLocales` in the author's language, never from the server's English `message`,
and a held-back save must not show a plain "Seksjon lagret."

### 24b. Kursets navn og beskrivelse gjennom samme port (#1178, 2.183.0)

Én regel (`courseTextGateIssues`, `src/modules/course/courseTextGate.ts`): navnet på nb, nn og en-GB; beskrivelsen bare når den
har tekst (et kart med bare blanke verdier er tomt). Plan og veiene: `doc/design/PLAN_1178_KURS_PUBLISERINGSPORT.md`.

| Dør | Hvor | Hva porten gjør |
|-----|------|-----------------|
| «Publiser» og kaskaden | `publishCourse` (courseCommands.ts), kalt til slutt i kaskadens transaksjon | `422 course_translation_incomplete` med `details.issues`; i kaskaden rulles elementene tilbake |
| Kursets «Publiser» (utkastet og nye versjoner, #1140 etappe 3b) | `POST …/draft/publish` (adminCourses.ts) → `publishCourseEdition`, til slutt i samme transaksjon | `422`; utkastet, kurset og versjonene står som før |
| Import av et publisert kurs | `contentImportService.ts`, før `publishCourse` | Holder tilbake: kurset importeres upublisert, `heldBackByTranslationGate: true` |
| Import som oppdaterer (`updatePlan`) | rører ikke publiseringen | **Ikke vaktet (kjent mangel):** skriver navnet rett i et publisert kurs |
| Direkte lagring av et publisert kurs (`PUT /courses/:id`, `…/content`, gammel fane) | lagring, ikke publisering | **Ikke vaktet (kjent mangel)** |

Klienten: «Fyll inn det som mangler» i meldingen fra begge publiseringsflytene (`fillCourseTextThenPublish`,
`fillCourseDraftTextThenPublish` i admin-content-courses.js) oversetter bare hullene og publiserer på nytt med de samme svarene.
**Guards:** `test/m2-course-text-gate-1178.test.ts` (alle fire dører med kontroll), `test/unit/course-text-gate-1178.test.ts`,
`test/e2e/course-publish-text-gate-1178.spec.ts`.

## 25. «Hva inneholder dette kurset?» — to navngitte dører, ikke åtte kallere (#958)

Fram til v2.26.x fantes én aksessor, `courseRepository.findCourseItems(courseId)`. Den hentet
`module.archivedAt`, `module.activeVersionId`, `module.activeVersion.publishedAt`,
`section.archivedAt` og `section.activeVersionId` — nøyaktig feltene som avgjør tilgjengelighet — og
**filtrerte ingenting**. Åtte kallere tok hver sin avgjørelse, med fem ulike regler. Samme rad ga
«tilgjengelig», «påkrevd», «publiserbar» og «slettbar» ulike svar. Det er roten til #938, #944, #945
og #992, og mønster 2 («ueid policy») i `doc/COMPLEXITY_SCAN.md`.

**Kuren er ikke et filter til.** Det er at kalleren ikke lenger *kan* unnlate å ta stilling: man
velger dør i det man kaller, og deltakerdøra leverer ikke feltene regelen bygger på.

| Dør | For hvem | Hva den gjør med det utilgjengelige |
|---|---|---|
| `findCourseItemsForParticipant` | deltakerflatene + bevisporten | Seksjoner deltakeren ikke kan åpne er **utelatt**. Moduler er alle med, hver med et ferdig avgjort `available`. Returnerer verken `archivedAt`, `activeVersionId` eller `publishedAt` |
| `findAllCourseItems` | forfatterlista, publiseringsgaten, kaskadesletting, eksport | Alt. Bærer `archivedAt` (forfatterlista sender det videre), men ikke `activeVersionId` |

### Kallerne

| Kaller | Regelen den hadde | Dør nå |
|---|---|---|
| `routes/courses.ts` — deltakerdetalj | modul: 3-ledds `available`; seksjon: `isSectionAvailableToParticipant`; telleren: `&& i.available` | deltaker (tre filtre slettet) |
| `routes/courses.ts` — les seksjon | `isSectionAvailableToParticipant` → 404 | deltaker (slettet — oppslaget ER regelen) |
| `routes/courses.ts` — marker lest | `isSectionAvailableToParticipant` → 404 | deltaker (slettet) |
| `courseCompletionService.ts` — bevisporten | `isSectionAvailableToParticipant` | deltaker (slettet) |
| `coursePublishService.ts` — publiseringsgaten | ingen på elementnivå | alt |
| `courseCascadeDeleteService.ts` — sletting | ingen | alt |
| `routes/adminCourses.ts` — forfatterlista | ingen; sender `archivedAt` til klienten | alt |
| `adminContent/adminContentQueries.ts` — eksport | ingen | alt |

### Hvorfor moduler og seksjoner behandles ULIKT

Asymmetrien er bevisst, og den er den eneste delen av dette som er et *valg*:

- En **seksjon** deltakeren ikke kan åpne har ingen fungerende representasjon. Begge deltakerrutene
  svarer 404, bevisporten krever den ikke, framdriften teller den ikke — og #992 viste at klienten
  ignorerer `available` for seksjoner (`const available = isSection || entry.available !== false`).
  Raden så klikkbar ut og endte i 404. Å utelate den er å slutte å love noe vi ikke holder.
- En **modul** uten publisert versjon er en midlertidig tilstand deltakeren skal se at finnes
  (§ 6b-2), klienten rendrer den som deaktivert med «Ikke tilgjengelig», og den teller fortsatt i
  `moduleTotal` og i kursbevisets krav. Å skjule den ville endret **hva beviset krever** — en
  policy-endring, ikke en opprydding.

### Regelen bor i `sectionAvailability.ts`, i to former som må svare likt

`isSectionAvailableToParticipant(section)` for rader man allerede har lest, og
`sectionAvailableWhere` som Prisma-filter når filtreringen kan skje i databasen. Den andre fantes
tidligere som en anonym `where`-literal i `findCourseItemSectionIdsForCourses` — to formuleringer av
samme setning, uten noe som holdt dem i takt.

### Guards

- `test/course-items-accessor-guard.test.js` — **dekningsvakt**: nekter `courseItem.findMany`
  utenfor `courseRepository.ts`, så en niende kaller ikke kan oppstå utenom dørene. Unntakslista er
  poenget (omvendte oppslag innhold→kurs, og `setCourseModules` som leser rader for å skrive dem
  tilbake). ⚠️ Ligger i `test/` og MÅ stå i `include`-lista i `vitest.unit.config.ts`, ellers kjører
  den bare i full CI og ikke i QA-porten før deploy.
- `test/unit/course-items-accessor.test.ts` — begge dørene, med en falsk Prisma-klient som faktisk
  tolker `where` og `select`. Kontrollcase i hver gruppe.
- `test/m2-course-section-read.test.ts` — 404 på begge deltakerrutene, sekvensen uten den uleselige
  seksjonen, og kontrollcaset med den publiserte.
- `test/m2-course-module-availability.test.ts` — avpublisert modul er med, `available:false`.

### Klientsiden — samme spørsmål, andre siden av HTTP

| Sted | Rolle |
|---|---|
| `participant-console-state.js` `isEntryAvailable` / `isEntryDone` / `isEntryOutstanding` | **Sannheten på klienten** |
| `participant.js` raden, `findNextIncompleteEntry`, `nextEntryAfter`, `outstandingBeforeFinish` | kaller predikatene |

Fram til #992 svarte disse fire ulikt, og tre av dem antok at enhver seksjon er tilgjengelig —
`const available = isSection || entry.available !== false`, korrekt den dagen den ble skrevet, en
løgn fra det øyeblikket #944 ga seksjoner feltet. Utfallet var en blindvei: «1 gjenstår» og ingen
«Avslutt kurset», mens serveren gjerne ville utstedt beviset.

⚠️ **Etter #958 er klientsiden forsvar i dybden for SEKSJONER, ikke bærende** — serveren sender dem
ikke lenger. Den skal likevel ikke slettes: MODULER sender fortsatt `available: false`, og en klient
kan møte en eldre server midt i en utrulling. Begrunnelsen «serveren ordner det» var nettopp det som
lot #944-hullet stå åpent i alle stier utenom importen.

### Tre lærdommer fra fire runder på samme regel

**Modul-siden og seksjons-siden er ulike, og det er lett å fikse bare den ene.** #944 filtrerte
seksjonstellingen og glemte modultelleren; 2.26.3 filtrerte modultelleren og glemte at telleren i
brøken ikke fulgte nevneren. Hver gang så fiksen komplett ut fordi den ene halvdelen var grønn.

**En antakelse skrevet før feltet fantes er usynlig for grep.** `isSection || …` HAR et filter — det
er bare feil. Leter man etter «steder som mangler filter», finner man den aldri.

**Den beste kuren fjerner spørsmålet.** Produkteiers beslutning om at upublisert innhold ikke skal nå
kandidaten gjorde at to tellere kunne slutte å kjenne regelen i det hele tatt, og #958 flyttet resten
inn i døra. En avklaring om produktet gjorde mer for denne flaten enn tre runder med filtre.

### Ikke ryddet, med vilje

«Er denne modulen arkivert» er en **annen** regel og lever fortsatt tre steder
(`routes/courses.ts` × 2, `courseCompletionService.ts`), fordi den bæres av `findCourseById` og
`findPublishedCourses*` — søsteraksessorene i #959. Den hører hjemme der, ikke her.

**Asset-ruta spør ikke** (#993): `isSectionInAccessibleCourse` sjekker at kurset er synlig, aldri om
seksjonen er tilgjengelig. Figurer i en arkivert seksjon kan hentes av den som har id-en. Samme
klasse som #944, en fjerde dør — funnet under dette arbeidet, ikke fikset her.

## 26. «Får denne deltakeren se dette kurset?» — én dør, ett unntak (#959)

`findCourseById` returnerer kurset uansett hvem som spør. Regelen «hvem får se hva» bodde derfor hos
kalleren, i **fire varianter** i `enrollmentService.ts` alene — og de tre deltakerrutene hadde hver
sin etterkontroll.

⚠️ **Dette hadde allerede kostet ett hull.** #778/#785: de direkte endepunktene gatet bare på
`publishedAt`, så en deltaker uten innmelding kunne lese et RESTRICTED kurs hen hadde id-en til.
Fiksen den gangen la til en **fjerde kopi** av regelen i stedet for å flytte den ned.

### Døra

| Funksjon | For hvem |
|---|---|
| `findCourseForParticipant({ courseId, userId, roles, groupIds })` | deltakerflatene. Returnerer `null` for finnes-ikke / ikke-publisert / ikke-synlig |
| `courseRepository.findCourseById` | forfatter, eksport, systemevaluering. Ufiltrert, og skal være det |

**Signaturen krever identiteten.** Det er hele mekanismen: man kan ikke hente et kurs på deltakerens
vegne uten å oppgi hvem deltakeren er, så synligheten kan ikke bli glemt — bare aktivt valgt bort.

`null` dekker med vilje alle tre årsakene. Å skille dem i responsen ville lekket at et RESTRICTED
kurs eksisterer til noen som ikke skal vite det.

### Det ene unntaket

**Selv-innmelding** (`POST /:courseId/enroll`) bruker den ufiltrerte aksessoren, og det er riktig.

Ruta finnes nettopp for deltakere som **ennå ikke** har tilgang. Gjennom døra ville et RESTRICTED
kurs blitt `404 «finnes ikke»` i stedet for `selfEnroll` sin `400 «dette krever tildeling»` — og
deltakeren fikk vite at kurset ikke finnes framfor hvordan hen får tilgang.

⚠️ Jeg konverterte den først, og `m2-enrollment` ble rød på 404 der den ventet 400. En ekte
oppførselsendring smuglet inn i en opprydding — samme feilklasse som resten av #941. Synligheten er
ikke glemt der; den er **flyttet til `selfEnroll`**, som eier regelen om hvem som kan melde seg på
selv.

### Fire varianter som fortsatt finnes — og hvorfor

`filterVisibleCourseIds` er kjernen. `isCourseVisibleToUser` er én-kurs-innpakningen.
`isModuleInAccessibleCourse` og `isSectionInAccessibleCourse` er **byte-like** bortsett fra
oppslagsfeltet (`moduleId` vs `sectionId`) — de løser innhold → kurs → synlighet.

De to siste er ikke slått sammen ennå. De hører til #993, som uansett må røre
`isSectionInAccessibleCourse`: den sjekker at kurset er synlig, men aldri om **seksjonen** er
tilgjengelig, så figurer i en arkivert seksjon kan hentes av den som har id-en.

**Vakter:** `test/course-visibility-guard.test.js` — nekter `findCourseById` i deltakerrutene, med
kontrollassertion på at døra faktisk er i bruk (ellers ville testen vært grønn om ruta sluttet å
hente kurs). Unntakslista krever en skreven grunn per oppføring. `test/m2-enrollment.test.ts` pinner
400-en fra selv-innmelding; `test/m2-course-restricted-visibility.test.ts` pinner 404-en fra
lesestiene.

## 27. «Får denne brukeren gjøre dette?» — tjue steder, ett hjem (#962)

Spørsmålet ble besvart **tjue steder**. Tre hadde et navngitt sett — men hvert sitt, i hver sin
modul. De sytten andre var `roles.includes("ADMINISTRATOR")` skrevet på stedet, **inkludert i
`requireAnyRole` selv**, middlewaren som skulle vært den delte vakta.

⚠️ **Skaden var ikke gjentakelsen. Den var at policyen ikke kunne LESES.**

For å svare på «hvem ser en deltakers revisjonsspor» måtte man finne `auditService.ts:216`. For å
oppdage at svaret er fem roller mens `/api/reports` er to, måtte man tilfeldigvis lese begge — og
det var nøyaktig det nattskanningen gjorde, to måneder senere.

### Settene

Alle i `src/auth/roleSets.ts`, med `hasAnyRole(roles, SETT)` som eneste oppslag.

| Sett | Roller | Merknad |
|---|---|---|
| `ADMIN_ONLY` | ADMIN | drift og overstyring |
| `CONTENT_AUTHORS` | ADMIN, SMO | forfatting; ADMIN er aldri mindre privilegert enn SMO |
| `REVIEW_HANDLERS` | ADMIN, REVIEWER | vurderingskøen |
| `APPEAL_HANDLERS` | ADMIN, APPEAL_HANDLER | ankekøen |
| `DISCUSSION_MODERATORS` | ADMIN, SMO | slette andres innlegg |
| `REPORT_READERS` | ADMIN, REPORT_READER | analyse på tvers av organisasjonen |
| `SUBMISSION_AUDIT_READERS` | fem roller | **oppfølging av ett menneske** — se under |
| `MODULE_ADMIN_READERS` | fem roller | modul-lesing for admin-flatene |
| `PARTICIPANTS` | PARTICIPANT | ⚠️ medlemskapsutledning, ikke en vakt |

**Ingen tilgang ble endret.** Hvert sett er nøyaktig det kallstedet hadde — også der settene er
uenige. Å samle dem er første steg; å avgjøre om de *bør* være uenige er en produktbeslutning.

### Den «divergensen» som viste seg å være to roller

Nattskanningen meldte `SUBMISSION_AUDIT_READERS` (fem) mot `REPORT_READERS` (to) som et hull: «den
svakeste definisjonen ligger på den mest granulære ruta».

Produkteier 2026-08-23 avklarte at begge er riktige, og hvorfor:

- **SMO** er *«å regne som en lærer som har det praktiske pedagogiske ansvaret for oppfølging av
  kandidater»*
- **REPORT_READER** er *«potensielt kandidaters mentorer som skal kunne følge opp kompetansemål
  avtalt i eksempelvis medarbeidersamtaler»*

Settet er altså alle med et **oppfølgingsforhold** til en kandidat. `/api/reports` er noe annet:
analyse på tvers. At mentoren finnes begge steder og læreren bare det ene følger av nettopp det —
og `/api/cohort-status` sa dette allerede, med SMO inkludert med vilje.

⚠️ **Lærdom for skanninger:** to sett som er uenige er ikke automatisk en feil. Her var uenigheten
en policy ingen hadde skrevet ned. Kuren var `doc/DECISIONS.md`, ikke kode.

### Det som IKKE er løst

Begge begrunnelsene hviler på et **forhold** — «mine kandidater», «mine mentees» — og det forholdet
finnes ikke i datamodellen. Derfor ser hver av de fem rollene **alle** kandidater i **alle** kurs.
REVIEWER og APPEAL_HANDLER får også saker de ikke er tildelt.

Rollene er riktige; avgrensningen mangler. Det er et datamodellspørsmål (#1000), ikke et
rollespørsmål — og ⚠️ **innskrenkning må vente til forholdet finnes**, ellers gir avgrensningen null
tilgang til alle.

**Vakter:** `test/role-set-guard.test.js` — nekter nye innebygde rollesjekker (mutasjonsverifisert:
fanger `roles.includes("REVIEWER")` med fil, linje og hva man skal gjøre), krever at unntakslista
peker på filer som finnes, og **fester audit/report-forskjellen** i en egen test, så en framtidig
endring gjøres bevisst i stedet for å oppdages i en skanning.

---

## 28. «Er dette forsøket bestått?» — fem spørsmål, ett hjem (#978)

**Hjem:** `public/static/outcome.js` · **Vakt:** `test/outcome-derivation-guard.test.js`

Spørsmålet ble besvart åtte steder i klienten etter **tre** regelsett. Bare ett leste
`submissionStatus`, så samme innlevering kunne vises rød «Ikke bestått» på én flate og nøytral på en
annen i samme økt.

⚠️ **Kartleggingen viste at «bestått?» ikke er ett spørsmål.** En felles `erBestått()` ville vært å
gjenta feilen i motsatt retning: ett svar der det trengs flere.

| Inngang | Spørsmål | Teller statusen? |
|---|---|---|
| `deriveOutcome` | hva skal jeg vise? | ja — `UNDER_REVIEW` og `SCORED` er uavklart |
| `isAppealableFail` | kan hen anke? | **nei** — et strykvedtak holder |
| `isSettledPass` | skal vi feire? | ja |
| `hasPassingDecision` | finnes det alt en bestått? | **nei**, med vilje |
| `rawPassFailState` | hva sier vedtaket? | **nei** — praktikerflate |

⚠️ **`rawPassFailState` er IKKE lenger «hva maskinen foreslo» (#948).** Et vedtak som rutes til
manuell vurdering bærer nå `passFailTotal: false` uansett hvilken utløser som sendte det dit — også
når terskelen passerte. Flagget sier altså «ikke avgjort som bestått», ikke «maskinen ville strøket
hen». For en sensor betyr det at raden kan vise «Ikke bestått · 72» ved siden av en poengsum over
terskelen; maskinens faktiske forslag må leses av totalScore og begrunnelsen, ikke av flagget.

Invarianten er at et vedtak aldri sier «bestått» mens sensor ikke har sett saken — den står ett
sted, i `decisionService`, fordi tolv lesere ellers ville tolket den hver for seg.

**Flatene:**

| Fil | Inngang | Merknad |
|---|---|---|
| `participant.js` | `deriveOutcome`, `isSettledPass`, `isAppealableFail`, `hasPassingDecision` | resultatbanner, kortstyling, feiring, anke, autostart |
| ~~`profile.js`~~ | — | 2.141.0 (#1138): profilen viser bare beståtte moduler, og serveren avgjør det (`passedModules` i `/api/me/stats`, via `passedAt()`). Flaten utleder ingenting og importerer ikke `outcome.js`. `test/e2e/outcome-under-review-978.spec.ts` er fjernet, siden profilen ikke lenger viser stryk eller saker hos sensor |
| `review.js` | `rawPassFailState`, `decisionHistoryOutcome` | to formattere, én regel — unntatt historikkraden for et AUTOMATISK vedtak i en åpen sak, som leser status og sier «til vurdering» (#1034, `static/decision-history.js`) |
| `static/admin-content-calibration.js` | `rawPassFailState` | status i egen kolonne |

⚠️ **Konfigurasjonsmerknad (historisk).** `/api/modules/completed` filtrerte på `completedSubmissionStatuses`
(`config/module-completion.json`). Endepunktet er fjernet i 2.141.0; profilen leser beståtte moduler fra
`/api/me/stats`. Nøkkelen brukes fortsatt av `filters` i `GET /api/modules`.

⚠️ **Serversiden er IKKE konvertert.** En kanonisk `submissionOutcome.ts` ble laget og deretter
fjernet igjen: dens eneste kaller — modulfilteret — forsvant da den frittstående flyten ble kuttet i
samme release, og en «kanonisk regel» uten kallere er bare død kode. Kalibreringsflaten teller
fortsatt `passFailTotal` uten status. Om KPI-en skal måle maskinens råvedtak eller det endelige
utfallet er en åpen produktbeslutning — se #948.

⚠️ **Rapportene på serveren** spør `isSettledSubmission(status)` og leser det SISTE vedtaket
(`completionReport.ts`, `mcqSemanticReport.ts`, og «Moduler bestått» i aktivitetsrapporten #1099 via
`passedAt()` i `src/modules/reporting/activityReport.ts`; fra 2.141.0 også «Min statistikk» og «Beståtte
moduler» på profilen, `src/modules/reporting/myStats.ts`, som leser hendelsene gjennom samme
`loadActivitySources`). Første utgave av aktivitetsrapporten talte
«ett bestått vedtak finnes» — et forsøk som ble strøket etter anke sto som bestått, og et erstattet
forsøk med et gammelt automatisk vedtak like så. QA-porten fant det. En ny rapport som teller
bestått, skal bruke samme to spørsmål.

⚠️ **Aliaser er fella.** Første utkast av vakta lette etter `passFailTotal` og overså
`flowState.resultPassFail === true` i `participant.js` — samme verdi, annet navn, vakta grønn.
Regexen matcher nå ethvert navn som inneholder «passFail». Skrivinger (`passFailTotal:` i
`review.js` sine skjemafelt) er med vilje ikke fanget.

⚠️ **Klienten var i ferd med å bli strengere enn serveren, og det ble rettet ved å LØSNE klienten,
ikke ved å stramme serveren.** `isAppealableFail` krevde `COMPLETED` i første utkast. Produkteier
2026-08-24: anke er kraftigere lut enn manuell behandling, og en regel uten skjellig grunn skal ikke
lages. Se `doc/DECISIONS.md` → «Anke kan sendes også mens saken er til manuell vurdering».

## 29. Maskoten — én pakke, fem flater (doc/design/MASKOTPAKKE.md, skive 1)

Alt som hører til maskoten ligger i `mascots/<valgt>/` (valgt i `mascot.config.json`), lest av
`src/modules/mascot/mascotPack.ts`. Felles for alle pakker, og derfor ikke i pakken: humørregelen
(`gamification/boatMood.ts`, humørene i `gamification/moods.ts`) og grensen på 30 % (`course-progress-boat.js`).

| Flate | Leser pakken via | Fra pakken |
| --- | --- | --- |
| E-post, bilde og bildetekst (web og worker) | `illustratedEmail.ts` → `EMAIL_ILLUSTRATIONS`, `mascotImagePath` | `emails.<situasjon>`, `images/` |
| E-post, verft-setningen (ny hovedversjon) | `notificationMessages.ts` → `mascotEmailText("courseNewVersionIntro")` | `emailTexts` |
| E-post, «Fortøyningen er sluppet:» (nye kurs, #1142; bygget i skive 2, sendes fra skive 3) | `notificationMessages.ts` → `mascotEmailText("courseAssignedIntro")` | `emailTexts` |
| Profil, båten og linja | `profile-stats.js` → `/static/mascot/moods.json` (laget av `mascotMoodsJson`) | `moods.<humør>` |
| «Mine kurs», figuren på linja | `course-progress-boat.js` → `/static/mascot/figure.js` (JS-modul) og `/static/mascot/figure.css` | `figure`, `figure/*.svg`, `figure.css` |
| Favicon (faste adresser i alle `public/*.html`) | `routes/mascot.ts` | `favicon` |
| Bildeadresser | `/static/mascot/<navn>/...`; `/static/boat/` er alias i skive 1 | |
| Testserveren for e2e | `scripts/test/admin-content-static-server.mjs` (samme `resolveMascotRequest` som appen) | alt over |

Vakt: fasiten i `test/fixtures/mascot-fasit` (e-post byte for byte, bildene, profilen, figuren med
skjermbilder), laget av koden før flyttingen. En endring i en fasitfil er en endring brukerne ser.

Skive 2: sjekken (`src/modules/mascot/mascotCheck.ts`, `npm run mascot:check`) kjører i CI over alle pakker
(`test/unit/mascot-check.test.ts`) og ved oppstart av web og worker (`startServer` i `src/index.ts`). Testpakken
`test/fixtures/mascot-swap/mascots/testbat` viser at et bytte når hver flate i tabellen, og ingenting annet:
`test/unit/mascot-swap-email.test.ts` (e-post), `test/unit/mascot-swap-files.test.ts` (favicon, bilder, humør og
figur slik appen serverer dem), `test/e2e/mascot-swap.spec.ts` (Profil og «Mine kurs»). En ny flate som leser pakken,
skal inn i tabellen, i testene av et bytte og i forhåndsvisningen (`src/scripts/mascotPreview.ts`). Kravene til en
pakke står i `mascots/seilbat/README.md`.

## 30. E-post om nye kurs — mange veier inn, én jobb (#1142, 2.147.0)

**Hjem:** `src/modules/course/courseAssignmentNotice.ts` (regelen, jobben, behandleren, stage-kopien) · **Plan:**
`doc/design/PLAN_1142.md` · **Avgjørelsene:** `doc/DECISIONS.md` → «E-post om nye kurs»

En deltaker som får nye kurs fra en klasse, får én samlet e-post et kvarter etter siste endring, med én lenke til «Mine
kurs». ⚠️ **Ingen handling lager e-posten.** Hvert minutt spør jobben databasen hvem som har et kurs fra en vanlig klasse
uten å ha en rad i `CourseAssignmentNotice`, og lager raden. Derfor gir alle veiene under e-post uten egen kode, også en
vei ingen har tenkt på. En fiks som legger varsling inn i en av handlingene, er feil: den gir dobbel e-post.

**Veiene inn** (alle gir e-post gjennom regelen `eligibleAssignmentPairs`):

| Vei | Hvor |
|---|---|
| Nytt medlem i en klasse (UI, API, brukerfila fra klassesiden) | `classService.addMember` → `classRepository.addMember` |
| Kurs tildelt en klasse | `assignCourseToClass` → `classRepository.assignCourseToClass` |
| «Publiser kurs», uten og med elementene | `publishCourseChecked` / `publishCourseCascade` → `courseCommands.publishCourse` |
| (Fjernet 2.214.0: import med `replaceExisting` av et kurs. `updateExisting` publiserer aldri) | — |
| Arkivert klasse gjenopprettet (bare par uten rad: kurs publisert mens klassen var arkivert) | `classRepository.restoreClass` |
| Person som hadde sluttet, blir aktiv igjen (Entra-synk, synk-delta, brukerfila) | `User.activeStatus`; følger av regelen |

**Gir ikke e-post** (vilkårene i regelen, se kommentaren over `eligiblePairsQuery`): «Alle deltakere» og Entra-klasser,
arkiverte klasser, upubliserte og arkiverte kurs, inaktive og anonymiserte personer, kurs personen har kursbevis for
(kursets hovedversjon eller nyere; på en eldre hovedversjon bare når kurset kom til etter den nye, #1146) eller har
påbegynt uten kursbevis (lest seksjon, innlevering, diskusjon — samme spor som `findStartedOrCompletedCourseIds`), og et
par som alt er varslet, så lenge personen har hatt kurset hele tiden. **Fjernet og lagt inn igjen** (kurs eller medlem)
gir én ny e-post (#1146, steg 2b); kurset fra en annen klasse i mellomtiden gir ingen. Endret frist, «Publiser nye versjoner», import med `updateExisting`/`createNew` og individuell innmelding gir heller
ikke e-post. `OPEN`-kurs gir e-post når de tildeles en klasse, med vilje.

**Jobben og behandleren:**

| Del | Hvor | Merknad |
|---|---|---|
| Jobben | `runCourseAssignmentEmailSchedule`, kjørt av `CourseAssignmentEmailMonitor` i workeren hvert minutt | Rydder, lager rader (`excludeExistingNotices`, `ON CONFLICT DO NOTHING`), finner klare personer (nyeste rad 15 min, eldste 60 min), samler per person under personlåsen. Av når `PARTICIPANT_NOTIFICATION_CHANNEL=disabled` |
| Behandleren | `deliverCourseAssignmentDigest`, outbox-typen `course_assignment_digest` (`outboxService.ts`) | Sjekker hvert kurs på nytt med regelen rett før sending; tar radene betinget `queued → sending` |
| E-posten | `buildCourseAssignmentDigestEmail` / `sendCourseAssignmentDigest` (`participantNotificationService.ts`), tekstene i `notificationMessages.ts` | Lenken `{ page: "myCourses" }` i `emailLinks.ts`; ett kurs: `{ courseId }` («Åpne kurset», 2.148.0) |
| Helsesvar | `courseAssignmentEmailMonitor` i workerens helsesvar, med `lastSummary` | Verifisering etter utrulling |
| Stage-kopi | `neutralizeEmailStateAfterProdCopy`, `npm run stage-copy:neutralize-email` med sperren i `scripts/maintenance/stageCopyGuard.ts` | Oppskriften i `doc/OPERATIONS_RUNBOOK.md` |

**Vakter:**

- `test/course-assignment-notice-write-guard.test.js` — tabellen skrives bare i `courseAssignmentNotice.ts`. En annen
  skriver kunne stille ut e-posten for godt eller sende den to ganger.
- `test/course-assignment-ways-in-guard.test.js` — alle skrivere av `ClassMember`, `CourseGroupAssignment`,
  `Course.publishedAt`/`archivedAt` og `Class.archivedAt` i `src/` står i en liste med hvilken vei de er. En ny skriver
  er dekket av jobben, men vakta blir rød så noen ser den.
- `test/m2-course-assignment-rule-1142.test.ts` — regelen mot «Mine kurs» (grunnlaget) og hvert filter for seg.
- `test/m2-course-assignment-email-1142.test.ts` — veiene inn gjennom rutene, vinduet, sjekken før sending, omstart og
  dobbel levering. `test/m2-course-assignment-baseline-1142.test.ts` kjører den ekte migreringen.
- `test/unit/stage-copy-guard-1142.test.ts` — stage-kopiskriptet nekter prod og krever bekreftelse.

## 31. «Hvilken versjon av modulen får denne deltakeren?» — ett hjem (#1140 etappe 1, 2.154.0)

Regelen bor i `src/modules/module/participantModuleVersion.ts` (se toppen av fila og `doc/DESIGN_1140.md`): kurset modulen
åpnes fra, bestemmer; uten kjent kurs den høyeste hovedversjonen blant kursene deltakeren har modulen i; uten kurs modulens
nyeste. Et kurs viser modulens nyeste til det har låst en hovedversjon (`CourseModuleRequirement.shownModuleMajor`).

| Flate | Hvor | Hvordan |
|---|---|---|
| Modullista | `listModules` (moduleService.ts), `GET /api/modules?courseId=` | `withShownVersions` |
| Enkeltoppslaget | `getModuleById`, `getActiveModuleVersion`, `GET /api/modules/:id(/active-version)?courseId=` | `withShownVersions` |
| Innleveringen | `versionToSubmitOn` (submissionService.ts), `POST /api/submissions` med `courseId` | `findVersionToSubmitOn`, i forhåndssjekken og under låsene |
| Deltakersiden | `loadModulesForCourse` (det ene stedet lista hentes, setter `moduleContextCourseId` sammen med lista), `enterModuleCourseContext`, `openCourseModule` (participant.js) | henter lista for kurset modulen åpnes fra, og sender det kurset med innleveringen |

**Leser IKKE regelen, med vilje:** flervalg, vurdering, vedtak, resultat, modellsvar og bestått følger innleveringens egen
versjon. Forfatter- og administratorlesing (`adminFacing`), biblioteket, publisering og kalibrering ser modulens nyeste.
`available` i kurset følger modulens aktive versjon.

**Vendingen (#1140 etappe 3a, 2.207.0): få skrivere, én leser.** Låsen leses bare av `findShownModuleMajors`. Den skrives bare i
`moduleVersioning.ts`: av `setShownModuleMajor` på rader som finnes, og fra 2.211.0 (#1140 3d) i selve innsettingen av nye rader
(`syncModuleRequirements`, `raiseModuleRequirementInCourse`). Fra 2.212.0 (#1140 3e) er feltet påkrevd (NOT NULL), så hver kravrad
er en lås; «uten lås» betyr at kurset ikke har noen kravrad for modulen (som en modul som bare ligger i kursets utkast). Veiene inn:

| Vei inn | Hvor | Hva låsen blir |
|---|---|---|
| Kursbyggeren legger til en modul | `PUT /api/admin/content/courses/:id/items` → `syncModuleRequirements` | modulens nyeste hovedversjon |
| «Dupliser kurs» | `syncModuleRequirements` med `requirementsFrom` | kildekursets lås (ingen lås der: nyeste), aldri under kravet |
| Kursets «Publiser» med hoved (modulene tatt i bruk, og moduler som ble hovedversjon) | `applyCourseVersionChange` → `raiseModuleRequirementInCourse` | den nye hovedversjonen, i samme skriving som kravet (heves aldri ned) |
| «Ta i bruk» (#1140 etappe 3b): `shownMajor` i lista fra `PUT …/content`, `…/items` og publiseringen av utkastet | `writeCourseItemRows` → `adoptModuleMajorsInCourse` | hovedversjonen lista ber om: bare opp, ikke over den nyeste publiserte (`400 course_item_major_invalid`). `PUT …/draft` sjekker det samme ved lagring (`assertCourseItemMajorsAllowed`) |
| Migreringen `20261204120000_course_module_shown_major_fill` | én gang, idempotent | den aktive versjonens hovedversjon, ellers den høyeste publiserte, aldri under kravet |
| Migreringen `20261211120000_course_module_shown_major_required` (2.212.0, #1140 3e) | én gang, idempotent | samme utfylling på nytt, så NOT NULL og CHECK-en uten `IS NULL OR` |

Lesere utenom deltakerregelen: `filterCoursesOnModuleLine` (hvilke kurs en mindre versjon går til) og arven ved «Dupliser kurs».
En **mindre** versjon fra modulsida, det gamle endepunktet, importen og kalibreringen går gjennom
`applyMinorVersionToCoursesContaining` og når bare kurs på linja (eller uten kravrad for modulen). En **hoved**versjon fra modulsida endrer
ingen kurs. En eldre mindre versjon i samme hovedversjon settes ikke live igjen (`assertNotOlderMinorOfLine`, kalt av
kommandoen `publishModuleVersion`, ikke av skriveren, så gjenopprettingen virker som før). Gjennom rutene:
`test/m2-module-publish-turn-1140-e3.test.ts`.

**Vakter:** `test/participant-module-version-guard.test.js` (skriverne av låsen, alle i `moduleVersioning.ts`, og den ene leseren, med kallerne listet; de rå
oppslagene har én kaller hver og går gjennom regelen, kurset følger med fra ruta). Leseren av kravet per kurs står i
`test/content-lock-write-guard.test.js`. Regelen gjennom rutene: `test/m2-participant-module-version-1140.test.ts`.
Deltakersiden: `test/e2e/participant-module-course-context-1140.spec.ts`.

**Når en ny flate viser eller leverer en modul til en deltaker:** les gjennom regelen, og send kurset med.

## 32. Utkastet til et kurs — én fil eier det, én lås stenger for resten (#1140 etappe 2, 2.157.0)

Et publisert kurs redigeres gjennom ett utkast (`CourseDraft`): det kursbyggeren har lagret, men ikke publisert. Alt om
tabellen bor i `src/modules/course/courseDraft.ts` (plan: `doc/design/PLAN_1140_E2.md`). Det finnes ingen bryter: utkast er
alltid på, som for moduler.

**Leser utkastet:** bare kursbyggerens ruter (`GET`/`PUT`/`DELETE /api/admin/content/courses/:courseId/draft`,
`POST …/draft/publish`), kursdetaljen (`hasDraft`, `lifecycle`) og kurslista (`lifecycle`). Ingen deltakerflate, rapport,
eksport eller e-post leser det. Relasjonen fra kurset heter `courseDraft`, så vakta finner også
`include: { courseDraft: true }`.

**«Publisert med nyere utkast»** regnes ut ett sted, `deriveContentLifecycle` (`src/modules/content/lifecycle.ts`):
`published_with_draft`, samme ord som en modul med en nyere versjon. Klienten viser «Publisert» + «Nyere utkast» og
behandler tilstanden som publisert i knappene (`content-status-badge.js`, kurslista og kursets handlingsrad).

**Publiserer utkastet** (fra #1140 etappe 3b, 2.208.0, kursets ene «Publiser»): `publishCourseEdition`
(`courseEditionPublish.ts`) eier rekkefølgen. `claimCourseEditionForPublish` (courseDraft.ts) sjekker at utkastet er det fana
lastet (eller, uten utkast, kursets teller), og at kurset er publisert. Så tas øyeblikksbildet, de nye versjonene publiseres,
utkastet skrives med `writeCourseEditionFields` uten å røre versjonen, kursets versjon endres én gang, og raden slettes
(`deletePublishedCourseDraft`), alt i én transaksjon. Et element som er arkivert eller slettet siden utkastet ble lagret, og en
modul som er ny i utkastet og ikke publisert og som andre eier, stopper publiseringen med navn (`assertDraftItemsUsable`). Fra
2.209.0 publiseres en egen ny modul (1.0) sammen med kurset når den står i settet forfatteren bekreftet; er den uferdig, stopper
den kurset med `422 course_pending_blocked` (produkteier 2026-12-07, se DECISIONS). En upublisert seksjon stopper den ikke fra
2.181.5 (#1192 punkt 4): den kommer inn skjult for deltakerne, og kursbyggeren merker den. Unntaket fra låsen (`publishingDraft: true`) gis ett sted, i den ruta.
Fra 2.210.0 følger «Publiser kurs» (kaskaden, et kurs som aldri er publisert) samme regel for andres innhold
(`applyCascadeOwnership` i coursePublishService.ts): andres upubliserte modul stopper en fagansvarlig, andres upubliserte seksjon
kommer inn skjult. Endres regelen ett sted, må den endres begge steder.

**Skriver kursets felt eller liste, og stoppes derfor av låsen** (utkast finnes → `409 course_has_draft`). Låsen sitter ETT
sted, i `claimCourseRevision` (courseVersioning.ts), som alle disse går gjennom:

| Vei inn | Funksjon |
|---|---|
| `PUT /:courseId` | `updateCourse` |
| `PUT /:courseId/content` | `updateCourse` med `items` |
| `PUT /:courseId/items` | `setCourseItems` |
| `PUT /:courseId/modules` | `setCourseModules` |
| Kursimport (`updateExisting` på et UPUBLISERT kurs; et publisert kurs skrives til utkastet fra 2.214.0, og `replaceExisting` er fjernet) | `setCourseItems` uten teller (en fil i gammelt format uten `items`: `setCourseModules`). Ingen egen sjekk: importens ene transaksjon rulles tilbake, og den fjerner bildene den lastet opp |

Uten utkast virker alle fem som før. Kursbyggeren bruker dem bare for et kurs som ikke er publisert; et publisert kurs
lagrer den til utkastet. Fordi alt som øker kursets teller, går gjennom låsen, bygger utkastet alltid på den publiserte
utgaven slik den er.

**Stoppes IKKE av låsen, med vilje:** en seksjon eller modul publisert fra sin egen side, «Publiser nye versjoner»,
avpublisering, arkivering, tildeling og klasser. De skriver ikke kursets felt eller liste gjennom telleren. Heller ikke
sletting av et tema (`courseThemeService.ts`: kurset mister temaet) og vedlikeholdsskriptet for titler
(`localizedTitleCleanup.ts`); begge endrer den publiserte utgaven mens utkastet ligger.

**Et avpublisert kurs med et utkast liggende igjen:** står som utkast (`lifecycle: "draft"`, `hasDraft: true`). Direkte
lagring stoppes av låsen til utkastet er forkastet, eller kurset er publisert igjen og utkastet publisert.

**Vakter:** `test/course-draft-guard.test.js` (ordet `courseDraft` brukes bare i fila; den importeres bare av rutene og
låsesjekken; låsen står før telleren; unntaket `publishingDraft: true` gis ett sted, i `publishCourseEdition`, som
sletter raden etterpå, og ruta kaller den én gang). Skrivingen holder innholdslåsen: `test/content-lock-write-guard.test.js`. Gjennom rutene:
`test/m2-course-draft-1140-e2.test.ts`. Kursbyggeren: `test/e2e/admin-content-course-draft-1140.spec.ts`.

**Kursbyggeren (`public/static/admin-content-courses.js`):**

| Flate | Hvor |
|---|---|
| Åpne kurset: skjemaet fylles fra utkastet når det finnes | `renderDetailView` (henter `GET …/draft`, husker id og teller i `courseDraft`) |
| «Lagre» på et publisert kurs går til utkastet | `saveCourse` (`savesToDraft`); et kurs som ikke er publisert, lagres direkte |
| «Publiser» (#1140 etappe 3b; var «Publiser utkastet»): når kurset har utkast eller nye versjoner. Versjonsspørsmålet når innholdet er endret og noen har kursbevis; dialogen lister de nye versjonene og andres som står igjen | `publishCourseDraftFromForm`, `commitCourseDraftPublish`, `askCourseVersion`, `courseNewVersionItems` |
| Radens merknad «Ny hovedversjon tilgjengelig», «Ta i bruk» og «Avbryt» (#1140 etappe 3b) | `courseItemNewerMajor`, `courseItemAdopted`, `courseItemMajors`; knappene `data-adopt` / `data-adopt-cancel`, delegert fra lista |
| Merket «Ny hovedversjon» i kurslista (#1140 etappe 3c, 2.210.0) | `newerMajorChipHtml` (`data-newer-major`), fra `newerModuleMajors` i `GET /courses` (`countModulesBehindPerCourse`, moduleVersioning.ts). Samme regel som raden: nyeste publiserte hovedversjon over den kurset står på |
| «Forkast utkast» | `discardCourseDraftFromForm` |
| Merket, linja «Utkast lagret av …» og merknaden for et avpublisert kurs | `lifecycleBadge` (felles), `courseDraftStateHtml` |
| Knappene som spør «er kurset ute?» | `isLiveLifecycle`, brukt i kurslista og i `courseDetailActions` |
| Merkede elementer | `courseDraftItemToFormItem`, `renderModuleList` |
| Innholdslista er endret (legg til, fjern, flytt, «Ta i bruk», «Avbryt») | `courseItemsChanged`: merker kurset som ulagret og tegner lista |

**Når en ny handling endrer innholdslista:** kall `courseItemsChanged`, ikke `renderModuleList`. `renderModuleList` tegner bare,
og kalles også når ingenting er endret (forfatteren kommer tilbake til fanen, `refreshPickerLibrary`). En endring som bare
tegner, slår ikke på Lagre og går tapt når forfatteren forlater sida; en omtegning som merker, slår på Lagre uten grunn
(2.224.1). Tester: `test/e2e/admin-content-course-picker-live-module.spec.ts` (tilbake til fanen, «Eksporter», legg til, fjern),
`test/e2e/admin-content-course-adopt-1140-e3b.spec.ts` («Ta i bruk», «Avbryt»).

**Når en ny knapp eller liste spør om et kurs er publisert:** bruk `isLiveLifecycle`, ikke `=== "published"`. Et kurs med
utkast er publisert.

**Beskjed til kurseierne om en ny hovedversjon** er bare merket (#1204, 2.227.0): i kurslista (raden over) og på raden i
kursbyggeren (`findCourseModuleMajors`), likt for moduler og seksjoner. Ingen e-post, og dialogen på modulsida
(`moduleKindConsequence`, admin-content-publish.js) lover ingen. Tester: `test/m2-course-notice-1140-2210.test.ts` (del B),
`test/e2e/admin-content-module-publish-934-5b.spec.ts` og `test/admin-content-translations.test.js`.

**Når en ny vei skriver kursets felt eller liste:** la den gå gjennom `claimCourseRevision`, så gjelder låsen.

## 33. «Hvilke kurs bruker dette elementet?» — to svar med hvert sitt navn (#1149)

Regelen (produkteier 13.11.2026, `doc/DECISIONS.md` → «Arkiverte kurs teller ikke som bruk», `doc/design/CONTENT_LIFECYCLE.md` G2):

| Handling på en modul eller seksjon | Stoppes av |
|---|---|
| Vises som «Brukt i kurs», i kursfilteret og i tematallet | bare aktive kurs teller (`archivedAt = null`, publisert eller utkast) |
| Avpublisere | aktive kurs |
| Arkivere (for hånd, importens utbytting, og forhåndsvisningen av kursarkiveringen) | #1150: «brukes andre steder» — aktive kurs, OG lagrede utkast (#1140) til aktive kurs |
| Slette | alle kurs, også arkiverte (`CourseItem` → modul/seksjon er `onDelete: Restrict`), og #1152 lagrede utkast til aktive kurs |

**Der svaret bor:** `src/modules/course/contentLifecycle.ts`. Én spørring (`coursesContaining`) med et påkrevd valg, og to navn
utad: `findActiveCoursesContaining…` og `findAllCoursesContaining…`. Det finnes ingen funksjon uten «Active» eller «All».

| Hvem spør | Funksjon | Svar |
|---|---|---|
| Seksjonslista (`GET /api/admin/content/sections`: `courses`, `courseCount`) | `findActiveCoursesForSections` | aktive |
| Modulbiblioteket (`GET /api/admin/content/modules/library`: `courses`, `courseCount`) | `findActiveCoursesForModules` (fra `listLibraryModules` i `adminContentQueries.ts`) | aktive |
| Temalista (`GET /api/admin/content/themes`: `courseCount`) | `listCourseThemes` (`courseThemeService.ts`), med `activeCourseWhere` fra contentLifecycle.ts | aktive |
| Avpubliser seksjon (`sectionCommands.ts`) | `assertSectionNotInActiveCourse(…, "avpubliseres")` | aktive |
| Avpubliser modul (`adminContentCommands.ts`) | `assertModuleNotInActiveCourse(…, "avpubliseres")` | aktive |
| Arkiver seksjon / modul for hånd | `assert…NotInActiveCourse(…, "arkiveres")` → `findActiveUsesOfItems` | #1150: aktive + utkast |
| Kursimportens `updateExisting`: arkiver det utbyttede elementet når ingen andre kurs bruker det (`contentImportService.ts`) | `findActiveUsesOfItems` | #1150: aktive + utkast (den arkiverer, sletter ikke) |
| Forhåndsvisningen av kursarkiveringen (`GET …/courses/:id/archive-preview`, `courseArchivePreview.ts`) | `findActiveUsesOfItems` med `excludeCourseId` = kurset | #1150: aktive + utkast, utenom kurset selv og dets eget utkast |
| Slett seksjon (`deleteSection` → `deleteSectionInTx` → `checkSectionDelete`) | `findAllCoursesContainingSection` + `courseDeleteHold`, så #1152 `findCourseDraftDeleteBlocks` (reglene: `sectionDeleteRules`) | alle + utkast |
| Slett modul (`deleteModule` → `deleteModuleInTx` → `checkModuleDelete`, og forhåndssjekken i `DELETE /api/admin/content/modules/:id`) | `findAllCoursesContainingModule` + `courseDeleteHold` (ruta: `describeModuleDeleteBlock`), så #1152 `findCourseDraftDeleteBlocks` (reglene: `moduleDeleteRules`) | alle + utkast |
| #1152 4b: lista over arkiverte (`checkModuleDeletes`, `checkSectionDeletes`, fra `archivedRetention.ts`) | `findAllCoursesContainingItems` (samme svar, mange elementer i én spørring) + `courseDeleteHold`, `findCourseDraftDeleteBlocks`; de samme reglene som «Slett» | alle + utkast |
| Kaskadeslettingens «delt med andre kurs» (`courseCascadeDeleteService.ts`) | `findAllCoursesContainingModule/Section`, og #1152 4a-2 `findCourseDraftUsesForDelete` i analysen; slettingen går gjennom `deleteModuleInTx`/`deleteSectionInTx` | alle + utkast |
| Masseryddingen av upubliserte moduler (`listUnpublishedPurgeCandidates`, `purgeUnpublishedModule`) | egen telling, `_count.courseItems`, og #1152 `findCourseDraftUsesForDelete` (forhåndsvisningen og under låsen) | alle + utkast (den sletter) |

**Spør om noe annet, og er uendret med vilje:** hvilke kurs en ny versjon gjelder i (#934: `findModulePlacements`,
`applyMinorVersionToCoursesContaining` — også arkiverte kurs), og alt på deltakersiden, som alt filtrerer
på publisert og ikke arkivert (`enrollmentService.ts`, `findPublishedCoursesContainingModule`).

**Klienten** viser det tjeneren sender: kolonnen, popoveren og kursfilteret bygges av `courses` og `courseCount`
(`admin-content-sections.js`, `admin-content-library.js`, `list-page.js`), og temalista av `courseCount`
(`admin-content-themes.js`). Ingen av dem spør selv.

**Feilsvarene:** avpubliser og arkiver → `400 content_in_use` `{ count, courseTitles }` (bare aktive kurs; arkiver som stoppes
av et utkast: `content_in_course_draft`, se 33b). Slett med minst ett
arkivert kurs → `400 content_in_archived_course` `{ count, courseTitles, archivedCount, archivedCourseTitles }`; uten arkiverte
kurs som før (`content_in_use` for seksjoner, `409 module_in_use` for moduler). Setningene: `errors.api.content_in_use` og
`errors.api.content_in_archived_course` i `public/i18n/participant-translations.js` (nb, nn, en-GB), vist av `apiErrorToast` der
det slettes: seksjonen i editoren (`deleteSection` i `admin-content-sections.js`) og modulraden i biblioteket
(`deleteModuleFromRow` i `admin-content-library.js`).

**#1152 (4a-1), sletting som virker:** en arkivert modul uten deltakerhistorikk slettes med versjonene sine. Det som holder et
element igjen, har hver sin kode med tekst på tre språk (`errors.api.*`): `module_has_submissions` og `module_has_certification`
(`{ count }`), og `delete_blocked_by_course_draft` (`{ count, draftCourseTitles }`, modul og seksjon). Flatene som viser dem, er de
samme som over, pluss «Slett» på modulsida (`deleteArchivedModule` i `admin-content-shell.js`, `moduleLifecycleErrorToast`). Eierradene
(`ContentOwner`) slettes med kurs, modul og seksjon, også i kaskaden og masseryddingen (`deleteContentOwnersOf`). Vakter:
`test/content-in-use-guard.test.js` (slettingene spør om utkast), `test/unit/content-owner-cleanup-1152-guard.test.js` (hvert
slettested rydder eierradene), `test/archived-is-readonly-guard.test.js` (skriverens nye slettinger). Gjennom rutene:
`test/m2-content-delete-1152.test.ts`. I nettleseren: `test/e2e/admin-content-delete-archived-module-1152.spec.ts`.

**#1152 (4a-2), kurset:** «Slett» på et arkivert kurs stoppes også av `course_has_completed_without_certificate`, `course_requirement_unclear` (2.169.0), `course_has_pending_reviews` (`{ count }`, tekst på tre språk i `errors.api.*`) og `course_has_unfinished_submissions` (#1185, 2.174.0, `{ count, untilDate }`; datoen skrives på sidens språk av `fillErrorPlaceholders` i `api-error.js` for hvert felt som slutter på «Date», og av `retentionReasonText` i lista). Flatene: «Slett» i kurslista og i det åpnede kurset (begge `openDeleteDialog` → `confirmDelete` → `apiErrorToast` i `admin-content-courses.js`), og kaskadens forhåndsvisning (`renderCascadeDeletePreview`: blokkeringer med `code` slås opp i `errors.api.*`, og elementer som ikke er arkivert, står under «Blir stående som før»). Regelen: `courseDeleteGuard.ts`. Gjennom rutene: `test/m2-course-delete-1152.test.ts`. I nettleseren: `test/e2e/admin-content-delete-archived-course-1152.spec.ts`.

**Følgen forfatteren møter:** «Slett» vises bare på arkiverte elementer. Et element som bare ligger i et arkivert kurs, vises
som ubrukt (0 kurs) og kan arkiveres, men ikke slettes. Meldingen ved sletting er derfor den som forklarer hvorfor.

**Når en ny flate skal vise eller sjekke bruk:** kall en av funksjonene over, og velg svaret etter handlingen (sletter den, er
det «alle»). Ikke tell på relasjonen (`_count.courseItems`) og ikke spør `courseItem` direkte.

**Vakter:** `test/content-in-use-guard.test.js` (hver leser av koblingen mellom kurs og element utenom contentLifecycle.ts står
oppført med grunn og antall; navnene uten «Active»/«All» finnes ikke; avpubliser og arkiver spør om aktive og slett om alle;
svaret «alle» brukes bare av slettingene). Gjennom rutene: `test/m2-archived-courses-not-in-use-1149.test.ts` (med kontroll i
aktivt kurs, listene, gjenopprett-forløpet og importen). Meldingen i nettleseren:
`test/e2e/admin-content-delete-archived-course-1149.spec.ts`.

**Én leser til, på klienten:** kursfilteret på Kvalitet-siden (`public/static/admin-content-calibration.js`) bygges av `courses` fra
modulbiblioteket, og viser derfor heller ikke arkiverte kurs. Modulene finnes under «Alle kurs».

**Vakttesten ser bestemte skrivemåter.** Den finner `courseItem`/`courseItems` og de seks navngitte handlingene. En ny slettefunksjon
som spør om aktive kurs, en ny liste over kurs en versjon gjelder i (som `findAffectedCourses` var til 2.211.0), eller `course.findMany({ include: { items } })` med
filtrering i minnet går forbi. #1152 4a-1 brukte de navngitte funksjonene (`findCourseDraftUsesForDelete` går gjennom
`findActiveUsesOfItems`); jobben i 4c skal kalle de samme slettefunksjonene, ikke spørre selv.

**Kjente mangler:** se versjonsnotatet for #1149 i `doc/VERSIONS.md`.

### 33b. «Brukes andre steder» ved arkivering — kursene OG utkastene (#1150 skive 2a-1)

Plan: `doc/design/PLAN_1148_ARKIVERING_OG_SLETTING.md`, etappe 2. Et element brukes et annet sted når det står i et kurs som
ikke er arkivert, eller i et **lagret utkast** (#1140) til et kurs som ikke er arkivert, når utkastets elementliste tar det med.
Før #1150 så ingen «i bruk»-sjekk utkastene: et element som bare sto i et annet kurs' utkast, kunne arkiveres for hånd, og
utkastet feilet først ved publisering (`course_draft_item_unusable`).

**Der regelen bor:** `findActiveUsesOfItems` i `src/modules/course/contentLifecycle.ts` (svar per element: kurs, tittel og
`via: "course" | "draft"`, utenom et valgfritt `excludeCourseId`). Utkastene leses i `src/modules/course/courseDraft.ts`
(`findCourseDraftItemLists`), som eier tabellen; innholdet tolkes der ETT sted (`readCourseDraftPayload`, flyttet fra
`routes/adminCourses.ts`, som nå bruker den samme). Et utkast som ikke kan leses, betyr «som publisert» (skjemaet krever `items`, så et utkast uten liste er uleselig).

| Hvem spør | Hvordan |
|---|---|
| Arkiver seksjon / modul for hånd | `assert…NotInActiveCourse(…, "arkiveres")`; et utkast gir `400 content_in_course_draft` `{ count, courseTitles, draftCount, draftCourseTitles, uses }`, uten utkast `content_in_use` som før |
| Importens `updateExisting` | utbyttet element som står i et annet aktivt kurs' utkast, blir stående (`oldArchived: false`) |
| `GET …/courses/:id/archive-preview` | `stays` med `usedBy[].via`, og `follows`; kursets eget utkast teller ikke (det forkastes ved arkivering fra 2a-2) |

**Uendret med vilje:** avpublisering (et utkast som får et avpublisert element, stoppes ved publisering), sletting og
kaskadesletting (alle kurs, `findAll…`).

**Setningen:** `errors.api.content_in_course_draft` i `public/i18n/participant-translations.js` (nb, nn, en-GB). Klientens
`apiErrorToast` slår den opp av koden; ingen klientkode er endret.

**Deltakere midt i (G3) i samme skive:** `findCourseInProgressParticipants` (contentLifecycle.ts) er den ene tellingen, brukt av
G3 i `archiveCourse`, kurslista (`inProgressCount`) og forhåndsvisningen. Regelen er «I gang» i «Mine kurs» (se
`doc/design/CONTENT_LIFECYCLE.md`, G3). `countCoursePendingReviews` teller besvarelser som venter (hvitelister over «ferdig»).

**Vakter:** `test/content-in-use-guard.test.js` (vaktene for arkivering spør regelen; hvert sted som arkiverer en modul eller
seksjon — funnet av vakta, ikke listet — går gjennom den; regelen har bare de kjente brukerne, som ikke bruker svaret uten
utkastene; utkastene leses for «i bruk» bare av regelen; G3, kurslista og forhåndsvisningen teller med samme funksjon).
`test/course-draft-guard.test.js` (importørene av courseDraft.ts står oppført med grunn; `payloadText` leses bare i
courseDraft.ts). Gjennom rutene: `test/m2-course-archive-preview-1150.test.ts`.

### 33c. Kursarkiveringen tar innholdet med seg, og gjenopprettingen setter det tilbake (#1150 skive 2a-2)

Plan: `doc/design/PLAN_1148_ARKIVERING_OG_SLETTING.md`, etappe 2. `POST …/courses/:id/archive` arkiverer modulene og seksjonene
i kurset som ikke brukes andre steder (33b), i samme transaksjon som kurset, og merker dem. `POST …/courses/:id/restore` setter
dem tilbake, publisert med versjonen de hadde. Begge bor i `src/modules/course/courseArchive.ts`.

**Merkene** på `Module` og `CourseSection`: `archivedWithCourseId` (kurset elementet fulgte) og `activeVersionIdBeforeArchive`
(versjonen som var publisert). Ingen fremmednøkkel.

| Hvem | Hva med merkene |
|---|---|
| `archiveModuleWithCourse` (skriveren i `adminContentRepository.ts`, kalt av kommandoen med samme navn) og `archiveSectionWithCourse` (`sectionCommands.ts`) | **setter** dem. De eneste; kalles bare fra `archiveCourse` |
| `restoreCourse` → `restoreModuleWithCourse` / `restoreSectionWithCourse` | nullstiller, og setter versjonen tilbake (modul gjennom `publishModuleVersion` som «mindre»: samme nummer) |
| `restoreCourse` → `clearArchiveMarksForCourse` | nullstiller på elementer som pekte på kurset uten å komme tilbake (tatt ut av kurset; gjenopprettet av gammel kode) |
| «Gjenopprett» modul / seksjon (`restoreModule`, `restoreSection`) | nullstiller; elementet lander som utkast (I3) |
| «Arkiver» modul / seksjon for hånd, importens arkivering | nullstiller (setter ikke merket; et merke gammel kode lot stå, skal ikke få kurset til å ta elementet tilbake) |
| `deleteCourse`, `cascadeDeleteCourse` | nullstiller (`clearArchiveMarksForCourse`) før kurset slettes; elementene blir arkivert |

**Bekreftelsen:** uten `expected` arkiveres bare et kurs der ingen er midt i (`400 course_has_active_participants`) og ingenting
følger med (`409 course_archive_needs_confirmation`). Med `expected` som ikke stemmer med analysen under låsen:
`409 course_archive_preview_changed`. Analysen er den samme funksjonen som forhåndsvisningen (`analyzeCourseArchiveForWrite` i
`courseArchivePreview.ts`), med transaksjonen.

**Før kurset arkiveres:** manglende kursbevis utstedes (`issueMissingCompletionsBeforeArchive`, `courseCompletionService.ts`,
gjennom den ene utstedelsesveien), og kursets eget utkast forkastes (`discardCourseDraftOnArchive`, `courseDraft.ts`).
Låsene: innholdslåsen eksklusivt, så deltakerlåsene sortert (`lockLearnersInContentWrite`, `db/contentLock.ts`). Revisjonssporet
har ingen lås (#1203).

**Trådene på kursets elementer (#1203):** alle steder som sletter kursets elementer og lager dem på nytt, låser elementene først
(`lockCourseItemsForRewrite`, `courseCommands.ts`) og leser så trådene. Det er to: `writeCourseItemRows` (lagring, publisering
av utkast, import) og `setCourseModules` (legacy-ruta og kursimporten). En ny vei som sletter `CourseItem`-rader, må gjøre det samme, ellers
havner en tråd som opprettes midt i, stille på kursets tavle. Test: `test/m2-audit-no-lock-1203.test.ts`.

**Setningene:** `errors.api.course_archive_needs_confirmation`, `…course_archive_preview_changed`, `…course_already_archived`,
`…course_not_archived` i `public/i18n/participant-translations.js` (nb, nn, en-GB). Klienten (dialogene) er skive 2b (33d).

**Vakter:** `test/content-in-use-guard.test.js`: hvert sted som arkiverer en modul eller seksjon (også flere på én gang:
`archiveModules`, `updateMany` på `archivedAt`) går gjennom regelen; skriveren deles opp per metode, og unntakene står per
metode med en liste over hvem som får kalle dem; bare de to skriverne setter merkene, og hver gjenoppretting (`archivedAt: null`)
nullstiller begge. `test/course-draft-guard.test.js`: `courseArchive.ts` står blant importørene, og bare den forkaster med
`discardCourseDraftOnArchive`. `test/course-assignment-ways-in-guard.test.js`: kursets skrivinger av `archivedAt`/`publishedAt`
står i `courseArchive.ts`. Gjennom rutene: `test/m2-course-archive-follow-1150.test.ts`.

### 33d. Dialogene for «Arkiver» og «Gjenopprett» på kurs (#1150 skive 2b)

Begge knappene finnes **to steder**, og begge går gjennom samme funksjon (`handleListTableClick` i
`public/static/admin-content-courses.js`):

| Flate | Hvor |
|---|---|
| Kurslista, raden (eller «Mer») | `actions` i `getListPage()` |
| Det åpnede kurset, handlingsraden i hodet | `courseDetailActions()` |

| Del | Hvor | Hva |
|---|---|---|
| Arkiver-dialogen | `#courseArchiveDialog` i `public/admin-content-courses.html`; `openCourseArchiveDialog`, `renderCourseArchivePreview`, `confirmCourseArchive` | Henter `GET …/archive-preview` og viser `follows` (merket på `owned: false`), `stays` (med kursene, og «lagret utkast» for `via: "draft"`), og tallene `inProgressCount`, `pendingReviewCount`, `completedWithoutCertificateCount` bare når de ikke er 0, og `hasDraft`. Bekreft sender `expected` bygd fra det dialogen viste. `409 course_archive_preview_changed` → ny forhåndsvisning og en linje om at noe er endret; `400 course_already_archived` → visningen lastes på nytt |
| Gjenopprett-dialogen | `#courseRestoreDialog`; `restoreCourseInAdmin`, `renderCourseRestorePreview`, `confirmCourseRestore` | Henter `GET …/restore-preview` og viser `returns` (versjonen, eller hvorfor det lander som utkast) og `staysArchived` (grunnen). Meldingen etterpå bygges fra **svaret** på `POST …/restore` (`courseRestoreResultDetail`), ikke fra forhåndsvisningen |
| Gammel tjener | `archiveCourseWithoutPreview`, `restoreCourseWithoutPreview`, `previewRouteMissing` | 404 på forhåndsvisningen → den enkle bekreftelsen og `POST …/archive` uten kropp; gjenoppretting uten dialog, som før. Ikke når koden er `course_not_found` (tjeneren har ruta, kurset finnes ikke): da vises feilen |
| Ett svar om gangen | `courseArchiveSeq`, `courseRestoreSeq` | Hver henting av forhåndsvisningen får et løpenummer; et svar som kommer etter en nyere henting, vises ikke (to klikk mens den laster). Lukking av arkiver-dialogen teller opp, så Esc mens den henter på nytt etter 409 ikke åpner den igjen |
| Fokus | `returnFocusTo` | Knappen som åpnet dialogen, slås av mens den laster; når dialogen lukkes, virker den igjen og får fokuset tilbake |
| Det åpnede, arkiverte kurset | `courseIsArchived`, `courseArchivedNoticeHtml`, `lockOpen` i `courseDetailBodyHtml`, `save.hidden` i `getCourseFormPage` | Linje under merket, Lagre/Avbryt borte, feltene, elementlista og innstillingene i en `<fieldset disabled>`. Eierpanelet står utenfor (lagrer for seg). Fra #1151 sperrer tjeneren også (`course_archived`, §33e) |
| Tekstene | `courses.archiveDialog.*`, `courses.restoreDialog.*`, `courses.restored`, `courses.archivedNotice` i `public/i18n/admin-content-translations.js` (nb, nn, en-GB) | Feilsetningene er de felles `errors.api.*` |
| Stage-testenes rydding | `test/stage/arkiver.ts` (`arkiverKurs`) | Hver stage-fil som arkiverer et kurs, går gjennom den: forhåndsvisning, `expected`, én ny runde ved 409 |

**Vakter:** `test/e2e/admin-content-course-archive-dialog-1150.spec.ts` (begge flatene for begge handlingene, 409-forløpet,
Avbryt, kontroll med alle tall 0, 404-reserven for begge, det sperrede kurset med kontroll, tre språk, 390 px; og fra
QA-porten: fokus etter lukking, to klikk med tilbakeholdt svar for begge dialogene, Esc under ny henting, `course_not_found`,
og et arkivert kurs med et gammelt utkast). Den gamle
`admin-content-workspaces.spec.ts` «course list can archive a course …» går nå gjennom 404-reserven (den statiske testtjeneren
har ingen forhåndsvisning).

### 33d-2. Modulens «Arkiver», «Gjenopprett» og «Slett» i kursets mønster (#1168, 2.178.0)

Én dialog for begge sidene, laget ved behov: `public/static/module-lifecycle-dialogs.js` (`#moduleLifecycleDialog`, stilene
`.module-lifecycle-*` i `shared.css`).

| Handling | Flate | Hvor | Hva |
|---|---|---|---|
| Arkiver | Biblioteket, raden (eller «Mer») | `archiveModule` i `admin-content-library.js` → `confirmModuleArchive` | Henter `GET …/modules/:id/archive-preview`. `uses` ikke tom: kursene med lenker (`via: "draft"` merkes), bare «Lukk». Tom: hva som skjer (+ avpublisering når `published`), «Arkiver modulen». Nei sendes ikke. En sperre fra `POST …/archive` etter ja (noen la modulen inn i mellomtiden) vises som før, oversatt |
| Arkiver | Modulsida | finnes ikke (bare biblioteket har «Arkiver» for en aktiv modul) | — |
| Gjenopprett | Biblioteket og modulsida (`restoreArchivedModule` i `admin-content-shell.js`) | ingen dialog | Meldingen `library.restoredAsDraft`: «… er gjenopprettet som utkast. Publiser den når du er klar.» |
| Slett | Biblioteket (`deleteModuleFromRow`) og modulsida (`deleteArchivedModule`) | `confirmModuleDelete` | Sidas dialog i stedet for `window.confirm`. Avslag fra tjeneren som før (`errors.api.*`) |
| Fokus | begge | `focusBack` | Til knappen, eller til «Mer» i samme rad når knappen står i menyen (menyen lukkes av klikket i dialogen) |

Regelen for «brukes andre steder» bor på tjeneren (`findActiveUsesOfItems`); forhåndsvisningen og sperren bruker den samme.
Bibliotekets generelle `dialog`-regel fikk `box-sizing` og `calc(100vw - 24px)` som kurssiden (#934): før fløt alle
bibliotekets dialoger 48 px over på en 390 px-skjerm.

**Vakter:** `test/m2-module-archive-preview-1168.test.ts` (forhåndsvisningen = sperren, med kurs, utkast og arkivert kurs;
kontroll uten bruk), `test/m2-content-read-by-producers-1165.test.ts` (eierskapsvakta),
`test/e2e/admin-content-module-lifecycle-dialogs-1168.spec.ts` (sperret, bekreftet, Avbryt, upublisert kontroll,
gjenoppretting, sletting, fokus, 390 px), og `admin-content-archived-readonly-1151.spec.ts` (modulsida). Seks mutasjoner,
alle røde.

**Seksjonen (2.179.0)** bruker den samme dialogen (`confirmSectionArchive`, `confirmSectionDelete`; tekstene
`sections.archiveDialog.*`, `sections.deleteDialog.*`, `sections.restoredAsDraft`):

| Handling | Flate | Hvor | Hva |
|---|---|---|---|
| Arkiver | Seksjonslista, raden (eller «Mer») | `archiveSectionFromList` i `admin-content-sections.js` | Henter `GET …/sections/:id/archive-preview`, som modulen. Før: `window.confirm`, og avslaget kom etter ja |
| Arkiver | Seksjonsredigereren, hodet | `archiveSectionInEditor` | Samme dialog. Byttet forfatteren seksjon mens dialogen sto, arkiveres ikke den som vises |
| Gjenopprett | Lista og redigereren | ingen dialog | `sections.restoredAsDraft`: «… er gjenopprettet som utkast» |
| Slett | Redigereren (bare arkivert) | `deleteSection` → `confirmSectionDelete` | Sidas dialog. Den gamle teksten lovte at seksjonen «forsvinner fra alle kurs som bruker den»; tjeneren nekter å slette en seksjon som står i et kurs |

**Vakter (seksjonen):** `test/m2-section-archive-preview-1168.test.ts`, `m2-content-read-by-producers-1165` (eierskapsvakta),
`content-in-use-guard` (ruta står blant brukerne av regelen), `test/e2e/admin-content-section-lifecycle-dialogs-1168.spec.ts`
(lista og redigereren: sperret, bekreftet, Avbryt, upublisert kontroll, gjenoppretting, fokus, 390 px), `section-editor.spec.ts`
(sletting), og kappløpene i `admin-content-archive-in-course-draft-1150`, `admin-content-delete-archived-course-1149` og
`section-jobs-stay-in-their-section-1154`. Seks mutasjoner, alle røde.

**Kurset (2.180.0):** «Avpubliser» og slettedialogens tekst, se §36 («Avpubliseringen»).

**Klassen og temaet (2.181.0):**

| Handling | Flate | Hvor | Hva |
|---|---|---|---|
| Arkiver klasse | Klasselista og hodet | `archiveClass` i `admin-content-classes.js` → `confirmLifecycleStep` | Sidas dialog (`classes.archiveDialog.*`): kurs medlemmene bare har fått gjennom klassen og ikke har begynt på, forsvinner fra Mine kurs; påbegynte og fullførte blir stående; påminnelsene stopper. Før: `window.confirm` |
| Slett klasse | Lista og hodet (arkivert) | `deleteClassInAdmin` → `confirmLifecycleStep` (`danger`) | Sidas dialog, rød knapp, samme innhold som spørreboksen hadde |
| Gjenopprett klasse | Lista og hodet | ingen dialog | `classes.restoredNamed`: «Klassen «…» er gjenopprettet.» Før: spørreboks og «Klasse gjenopprettet.» |
| Slett tema | Temalista (administrator) | `openDeleteDialog` i `admin-content-themes.js` | Henter `GET …/themes/:id/delete-preview` når dialogen åpnes: alle kurs som mister temaet (som slettingen), de arkiverte for seg (`themes.delete.textWithArchived`). Før: listas tall, bare aktive kurs og så gammelt som lista |

**Vakter (klasse og tema):** `admin-content-classes.spec.ts` (arkiver og slett gjennom dialogen, Avbryt, rød knapp, gjenoppretting
uten spørsmål), `language-accessibility-1173.spec.ts` (dialogens tittel på sidas språk), `admin-content-themes.spec.ts` (de arkiverte
telles), `m2-archived-courses-not-in-use-1149.test.ts` (forhåndsvisningen = slettingens tall, kontroll uten kurs, bare
administrator). Seks mutasjoner, alle røde.

Med dette er alle flatene i #1168 gjort.

### 33e. Arkivert er urørlig, og slett krever arkivert (#1151 skive 3a, 3b og 3c)

Regelen (`doc/design/CONTENT_LIFECYCLE.md`, G5 og G4) bor i ÉN vakt, `assertNotArchived` i
`src/modules/content/archivedGuard.ts`, som leser på transaksjonen som holder innholdslåsen. Veiene inn og hvor vakta står:

| Type | Veier inn (ruter) | Vakta står i |
|---|---|---|
| Kurs | `PUT …/courses/:id`, `…/content`, `…/items` (også agent-tokenet), `…/modules`, `…/draft`, `POST …/draft/publish`, `…/publish` (vanlig og kaskade), `…/unpublish`, kursimport `replaceExisting`/`updateExisting` (`…/publish-pending` og `…/publish-pending-versioned` svarte `409 client_outdated` fra 2.208.0 og ble fjernet i 2.211.0) | `claimCourseRevision` og `claimRevisionForItemWrite` (felt og liste), `publishCourse` (stopper også kaskaden), `unpublishCourse`, `saveCourseDraft`, `claimCourseEditionForPublish` (kursets «Publiser»), `importCourseFromEnvelope` (rett etter låsen) |
| Modul | tittel, `/versions`, `/module-versions`, kriterier (`/rubric-versions`, `/ensure`, `/sync-blueprint`), ledetekst, flervalgssett, eksempelsvar, hent fram eldre versjon, `/mcq-questions` (agent), publisering (begge), `/unpublish`, kalibreringens terskler, modulimport `replaceExisting` | kommandoene i `adminContentCommands.ts`: tittel, `prepareComponentWrite` (komponentene), `createModuleVersionLocked` (hver ny modulversjon), `syncActiveRubricBlueprintHash`, eksempelsvar, publisering, avpublisering, hent fram, `/mcq-questions`, tersklene; og `publishModuleVersioned`. (Vakta sto først også i `composeModuleVersion`, `importModulePayload` og `publishCourseCascade`; den ble fjernet der etter mutasjonstesting, fordi stedene over stopper dem.) **Ikke** i skriveren (`adminContentRepository.ts`): den er felles for alle som skriver modulen, også gjenopprettingen, så vakta står i kommandoene. Gjenopprettingen med kurset nullstiller `archivedAt` før den publiserer |
| Seksjon | tittel, innhold, bilder, figuroversetting, publiser, avpubliser, seksjonsimport `replaceExisting`, kursets «Oppdater» på seksjonen | `loadSectionForDraft` (lagringen og «Døp om», også figurene lagringen oversatte), `publishSectionLocked`, `unpublishSection`, `createSectionAsset`, `appendInactiveSectionVersion` |

**Forhåndssjekker** (`assertNotArchivedBeforeLock`, et forslag før låsen): «Publiser kurs», «Publiser nye versjoner», figuroversetting
og `ensure` (før språkmodellen). Ikke foran en opplasting av bilder eller seksjonsimporten: der ryddes filene bort uansett når vakta avviser.
`assertArchivedBeforeLock` i modulens sletterute, foran «ligger i et kurs». **Modulpubliseringsporten** i ruta (`item_archived`,
422) står som før.

**Slett krever arkivert:** `deleteCourse`, `deleteModule`, `deleteSection` og kaskadens analyse (`analyzeCourseCascade`, så
forhåndsvisningen og slettingen svarer likt) → `400 delete_requires_archived`. Masseryddingen er unntaket (motsatt regel).

**Unntak** (lov på et arkivert element): gjenoppretting (også med kurset), sletting, eksport og lesing, eierpanelet, «Forkast
utkast», fjerne påmelding og klassetildeling. Et arkivert kurs følger versjonene av delte elementer som før (#1149; avgjort av
produkteier 13.11.2026, #1151 punkt A). Hvert unntak står med grunn i `test/archived-is-readonly-guard.test.js`.

**Rutene sender koden videre:** kriterier, `ensure`, `sync-blueprint`, ledetekst, flervalgssett, `module-versions` og eksempelsvar
gjorde før alle feil om til en generell 400/500. Nå går en `AppError` videre med kode og status (`module_archived`,
`503 content_busy`, `403 content_ownership`). Eksempelsvar-ruta fikk eierskapsvakt (den manglet).

**Klienten (skive 3c):** sida tilbyr ikke det tjeneren avviser. Lov på et arkivert element: lese, «Eksporter», «Gjenopprett»,
«Slett» og eierpanelet. «Dupliser» er IKKE lov (produkteier 13.11.2026); tjeneren kan ikke skille en kopi fra en import, så den
sperren finnes bare her. Mønsteret er det arkiverte kurset (33d): linja under statusmerket, ingen Lagre/Avbryt, feltene i en
`<fieldset disabled>`. Klassene `.archived-notice` og `.archived-lock` står i `shared.css`, felles med kursets.

| Flate | Hvor | Hva |
|---|---|---|
| Modulsida | `moduleIsArchived`, `moduleArchivedNoticeHtml`, `applyModuleArchivedLock`, `archivedModuleActions`, `restoreArchivedModule`, `deleteArchivedModule` i `admin-content-shell.js`; `data-module-archived-lock` i `admin-content.html` | Sperren ligger RUNDT innholdet (`#previewContent` og `#settingsSummary`), så alt som tegnes inn der, er sperret uansett hvem som tegner det. Handlingsraden settes i `renderWorkspaceActions` (ett sted for alle flytene): bare «Eksporter», «Gjenopprett», «Slett» — ingen generering, «Be om endring», «Erstatt fra fil», Publiser/Avpubliser. `save.hidden` følger `archivedAt`. `?resumeEditing=1` lager ikke utkast. Gjenopprett laster modulen på nytt; Slett går til lista |
| Modulsida, Innstillinger | `ctx.moduleArchived` i `admin-content-settings-tab.js` | Ingen Lagre, ingen «Gjenopprett» på eldre versjoner, instruksen og innsendingsskjemaet vises utfoldet og sperret (uten «Rediger»). Kriteriene er sperret (fieldseten) |
| Seksjonsredigereren | `sectionCanManage` (eier/admin: livssyklusen) og `sectionCanEdit` (også ikke arkivert: Lagre, Oversett, Erstatt fra fil, Last opp bilde, feltene); `sectionArchivedNoticeHtml`, `data-section-archived-lock` i `admin-content-sections.js` | Gjenopprett/Slett/Eksporter står for eieren. Arkiver og gjenopprett i redigereren henter seksjonen på nytt (`renderEditorView`), så sperren følger |
| Modulbiblioteket, seksjonslista | `actions` i `getListPage()` i `admin-content-library.js` og `admin-content-sections.js` | Arkiverte rader uten «Døp om» og «Dupliser». «Åpne» står og viser elementet skrivebeskyttet |
| Masseoversettingen | `medHullAv` i `list-rename.js` | Hopper over arkiverte rader; tallet på knappen og runden leser samme liste |
| Kurslista og det åpnede kurset | `cascadeDeleteBtn` i `getListPage()`, `courseDetailActions()` i `admin-content-courses.js` | «Slett med innhold» bare for et arkivert kurs, begge steder |
| Kursimporten | `askImportChoice`, `importUpdateRejectedText` | Arkivert målkurs: «Kurset er arkivert», ingen «Oppdater dette kurset» (bildene ville blitt lastet opp før avslaget). Aktivt kurs med arkiverte moduler (`moduleArchivedAt`): en setning om at oppdateringen kan bli avvist. Seksjonene ser ikke klienten; avslaget (`course_archived`, `module_archived`, `section_archived`) får en egen melding: gjenopprett, eller importer som nytt kurs |
| Kalibreringen | `admin-content-calibration.js` | Uendret: arkiverte moduler var alt filtrert bort fra velgeren (`status !== "archived"`), så tersklene kan ikke lagres for dem herfra |
| Feilene | `isArchivedRejection` i `api-error.js` | Lagringen på modulsida og «Gjenopprett» på en eldre versjon tilbyr ikke «Prøv igjen» for de arkiverte kodene (kan ikke lykkes); `503 content_busy` får det fortsatt. Alle kodene vises gjennom `describeApiError` på brukerens språk |

Tekstene: `shell.module.archivedNotice`, `sections.archivedNotice` (slettespørsmålet er `library.deleteDialog.*` fra #1168),
`adminContent.courses.importChoice.archived*`, `adminContent.courses.importArchived*` i `public/i18n/admin-content-translations.js`
(nb, nn, en-GB). Feilkodene står i `public/i18n/participant-translations.js`.

**Betalte KI-kall** (`/generate/*`, `…/localize`) har ingen sperre på tjeneren. På en arkivert modul eller seksjon finnes ingen
knapp som starter dem: genereringsdialogene og «Be om endring» står ikke i handlingsraden, «Generer på nytt fra planen» er sperret
i fieldseten, seksjonens «Oversett» er borte, og masseoversettingen hopper over arkiverte rader.

**Vakter:** `test/archived-is-readonly-guard.test.js` (hvert skrivested har vakt eller begrunnet unntak, gjenopprettingene kaller
den ikke), `test/content-lock-write-guard.test.js` (kriterier, ledetekst og flervalgssett under innholdslåsen),
`test/m2-archived-readonly-1151.test.ts` (rutene som tabell, med kontroll, slett, unntakene),
`test/m2-archived-readonly-lock-1151.test.ts` (vakta etter låsen med forhåndssjekkene slått av),
`test/e2e/admin-content-archived-readonly-1151.spec.ts` (klienten: hver flate arkivert med kontroll, eid/ikke eid seksjon,
gjenopprett og slett fra modulsida, masseoversettingen, kursimporten, feilene fra lagringen, 390 px).

### 33f. Slettedatoen i listene over arkiverte (#1152 skive 4b)

Planen: `doc/design/PLAN_1148_ARKIVERING_OG_SLETTING.md`, «Hva forfatteren ser» og «Etter gjennomlesingen» punkt 5, 7–9. Valgene:
`doc/DECISIONS.md`, «Slettedatoen i listene». Under «Arkiverte» står en linje under statusmerket: «Slettes 13.05.2027» eller
«Beholdes: <grunn>». Ingenting når svaret er ukjent (overgangsraden mangler), og ingenting på aktive rader.

| Flate | Tjeneren (feltet `retention`, bare på arkiverte rader) | Klienten |
|---|---|---|
| Kurslista | `GET /api/admin/content/courses` (`routes/adminCourses.ts`): `evaluateArchivedCourse` i samme fire-om-gangen-løkke som «Påbegynt» | statuskolonnen i `getListPage()`, `admin-content-courses.js` |
| Modulbiblioteket | `GET /api/admin/content/modules/library` (`listLibraryModules`, `adminContentQueries.ts`): `evaluateArchivedItems(…, "MODULE", …)` | statuskolonnen i `getListPage()`, `admin-content-library.js` |
| Seksjonslista | `GET /api/admin/content/sections` (`routes/adminSections.ts`): `evaluateArchivedItems(…, "SECTION", …)` | statuskolonnen i `getListPage()`, `admin-content-sections.js` |

**Ett svar, samme som «Slett».** `src/modules/content/archivedRetention.ts` spør sjekkene i `content/deleteCheck.ts`:
`checkCourseDelete` (den `deleteCourseInTx` kaster fra) og `checkModuleDeletes`/`checkSectionDeletes` (mange om gangen, men de samme
reglene som `deleteModuleInTx`/`deleteSectionInTx`: `moduleDeleteRules`, `sectionDeleteRules`). `kept.code` er koden «Slett» ville
svart med. Et element som bare holdes igjen av arkiverte kurs som selv kan slettes, får den seneste av sin egen og kursenes dato
(jobben sletter kursene først). Fristen: `retentionDeadline.ts` og `ARCHIVED_CONTENT_RETENTION_MONTHS` (`src/config/retention.ts`).

**Bare når «Arkiverte» velges (4b-2).** Tjeneren regner svaret bare med `?includeRetention=1` (`retentionRequested`,
`archivedRetention.ts`); uten den leses verken overgangsraden eller vaktene. Den felles listesida henter feltet når filteret velges
(`lazyFields` i `public/static/list-page.js`: én gang per lasting, også når sida åpner med filteret husket; feiler hentingen, virker
lista uten linja), og fletter det inn i radene. Kolonnene får `ctx.filter`, og linja tegnes bare under «Arkiverte». Andre som leser
`/modules/library` (modulvelgeren i kursbyggeren, Kvalitet), ber aldri om feltet.

**Klienten:** `retentionLineHtml`, `retentionReasonText` og `formatRetentionDate` i `public/static/content-status-badge.js` (felles for
de tre listene), `.retention-line` i `shared.css`. Tekstene: `adminContent.retention.*` i `public/i18n/admin-content-translations.js`
(nb, nn med «behalde» for kurset og «behalden» for modulen og seksjonen, en-GB). En kode uten tekst får «kan ikke slettes nå».

**Når en ny flate skal vise datoen** (det åpnede elementet, jobben i 4c): kall `archivedRetention.ts`. Ikke regn fristen eller
vaktene selv.

**Vakter og tester:** `test/content-in-use-guard.test.js` (lista kaller de samme sjekkene og har ingen egne vakter; «Slett» og lista
går gjennom de samme reglene), `test/archived-is-readonly-guard.test.js`. Fristen og linja: `test/unit/archived-retention-deadline-1152.test.ts`.
Lista og «Slett» sier det samme (tabell), punkt 7, overgangsraden, migreringen: `test/m2-archived-retention-1152.test.ts`. I
nettleseren, tre lister på nb og en-GB, 1280 og 390 px: `test/e2e/admin-content-retention-line-1152.spec.ts`.

## 34. «Hvilke seksjoner har deltakeren lest i dette kurset?» — én funksjon, på tvers av kurs (#1156)

En lest seksjon teller i alle kurs som inneholder den, slik en bestått modul gjør, men bare i kurs deltakeren ser, og i et arkivert
kurs bare fram til arkiveringen (lesinger gjort et annet sted). Regelen og valgene: `doc/DECISIONS.md`, «Lest seksjon teller i alle
kurs deltakeren ser (#1156)». Lesingen har fortsatt kurset den ble gjort i («åpnet fra»), og blir stående uten kurs når kurset slettes.

**Én funksjon:** `findSectionReadCredit` (sectionReadCredit.ts). Kalleren velger elementlista (`participant` eller `all`), og får
`readSectionIds(userId, courseId)`, `readerIds(courseId)` og radene (den seneste som gjelder, per deltaker, kurs og seksjon).

| Flate | Leser | Liste | Synlighet fra |
|---|---|---|---|
| Porten for kursbevis (lesing, utboks, avstemming, arkivering) | `findCompletionToIssue` (courseCompletionService.ts) | `participant` | innloggingen i ruta, ellers databasen |
| «Mine kurs» (Seksjoner X/Y, status) | `getMyCoursesProgress` (myCoursesProgress.ts) | `participant` | kursene på lista (alt synlige) |
| Kursdetaljen (`read` per seksjon, fremdrift) | `GET /api/courses/:id` (routes/courses.ts) | `participant` | kurset (døra over) |
| Kursrapporten og CSV: leste seksjoner, status | `getCourseLearnerReport` (courseReport.ts) | `participant` | databasen |
| Kursrapporten: «har lest i kurset» (publikummet) | `resolveCourseParticipantIds` (courseReport.ts) | `all` | databasen |
| «Midt i kurset» (arkiveringsdialogen, G3, kurslista) | `findCourseInProgressParticipants` (contentLifecycle.ts) | `participant` | databasen |
| «Fullført uten kursbevis» (#1152, «Slett», kaskaden, lista over arkiverte) | `findCompletedWithoutCertificate` (courseDeleteGuard.ts) | `all`, avgrenset til kravet | databasen |
| «Påbegynt» i `/enrollments`, kullstatus, påmeldingslista, påminnelsene | `deriveStatuses` (enrollmentService.ts), ett kall for alle | `participant` | databasen |
| Importen «Oppdater kurs»: lesingene følger kopien | contentImportService.ts | `all`, den ene seksjonen | databasen |

**Synligheten uten innlogging:** `findLearnersSeeingCourses` (learnerVisibility.ts), for alle deltakerne og kursene i ett fast sett med
spørringer, på kallerens klient. Med innlogging: `findCoursesVisibleToLearner` (enrollmentService.ts), regnet før låsene.

**Aktivitet i kurset selv** (e-post og synlighet, produkteier 14.11.2026): `findCoursesWithOwnReads` / `findOwnReadPairs` (learnerVisibility.ts) for
«i gang» i den ukentlige e-posten (`startedInCourseIds`) og kurs fra arkiverte klasser (`findStartedOrCompletedCourseIds`), og vilkår 9
i tildelings-e-posten (rå SQL, courseAssignmentNotice.ts).

**Unntak som leser tabellen direkte, med grunn:** aktivitetsrapporten og «Min statistikk» (én hendelse per lesing, med kurset den ble
gjort i; uten kurs når det er slettet, `distinctReads` på person, kurs og tidspunkt), vakta for gamle kursbevis (lesingen i beviset sitt
kurs; rader uten kurs hoppes over), og skriveren `markSectionRead`.

**Skrivere:** `markSectionRead` (courseRepository.ts) under innholdslåsen delt og deltakerlåsen, kalt fra `recordSectionRead`
(courseCompletionService.ts), som også legger `section_read_completion_check` i utboksen når raden er ny eller får nytt tidspunkt.
Behandleren (`checkAndIssueCourseCompletionsForSection`) sjekker de andre publiserte, ikke-arkiverte kursene med seksjonen som
deltakeren ser, én låst transaksjon per kurs. Importen kopierer lesinger til kopien, med kurset lesingen ble gjort i.

**Når en ny flate skal vise eller bruke «lest»:** kall `findSectionReadCredit` med lista som passer. Skal flaten sende e-post eller
avgjøre synlighet, er spørsmålet «har personen gjort noe i kurset selv» (`findCoursesWithOwnReads`).

**Vakter og tester:** `test/section-read-reader-guard.test.js` (ingen nye lesere av `CourseSectionRead`, heller ikke via en relasjon
eller rå SQL, utenom unntakene over), `test/unit/section-read-credit-1156.test.ts` (regelen uten database, og synligheten i et fast antall spørringer på kallerens klient), `test/unit/enrollment-status-batch-1156.test.ts` (statusene for et helt kull i ett kall),
`test/m2-section-read-across-courses-1156.test.ts` (gjennom rutene: «Mine kurs», kursdetaljen, rapporten, CSV, `/enrollments`, et
begrenset kurs, ny hovedversjon, utboksen, slettet kurs, arkivert kurs, vilkår 9, den ukentlige e-posten, arkiverte klasser, importen).

## 35. Deltakerens adresse — seksjonen og modulen i historikken (#1158)

En åpnet seksjon eller modul står i adressen ved siden av kurset: `?courseId=<kurs>&sectionId=<seksjon>` eller
`?courseId=<kurs>&moduleId=<modul>` (lesing og skriving: `public/static/participant-location.js`). Historikken har høyst ÉN
elementoppføring over kursets: å åpne et element når adressen er kursets legger til en (`pushState`, merket
`participantItemOverCourse`), å gå rett til et annet element erstatter den (`replaceState`), og «Lukk» går ett steg tilbake
(`history.back()`). Derfor gjør appens og nettleserens tilbake det samme. Valget står i `doc/DECISIONS.md`, «Deltakerens
tilbake lukker seksjonen eller modulen (#1158)».

**Regelen for en ny vei inn eller ut:** en vei som åpner et element går gjennom `openInlineItemByEntry` (som skriver
adressen med `recordOpenedItem`). En vei der DELTAKEREN lukker, bruker `closeInlineItem()`. `collapseInlineOpen()` alene er
for interne lukkinger der adressen allerede er tatt hånd om (kursbytte, popstate, før et nytt element åpnes).

| Vei | Hvor | Adressen |
| --- | --- | --- |
| «Les», «Gjennomfør», «Se igjen» (raden) | `renderCourseDetailModules` → `openCourseItemEntry` → `openInlineItemByEntry` | push, eller replace når et element alt står i adressen |
| Klikk på raden som er åpen (lukker) | `openInlineItemByEntry` | `closeInlineItem` |
| «Marker seksjon lest, og gå videre» | `renderSectionReaderInto` | neste element erstatter; uten neste: `recordClosedItem` |
| «Gå videre», «Gå til testen» (seksjonen er lest fra før, #1162) | `renderSectionReaderInto` (`#sectionReaderNext`) | replace |
| «Gå til …» (det som gjenstår), «Neste: …» i modulen | `renderSectionReaderInto`, `buildInlineNextButton` | replace |
| «Avslutt kurset» | `renderSectionReaderInto` | `closeInlineItem` |
| «← Tilbake til kurset» (seksjonen og modulen; het «Lukk seksjonen»/«Lukk modulen» før #1162), Escape | panelene, `keydown` | `closeInlineItem` |
| Nettleserens tilbake/fram | `popstate` | URL-en er fasiten: samme kurs → bare elementet åpnes/lukkes (kurset tegnes ikke på nytt); annet kurs → `focusCourse` + `pendingItemOpen` |
| Oppfriskning, bokmerke, delt lenke | `resolveCourseLink` | `pendingItemOpen`; uten merket i `history.state` legges kurset under først (replace til kurs, så push av elementet) |
| E-postlenka `?moduleId=` | `resolveModuleLink` | kursets adresse, så åpningen legger modulen over. Står modulen i kurset, men kan ikke åpnes: samme melding som over (QA-porten 2.164.0) |
| Elementet finnes ikke / er ikke tilgjengelig | `openPendingItem` | meldingen i `#courseLinkNotice`, `dropItemFromUrl` |
| Åpningen av en modul feiler | `openInlineItemByEntry` (catch) | `recordClosedItem` |
| Elementet forsvinner ved en ny tegning | `reopenInlineAfterRender` | `dropItemFromUrl` |
| Kursbytte, «← Tilbake til Mine kurs» (het «← Alle kurs» før #1162) | `focusCourse`, `unfocusCourse` (`courseFocusUrl` tar bort elementet) | kursnivået som før (#922) |
| Modulkortet utenfor kurs (dev/test) | `renderModules` | `closeInlineItem` |

Kursbeviset (`/certificate`) er en egen side, men åpnes i samme fane (#1162): nettleserens tilbake fra beviset laster
`/participant?courseId=…&moduleId=…` på nytt, og kurset står med elementet åpent (se § 6).

**Tekstene for tilbake hos deltakeren (#1162, produkteier 2026-11-21):** «← Tilbake til <stedet du kommer til>», med stedets
eget navn, ett navn per sted. Fra seksjonen og modulen «← Tilbake til kurset» (`courses.item.backToCourse`, én nøkkel for
begge), fra kurset og kursbeviset «← Tilbake til Mine kurs» (`courses.backToList`, `certificate.back`), og i en
diskusjonstråd «← Tilbake til innleggene» (`discussion.action.back`; pila står i `discussion-panel.js`). «Mine data» i profilen
(«← Tilbake til profil», `dataview.back`) er ikke endret. Produsentsidenes tre tilbake-tekster tas i #1170. Skive 2 lot merket
«Arbeidsflate» vike i modulens hode på telefon; fra skive 5 (2.184.0) står modulen i lesemodus med tittelen på arket, og merket
«Test» står.
Vakt: `test/e2e/participant-flow-1162.spec.ts` (tre språk; bredden på 390 og 360 px).

**Vakter:** `test/e2e/participant-item-url-1158.spec.ts` (tilbake, fram, oppfriskning, bokmerke, «Lukk» mot nettleserens
tilbake med lik historikk, bytte uten nytt steg, utilgjengelig seksjon og modul, e-postlenka, kursnivået), `test/unit/participant-location-1158.test.js`
(adressens form). `participant-email-links.spec.ts` sjekker at e-postlenka skriver `&moduleId=`.

**Ikke dekket av test:** popstate som kommer etter at «Lukk» gikk tilbake, men et nytt element ble åpnet før det kom fram
(`awaitingCloseBack`). «Lukk» etter en oppfriskning (kurset under er fra sidelastingen før) er målt i Chromium mot
utviklingstjeneren: tilbake-steget blir i samme dokument, uten ny sidelasting.

## 36. Nye kurs og publisering av kurs — hver vei som oppretter et kurs, og dialogen før publisering (#1164)

**Standarden (produkteier 14.11.2026, «Nye kurs bør ikke være åpent for alle»):** et nytt kurs er BEGRENSET. Regelen bor i ÉN
funksjon, `createCourse` (`NEW_COURSE_ENROLLMENT_POLICY`, courseCommands.ts). Skjemaets standard i databasen (`@default(OPEN)`)
er latt stå og gjelder bare rader opprettet utenom (testfiksturer).

| Vei som oppretter et kurs | Hvor | Synligheten |
| --- | --- | --- |
| «Nytt kurs» i kursbyggeren | `saveCourse` (admin-content-courses.js) → `POST /courses` | skjemaet står på «Begrenset» og sender det |
| Agent-API-et (skillen, agent-token) | `POST /courses` (`agentTokenScope.ts`) | utelatt → `createCourse` → begrenset |
| «Importer som nytt kurs» | `POST /courses/import` `createNew` → `importCourseFromEnvelope` → `createCourse` | eksporten bærer ingen synlighet → begrenset |
| «Oppdater dette kurset» (`updateExisting`; `replaceExisting` er fjernet for kurs fra 2.214.0) | samme rute | eksisterende kurs, synligheten røres ikke |
| Kopi av (opphav) | `copiedFromId` (Module, CourseSection, Course), satt bare i `createModule`/`createSection`/`createCourse` via `resolveCopiedFrom` (#1153, 2.195.0) | Listene (kurs, modul, seksjon: `copiedFrom`, `copyCount`, `copyListNoteHtml`) og hodet (`copiedFrom`, `copies`, `copyHeaderNoteHtml` via `titleNote` i form-page.js). Guard: `test/copied-from-writer-guard.test.js`, `test/m2-content-copied-from-1153.test.ts`, `test/e2e/copied-from-1153.spec.ts` |
| Døp om kurs | `PATCH /courses/:courseId/title` → `renameCourse` (courseDraft.ts; #1169 skive 4c, 2.192.0): publisert → utkastet, ellers kurset, under én lås | Bare kurslista («Mer» → Døp om, `omdopKursIRad`); i kursets hode endres navnet i skjemaet. Lista bærer `draftTitle`. Guard: `test/m2-course-rename-1169.test.ts`, `test/e2e/course-rename-1169.spec.ts` |
| Dupliser kurs | `POST /courses/:courseId/duplicate` → `duplicateCourse` (courseCommands.ts): `createCourse` + `setCourseItems` i én transaksjon (#1169, 2.191.0) | Kurslista og kursets hode («Mer» → Dupliser, `duplicateCourseInAdmin`); de samme modulene og seksjonene, ikke kopier. Guard: `test/m2-course-duplicate-1169.test.ts`, `test/e2e/header-duplicate-archive-1169.spec.ts` |

**Publiseringen** («Publiser» i lista og i hodet, «Publiser utkastet»): dialogen spør alltid, og sier hvem som ser kurset etterpå
(`GET …/publish-audience`, `coursePublishAudience.ts`, regnet på tjeneren). Én dialog: `openCoursePublishDialog` (lista over
upublisert innhold og versjonsspørsmålet står i den samme), og ved «Publiser utkastet» med versjonsspørsmål står hvem som ser
kurset i versjonsdialogen (`askCourseVersion` med `audience`).

**Avpubliseringen** (#1168, 2.180.0, «Avpubliser» i lista og i hodet; `unpublishCourseInAdmin`): den samme dialogen
(`openCoursePublishDialog`, `mode: "plain"`) med egne ord, og de samme tallene: «Hvem mister tilgangen» (`courses.unpublishDialog.*`,
`publishAudienceHtml(audience, keys)` tar nøklene uttrykkelig, ingen standard). Kursets egen synlighet, ikke utkastets. Før:
`window.confirm`. Tjeneren har ingen sperre her (avpublisering kan gjøres om med en ny publisering). Kursets slettedialog
(`courses.deleteDialog.text`) sier nå at både modulene og seksjonene blir stående; før nevnte den bare modulene.

**Vakter:** `test/unit/new-course-default-guard-1164.test.ts` (dekningsvakt: ingen kode i `src/` oppretter en kursrad utenom
`createCourse`), `test/m2-course-publish-1164.test.ts` (hver vei, kontrollene, publikummet), `test/e2e/admin-content-course-publish-dialog-1164.spec.ts`
(også overskriften i versjonsdialogen), `test/e2e/admin-content-course-unpublish-dialog-1168.spec.ts` (åpent, begrenset, Avbryt, Esc,
kontroll av publiseringens ord, 390 px), `admin-content-workspaces.spec.ts` (avpublisering fra lista, slettedialogens tekst).

## 37. Andres kurs, moduler og seksjoner — skrivebeskyttet lesing (#1165, #1180)

Produkteier 14.11.2026: «Produsenter bør kunne se hverandres innhold.» Lesingen er åpen; skrivingen er eiernes. Tjeneren sier
`canManage` (eier eller administrator), klienten bruker sperren fra arkivert innhold (#1151).

| Flate | Lesingen | Hva den som ikke eier, ser |
| --- | --- | --- |
| Kurslista | `GET /courses` (`canManage` per rad) | «Åpne», «Eksporter», merket «Kun for eier» |
| Kurset | `GET /courses/:id` (`canManage`), `…/items`, `…/draft`, `…/export-package` | linja `data-course-readonly-notice`, `fieldset[data-course-archived-lock]`, ingen Lagre/Avbryt, bare «Eksporter»; importen tilbyr ikke «Oppdater dette kurset» |
| Modullista | `GET /modules/library` (`canManage` per rad) | «Åpne», «Dupliser», «Eksporter», merket |
| Modulsida | `GET /modules/:id/export` (`moduleExport.canManage`) | linja `data-module-readonly-notice`, `[data-module-archived-lock]`, ingen Lagre/Avbryt, bare «Eksporter», Innstillinger uten Lagre og «Gjenopprett» på versjoner |
| «Dupliser»/«Eksporter» modul | `GET /modules/:id/export-package` | kopien eies av den som kopierer |
| Seksjonslista (#1180) | `GET /sections` (`canManage` per rad) | «Åpne», «Dupliser», «Eksporter», merket «Kun for eier» med «Du kan åpne den for å lese» |
| Seksjonen (#1180) | `GET /sections/:id` (`canManage`), `…/export-package` | linja `data-section-readonly-notice`, `fieldset[data-section-archived-lock]`, ingen Lagre/Avbryt/Last opp bilde, bare «Eksporter»; Forhåndsvisning og eierpanelet leses |

#1180 (produkteier 21.11.2026): seksjonene fikk samme sperre og linje i 2.177.0. Tjeneren vaktet allerede hver skriverute; før
manglet «Åpne» i lista for den som ikke eier seksjonen, og redigereren hadde bare `readonly` på to felt, uten linja.

Vaktet som før (forspill til en skriving, eller personopplysninger): `…/archive-preview`,
`…/restore-preview`, `…/enrollments`, `…/publish-audience`, `modules/:id/passed-count`, `…/publish-preview-versioned`.

**Vakter:** `test/m2-content-read-by-producers-1165.test.ts` (lesingen; HVER skriverute på `/courses/:courseId`,
`/modules/:moduleId` og `/sections/:sectionId` som tabell, dekningsvakt mot ruterne, og import som erstatter),
`test/e2e/admin-content-readonly-others-1165.spec.ts` (kurs, moduler og seksjoner; 1280 og 390 px).

## 38. En seksjon: «Lagre» er et utkast, og tittelen er en del av versjonen (#1163 skive 1, 2.166.0)

Produkteier 14.–15.11.2026 («La oss gjøre det likt», og prinsippene i `doc/DECISIONS.md`). `CourseSectionVersion.title` er
tittelen deltakerne ser (fra den publiserte versjonen); `CourseSection.title` er arbeidstittelen (lister, redigereren).

**Veiene som skriver en seksjonsversjon** (alle upubliserte, unntatt der det står):

| Vei | Hvor | Konfliktsjekk |
| --- | --- | --- |
| Redigererens lagring | `PUT /sections/:id` → `saveSection` → `writeSectionDraft` | `expectedVersionNo` + `expectedTitle`, påkrevd |
| «Døp om» og «Oversett det som mangler» i lista | `PATCH /sections/:id/title` → `updateSectionTitle` → `writeSectionDraft` | `expectedVersionNo` påkrevd (2.168.0), `expectedTitle` valgfri |
| Ny seksjon | `POST /sections` → `createSection` (v1; **publisert** uten `draft: true` — API-ets standard, fikstur og import) | — |
| Import: ny versjon på en seksjon som finnes | `appendInactiveSectionVersion` (frittstående «Erstatt fra fil», «Oppdater dette kurset»; «kopiens v2» er borte fra 2.214.0, en klon lages som nytt element) | kursimportens plan (`courseUpdateBasis`) |
| Import som nytt kurs med `publishedVersion` | `persistStagedSection`: v1 = det publiserte, v2 = utkastet | — |

**Det eneste som gjør en versjon synlig:** `publishSection` (seksjonens «Publiser», lista, kurskaskaden, «Publiser nye
versjoner»), med porten på versjonens tittel og tekst, og den ene mindre versjonen i kursene (`applyMinorVersionToCoursesContaining`
bare når `activeVersionId` faktisk flyttes). Unntak som står: oppretting uten `draft: true`, og gjenoppretting med kurset
(`restoreSectionWithCourse` setter tilbake den forrige publiserte versjonen).

**Leserne av seksjonens tittel på deltakersiden** — alle gjennom `publishedSectionTitle` (`src/modules/course/sectionTitle.ts`):

| Leser | Hvor |
| --- | --- |
| Kursdetaljen (`items[].title`) | `findCourseItemsForParticipant` (courseRepository.ts) — døra gir bare den publiserte tittelen (kursbeviset og kursrapporten går gjennom samme dør, men leser bare id-ene) |
| Leseren | `GET /api/courses/:courseId/sections/:sectionId` (routes/courses.ts) |
| Aktivitetsrapporten («Aktivitet» under Deltakere) | `getActivityRecent` (reporting/activityReport.ts) |
| Eksporten (forfatterside, men bærer det deltakerne ser) | `buildSectionExportPayload`: tittelen per versjon, `publishedVersion` ved utkast |

Ingen titler i: #934-øyeblikksbildene (`sectionVersionsJson` er id-er), kursbevisets `sectionSnapshotJson` (id-er), e-postene
(ingen nevner seksjoner), «Mine kurs» (bare tall). Forfattersidene (lister, kursbyggeren, `GET …/courses/:id/items`, utkastet
til et kurs, slettedialogene) viser arbeidstittelen med vilje.

**Klienten:** én lagring (`persistSection`), revisjonen etter hver lagring (`applySectionRevision`), stripen
(`sectionDraftLineHtml`, og `moduleDraftLineHtml` i admin-content-shell.js), dialogen (`openSectionPublishDialog`, også fra
lista: `publishFromList`), og lista sender `latestVersionNo` (`listRevision`).

**Vakter:** `test/m2-section-draft-1163.test.ts` (rutene, deltakerens lesere, konfliktene, porten, eksport/import),
`test/m2-course-versions-934.test.ts` (nøyaktig én versjon per vei), `test/archived-is-readonly-guard.test.js` (skriverne),
`test/unit/admin-content-sections-state.test.js`, `test/e2e/section-draft-1163.spec.ts`,
`test/e2e/admin-content-module-header-newer-draft.spec.ts` (modulens stripe).

**Skive 2 (2.167.0): oversetting ved lagring, og «Fyll inn det som mangler».** Alle veiene som oversetter seksjonsinnhold:

| Vei | Hvor | Når |
| --- | --- | --- |
| Tittel og tekst ved lagring | `persistSection` → `changedFieldTranslations` (admin-content-localized-copy.js, felles for kurs og moduler i #1177/#1178) → `translateForSave` → `POST /sections/localize` | Bare feltene som er endret siden sist lagret, fra språket som ble endret. Et språk som feiler, står tomt i utkastet |
| Figurene ved lagring | `PUT /sections/:id` med `sourceLocale` → `saveSection` → `prepareDraftFigureTranslations` (før låsen) / `applyDraftFigureTranslations` (i transaksjonen) i assetCommands.ts | Figurer utkastet viser til og den publiserte versjonen ikke viser til, som mangler et språk. 409 endrer ingen figur |
| «Fyll inn det som mangler» | `publishErrorToast` → `fillMissingThenPublish` (redigereren og lista) → `sectionGapFill` → `POST /sections/localize` → `PUT /sections/:id` → `POST …/publish` | Bare hullene porten nevnte; lagret med versjonen forfatteren prøvde å publisere |
| Titlene i lista («Oversett det som mangler») | `POST /titles/localize` → `PATCH /sections/:id/title` | Uendret fra skive 1: et utkast per seksjon, med revisjon |

«Avbryt» i redigereren laster siden på nytt (form-page.js, ingen `onDiscard`) og sender ingenting. Lagringen med oversetting går
bak arbeidsvinduet (work-dialog.js), så skjemaet kan ikke endres mens den pågår.

**Vakter (skive 2):** `test/m2-section-save-translation-1163.test.ts` (figurene gjennom ruta, språkbytte, avvist lagring uten
endrede figurer og uten kall til språkmodellen, låsen, fyllingen for et eldre utkast og et agent-utkast, migreringen),
`test/unit/save-translation-1163.test.js` (de to rene reglene), `test/e2e/section-save-translation-1163.spec.ts` (lagringen
oversetter bare det endrede, ingen «Oversett», «Avbryt» skriver ingenting, 409 lar fanen stå, figurkvitteringen, fyllingen i
redigereren og lista), og omskrevet: `translation-structure-1109`, `section-jobs-stay-in-their-section-1154`, `section-editor`,
`admin-content-archived-readonly-1151`.

## 39. Sidens ramme på menyspråket — hopp-lenke, språkvelger, `lang`, eierpanelet (#1173)

Rammen rundt innholdet er lik på alle sidene, men ble oversatt av hver side for seg, og fire sider gjorde det aldri: Moduler,
Seksjoner, Klasser og Tema sto med «Skip to main content» og «Language» på norske sider, og alle sju sidene i
innholdsforvaltningen sa `lang="en-GB"` (skjermleseren leste norsk med engelsk uttale).

| Flate | Hvem oversetter | Merknad |
| --- | --- | --- |
| Hopp-lenken (`.skip-nav`, `nav.skipToContent`) og etiketten på språkvelgeren (`label[for=localeSelect]`, `locale.label`) | `public/static/content-area-nav-i18n.js` på sidene som laster den (Kurs, Moduler, Seksjoner, Tema, Vurderingskvalitet, Klasser, Status, Aktivitet, Manuell behandling, Resultater); modulens arbeidsflate (`admin-content.html`) gjennom `translatePageStaticText` i admin-content-shell.js; deltakersidene, profilen, kursbeviset og plattformsiden gjennom sin egen `applyTranslations` | Bare rammen: resten av `data-i18n` på en side eies av sidens egen bunt |
| `lang` på `<html>` | Samme to steder for innholdsforvaltningen; de andre sidene setter den i sin `setLocale` | Følger menyspråket, også ved bytte uten ny lasting |
| Eierpanelet (`public/static/owner-panel.js`) | Sidens `t` (`owners.*` i admin-buntens tabell) — kurs, seksjon, modul og klasse sender den | Panelet har ingen egen bunt og ingen norsk tekst i koden |
| Felt i modulens Innstillinger (`<dt>`/`<dd>`-rader) | `linkRowLabels` i admin-content-settings-tab.js: `<dt>` får en id, feltene i `<dd>` uten eget navn peker dit med `aria-labelledby` | Gjelder både «Ny modul» og en lagret modul; en ny rad får navnet uten at noen må huske det. En rad med to felt (ordlengde, gyldighet, grensesone) gir hvert felt sitt eget navn med `rangeAria` («Gyldig, fra» / «Gyldig, til») |
| Menyens navn for skjermleseren (`#contentAreaNav`, `#deltakereSubnav`, `data-i18n-aria-label="area.contentNavAria"`/`area.participantsNavAria`) | `content-area-nav-i18n.js`; på modulens arbeidsflate `translatePageStaticText` (2.176.0) | Elleve sider |
| Bekreftelser (`window.confirm`) og meldinger (`showToast`) i innholdsforvaltningen | Sidens `t`/`tf` | 2.176.0: klasse (arkiver, slett, gjenopprett), biblioteket (avpubliser, slett, «Rydd upubliserte»), kurs (avpubliser, slett, «Slett kurs og ubrukt innhold») |
| Faste tekster i dialoger som står i HTML-en | Kurssiden: `translateStaticText` (`data-i18n`); biblioteket: når «Rydd upubliserte» åpnes; Vurderingskvalitet: når malen klones (også `data-i18n-aria-label`) | Biblioteket har ingen oversetter for hele siden |
| Eierpanelet i modulens arbeidsflate etter språkbytte | Skallets språkbytte nullstiller `dataset.moduleId` på verten, så `updateStateRail` tegner panelet på nytt | Før sto det på forrige språk til noen klikket i det |

**Vakter:** `test/unit/language-chrome-1173.test.ts` (hver HTML-side har nøklene på hopp-lenken og etiketten; de nye nøklene er
ikke engelske på bokmål/nynorsk; eierpanelet har ingen hardkodet norsk; hver side med meny har nøkkelen på menyen og laster
skriptet som oversetter den; ingen `window.confirm`/`showToast` i `admin-content*.js` har fast tekst utenom `${…}`),
`test/e2e/language-accessibility-1173.spec.ts` (seks sider × tre språk med menyens navn, bytte uten ny lasting, klassen, kursets
plassholder, biblioteket, forhåndsvisningen, etikettene med `getByLabel`, bekreftelsene, «Rydd upubliserte», «Slett kurs og ubrukt
innhold», feltparene, eierpanelet etter språkbytte, og klikkflaten på avkrysningsboksene målt til minst 24 × 24 px),
`test/e2e/vurderingskvalitet.spec.ts` (skjermlesernavnene).

**Kjent:** grunnene i «Rydd upubliserte» («2 submissions», «in 1 course(s)») kommer ferdig skrevet fra tjeneren, på engelsk.
Verktøyet er bare for administratorer.

## 40. Modulens tittel og beskrivelse hører til versjonen (#1177 skive 1–2, 2.196.0–2.197.0)

Produkteier 28.11.2026 (doc/DECISIONS.md «Modulens tittel i utkastet»). `ModuleVersion.title`/`.description` er teksten i hver versjon;
`Module.title` er forfatterens arbeidstittel. `title = NULL` bare på en rad gammel kode laget: da gjelder modulens (`moduleVersionText`,
`src/modules/content/moduleTitle.ts`).

**Skriverne:** bare `createModuleVersion` i repositoryet lager versjoner (tittel og beskrivelse påkrevd i typen). Fra skive 3
(2.198.0): lagringen lager en ny versjon med teksten, «Døp om» og «Oversett titlene som mangler» skriver navnet i utkastet
(`updateDraftModuleVersionTitle`, bare `publishedAt IS NULL`, eller en ny kopi av den nyeste), «Gjenopprett vN» setter
arbeidstittelen. En publisert versjons tekst endres aldri. Konfliktsjekken: `expectedVersionNo`/`expectedTitle` → 409
`module_changed`. Vakt: `test/module-version-text-guard.test.js`.

**Leserne** (hver ny leser av en modultittel må velge én av disse; testen er `test/m2-module-title-readers-1177.test.ts`):

| Hvem | Regel | Hjelper |
| --- | --- | --- |
| Deltakeren uten innlevering (modullista, modulsida, kursdetaljen) | versjonen hen ser: kursets låste, ellers den aktive; uten aktiv den nyeste publiserte | `moduleVersionText` via `withShownVersions`, `findCourseShownModuleTexts` |
| Deltakeren med innlevering (resultater, «Min statistikk», e-post om vurdering, overstyring og anke) | innleveringens versjon | `submissionModuleTitle` |
| Vurdereren i én anke eller én manuell vurdering | innleveringens versjon | `workspaceModuleText` |
| Rapporter, køer, kalibrering, feilede vurderinger | den nyeste publiserte versjonen | `publishedModuleTextSelect` + `publishedModuleTitle` |
| Portene (modul, kurs med moduler), eksporten | versjonen som publiseres eller eksporteres | `moduleVersionText` |
| Forfatterflatene, `?adminFacing=true` | arbeidstittelen | — |

## 41. «Forkast utkast» for moduler og seksjoner (#1179, 2.200.0)

Tjeneren avgjør (`discardableDraft`, `src/modules/content/draftDiscard.ts`); klienten viser knappen bare når svaret har `discardable`.

| Flate | Hvor | Test |
| --- | --- | --- |
| Modullista, «Mer» | `admin-content-library.js` `discardModuleDraftFromRow` | `test/e2e/discard-draft-1179.spec.ts` |
| Modulens hode, «Mer» | `admin-content-shell.js` `discardModuleDraftFromHeader` | samme |
| Seksjonslista, «Mer» | `admin-content-sections.js` `discardSectionDraftFromList` | samme |
| Seksjonens redigerer, «Mer» | `admin-content-sections.js` `discardSectionDraftInEditor` | samme |
| Tjeneren | `discardModuleDraft`, `discardSectionDraft`; nummeret: `getNextVersionNo`, `nextSectionVersionNo` | `m2-module-discard-draft-1179`, `m2-section-discard-draft-1179`, `section-version-number-guard` |
| «Oppdater kurs» | `origin_discarded` i `contentImportService.ts` | `m2-module-discard-draft-1179` |

## 42. «Hvilken versjon av seksjonen viser dette kurset?» — ett hjem (#1140 etappe 5a, 2.218.0)

Regelen bor i `src/modules/course/participantSectionVersion.ts` (se toppen av fila og `doc/design/PLAN_1140_E5.md`): kurset
står på en hovedversjon av seksjonen (`CourseSectionRequirement.shownSectionMajor`) og viser den nyeste publiserte versjonen i
den. Uten rad, eller når den levende versjonen mangler tall: seksjonens levende versjon. I 5a står alle kurs på 1, så svaret er
alltid den levende; regelen blir virksom i 5b.

| Flate | Hvor | Test |
|---|---|---|
| Seksjonsteksten og tittelen til deltakeren | `routes/courses.ts` `GET …/sections/:id` → `findSectionShownInCourse` | `m2-section-majors-1140-e5a` |
| «Merk lest» (versjonen deltakeren så) | `routes/courses.ts` `POST …/read` → `findShownSectionVersion` | samme |
| Tittelen i kursets elementliste | `courseRepository.ts` `findCourseItemsForParticipant` | samme |
| Øyeblikksbildet ved kursversjon | `courseRepository.ts` `findSectionVersions` | samme |
| Versjonen på lesingen | `courseRepository.ts` `markSectionRead` | samme |
| Tall på versjonen | `sectionVersioning.ts` `activateSectionVersion` (opprettet publisert, publisert, gjenopprettet med kurset) | samme |
| Raden per kurs og seksjon | `sectionVersioning.ts` `syncSectionRequirements` (kalt der elementradene skrives) | samme |

**5b (2.219.0):**

| Flate | Hvor | Test |
|---|---|---|
| Mindre eller hovedversjon, seksjonssida | `admin-content-sections.js` `openSectionPublishDialog`; `POST …/publish-versioned` | `section-draft-1163.spec`, `m2-section-majors-1140-e5b` |
| Hvilke kurs en mindre versjon når | `courseVersioning.ts` `findMinorVersionReach` → `filterCoursesOnSectionLine` | `m2-section-majors-1140-e5b` |
| «Ta i bruk» på seksjonsraden | `admin-content-courses.js` (`courseItemAdopted`, `courseItemNewerMajor`); `adoptSectionMajorsInCourse` | `admin-content-course-adopt-1140-e3b.spec`, `m2-section-majors-1140-e5b` |
| Merket i kurslista | `newerSectionMajors` (`countSectionsBehindPerCourse`) | `admin-content-course-notice-1140-2210.spec` |
| Kravet ved hovedversjon av kurset | `applyCourseVersionChange` → `raiseSectionRequirementInCourse` | `m2-section-majors-1140-e5b` |
| Hvilke lesinger som teller | `sectionReadCredit.ts` `sectionReadCounts` | samme |
| Kursets «Publiser» (linja, og hovedversjon med kurset) | `coursePublishService.ts` `findCourseEditionVersions`, `editionSectionKind` | samme |

**5c (2.219.0):**

| Flate | Hvor | Test |
|---|---|---|
| Kurseksporten | `adminContentQueries.ts` `buildCourseExportEnvelope` → `findCourseSectionExportVersions` | `m2-section-majors-1140-e5c` |
| Importen («utdatert», «uendret», eldre linje) | `contentImportService.ts` (samme funksjon) | samme |
| Figurenes språk og oppsett | `assetCommands.ts` `publishedAssetRefs` | samme |
| Aktivitetsrapportens tittel | `activityReport.ts` `getActivityRecent`: den nyeste publiserte, som for moduler (#1177) | samme, `m2-section-draft-1163` |
| Ordene i «Min statistikk» | `myStats.ts` `wordsForRead` | ikke egen test (kjent mangel) |

**Fortsatt felles for alle kurs:** om seksjonen er tilgjengelig (`sectionAvailableWhere`), og tilgangen til bildene.

**Vakt:** `test/section-version-guard.test.js`.

## 43. Eksportpakka og bildene i lageret — et bilde som mangler, stopper ingenting (2.225.0)

Seksjonens bilder leses fra lageret ETT sted, `loadSectionAssetsForExport` (`assetCommands.ts`), kalt av
`buildSectionExportPayload` (`adminContentQueries.ts`). En fil som ikke finnes i lageret, utelates og føres i `missingAssets`
på seksjonen. Bare «finnes ikke» tåles (`getAssetIfExists`, `assetStorage.ts`): et brudd i lageret stopper fortsatt.

| Flate som bygger på pakka | Hvor | Test |
|---|---|---|
| Kurseksporten (lista og kursets hode) | `GET /courses/:id/export-package` → `downloadCoursePackage` (`admin-content-courses.js`) | `m2-export-missing-assets-2225`, `e2e/export-missing-images-2225` |
| Seksjonseksporten (lista og redigereren) | `GET /sections/:id/export-package` → `downloadSectionPackage` (`admin-content-sections.js`) | samme |
| «Dupliser» for en seksjon | samme rute + `POST /sections/import` → `duplicateSectionCopy` (`content-duplicate.js`, `onEnvelope`) | samme |
| Importen av en kursfil tilbake i kurset («uendret?») | `contentImportService.ts` lager en fersk pakke for å sammenligne | `m2-export-missing-assets-2225` |
| Kursimporten (nytt kurs og «Oppdater dette kurset») | `handleImportCoursePackageFile` (`admin-content-courses.js`): den som importerer, får navnene i samme melding | `e2e/export-missing-images-2225` |
| Seksjonsimporten og «Erstatt fra fil» | `importSectionPackage`, `replaceSectionFromFile` (`admin-content-sections.js`) | samme |
| Meldingen til forfatteren | `missingAssetsNotice(envelope, tf, kind)` (`export-missing-assets.js`), nøklene `adminContent.export.missingImages…` og `adminContent.import.missingImages…` | `e2e/export-missing-images-2225` |

**Når en ny flate lager eller tar imot en pakke:** vis `missingAssetsNotice(envelope, tf, "export" | "import")` sammen med
flatens egen «ferdig»-melding. To varsler med samme hovedtekst og ulik detalj vises begge (`toast.js` sammenligner begge deler).
**Når en ny lesing av bildelageret skal tåle at fila mangler:** bruk `getAssetIfExists`, ikke `try/catch` rundt `getAsset`.

**Ikke dekket:** skillets «juster kurs» (`package-assets.mjs` `checkAssets`) melder fortsatt «the text shows asset:…, and the
section has no such picture» for en seksjon der fila mangler et bilde. Kjent mangel, se `doc/VERSIONS.md` 2.225.0.

## 44. Begrunnelsen for en manuell vurdering eller anke — skrevet ett sted (#1206, 2.227.0)

Vurdereren og ankebehandleren skriver ÉN tekst, `decisionReason` i vedtaket. Alt som viser en begrunnelse, leser den derfra.

| Flate | Hvor | Test |
|---|---|---|
| Skjemaene (manuell vurdering og anke) | `public/review.html`, `validateOverrideInput` og `validateResolveAppealInput` (`review.js`) | `e2e/review-single-reason-1206`, `dom/review-single-reason-1206` |
| Resultatsiden til deltakeren | `participantGuidance` | `m2-manual-review`, `m2-appeal-flow` |
| E-posten om anken | `resolutionNote` i hendelsen, fylt med `decisionReason` i `appealService.ts` | `m2-email-links-1141` |
| Ankevisningen (historikk og tekniske detaljer) | `decisionForCase` (`decision-history.js`): type og nøyaktig tidspunkt | `unit/decision-history-1034`, `dom/review-single-reason-1206` |
| Dataeksporten til deltakeren | `me.ts` (vedtakene) | – |

**Nye lesere skal ikke bruke `Appeal.resolutionNote` eller `ManualReview.overrideReason`.** De skrives bare når en sak erstattes av
en ny innlevering (`superseded_by_submission:<id>`) eller lukkes av en anke (`superseded_by_appeal:<id>`, bare vurderinger, #1218),
og har ellers bare tekst fra saker avgjort før 2.227.0. Merket for anken leses to steder: `closedReviewError`
(`manualReviewService.ts`, feilkoden) og `localizeReviewStatus` (`review.js`, statusen i en åpnet sak; send med saken).
**Når noe skriver en avgjørelse:** saken og vedtaket må få SAMME klokkeslett, ellers finner ikke ankevisningen begrunnelsen.

## 45. Saken på skjermen er saken som avgjøres (#1220, 2.232.0)

`review.js` har to køer med samme mønster: en liste, en valgt sak, og detaljer som hentes for seg. Detaljene gjelder den valgte saken,
eller de er `null`. Er de `null`, er panelet tomt og knappene stengt.

| Vei til en ny valgt sak | Manuell vurdering | Anke |
|---|---|---|
| Klikk i lista, og «køen er hentet på nytt» | `setSelectedReview` + `loadReviewDetails` | `setSelectedAppeal` + `loadAppealDetails` |
| Søket skjuler den valgte saken | lytteren på `mrQueueSearch` | lytteren på `appealQueueSearch` |

**Ny vei til en valgt sak:** gå gjennom `setSelected…`, og hent detaljene etterpå. Uten hentingen blir knappene stående stengt.
Test: `e2e/review-shown-case-is-decided-case-1220`, som går gjennom begge køene.

## 46. «Hvem slipper inn i diskusjonen i et kurs?» — lenka i e-posten må virke for alle som får den (#1216, 2.233.0)

| Spørsmål | Hvor | Test |
|---|---|---|
| Hvem får e-posten | `findQuestionRecipients` (eiere, ellers mottakerne i §47) og `notifyNewReply` (de som følger tråden) i `discussionNotificationService.ts` | `discussion-owner-notifications`, `m2-discussion-owner-access-1216` |
| Hvem får lese og svare | `loadAccessibleCourse` i `discussionService.ts`: de som ser kurset, SMO/ADMIN og kursets eiere | `m2-discussion-owner-access-1216` |
| Hvem får moderere | `DISCUSSION_MODERATORS` (§27). Eierskap gir det ikke | samme |
| Lenka, kurset står i «Mine kurs» | `resolveCourseLink` → tråden åpnes i kurset | `e2e/participant-email-links` |
| Lenka, kurset står ikke der | `openSharedDiscussion` (`participant.js`): tjeneren avgjør, og diskusjonen vises alene | `e2e/shared-discussion-1216` |

**Når flere skal få e-post om en diskusjon:** de må slippe inn i `loadAccessibleCourse`, ellers viser lenka «du har ikke tilgang».
**Når noe skal avgjøre tilgang uten innlogging:** i prod står rollene fagansvarlig og administrator bare i innloggingstokenet. Databasen kan ikke
svare på hvem som har dem.
**Når siden får en ny visning ved siden av lista og kurset:** `applyCourseFocusState` eier hva som vises. `focusCourse` lukker diskusjonen, og
`popstate` må kjenne visningen.

## 47. «Hvem får beskjed når plattformen trenger et menneske?» (#1222, 2.234.0)

`findOperationsRecipients` (`src/modules/platformConfig/operationsRecipients.ts`) svarer for alle: adressene fra plattforminnstillingene,
ellers de lagrede administratorene.

| Varsel | Hvor | Test |
|---|---|---|
| Flere vurderinger har stoppet (#953), fra workeren | `failedAssessmentAlert.ts` | `unit/failed-assessment-alert` |
| Spørsmål i et kurs uten eier som kan nås | `findQuestionRecipients` i `discussionNotificationService.ts` | `m2-operations-recipients-1222` |
| Feltet, og beskjeden når ingen får e-postene | `admin-platform.js`, `GET/PUT /api/admin/platform` | `e2e/admin-operations-emails-1222` |

**Nytt varsel til administratorene:** bruk funksjonen. Et eget oppslag på rollen finner ingen i prod, og `stored-role-lookup-guard` stopper det.
Teksten under feltet sier hva mottakerne får, og må følge med.

## 48. «Hva sier dette kriteriet?» — tre lagringsformer, og alle leserne må kunne dem (#1223, 2.235.0)

`RubricVersion.criteriaJson` har per kriterium ren tekst (`"0–4: 0 = …"`, fra skillet), en tekst per språk (`{ nb, nn, "en-GB" }`) eller et
objekt (`{ label, description, maxScore, … }`, fra plattformen).

| Leser | Hvor | Test |
|---|---|---|
| KI-vurdereren | `parseRubricCriteriaForPrompt` i `AssessmentInputFactory.ts` | `unit/rubric-criteria-prompt-1135` |
| Deltakeren, før og etter vurderingen | `participantCriteria.ts` | `unit/participant-criteria-1124` |
| Innstillinger, forhåndsvisningen, forslagene og «Regenerer» | `normalizeCriterion` i `admin-content-preview.js` | `dom/criteria-stored-forms-1223`, `e2e/admin-content-skill-criteria-1223` |
| Skillets egen kontroll | `rubric-check.mjs` | `unit/rubric-check-1122` |

**Ny leser i klienten:** gå gjennom `normalizeCriteria`, aldri rett på `criteria[id].description`. **Ny lagring:** det som ikke er endret, sendes som
det er lagret.

### Kriteriene på alle språkene (#1217, 2.236.0)

| Vei | Hvor | Regel |
|---|---|---|
| Publiseringen (modul, kurs, import) | `criteriaMissingLocales` i `criteriaTranslation.ts`, kalt av `modulePublishGate.ts` | Synlige kriterier må ha tekst på alle tre språk |
| Lagring av en modul og av Innstillinger | `translateChangedCriteria` i `admin-content-criteria-translation.js` | Endret tekst oversettes til språkene forfatteren ikke endret. Feiler det, står språket tomt |
| «Fyll inn det som mangler» | `fillCriteriaGaps`, samme fil | Bare hullene, også i skjulte kriterier |
| Kriterier KI lager på tjeneren | `localizeGeneratedCriteria` i `adminContentCommands.ts` | Lagres på alle språkene |
| Skillet | `checkLocalization` i `localization-check.mjs`, kjørt av `produce-course.mjs` | Pakken må ha alle språkene, med samme skala og trinn |

**En oversettelse godtas bare med samme skala og samme trinn som kilden** (`sameSteps` i `rubric-check.mjs`, delt av plattformen og skillet).
KI-vurdereren leser begge deler fra teksten på deltakerens språk.
