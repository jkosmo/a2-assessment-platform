# API Reference

All `/api/*` routes require authentication. In local/test `AUTH_MODE=mock`, use the `x-user-roles` header to set roles. Shared Azure environments must use `AUTH_MODE=entra`, where a valid JWT is required and mock identity headers are ignored.

**Stage only — the stage test account (2.105.0, 2.154.1, 2.181.1).** An app-only token is accepted only when `DEPLOY_ENVIRONMENT` is exactly `staging` and the token's app is `STAGE_TEST_SERVICE_APP_ID` (`src/auth/stageTestService.ts`); neither is set in prod. Without further headers it is a subject-matter owner. With `x-stage-test-role: PARTICIPANT` it is a separate user (`stage-test-service-participant:<appId>`, `stage-testkonto-deltaker@stage.invalid`) with only the `PARTICIPANT` role. With `x-stage-test-role: ADMINISTRATOR` it is a third separate user (`stage-test-service-admin:<appId>`, `stage-testkonto-admin@stage.invalid`) with only the `ADMINISTRATOR` role. Any other value of the header gives `401`. The roles come from the header on each request and are not stored. The header is read for nothing else: user tokens and agent tokens (`aat_…`) ignore it.

## Source of truth

Route-group role requirements are defined in `API_ROUTE_CAPABILITIES` in `src/config/capabilities.ts`.
`app.ts` enforces them via `rolesFor(id)`. The per-route-group role columns in this document are derived
from that catalog — if the code and this doc disagree, the code wins.

**Exception:** `/api/calibration` is the only route whose access roles are not in `API_ROUTE_CAPABILITIES`.
They are runtime-configurable via `calibrationWorkspace.accessRoles` in `config/participant-console.json`.
See the calibration section below and the documented exception in `src/config/capabilities.ts`.

Workspace navigation follows the same contract; roles are exposed to the frontend through `/participant/config`.
See [DOMAIN_LIFECYCLE.md](DOMAIN_LIFECYCLE.md) for the full ownership model.

---

## System

| Method | Route | Description |
|---|---|---|
| `GET` | `/healthz` | Health check - returns 200 when the server process is up |
| `GET` | `/version` | Returns the current application version |
| `GET` | `/participant/config` | Public runtime config for workspace navigation, auth mode, debug flags, and workspace tuning |

---

## Participant And Shared User Flows

| Method | Route | Role(s) |
|---|---|---|
| `GET` | `/api/me` | any authenticated |
| `GET` | `/api/me/stats` | any authenticated, **always the caller** (2.141.0, #1138). Takes no user id in path, query or body; no role reaches another person's numbers. «Min statistikk» on `/profile`: `mood` (`ny` \| `mett` \| `sulten` \| `sur` \| `dramatisk`, by calendar weeks since last activity, Europe/Oslo), `lastActivityAt`, `weeks` (12 × `{ from, to, partial, sectionsRead, modulesPassed, coursesCompleted, readingMinutes }`, Monday–Sunday Oslo, oldest first, empty weeks included), `recent` (sum of the last 4 weeks), `totals` (`coursesCompleted` = certificates, `modulesPassed` = distinct modules, `sectionsRead` = distinct sections), `passedModules` (`moduleId`, `moduleTitle` localised, `passedAt`, `totalScore` of the latest passed attempt per module). Events come from the same loader as the activity report (`loadActivitySources`); a module is passed when the submission is settled and its latest decision passed. **2.181.7 (#1192 point 1):** `passedModules` and `totals.modulesPassed` leave out a module passed only on an older major version (module standing `REVISED`); the weekly `modulesPassed` are events and still count it. Reading time = words in the section version current at the read, in the caller's language, / 200 per minute, once per section per week |
| `GET` | `/api/me/data` | any authenticated. What is stored about the caller. Since 2.134.0 also `profile.modulePasses`: `moduleId`, `moduleVersionId`, `submissionId`, `passedAt`, `invalidatedAt` |
| `GET` | `/api/modules` | PARTICIPANT, SUBJECT_MATTER_OWNER, ADMINISTRATOR, APPEAL_HANDLER, REPORT_READER, REVIEWER |
| `GET` | `/api/modules/:moduleId` | PARTICIPANT, SUBJECT_MATTER_OWNER, ADMINISTRATOR, APPEAL_HANDLER, REPORT_READER, REVIEWER |
| `GET` | `/api/modules/:moduleId/active-version` | PARTICIPANT, SUBJECT_MATTER_OWNER, ADMINISTRATOR, APPEAL_HANDLER, REPORT_READER, REVIEWER |
| `GET` | `/api/modules/:moduleId/mcq/start?submissionId=<id>` | PARTICIPANT, SUBJECT_MATTER_OWNER, ADMINISTRATOR, APPEAL_HANDLER, REPORT_READER, REVIEWER |
| `POST` | `/api/modules/:moduleId/mcq/submit` | PARTICIPANT, SUBJECT_MATTER_OWNER, ADMINISTRATOR, APPEAL_HANDLER, REPORT_READER, REVIEWER |
| `POST` | `/api/submissions` | PARTICIPANT, ADMINISTRATOR, REVIEWER |
| `GET` | `/api/submissions/history?limit=<n>` | PARTICIPANT, ADMINISTRATOR, REVIEWER |
| `GET` | `/api/submissions/:submissionId` | PARTICIPANT, ADMINISTRATOR, REVIEWER |
| `GET` | `/api/submissions/:submissionId/result` | PARTICIPANT, ADMINISTRATOR, REVIEWER |
| `POST` | `/api/submissions/:submissionId/appeals` | PARTICIPANT, ADMINISTRATOR |
| `GET` | `/api/assessments/:submissionId` | PARTICIPANT, ADMINISTRATOR, REVIEWER |
| `POST` | `/api/assessments/:submissionId/run` | PARTICIPANT, ADMINISTRATOR, REVIEWER |
| `GET` | `/api/audit/submissions/:submissionId` | PARTICIPANT, SUBJECT_MATTER_OWNER, ADMINISTRATOR, APPEAL_HANDLER, REPORT_READER, REVIEWER |

> **#1203 (2.224.0):** the events in `GET /api/audit/submissions/:submissionId` no longer carry `payloadHash` (the audit hash
> chain is removed; no client read the field). Events are ordered by `timestamp`, then by write order when two share a timestamp.

> **#934 (2.133.0):** `POST /api/submissions` requires `moduleVersionId`: the `activeVersion.id` of the module the page
> showed (from `GET /api/modules` or `GET /api/modules/:moduleId`). No longer the active version: `409
> module_version_changed`. Missing: `409 client_outdated` (a tab from before the rollout; reload). Nothing is written in
> either case. The answer is parsed first; the version is read and compared under the content lock (shared) and the
> learner lock. `503 content_busy`: a lock could not be had within 3 seconds, nothing is written, and the same call can be
> repeated. A module without a published active version still answers `409 module_version_unavailable`, before the other
> checks.

> **#1140 stage 1 (2.154.0):** the module version a participant gets is decided in one place
> (`participantModuleVersion.ts`). `GET /api/modules`, `GET /api/modules/:moduleId` and
> `GET /api/modules/:moduleId/active-version` accept `?courseId=<id>`, and `POST /api/submissions` accepts `courseId`: the
> course the module was opened from. When the caller has access to that course and it contains the module, the course
> decides which major version is shown. Omitted, unknown, no access, or the module is not in it: the fallback applies (the
> highest major version among the courses the caller has the module in; without any course, the module's newest). On the
> `GET` routes a `courseId` that is empty or longer than 64 characters counts as omitted; `POST /api/submissions` answers
> `400 validation_error` for it. In the
> participant-facing answers `activeVersion` therefore means "the version you get", and that id is what `moduleVersionId`
> must carry. A course shows the module's newest version until it has pinned a major version; nothing pins one yet, so
> every answer is the same as before. Author-facing reads (`?adminFacing=true`) always get the module's newest.

> **#475 (v2.8.0):** `POST /api/submissions` accepts an optional `processSignals` object —
> `{ declaration?: "none"|"ideas"|"improve"|"autonomous", declarationText?: string, insistedAfterPrompt?: boolean }`
> — the participant's AI-use declaration. Stored on `Submission.processSignalsJson` (aggregate-only; no
> keystroke/paste telemetry). Only routes to review (never fails), and only when `aiInfluence` is enabled
> + live for the module. `GET /participant/config` returns `aiInfluence: { enabled, shadowMode }` that
> gates the client declaration UI (dormant by default).

---

## Courses (participant)

All routes use the `courses` capability: PARTICIPANT, SUBJECT_MATTER_OWNER, ADMINISTRATOR, APPEAL_HANDLER, REPORT_READER, REVIEWER.

| Method | Route | Description |
|---|---|---|
| `GET` | `/api/courses` | Published courses with progress. `progress.total` counts **all elements** (modules + learning sections); `completed` = passed modules + read sections. 2.102.0: each course has `themes: [{ id, name }]`, and the response has `themes` — every theme the participant has a course in, alphabetical in the participant's language. |
| `GET` | `/api/courses/completions` | **#934 (2.133.0):** the backlog sweep issues under the locks, one short transaction per course, and only for a course that looks like it lacks a certificate. If someone holds the content lock, the sweep stops for this request: the answer is still `200` with what exists, and the certificate comes next time. The user's course completions / certificates. **#934 (2.128.0):** a certificate applies to its major version, so a course can have one per major version. Each item carries `versionMajor`, `versionMinor` and `current` (`true` when the certificate is for the course's current major version). Only a `current` certificate makes the course completed; an older one is shown as «Certificate, version N». |
| `GET` | `/api/courses/completions/:certificateId` | A single completion by certificate ID, for the printable certificate view (#550). Owner-scoped — `404` for another user's certificate. Returns `certificateId`, `courseId`, `courseTitle` (localized), `certificationLevel`, `completedAt`, `participantName`, `moduleCount`, and (#934, 2.128.0) `versionMajor`, `versionMinor`, `current`. The certificate view shows the version from major version 2. |
| `GET` | `/api/courses/:courseId` | Course detail. Returns `modules[]` (legacy) and `items[]` — the ordered mixed module/section sequence; SECTION items carry a `read` flag (#491/#492). **#958:** SECTION items the participant cannot open (archived, or no active version) are **omitted entirely** — `available` is therefore always `true` on sections. MODULE items are all present, each carrying **two** independent flags. **#996: `available` and `required` are not the same question, and conflating them is a dead end.** `available:false` means the participant cannot open it right now. `required:false` means the certificate gate does not ask for it. An **unpublished** module is `available:false, required:true` — temporarily down, still counted. An **archived** module is `available:false, required:false` — taken out of circulation. A client that infers the second from the first will offer "Finish course" on a course the server will not certify: the click records the read and nothing happens. See `doc/DECISIONS.md` and `FEATURE_SURFACE_MAP` §25. |
| `GET` | `/api/courses/:courseId/sections/:sectionId` | **#934 (2.133.0):** also `sectionVersionId`, the version the text came from; send it back with `POST …/read`. Sanitised HTML + title of a learning section in the participant's locale. Validates the section belongs to the published course (#491). **#1163 (2.166.0):** the title is the **published version's** (`CourseSectionVersion.title`), like the text — never the author's working title; the same in `items[].title` of `GET /api/courses/:courseId`. A version without a title (written by old code during the rollout) falls back to the section's title. |
| `POST` | `/api/courses/:courseId/sections/:sectionId/read` | Mark a section as read (idempotent). `204` on success (#492). **#934 (2.133.0):** body `{ sectionVersionId }`, the `sectionVersionId` the `GET` above returned. No longer the active version: `409 section_version_changed`. Missing, empty or `null`: `409 client_outdated`. Any other type: `400 validation_error`. Nothing is written in any of these cases. Membership and version are checked under the content lock (shared) and the learner lock, so a section taken out of the course while the call waited gives `404`. `503 content_busy`: a lock could not be had within 3 seconds, nothing is written, and the same call can be repeated. **#1156:** the read counts in every course with the section that the participant can see (progress, `read` in the course detail, the course report, certificates). The certificate for this course is checked in the same transaction; when the read is new or gets a new timestamp, an outbox event `section_read_completion_check` checks the other courses after commit. Response unchanged. |
| `GET` | `/api/courses/enrollments` | The user's own active enrollments (assigned courses) with `dueAt` + derived `status` (ASSIGNED/IN_PROGRESS/OVERDUE/COMPLETED) (#496/EN-2). **2.181.5 (#1192):** a class entry's `dueAt` is the earliest deadline from ACTIVE classes; an archived class gives no deadline (a started course only from archived classes has `dueAt: null`). **2.181.8 (#1192 point 2):** one rule for the deadline on every surface (`effectiveDeadline`): an assignment to the person (INDIVIDUAL/DEPARTMENT) wins even without a deadline; a SELF enrolment does not hide the class deadline (the row keeps `source: "SELF"`, `dueAt` is the class deadline); otherwise the earliest from active classes. A certificate for an OLDER major version is `COMPLETED` unless the deadline was set after the course's current major version was published (`dueSetAt`, `isCertifiedForDeadline`); then the status follows progress (`ASSIGNED`/`IN_PROGRESS`/`OVERDUE`). **#1156:** «started» (`IN_PROGRESS`) also counts a section read in another course with the section, when the participant sees this course (the same rule as progress in «Mine kurs»); `COMPLETED` follows the certificate, which a read elsewhere can now issue. The same status is used by the cohort status and the admin enrolment list. |
| `POST` | `/api/courses/:courseId/enroll` | Self-enrol on an **OPEN** course (source=SELF). `204`; `400` if the course is RESTRICTED (#496/EN-2). |

`GET /api/courses` hides **RESTRICTED** courses from users without an active enrollment; OPEN courses are visible to everyone (#496/EN-2).

`GET /api/courses` returns the courses in the order the participant sees them (#1093): courses with a `sortOrder` first, ascending, then the rest alphabetically by the title in the request locale (`Intl.Collator`, numeric, case-insensitive). Each item carries `sortOrder` (integer or `null`). The client only partitions into ongoing and completed; it never re-sorts.

`GET /api/courses/:courseId` also returns `discussionsEnabled` (course master toggle) and, per `items[]` element, `courseItemId` + `discussionsEnabled` — used by the discussion panel (#495).

---

## Discussions / Q&A (#495)

Threads hang on the course (course-level board, `courseItemId` absent) or on a specific `CourseItem` (per section/module). Mounted under the course path so access reuses "has access to the published course": read/write require published-course access (OPEN to all, RESTRICTED to enrolled/class-assigned); SMO/ADMIN always, and the course's owners (`ContentOwner`) whatever their role (#1216, 2.233.0). That access covers the discussion only: `GET /api/courses/:courseId` still answers 404 without an assignment. Moderation (pin/lock/delete others') requires SMO/ADMIN; accepting an answer requires the asker or a moderator. Writing is blocked when `discussionsEnabled` is off for the course/item or the thread is `LOCKED`. Posts are **soft-deleted** (never hard-deleted). UGC is single-language plain text, returned as server-sanitised `bodyHtml` rendered with a **strict** allowlist (no iframe/raw HTML/images). All write routes use `discussionWriteLimiter` (30/min).

| Method | Route | Role | Description |
|---|---|---|---|
| `GET` | `/api/courses/:courseId/discussions?itemId=` | participant+ | List threads (course-level when `itemId` absent), pinned first then latest activity |
| `POST` | `/api/courses/:courseId/discussions` | participant+ | Create thread (`kind`, `title`, `bodyMarkdown`, optional `courseItemId`) |
| `GET` | `/api/courses/:courseId/discussions/:threadId` | participant+ | Thread + flat reply list: `{ thread, course: { id, title, discussionsEnabled } }`, `title` in the request locale (`course` since 2.233.0) |
| `PATCH` | `/api/courses/:courseId/discussions/:threadId` | author / SMO | Edit own (`title`/`bodyMarkdown`); moderate (`pinned`, `lock`); accept answer (`acceptedReplyId`, asker/SMO) |
| `DELETE` | `/api/courses/:courseId/discussions/:threadId` | author / SMO | Soft-delete thread. `204` |
| `POST` | `/api/courses/:courseId/discussions/:threadId/replies` | participant+ | Reply (auto-subscribes the author) |
| `PATCH` | `/api/courses/:courseId/discussions/:threadId/replies/:replyId` | author | Edit own reply |
| `DELETE` | `/api/courses/:courseId/discussions/:threadId/replies/:replyId` | author / SMO | Soft-delete reply. `204` |
| `PUT` | `/api/courses/:courseId/discussions/:threadId/subscription` | participant+ | Subscribe to the thread (idempotent) |
| `DELETE` | `/api/courses/:courseId/discussions/:threadId/subscription` | participant+ | Unsubscribe |

The course master toggle is set via the admin course API: `POST`/`PUT /api/admin/content/courses[/:courseId]` accept `discussionsEnabled` (boolean, default `true`); the admin course detail returns it.

**#1140 etappe 4b (2.214.0) — `updateExisting` writes to the course's draft; another author's item is cloned.** This replaces the
parts of the #1095 paragraph below about what `updateExisting` does to a **published** course, about replacing unowned items, and
about `replaceExisting` for courses; and the 4a bullet about `409 course_has_draft`.
- **The file must be made from what the course is now** (product owner 2026-12-12): the course's draft (`origin.draft.id` and
  `.revision` match the stored draft), or the course without a draft (`origin.draft === null` and `origin.contentRevision` matches).
  Otherwise **`409 import_course_changed`**, nothing written: export again. Checked before the item plan, so it is the answer also
  when the list differs. A file without these two fields on a **published** course: `409 import_course_changed`, or **`409
  import_skill_outdated`** when `provenance.producer` is `agent_authoring` (a skill from before 4d drops the fields). On an
  unpublished course a file without the fields is accepted as before.
- **Published course:** the file's title, description, level, `sortOrder` and item list are written to the **draft** (created if
  there is none, otherwise replaced; `CourseDraft.source` = `import`), with the same writer and checks as `PUT …/draft`. Visibility,
  themes and the course discussion toggle stay as in the draft (or as published). The course row, its version and its item list are
  **not** touched; nothing changes for participants until `POST …/draft/publish`. No course version is raised by the import.
  Per-item `discussionsEnabled` and `shownMajor` («Ta i bruk») are taken from the draft/course by id, not from the file. The `201`
  adds `draft: { id, revision }`. A tab that had the draft open gets `409 course_draft_changed` on its next save.
- **New items** (no `origin`) are created unpublished and placed in the list where the file has them — also a new module in a
  published course (it goes out as 1.0 with the course's «Publiser»). `summary.unplacedModuleIds` is gone from the response (2.217.0).
- **An item the caller does not own, changed by the file, is cloned** (decisions 1, 3 and 4): a new unpublished module/section
  with the file's content, `copiedFromId` = the original, owned by the caller and the course's current owners, takes the original's
  place in the list. The original is untouched: not archived, no reads copied, no snapshots rewritten; what participants did in the
  original does not count for the clone. Listed in `summary.clonedIds: [{ type, originalId, cloneId }]`.
  `summary.replacedUnownedIds` is gone from the response (2.217.0); `keptUnownedIds[].reason` is only `unchanged`. `replacement_not_publishable` is gone.
  A second round by any course owner gives the clone a new version, not a new
  clone. Administrators own everything: no clones.
- **Unpublished course:** written straight to the course as before (minor version on a course that has been out), with the same
  clone rule. With a draft left over from before it was unpublished: `409 course_has_draft`.
- **`replaceExisting` is removed for courses:** `400 import_mode_unsupported`. Module and section import keep it.

**#1140 etappe 4a (2.213.0) — what a course export carries, and when a file is out of date.** This replaces the parts of the
#1095 paragraph below that say the export carries the newest version and that a file is stale when an item has a newer version.
- A course with a draft (`CourseDraft`) is exported **from the draft**: its item list, order, «Ta i bruk» (`shownMajor`) and fields,
  merged with the course where the draft leaves a field out (the same merge as the course builder, `courseEditionFields`).
- Each module carries **the version the course shows or sends out** (`findCourseModuleExportVersions`): on the course's line (the
  major version it shows, after «Ta i bruk» in the draft), the newest version — also an unpublished draft — when the caller can
  manage the module (administrators manage everything); otherwise the version the course shows on that line. Another author's
  unpublished draft no longer travels, and a course on an older major version gets that line's version. A module that was never
  published carries its newest version, as before. Sections carry their newest version, as before.
- `course.course.origin` adds `contentRevision` (the course's counter) and `draft: { id, revision } | null`. Optional; not read by
  the import yet (2.213.0).
- `updateExisting` on a course with a draft answers `409 course_has_draft` before anything else, also when the file came from the
  draft.
- **Stale file, one rule:** a module is stale when the export *now*, for the caller importing, would carry a different version than
  the file's `origin.versionNo` → `400 origin_stale` (`details.currentVersionNo` is that version's number). «Unchanged» is compared
  against the same version. Sections keep the old rule (newer than the file). A file exported by someone else (e.g. an administrator,
  whose file carries the owner's draft) can therefore be stale for the importer.
- A module the caller owns, that the file changed, and that the course shows an older major version of → **`400
  import_module_older_line`** (`details: { type, id, title }`), nothing written. Adopt the newest in the course builder, export again.
  **#1140 etappe 5c (2.219.0):** the same for sections. A course that stands on an older major version of a section is exported
  with the version the course shows (not the newest, and not a draft above it), and the import compares with that version. An
  own section the file changed on an older line: **`400 import_section_older_line`** (`details: { type, id, title }`).

> **Superseded for published courses and for other authors' items by #1140 etappe 4a–4c (2.213.0–2.215.0), described above:** `summary.unplacedModuleIds` and `summary.replacedUnownedIds`, named below, are **no longer in the response** (4e, 2.217.0); the file goes to the course's draft, a new module is placed where the file has it, another author's changed item is cloned (not replaced by a published copy, nothing is archived), `replaceExisting` is gone for courses, and the stale check compares with the version the export would give now. The paragraph below is kept for the history of `updateExisting` and still describes an unpublished course.

**Updating a course from its own export (#1095):** a course export now carries `course.course.origin` (`courseId`, `exportedAt`) and `origin` on every item (`sectionId` or `moduleId`, plus `versionNo` = the number of the version the file carries, which is the newest one — also an unpublished draft — for sections and modules alike; a course export therefore carries drafts, and a `createNew` import of such a file lands the module unpublished and holds the course back as a draft, reported as `heldBackByTranslationGate: true`). `POST /api/admin/content/courses/import` with `mode: "updateExisting"` and `targetId` lays a new **unpublished** version on every item the file recognises, creates items without `origin` as drafts (a new section is placed in the course; a new module is placed only when the course is unpublished — in a published course it stays in the module library and is listed in `summary.unplacedModuleIds`), takes items the file does not list out of the course (not deleted), reorders to the file, and updates the course's own fields. Nothing is published; the course keeps its id, publish state, class assignments and participant progress. Rejected before anything is written: a file exported from another course, or naming an item the course does not have (`400 { error: "origin_mismatch" }`); an item that has a newer version than the file's `origin.versionNo` (`400 { error: "origin_stale", details: { type, id, exportedVersionNo, currentVersionNo } }` ); the caller not owning the course (`403`, checked on `targetId`); `import_target_required` without `targetId`. An item the caller does not own (#903) is **replaced** (2.88.1, product decision 2026-10-12): a new section/module owned by the caller takes its place, with v1 = a published copy of the live version (participants see no change) and v2 = the file's content, unpublished; the old item is taken out of the course and archived when no other course uses it; section reads are copied to the new section, assessments stay on the old module. Listed in `summary.replacedUnownedIds: [{ type, oldId, newId, oldArchived }]`. Only items the file actually changed are replaced; an unowned item the file left unchanged, or whose live version does not pass today's publish gate, stays as it is and is listed in `summary.keptUnownedIds: [{ type, id, reason: "unchanged" | "not_publishable" }]`. The stale check runs before the ownership check, so an unowned item edited after the export also rejects the file. Administrators bypass ownership. The `201` response adds `summary: { updatedSections, updatedModules, createdSections, createdModules, removedSections, removedModules, unplacedModuleIds, replacedUnownedIds, keptUnownedIds, unchangedIds }`. An item the caller owns that the file did not change (section: title, body and assets — the title counts since #1163, 2.166.0, also for unowned sections; module version) gets no new version and is listed in `unchangedIds`. Audit: `course_imported` on the course plus `section_imported` / `module_imported` per item with `mode: "updateExisting"`. **#934 (2.129.0):** on a course that has been published, an update raises the **minor** version once — when the order or the items change, or the title or description changes. It never adds required content to a published course (new modules stay drafts outside it, new versions are laid ready and go out with the course's «Publiser», `POST …/draft/publish`, since 2.208.0), so it does not ask. `replaceExisting` on a course where someone holds a certificate for the current major version requires `version: "minor" | "major"` (product owner 2026-11-02) — without it **`400 course_version_required`** (`details.certificateHolders`) and nothing is written; without certificate holders it behaves as before (minor). A file that omits the description leaves it, and is no change. **#934 (2.132.0):** `replaceExisting` with `version: "major"` takes `confirmEmailRecipients` — over 200 recipients (`majorEmailRecipients` in the course detail) the import is otherwise rejected with **`409 major_email_confirm_required`** and nothing is written.

The same endpoints accept `sortOrder` (#1093): an integer 0–9999 places the course first in «Mine kurs», `null` clears it (alphabetical, the default); omitting the field leaves the stored value. The admin course detail returns `sortOrder`, and the course export/import envelope carries it as an optional field (`course.course.sortOrder`), so files from before 2.87.0 import unchanged.

> **#923 (v2.20.0) — item-level discussion has no UI any more, but the API is unchanged.** The
> participant section reader no longer mounts a board, and the SMO course editor no longer shows the
> per-item «Diskusjon» checkbox; the course-level board is the only entry point. The routes above
> still accept `itemId`/`courseItemId`, still enforce `CourseItem.discussionsEnabled`, and existing
> item-level threads are **untouched in the database** (no migration) — the product owner wants to
> verify the row count in production before anything is decided about them. See
> `doc/FEATURE_SURFACE_MAP.md` § 16 for the full surface list and the pre-deploy checklist.

---

## Manual Review

| Method | Route | Role(s) |
|---|---|---|
| `GET` | `/api/reviews` | ADMINISTRATOR, REVIEWER |
| `GET` | `/api/reviews/:reviewId` | ADMINISTRATOR, REVIEWER |
| `POST` | `/api/reviews/:reviewId/claim` | ADMINISTRATOR, REVIEWER |
| `POST` | `/api/reviews/:reviewId/override` | ADMINISTRATOR, REVIEWER |

### One reason per decision (#1206, 2.227.0)

`POST /api/reviews/:reviewId/override` and `POST /api/appeals/:appealId/resolve` take `{ passFailTotal: boolean, decisionReason: string }`. `decisionReason` is at least 5 characters after trimming, and is shown to the participant on the results page and, for appeals, in the e-mail. The former `overrideReason` / `resolutionNote` are accepted and ignored.

In responses, those two fields hold only notes from cases resolved before 2.227.0, or `superseded_by_submission:<id>`, or (reviews only) `superseded_by_appeal:<appealId>`. Read the reason from the decision of type `MANUAL_OVERRIDE` / `APPEAL_RESOLUTION` whose `finalisedAt` equals the case's `reviewedAt` / `resolvedAt`.

### Resolving an appeal closes the review (#1218, 2.231.0)

`POST /api/appeals/:appealId/resolve` also closes an open manual review of the same submission (`reviewStatus: "SUPERSEDED"`). After that, `claim` and `override` on the review return `409 review_closed_by_appeal`, and nothing is saved. A review that is closed for another reason returns `409 review_already_resolved`, as before.

### `submission.module` i køsvaret (#1027)

Gjelder både `/api/reviews` og `/api/appeals`.

- `title` — **ferdig lokalisert streng** på leserens språk (`x-locale`), ikke lagringsformatet.
  Klienten skal vise den som den er, ikke tolke den.
- `titleSearch` — **alle språkvariantene** av tittelen, som en liste.

⚠️ `titleSearch` finnes fordi køsøket før gikk over den rå JSON-strengen og derfor traff på tvers
av alle språk. Det var utilsiktet, men nyttig: en behandler fant saken uansett hvilket språk
tittelen ble skrevet på. Da #1022 begynte å lokalisere `title`, ble søket smalere uten at noen la
merke til det.

Et klientsidefilter som søker i køen **skal ta med `titleSearch`**, ellers blir søket smalere enn
det var før serveren lokaliserte.

---

## Appeals

| Method | Route | Role(s) |
|---|---|---|
| `GET` | `/api/appeals` | ADMINISTRATOR, APPEAL_HANDLER |
| `GET` | `/api/appeals/:appealId` | ADMINISTRATOR, APPEAL_HANDLER |
| `POST` | `/api/appeals/:appealId/claim` | ADMINISTRATOR, APPEAL_HANDLER |
| `POST` | `/api/appeals/:appealId/resolve` | ADMINISTRATOR, APPEAL_HANDLER |

The body of `resolve` is described under «One reason per decision» in Manual Review.

---

## Calibration

| Method | Route | Role(s) |
|---|---|---|
| `GET` | `/api/calibration/workspace?moduleId=<id>&status=<csv>&moduleVersionId=<id>&dateFrom=<ISO>&dateTo=<ISO>&limit=<n>` | Runtime-configurable via `calibrationWorkspace.accessRoles` in `/participant/config` (default SUBJECT_MATTER_OWNER, ADMINISTRATOR) |
| `POST` | `/api/calibration/workspace/publish-thresholds` | SUBJECT_MATTER_OWNER, ADMINISTRATOR |

---

## Reporting

| Method | Route | Role(s) |
|---|---|---|
| `GET` | `/api/reports/completion` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/reports/pass-rates` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/reports/manual-review-queue` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/reports/appeals` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/reports/mcq-quality` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/reports/recertification` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/reports/analytics/semantic-model` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/reports/analytics/trends?granularity=<day\|week\|month>` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/reports/analytics/cohorts?cohortBy=<month\|department>` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/reports/analytics/data-quality` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/reports/export?type=<report>&format=csv` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |

`completion` and `pass-rates` count **people, not attempts** (2.95.0): each participant once per module,
by their latest submission. `totalSubmissions`, `completedSubmissions`, `underReviewSubmissions`,
`passCount`, `failCount` and `decisionCount` are people; `completion` rows and totals also carry
`attempts` (every submission, including retaken ones). `status` filters apply to the person's outcome (from 2.181.7: a current pass counts as COMPLETED even with a newer attempt under review; otherwise the latest
submission).

**2.181.7 (#1192 point 1):** the outcome per person is the module **standing** (`ModulePass`, `findModuleStanding`), the same
rule as courses. A current pass counts as passed/completed whatever later attempts gave; a pass only on an older major version
of the module is `NEEDS_NEW_VERSION` («Må ta ny versjon») in `completion/details` and `module-learners`, counted in the new
`revisedCount` in `pass-rates` (not in `decisionCount`, not in the pass rate) and as neither completed nor under review in
`completion`. Without any pass, the latest submission decides as before. The date window still selects people with a
submission in the period; the outcome is their standing now. With `courseId`, the course's requirement
(`CourseModuleRequirement.minModuleMajor`) decides instead of the module's newest major. `completion/details` and
`module-learners` totals add `needsNewVersion`.

## Cohort status (#498)

Teacher/SMO dashboard: enrollment status counts over a course's effective audience (individual
enrolments + class-assigned members), evaluated at read time.

| Method | Route | Roles |
|---|---|---|
| `GET` | `/api/cohort-status/courses` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |
| `GET` | `/api/cohort-status/course/:courseId` | ADMINISTRATOR, REPORT_READER, SUBJECT_MATTER_OWNER |

`GET /course/:courseId` returns `{ courseId, total, counts, byClass, generatedAt, coursePublished,
courseArchived }`.

### Activity (#1099)

Activity across all courses: reads, submitted attempts, passed modules (settled submission whose
latest decision passed, the same rule as the other reports) and completed courses. Participants are
users who have done something (read, submitted, completed) and have not left or been anonymised (product owner 2026-10-17). Nobody appears as «not started». Days and weeks are Europe/Oslo
calendar dates.

| Method | Route | Roles |
|---|---|---|
| `GET` | `/api/reports/activity?period=4\|12\|all&grain=day\|week&department=…` | ADMINISTRATOR (report readers get 403 from 2.128.0) |
| `GET` | `/api/reports/activity/users/:userId/recent` | ADMINISTRATOR (report readers get 403 from 2.128.0) |

`GET /activity` returns `{ generatedAt, period, grain, department, range, departments, population,
kpis, buckets, people }`. `/recent` returns the latest events with titles in the reader's locale, and
404 for anyone who is not among the report's participants. #1156: a `read` event's `courseTitle` is `null` when the course it was
read in has been deleted (the read stays and counts in the other courses with the section).

**#967 — reminders and this dashboard treat an unreachable course in opposite ways, deliberately.**
The reminder schedule **suppresses** due-date mail for a course that is unpublished or archived (the
participant cannot open it, so the mail asks for something they cannot do) and counts each suppression
as `skippedCourseUnavailable`. This dashboard does the opposite: it never filters the audience — that
would empty the screen for a teacher who explicitly asked about *this* course — and reports
`coursePublished` / `courseArchived` instead. The course list includes unreachable courses for the
same reason, flagged rather than hidden. (2.202.0: the Status page shows only published, non-archived courses until the
viewer ticks «Vis også upubliserte og arkiverte kurs»; the API still returns all of them.)

The distinction is who is asking: a reminder is an action aimed at a participant who cannot act on it;
a dashboard is a question from a teacher who deserves an honest answer.

### #989 — recertification removed

`POST /api/reports/recertification/reminders/run` is **gone** (404). Modules no longer expire, so
there is nothing to remind anyone to renew. Course due-date reminders are a separate mechanism and
are unaffected (`CourseReminderMonitor`).

`GET /api/reports/recertification` **remains** — the URL keeps its historical name, but the response
now reports stored certification state instead of a derived expiry state:

| | Before | After |
|---|---|---|
| `reportType` | `recertification-status` | `certification-status` |
| `rows[].status` | `ACTIVE` \| `DUE_SOON` \| `DUE` \| `EXPIRED` \| `NOT_CERTIFIED` | `ACTIVE` \| `NOT_CERTIFIED` |
| `rows[]` expiry fields | `expiryDate`, `recertificationDueDate`, `daysUntilDue`, `daysUntilExpiry` | removed |
| `totals` | one count per lifecycle value | `certificationCount`, `ACTIVE`, `NOT_CERTIFIED` |

Before 2.181.7, historical rows still holding `DUE_SOON`/`DUE`/`EXPIRED` were reported as `ACTIVE` — they counted as
passed before and still do. **2.181.7 (#1192 point 1):** `CertificationStatus` is only the population; `status` comes from the
module standing (`ModulePass`): a current pass → `ACTIVE`, a pass only on an older major version → `SUPERSEDED`, no pass →
`NOT_CERTIFIED` (also a pass overturned on appeal, which used to stay `ACTIVE`). **2.181.8:** `passedAt` follows the status: the latest current pass for `ACTIVE`, the latest pass for `SUPERSEDED`, `null` for `NOT_CERTIFIED` (it used to come from the `CertificationStatus` row). `?status=` filtering accepts the two remaining values. The CSV export
token is unchanged (`/api/reports/export?type=recertification`).

---

## Admin Content

| Method | Route | Role(s) |
|---|---|---|
| `GET` | `/api/admin/content/modules` | ADMINISTRATOR, SUBJECT_MATTER_OWNER |
| `POST` | `/api/admin/content/modules` | ADMINISTRATOR, SUBJECT_MATTER_OWNER |
| `POST` | `/api/admin/content/modules/:moduleId/rubric-versions` | ADMINISTRATOR, SUBJECT_MATTER_OWNER |
| `POST` | `/api/admin/content/modules/:moduleId/prompt-template-versions` | ADMINISTRATOR, SUBJECT_MATTER_OWNER |
| `POST` | `/api/admin/content/modules/:moduleId/benchmark-example-versions` | ADMINISTRATOR, SUBJECT_MATTER_OWNER. #1151: owner of the module or ADMINISTRATOR (`403 content_ownership`; before, any SMO could write here) |
| `POST` | `/api/admin/content/modules/:moduleId/mcq-set-versions` | ADMINISTRATOR, SUBJECT_MATTER_OWNER |
| `POST` | `/api/admin/content/modules/:moduleId/module-versions` | ADMINISTRATOR, SUBJECT_MATTER_OWNER |
| `POST` | `/api/admin/content/modules/:moduleId/module-versions/:moduleVersionId/publish` | ADMINISTRATOR, SUBJECT_MATTER_OWNER |
| `POST` | `/api/admin/content/modules/:moduleId/module-versions/:moduleVersionId/restore` | ADMINISTRATOR, or an **owner of this module** |
| `GET` | `/api/admin/content/modules/:moduleId/module-versions/:moduleVersionId/publish-preview-versioned` | ADMINISTRATOR, or an **owner of this module** (#934, 2.135.0) |
| `POST` | `/api/admin/content/modules/:moduleId/module-versions/:moduleVersionId/publish-versioned` | ADMINISTRATOR, or an **owner of this module** (#934, 2.135.0) |

#### Module publish and the courses (#934 slice 5a-3, 2.135.0; per course until 2.206.0)

From 2.135.0 to 2.206.0 the module page chose a minor or major version per course (`courseVersions`, `expectedCourseIds`, a per-course list in the preview). Since 2.207.0 (#1140 stage 3a, below) a module version no longer decides for courses; the description of the per-course contract was removed in 2.211.0 (#1140 3d). `409 module_versioning_not_active` is never returned since 2026-11-08. Not reachable with an agent token. See `doc/DESIGN_934.md`, «5a-3» and «Den gamle regelen fjernet».

All of it runs in one transaction under the exclusive content lock; a rejection writes nothing. `409 module_version_number_fixed`, `409 module_version_outdated` and `422 publish_blocked_by_validation` as on `…/publish`. `POST …/publish` with `supersedesEarlierPasses: true` is **`409 client_outdated`** and nothing is written; `false` or omitted is a minor version in every course, as before. (Until 2026-11-08 the old #997 path, which set `SUPERSEDED` and e-mailed everyone who had passed, ran when the switch was off. It is removed.)

#### The turn: a module version no longer decides for courses (#1140 stage 3a, 2.207.0)

Replaced the per-course answers for the module's own publish. Plan: `doc/design/PLAN_1140_E3.md`, items 1 and 2.

- **`POST …/publish-versioned`** takes only `{ "moduleVersion": "minor" | "major" }`. The schema is strict: any other field is `400 validation_error` (`issues[0].code` `unrecognized_keys`), nothing written. That includes the old per-course fields (`courseVersions`, `expectedCourseIds`, `confirmEmailRecipients`); from 2.207.0 to 2.211.x they were `409 client_outdated`, and they were removed from the schema in 2.212.0 (#1140 3e). No client has sent them since 2.207.0.
  - `minor`: the version goes to the courses **on the module's line**: a course whose shown major (`CourseModuleRequirement.shownModuleMajor`) equals the new version's major, or that has no requirement row for the module (it follows the newest). The field is required from 2.212.0, so an empty field no longer exists. Each of those gets a minor course version (`applyMinorVersionToCoursesContaining`, the one path). A course on an older major gets no course version and its participants keep seeing their version.
  - `major`: **no course changes**: no course version, no raised requirement. Response `courses: []`. The first publish of a module (it becomes 1.0) counts as minor for the courses.
  - Publishing the version that is already active writes nothing (`courses: []`).
  - Response unchanged: `{ moduleVersion, courses: [{ courseId, version }], validationWarnings }`.
- **`409 module_version_older_minor`** (`details: { version, newest }`) from `…/publish-versioned` and `…/publish`: the version has a number, and a higher minor of the same major exists. An older minor is not put live again; restore it (`…/module-versions/:id/restore`) and publish the new copy. Nothing written. Re-sending the active version is not refused. An older major is still `409 module_version_outdated`.
- **`GET …/publish-preview-versioned`** adds `coursesWithModule` (every course holding the module, also unpublished and archived) and `coursesOnLine` (those on the line of the newest major). The page shows the dialog when the preview has `moduleVersion` and `coursesWithModule`. The old per-course list `courses` (always `[]` from 2.207.0, for tabs from before 3a) is no longer sent from 2.212.0 (#1140 3e).
- **The page:** the dialog has only the module's choice and one sentence on the consequence («Går til N kurs.» / «Ingen kurs endres. Kursene med modulen viser at den nye versjonen finnes, og eierne kan ta den i bruk.»). It always asks when the module is in a course, also when no one has passed (decision 4).
- **#1204 (2.227.0): course owners get no e-mail about a new major of a module.** The badge in the course list (`newerModuleMajors`) and on the module's row (`shownMajor`/`newestMajor`) is the notice, as for sections. `coursesNotified` (2.210.0–2.226.0) is no longer sent on `GET …/publish-preview-versioned`. The table `ModuleMajorNotice` and the outbox type `module_major_notice` were removed in 2.228.0.
- `PUT /api/admin/content/courses/:id/items`, «Dupliser kurs», «Publiser nye versjoner» and «Publiser kurs» are unchanged on the wire. Underneath, every row they create sets `shownModuleMajor` (the course's own major when a course is duplicated), and a major from «Publiser nye versjoner» raises it in the same write as the requirement. («Publiser nye versjoner» answers `409 client_outdated` from 2.208.0; its routes were removed in 2.211.0.)
- **Migration** `20261204120000_course_module_shown_major_fill` (additive, idempotent): a requirement row for every module in a course that had none, and `shownModuleMajor` filled where empty with the active version's major (or the one active before archiving, or the highest published), never below the requirement. (Its rollback, `SET "shownModuleMajor" = NULL`, no longer works after 2.212.0.)
- **Migration** `20261211120000_course_module_shown_major_required` (2.212.0, #1140 3e, contract step): the same fill again, then `shownModuleMajor` is `NOT NULL`, and the CHECK `CourseModuleRequirement_shown_not_below_min` is `"shownModuleMajor" >= "minModuleMajor"` (no `IS NULL OR`). Nothing on the wire changes. Must not reach an environment before 2.211.x runs on both web and worker (2.210.1 and older insert rows without the field). Code rollback to 2.211.x works; to 2.210.1 or older only after `ALTER COLUMN "shownModuleMajor" DROP NOT NULL`.

**`retention` on archived rows (#1152 skive 4b), additive, only on request.** `GET /api/admin/content/courses`, `GET /api/admin/content/modules/library` and `GET /api/admin/content/sections` take an optional query parameter **`includeRetention=1`** (`true` also works; anything else, or absent, means no). Without it the lists compute nothing extra and no row has `retention` (4b-2, 2.162.0 made the lists slow on stage: the client asks only when the author opens «Arkiverte»; the course builder's module picker and the Kvalitet page never ask). With it, `retention` is added to every **archived** row (never to an active one): `{ deletesAt: "YYYY-MM-DD" }` (the Oslo calendar date from which it can be deleted: six calendar months after the later of `archivedAt` and the environment's transition floor, the last day of the month when the day does not exist), `{ kept: { code, details } }` (`code` is exactly the error `DELETE` on the item would answer now: `course_has_completions`, `course_has_completed_without_certificate`, `course_requirement_unclear`, `course_has_pending_reviews`, `course_has_unfinished_submissions` (2.174.0), `module_has_submissions`, `module_has_certification`, `content_in_issued_certificate`, `content_in_legacy_certificate`, `content_in_archived_course`, `content_in_use`, `module_in_use`, `delete_blocked_by_course_draft`; `details` as in that error), or `{ unknown: true }` (the transition-floor row `archived_content_retention_floor` in `PlatformConfig` is missing or unreadable: no date is ever guessed). A module or section held back only by archived courses that can themselves be deleted shows the later of its own and those courses' dates (the deletion job removes courses first); held back by a course that is kept, it is `content_in_archived_course`. The answer is computed by the same checks as `DELETE` (`content/archivedRetention.ts`), without the learner locks: it is a forecast, and `DELETE` measures again.

**The module title and description belong to the version (#1177, 2.196.0–2.197.0).** `ModuleVersion.title`/`.description` hold the
text of each version; `Module.title` is the author's working title. Participant reads (`GET /api/modules`, `GET /api/modules/:id`,
`GET /api/courses/:id` `items[]`/`modules[]`, `GET /api/submissions/history`, `GET /api/me/stats`, and the emails about assessment,
manual review and appeals) return the text of the version the participant sees: the course-locked one (#1140), the active one, or for a
submission the version it was made on. A module without an active version shows its newest published version in the course detail.
Admin reports, the review and appeal queues, calibration and `GET /api/admin/platform/failed-assessments` show the newest published
version's title; the review and appeal workspaces show the submission's version. `?adminFacing=true` and the authoring routes keep the
working title. The module export (`…/export-package`) writes the exported version's text as `module.title`/`module.description`; the
publish gates check the text of the version being published. «Oppdater kurs» counts a changed module title or description (present in the
file) as a change for the author's own module. `activeVersion` in participant responses no longer carries the raw version text.
From 2.198.0 (#1177 slice 3) a save (`POST …/modules/:id/versions`) and `PATCH …/modules/:id/title` write the DRAFT: participants keep
the published name until someone publishes. `PATCH …/title` answers `{ module, draft }` with `draft` = `"updated"` (the unpublished
newest version got the name), `"created"` (a new unpublished copy of the newest) or `null` (no versions). Both accept the optional
`expectedVersionNo` (the newest `versionNo` the tab or list row saw; library rows carry `latestVersionNo`) and `expectedTitle` (the
raw working title, `storedTitle` on library rows and on the module bundle); a mismatch is `409 module_changed` and nothing is written.
Without them the request saves as before (one rollout). Restoring `vN` sets the working title and description to `vN`'s.
`GET …/publish-preview-versioned` adds `textOnly`: when only the title or description differ from the active version, the publish
is always minor, also when `publish-versioned` is sent with `moduleVersion: "major"` and in «Publiser nye versjoner».
From 2.199.0 (#1177 slice 4) `POST …/modules/:id/versions` accepts `replaceText: true`: `title` and `description` are then the whole
map, and a locale missing from it is empty (a failed translation), instead of being merged with the stored text. Without the flag
they merge as before. Blank locale values are still rejected; `description: null` clears.

**«Forkast utkast» for modules and sections (#1179, 2.200.0).** `POST /api/admin/content/modules/:id/discard-draft` and
`POST /api/admin/content/sections/:id/discard-draft` (owner or administrator; not the agent token) delete the unpublished versions
above the published one and set the working title (and the module's description) back to the published version's. Participants see
no change. The body `{ expectedVersionNo, expectedTitle }` is required (the tab must have seen what it discards): `409
module_changed` / `section_changed` when something was saved since, or when there is nothing to discard (also a published,
non-active version above the active one, or a submission on an old unpublished row). `module_not_published` /
`section_not_published` without a published version; archived items are read-only. Modules answer
`{ moduleId, discardedVersionNos, keptVersionNo }`, sections `{ section }`. A discarded version number is never reused
(`discardedUpToVersionNo`). Lists, the module bundle and the section detail carry `discardable` (`{ keepsVersionNo }`, the bundle also
`versionNos`; `null` = nothing to discard); the client shows the action only then. Criteria, prompts, question sets and figures the draft
used are kept; rubric rows only the draft used are marked inactive, so «ensure rubric» returns the published version's. A course
update file that carries a discarded draft is rejected with `origin_discarded`.

**Copies remember their original (#1153, 2.195.0), additive.** `GET /api/admin/content/courses`, `GET /api/admin/content/modules/library`
and `GET /api/admin/content/sections`: each row has `copiedFrom: { id, title, archived } | null` (the item this one is a copy of; `title`
in the request locale; `null` when it is not a copy or the original was deleted) and `copyCount` (copies that are not archived). The
course detail (`GET …/courses/:id`, `course`), the section detail (`GET …/sections/:id`, `section`) and the module export
(`GET …/modules/:id/export`, `moduleExport`) add `copiedFrom` and `copies: [{ id, title, archived }]` (not archived). Module and section
export envelopes (`…/export-package`) carry `origin: { moduleId }` / `{ sectionId }`. The link is set only when a row is created: an
import with `createNew` whose `origin` exists in this installation (not with an agent token), «Dupliser kurs», and «Oppdater kurs» when it
replaces another author's item with a copy (in `updateExisting`, only that copy is linked; nothing else it writes is). `replaceExisting`
never sets it. An unknown id, or an id of another type, is ignored.

**«Used in courses» (#1149).** `GET /api/admin/content/modules/library`: `courses: [{ id, title }]` and `courseCount` are the **active** courses that contain the module; an archived course is not listed or counted. `POST …/modules/:moduleId/unpublish` and `…/archive` are blocked (`400 content_in_use`) only by active courses. #1150: `…/archive` is also blocked by a saved draft (#1140) of an active course whose item list includes the module (`400 content_in_course_draft`); `…/unpublish` is not.

**`GET /api/admin/content/modules/:moduleId/archive-preview` (#1168, 2.178.0).** What archiving the module would meet, so
the library can ask first (the course pattern, #1150). Read-only; same access as `POST …/archive` (module owner or
ADMINISTRATOR, **`403 content_ownership`** otherwise). Returns `{ moduleId, archived, published, uses: [{ courseId, title,
via: "course" | "draft" }] }`. `uses` comes from the **same** rule as the block in `POST …/archive` («used elsewhere»: active
courses and saved drafts of them, not archived courses), titles in the request's locale; empty means nothing holds the module
back. `published`: the module has a live version (archiving unpublishes it, I3). The archive re-checks under the content lock,
so a module added to a course in between is still refused there. `404 module_not_found`.

**`GET /api/admin/content/sections/:sectionId/archive-preview` (#1168, 2.179.0).** The same for a section, so the section
list and the section editor ask first (before: a browser confirm, then the refusal after «yes»). Same access as
`POST …/sections/:sectionId/archive` (owner or ADMINISTRATOR, `403 content_ownership`). Returns `{ sectionId, archived,
published, uses }`, `uses` as above from the same rule as the block in `POST …/archive`. `404 section_not_found`.

**Version numbers (2.136.0), additive; `versionNo` stands as before.** `GET /api/admin/content/modules/library`: `activeVersionMajor`, `activeVersionMinor` (`null` without an active version). `GET /api/modules` and `GET /api/modules/:moduleId`: `versionMajor`, `versionMinor` on `activeVersion`. `GET /api/admin/content/modules/:moduleId/export`: `versionMajor`, `versionMinor` on each of `versions.moduleVersions` (`null` for a version never published).

#### Restore an earlier module version (#896 S5)

`POST /api/admin/content/modules/:moduleId/module-versions/:moduleVersionId/restore` → **201**
`{ moduleVersion }`.

Copies the named version's content **forward** into a new version. It does not rewind the module:
versions created after the restored one stay in the history, so restoring the wrong one is itself
undoable. The new version is always a **draft**, even when the source was published — restoring
says "go back to this text", not "publish it". Component versions (rubric, prompt template, MCQ
set) are referenced, not copied.

Idempotent per `(moduleId, moduleVersionId)` with an `Idempotency-Key`, so a double-click does not
create two versions. **404** when the version does not exist or belongs to a different module;
**403** for a caller who does not own the module.

#### Localized text: complete, partial, or a bare string (#892 / #905 / #913)

Every localized field accepts three shapes, and they mean different things:

| Shape | Meaning |
|-------|---------|
| `{"en-GB": "…", "nb": "…", "nn": "…"}` | Translated into all three languages |
| `{"nb": "…", "en-GB": "…"}` (partial) | Translated into the listed languages, **genuinely missing** the others |
| `"…"` (bare string) | Written in one language, not translated yet. Read as `nb` |

The partial form is the important one. A translation that succeeds for one target language and
fails for another has to be expressible, or the client is forced to collapse the value back to the
source language and **discard the translation that succeeded** — which is what #892 and #905 were
about, and what #913 finished by extending the same contract to MCQ content (`mcqSet.title`,
`questions[].stem`, `questions[].options[]`, `questions[].correctAnswer`, `questions[].rationale`).

**Question types (#1077).** A question in an `mcqSet` (create, import, append, agent package) has an
optional `questionType`: `"single"` (default) with `correctAnswer`, or `"multiple"` («select all that
apply») with `correctAnswers` — one or more of `options`, distinct, and not all of them. Exports
write `questionType` and `correctAnswers` for `"multiple"` only; a `"single"` question is exported as
before. Participant endpoints:

- `GET /api/modules/:moduleId/mcq/start` returns `questionType` per question (never the answer key). It returns the
  submission's OPEN attempt when there is one (same `attemptId`, same questions; options are reshuffled on every call), so the
  participant page uses it to resume an attempt from its local draft (#1160). Definitive refusals have their own status since
  2.164.0 (they were 500 `internal_error`): `404 submission_not_found` (no such submission for this user and module) and
  `409 mcq_attempt_closed` (submitted, assessed or being processed). Any other failure is treated by the page as transient.
- `POST /api/modules/:moduleId/mcq/submit`: each response has `selectedAnswer` (one string) **or**
  `selectedAnswers` (array, for `"multiple"`). A `"multiple"` answer is correct only when the chosen
  options equal the correct ones; a choice that is not an option makes it wrong.
- `GET /api/submissions/:id/mcq-review` adds `questionType`, and for `"multiple"` `selectedAnswers`
  and `correctAnswers` (as option text in the reader's locale).
- `POST /api/admin/content/generate/mcq` and `.../generate/mcq/revise` (#1077 delivery 1b): a
  question in the response may carry `"questionType": "multiple"` and `correctAnswers` (option text,
  in option order); `correctAnswer` is then the first of them. Generation follows a plan the server
  draws per call — a random 10–50 % of the questions, in random positions, each with a random number
  of correct options from one to all; a response that does not follow it after one retry gets a
  warning in `validation.issues`. Revision keeps each question's type unless the instruction asks otherwise, and
  never returns more than half the set as `"multiple"` (or as many as the input already had).

**Fill in the missing word (#1077 delivery 3).** `"questionType": "fill"`: the stem has exactly one
blank (`___`) in every language, and `options` are the **accepted answers** (1–6, none twice) — there
is no `correctAnswers`; `correctAnswer` is the first answer. Participant endpoints:

- `GET /api/modules/:moduleId/mcq/start` returns `options: []` for a `"fill"` question — the accepted
  answers are the answer key and never leave the server before submission.
- `POST /api/modules/:moduleId/mcq/submit`: the response is `textAnswer` (what the participant wrote;
  empty is allowed and wrong). Correct when it equals an accepted answer in any of the question's
  languages, ignoring case, spaces and punctuation at the end, or is one character from an accepted
  answer of 7+ characters.
- `GET /api/submissions/:id/mcq-review` returns `acceptedAnswers` (in the reader's locale) and
  `options: []` for `"fill"`; `selectedAnswer` is what was written.
- Revision and localization keep the type and the blank; generation does not make `"fill"` questions yet.

**Example answer (#1124 del 2).** A free-text module version has an optional `modelAnswer`
(LocalizedText): a strong answer to the task, shown to the participant after assessment when the
version's `assessmentPolicy.practical.modelAnswerAfterAssessment` is `true` (off by default).

- `POST /api/admin/content/modules/:moduleId/versions` takes `modelAnswer`. **Omitted keeps the
  previous version's value** (a client that does not know the field must not erase it); `null` clears
  it. It is exported and imported with the module, translated by `generate/module-draft/localize`
  when sent, and part of the publish gate's translation check.
- `GET /api/submissions/:id/model-answer` → `{ enabled, modelAnswer, ownAnswer }`. The only way the
  example answer reaches a participant: `modelAnswer` is the text in the reader's locale when the
  policy is on **and** the submission has a decision, else `null`; `ownAnswer` is the submitted text,
  field by field. 404 when the submission is not the caller's. No other participant endpoint carries
  the field.

Two rules for clients:

- **Never write a source-language copy into a locale whose translation failed.** A copy is
  indistinguishable from a real translation, so the publish gate cannot see the gap and the wrong
  language reaches a participant.
- **Omit a locale rather than sending `""`.** An empty localized value is rejected; an absent
  locale is the supported way to say "not translated". The same holds for an optional field the
  content does not have (`rationale`, `description`): omit the key.

#### Module version numbers (#934 slice 5a-2)

`POST …/module-versions/:moduleVersionId/publish` and `POST /api/calibration/workspace/publish-thresholds` also return
`versionMajor` and `versionMinor`. The number is given once, the first time a version is published: 1.0, then a minor version
unless the version is published through `…/publish-versioned` with `moduleVersion: "major"` (`supersedesEarlierPasses: true` on this route is `409 client_outdated` since the per-course rule, see above). Two refusals, with nothing written:

- **409 `module_version_number_fixed`**: a major version for a version that already has a number.
- **409 `module_version_outdated`**: the version belongs to a lower major version than the module's highest.

#### Publish translation gate (#896 S4)

Publishing is blocked when a participant-facing field is missing one of the three locales
(`en-GB`, `nb`, `nn`). The response is **422 `publish_blocked_by_validation`**, and each gap is one
entry in `issues[]`:

```json
{
  "error": "publish_blocked_by_validation",
  "issues": [
    {
      "severity": "blocking",
      "code": "translation_incomplete",
      "message": "taskText: missing nn",
      "field": "taskText",
      "missingLocales": ["nn"]
    }
  ]
}
```

`field` and `missingLocales` are structured deliberately: the UI's "translate what is missing"
action reads them directly rather than parsing the message.

Gated fields — all of them **only when present**, since an absent optional field is not an
untranslated one:

| Field | Why it is gated |
|-------|-----------------|
| `title` | Shown in the module list and the workspace |
| `description` | Shown to participants in the module list — content, not setup |
| `taskText` | The scenario the participant answers (absent for `MCQ_ONLY`) |
| `assessorExpectedContent` | Feeds assessment; surfaces in feedback |
| `candidateTaskConstraints` | Shown to the participant with the task |
| `rubricCriteria` | #1217 (2.236.0): the assessment criteria the participant sees. **One** entry for all criteria, with every locale at least one visible criterion lacks. Hidden criteria, criteria with only a weight, and `MCQ_ONLY` modules are not gated |
| `mcq.question<N>` | Stem, options, correct answer and rationale of question N. For `MCQ_ONLY` the questions *are* the assessment. Reported per question rather than per option — one actionable line instead of eight |

A value stored as a plain string counts as translated only into the source locale (`nb`). That is
the #892/#905 encoding for "written once, not translated yet" — but it does not record *which*
language, so the client now writes a one-key map (`{"en-GB": "…"}`) instead. Bare strings remain
readable for legacy rows and API clients; they are simply assumed to be `nb`.

The same check guards the other publish doors:

- **Course cascade** (`POST /api/admin/content/courses/:courseId/publish` with `publishItems`):
  the module appears in `publish-preview` with `publishable: false` and a `translation_incomplete`
  blocker; the cascade returns 422 and publishes nothing.
- **Import auto-publish**: the import succeeds, but a package missing a locale lands as a **draft**
  instead of going live.
- **Calibration threshold publish** is exempt — it re-publishes an already-live version with new
  thresholds and no new participant-facing text.

#### Module assessment mode (`assessmentMode`) — #525/#578

`POST .../module-versions` accepts an optional `assessmentMode`:

- `FREETEXT_PLUS_MCQ` (default when omitted) — requires `taskText`, `rubricVersionId` and
  `promptTemplateVersionId` (free-text submission graded by the LLM) plus `mcqSetVersionId`.
- `MCQ_ONLY` — no free-text/LLM evaluation. `taskText`, `rubricVersionId` and
  `promptTemplateVersionId` are omitted; only `mcqSetVersionId` is required. Pass/fail is decided
  purely by the MCQ score against a threshold (`assessmentPolicy.passRules.mcqMinPercent`,
  default **70%**).
- `FREETEXT_ONLY` (#578) — free-text submission graded by the LLM, **no MCQ**. Requires `taskText`,
  `rubricVersionId` and `promptTemplateVersionId`; `mcqSetVersionId` is omitted. The rubric/practical
  score spans the full **0–100** (no MCQ band) and there is no MCQ gate. Red-flag / manual-review
  routing applies as for FREETEXT_PLUS_MCQ. The assessment runs on the free-text submission directly
  (no MCQ step). Export/import omit the MCQ set (`activeVersion.mcqSet` is `null`).

**Certification invariant (#476/#525):** a course completion / certificate is issued only when a
participant has **passed all modules** in the course **and read all learning sections**. This is
re-checked both when a module is passed and when a section is marked read.
| `POST` | `/api/admin/content/modules/:moduleId/versions` | ADMINISTRATOR, or an **owner of this module** |
| `GET` | `/api/admin/content/modules/:moduleId/export` | Every author (SMO, ADMINISTRATOR) — #1165. `moduleExport.canManage` says whether the caller may change the module |

**`POST /modules/:moduleId/versions` (#906)** creates a module version **and every component it
references in one transaction** — rubric, prompt template and MCQ set. Either all of it exists
afterwards, or none of it does.

The granular routes (`/rubric-versions`, `/prompt-template-versions`, `/mcq-set-versions`,
`/module-versions`) remain: imports, agents and single-component edits compose with them. (Until
v2.19.0 the advanced editor also drove them card by card; that page is deleted.) But five separate
commits mean a failure on the last one leaves a module with orphaned component versions and no
version referencing them. **Authoring UIs should use the composed route.**

One call stays outside the transaction on the workspace's save path: `POST
/modules/:id/rubric-versions/ensure`, which runs when the author has not edited the criteria
directly. It may call the LLM to generate a rubric, and an HTTP round trip has no business holding
a database transaction open. It is idempotent — it returns the module's active rubric with
`reused: true` when one exists — so a failure downstream leaves a reusable rubric, not an orphan.
#1217 (2.236.0): generated criteria are stored in all three languages (two more LLM calls). A language whose translation failed is left empty.

Components can be **created** inline (`rubric`, `promptTemplate`, `mcqSet`) or **referenced** by
id (`rubricVersionId`, `promptTemplateVersionId`, `mcqSetVersionId`) when unchanged. If both are
given for the same slot the newly created one wins. Idempotency-keyed per module
(`modules.versions.compose:<moduleId>`), so a retried request does not double-write and the same
key against a different module is not replayed.

It also accepts the **module-level** fields, applied in the same transaction (#896 S3b) — they
had no update path at all before, only creation:

| Field | Semantics |
|---|---|
| `title`, `description`, `certificationLevel` | Localized **patch**: naming one locale changes that locale and leaves the others. Send a plain string to replace the whole value as "one language, not translated yet" (#905). |
| `description: null` | Clears the description. Omitting the field leaves it untouched. |
| `validFrom`, `validTo` | ISO date or datetime; `null` clears the bound. An unparseable value is a `400`, not a clear. The **merged** window is validated against the stored dates, so moving one bound past the other is rejected even when only one is sent. |

#1211 (2.230.0): `assessmentBlueprint` left out keeps the plan from the module's newest version, like `modelAnswer`.

The mode rules are enforced in both directions: a mode missing its required components is
rejected, and so is a mode carrying components it has no use for — those used to be dropped
silently behind a `201`.

`/modules/:moduleId/export` returns the full editing bundle for the module, **including MCQ
`correctAnswer` and `rationale`**. **#1165 (product owner 2026-11-14, «Produsenter bør kunne se hverandres innhold»):
open to every author**, like the course detail; it was owner-or-administrator. The bundle carries
**`canManage`** (owner or ADMINISTRATOR): the module page shows the module read-only when it is `false`. #1211 (2.230.0): each entry in
`versions.moduleVersions` carries `assessmentBlueprint` (the plan as a JSON string, or `null`). `export-package` and the course export
carry it too (before: always `null`); in «Oppdater dette kurset» a missing plan in the file is not a change. Every write on
`/modules/:moduleId/…` is still owner-guarded (`403 content_ownership`). `GET /modules/:moduleId/export-package` is
open the same way (export and «Dupliser» on someone else's module; the copy is owned by whoever imports it).
`passed-count`, `publish-preview-versioned` (preludes to a publish) and (#1168) `archive-preview` (prelude to an archive)
stay owner-guarded. **2.181.7 (#1192 point 1):** `passed-count` (and, until 2.211.0, `passedCount` in the course's `pending-versions`) counts
people with a current pass on the module's newest major version (`ModulePass`, `countCurrentModulePasses`), no longer
`CertificationStatus`. The answer key is not
protected from other authors either: product owner 2026-09-08 (#1031), `doc/DECISIONS.md` «Fagansvarlige deler innsyn».
Until v2.11.11 the answer key was stripped for non-administrators; that redaction was removed (#392).

| `DELETE` | `/api/admin/content/modules/:moduleId` | ADMINISTRATOR, SUBJECT_MATTER_OWNER. #1151: only an archived module (`400 delete_requires_archived` first). Blocked while the module is in any course, **archived courses included** (#1149). Only active courses: `409 module_in_use` with `courseCount` at the top of the body (#705) and `details: { courseCount, count, courseTitles }`. At least one archived course: `400 content_in_archived_course`, `courseCount` at the top and `details: { count, courseTitles, archivedCount, archivedCourseTitles }`. #1152: then `400 module_has_submissions` / `400 module_has_certification` (`details: { count }`; participant history keeps the module for good), then `400 delete_blocked_by_course_draft` when a saved draft of an active course names it. Otherwise `200 { deletedModule: { id, title } }`: the module is deleted **with** its module versions, MCQ questions and sets, rubric versions and prompt versions (before #1152 any version made the delete fail with `400 delete_module_failed`), and its `ContentOwner` rows, in one transaction under the content lock. A module that no longer exists: `404 module_not_found` |
| `GET` | `/api/admin/content/modules/purge-unpublished/preview` | **ADMINISTRATOR-only** («Rydd stage»). Lists unpublished, non-archived modules: `{ candidates: [{ id, title, updatedAt, submissions, courseModules, courseDrafts, versions, reasonSkipped }] }`. `reasonSkipped` (English, `null` = will be deleted): submissions, any course (archived included, #1149), certification statuses, and #1152 a saved draft of an active course (`courseDrafts`) |
| `POST` | `/api/admin/content/modules/purge-unpublished` | **ADMINISTRATOR-only**, body `{ confirmation: "SLETT", expectedModuleIds: string[] }`. #1152 (QA gate 4a): `expectedModuleIds` is what the preview showed as "will be deleted"; only those are deleted, and only if they are still candidates. A candidate that was not shown (created while the dialog was open) is left alone and listed in `skipped` with `reason: "not in the list that was confirmed"`. Without `expectedModuleIds` (a tab from before), or with something that is not a list of ids: `409 purge_confirmation_outdated`, nothing deleted. Deletes every shown candidate without `reasonSkipped`, one transaction per module under the content lock, re-checking the same rules (draft included, #1152) after the lock; a module that changed is skipped. Deletes the module's versions and `ContentOwner` rows with it. `200 { deleted, skipped, failed }`. The opposite rule of `delete_requires_archived`: only modules that are **not** archived |
| `POST` | `/api/admin/content/generate/module-draft` | ADMINISTRATOR, SUBJECT_MATTER_OWNER |
| `POST` | `/api/admin/content/generate/module-draft/localize` | ADMINISTRATOR, SUBJECT_MATTER_OWNER. Translates title, task text, guidance and expected content to one locale. **#1109:** `422 translation_structure_changed` when the translation changed the frames (see below); other failures stay `500 generation_failed`. |
| `POST` | `/api/admin/content/generate/rubric/localize` | ADMINISTRATOR, SUBJECT_MATTER_OWNER. #1217 (2.236.0): translates assessment criteria from one locale to one other. Body `{ criteria: [{ id, label?, description? }], sourceLocale, targetLocale }` (1–40 criteria, each with a label or a description). Points, weight and visibility are not accepted, so a translation cannot change them. Returns `{ criteria, rejected }`: `rejected` lists the ids whose translation lacks a text or changed the scale or the steps (`0 = …; 2 = …`), and those are not in `criteria`. Treat them as not translated. `500 generation_failed` when the model fails |
| `POST` | `/api/admin/content/generate/mcq` | ADMINISTRATOR, SUBJECT_MATTER_OWNER |

#### The translator keeps the frames (#1109)

The platform's translator — `POST /generate/module-draft/localize`, `POST /sections/localize` (also
used for a title alone and for one module field at a time by the publish gate's gap-fill) and
`POST /courses/localize-copy` — compares the translation with the source before answering. Every
frame (`:::tenk`, `:::sjekk`, `:::kort`, `:::steg`, `:::skriv`, `:::repetisjon`, English marker words
included) must be there as often as in the source, each «sjekk deg selv» must have its `- [x]` in the
same place, and each steps, cards, flashcards and write frame the same number of steps, cards or
checklist points; and the server must draw as many frames of each kind as it draws in the source. If
not, the translation to that locale is discarded:

```json
{ "error": "translation_structure_changed",
  "message": "The translation to nn changed the frames in the text and was not used. …",
  "details": { "locale": "nn", "fields": [ { "field": "bodyMarkdown",
    "problems": [ { "kind": "sjekk", "problem": "shape", "position": 1, "expected": "010", "actual": "100" } ] } ] } }
```

Status `422`. `problem` is `count` (another number of frames of that kind), `shape` (frame no.
`position` of that kind has another answer pattern / number of items) or `drawn` (as many frames, but
the server draws a different number — e.g. a blank line above `:::sjekk` was removed, so the options
became part of the list above). Clients treat the locale as not translated, as for any failed
translation: nothing is stored for it and the author is told. The rule table is shared with the skill:
`skills/a2-authoring-api/scripts/frame-structure.mjs` (`FRAME_KINDS`).

#### Source-material ingest (#454/#479)

The conversational authoring "source" step turns files, URLs and pasted notes into source
material for draft generation. All routes use the `admin_content` capability.

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/api/admin/content/source-material/extract` | Upload a file (base64 JSON) → async parse job. Per-file cap **10 MB** (#479 Slice A); this route alone accepts a 16 MB JSON body. |
| `GET` | `/api/admin/content/source-material/extract/:jobId` | Poll parse-job status (`pending`/`done`/`failed`). On `done`: `{ extractedText, fileName, format, extractedChars, lowTextDensity }`. **#601 Fase 1:** `lowTextDensity=true` flags an image-heavy / sparse-text upload so the author is warned the module would be thin. |
| `POST` | `/api/admin/content/source-material/fetch-url` | Fetch a single URL (HTML→Readability / `text/plain`) → main text. SSRF-protected; 10/min per user. Body `{ url }`. |
| `POST` | `/api/admin/content/source-material/crawl-url` | **#479 Slice B.** Crawl a start URL: same-hostname only, ≤20 pages, ≤2 hops, honouring `robots.txt`, 300 ms politeness delay. Each page is independently SSRF-revalidated and byte-capped. **3/min per user.** Body `{ url }` → `{ startHostname, pages: [{ url, title, extractedText, fetchedBytes }], pagesCrawled, pagesSkipped, totalBytes, truncated }`. `422 crawl_empty` if nothing could be crawled. |
| `POST` | `/api/admin/content/source-material/condense` | LLM-condense combined source material when it exceeds ~50K chars. |

#### Agent Authoring (#647)

Design: `doc/design/AGENT_AUTHORING_647.md`. Lets an agent dry-run an
`a2-authoring-package/v1` (draft course/module/section plan) before orchestrating the
ordinary create/import endpoints. Publishing is manual and is **not** part of the agent API.

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/api/admin/content/agent-authoring/validate` | **AA-1 (#649).** Dry-run validation — **no DB writes**. Body `{ package: <a2-authoring-package/v1> }`. Returns `200 { valid, summary: { errors, warnings, objects }, issues: [{ severity: "error"\|"warning", path, code, message }], plan }` — 200 also for invalid packages (the report is the result). `plan` (topological execution order, ops `create_section`/`create_module`/`create_course`/`set_course_items`) is only populated when `errors == 0`. Covers all three `assessmentMode`s (`required_for_mode`/`forbidden_for_mode`), package rules (`duplicate_client_ref`, `unknown_client_ref`, `client_ref_type_mismatch`, `ref_or_id_required`, `ref_and_id_conflict`, `unknown_module_id`/`unknown_section_id`, `unknown_field` — publish/audit fields are rejected), section inline-figure rules (#763, Layer B: `missing_asset`, `duplicate_asset_source_id`, `unsupported_asset_mime`, `asset_too_large`, `asset_decode_failed`, `asset_svg_unsanitizable` errors; `unreferenced_asset` warning) and non-blocking warnings (`possible_duplicate_title`, `course_without_modules`). `400` only when the body isn't `{ package }` with the right `packageFormat`. |

**Agent-friendly create/import responses (AA-2, #650):** the create/import calls the skill
orchestrates accept an optional `clientRef` (pattern `[a-z0-9-]{1,64}`, echoed back in the
201-response, never persisted) and return admin-UI deep links in `links`:

- `POST /modules` and `POST /modules/import` → `links: { conversation: "/admin-content/module/:id/conversation", advanced: "/admin-content/module/:id/advanced" }`
- `POST /courses` and `POST /courses/import` → `links: { course: "/admin-content/courses/:id" }`
- `POST /sections` → `links: { editor: "/admin-content/sections?id=:id" }`. Also accepts
  `draft: true` — the section is created in Utkast (`activeVersionId` stays `null`; content is
  preserved as version 1, published later via `POST /sections/:id/publish`). Default (omitted)
  keeps auto-publish-on-save. **#763 (Layer B):** also accepts an OPTIONAL `assets[]` (inline
  figures/images, same entry shape as the export/authoring asset — `{ sourceId, filename,
  mimeType, sizeBytes, contentBase64, sourceLocale?, localizedVariants? }`, but `sourceId` is a
  client-chosen ref token `[a-zA-Z0-9_-]{1,64}` the markdown references as `asset:<sourceId>`).
  When present the server creates the section, imports the assets (mime allowlist + 5 MB
  per-asset cap + SVG re-sanitisation, reusing the #749 importer), remaps every `asset:<sourceId>`
  ref to the new `SectionAsset` id, and returns the `sourceId → assetId` map as `assetMap`. The
  section create is auto-published only when `draft` is not `true` (agent-token requests still
  require `draft: true`). This route accepts a larger 15 MB body to carry inlined assets.

Agent imports must pass `autoPublish: false` (and the authoring contract has no `audit`, so
source-publish auto-publication can never trigger). Retry-safe `Idempotency-Key` support is
tracked separately in #726.

**Agent authoring tokens (AA-3, #651):** short-lived, scoped tokens for direct agent calls.
Issued by a logged-in ADMINISTRATOR/SMO with normal user auth (tokens can NOT mint tokens):

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/api/admin/content/agent-authoring/tokens` | Body `{ label?, ttlMinutes? (5–60, default 60) }` → `201 { token: "aat_…", id, expiresAt }`. The secret is shown **once**; only its sha256 hash is stored. Issuance is audited. |
| `GET` | `/api/admin/content/agent-authoring/tokens` | Own tokens (id, label, createdAt, expiresAt, revokedAt, lastUsedAt) — never the secret. |
| `POST` | `/api/admin/content/agent-authoring/tokens/:tokenId/revoke` | Owner or ADMINISTRATOR. Immediate; audited. |

Using `Authorization: Bearer aat_…` authenticates as the issuing user (works in both auth
modes; identity/roles from the DB) but the request is **scope-limited** to the draft
authoring operations (validate, modules/import, modules/:id/mcq-questions, sections, courses, courses/:id/items, and from
2.215.0 courses/import as `updateExisting`, below) —
anything else returns `403 agent_token_scope`. Extra hardening on the allowlisted calls:
import requires `mode: "createNew"` + `autoPublish: false`, section create requires
`draft: true`, and items may only be set on unpublished courses. No publish code path is
reachable with a token. Tokens are per installation (multitenant) and expire within the hour.

**#1140 etappe 4c (2.215.0) — one more operation: update a course from a course file.**
(The allowlist in `src/auth/agentTokenScope.ts` is the source of truth; it also holds
`POST modules/:id/mcq-questions` from #1062.) The skill calls it from edition 2.216.0
(`skills/a2-authoring-api/scripts/send-course-update.mjs`, etappe 4d); older editions hand the
author the file to upload.
`POST /api/admin/content/courses/import` is reachable with a token, but only as
`{ mode: "updateExisting", targetId }` on a course the token's user owns. Every other shape
(`createNew`, `replaceExisting`, no `mode`, no `targetId`) is `403 agent_token_scope` before
anything is read or written, also when the file itself is invalid; a course the user does not
own is `403` from the ownership guard. An ADMINISTRATOR's token passes that guard for every
course, exactly as the administrator does when signed in.
The call behaves exactly as for a signed-in author (4b above): on a **published** course
everything lands in the course's draft and the response carries `draft: { id, revision }`; on
an unpublished course it is written straight into the course. It never publishes, neither the
course nor any item, also when the file's `audit.publishedAt` is set. The export
(`GET …/export-package`) and the draft routes stay outside the scope: the author exports the
course and hands the file to the agent. Audit: `course_imported`, each element's
`module_imported`/`section_imported` row and (unpublished course) `course_items_updated` get
`source: "agent_authoring"` + `agentTokenId` (+ `agentRunId`/`clientRef` when sent);
`course_draft_saved` keeps `source: "import"` and gets `agentTokenId` beside it.
`agentTokenId` is what the server saw on the request, not a claim in the body or the file.

**Audit trace (AA-5, #653):** the same calls (plus `PUT .../courses/:courseId/items`) accept
an optional `agentRunId` (`[a-zA-Z0-9._-]{1,64}`, one ID per orchestration run). When
`clientRef`/`agentRunId` is present, the write's audit event gets
`source: "agent_authoring"` + `clientRef` + `agentRunId` in its metadata — query audit
events by `agentRunId` to reconstruct exactly what a run created (partial or complete).
Section/course creation and course-items updates are now always audited
(`section_created` with a `draft` flag, `course_created`, `course_items_updated`) for both
human and agent writes; the agent marker is only added for agent-orchestrated calls.

---

## Admin - Courses & Learning Sections

All routes use the `admin_content` capability: ADMINISTRATOR, SUBJECT_MATTER_OWNER. Localized
fields (`title`, `bodyMarkdown`) accept a string or a partial `{en-GB,nb,nn}` object.

**The role is not the whole check.** Routes on `:courseId` that WRITE additionally require that the caller
**owns the course** (or is ADMINISTRATOR) — `requireContentOwnership("COURSE", "courseId")`. They return
`403 content_ownership` for a non-owner SMO, or `403 content_unowned` when the course has no `ContentOwner` row at all
(legacy content — admin-only until an owner is assigned). Of the reads, `GET …/enrollments` (participant names, e-mail,
department, progress), `GET …/archive-preview`, `GET …/restore-preview` and (#1164)
`GET …/publish-audience` are guarded the same way.

**Most reads are open to every SMO by design** (product owner 2026-09-07, confirmed 2026-11-02; `doc/DECISIONS.md`,
«Fagansvarlige deler innsyn»): `GET /:courseId`, `GET /:courseId/items`, `GET /:courseId/publish-preview`,
`GET /:courseId/export-package` and `GET /:courseId/draft` have no ownership guard. #903/#943 once closed them; that was
reversed. Corrected 2026-11-13 (QA gate, #1150): this paragraph still described the closed state. #1165 (2026-11-14): the
course detail carries `canManage`, and the course page shows someone else's course read-only; module reads are open the same
way (see `GET /modules/:moduleId/export`).

The **list** endpoints stay open by design: they are how an author finds their own content, and
each row carries `canManage` so the UI hides the actions the guard would reject. The line is
between the list and the detail.

The same asymmetry existed on classes and is closed by #943: `GET /:classId/members` returned the
name and e-mail of every member of any class while both writes on that path were guarded.

Course ownership is deliberately **not** module ownership: a course owner exporting their own
course receives the inlined payload of every module in it, including modules authored by someone
else and their MCQ answer keys. Accepted scope (#903) — the guard is about reading courses you
have nothing to do with, not about partitioning content inside a course you assembled.

### Courses

| Method | Route | Description |
|---|---|---|
| `GET` | `/api/admin/content/courses` | List courses (with module count, and `sortOrder` — the placement in «Mine kurs», null = alphabetical, #1094; 2.102.0: `themes: [{ id, name }]`, localized and alphabetical; #934 (2.129.0): `versionMajor`, `versionMinor`. #1140 (2.157.0): `lifecycle` is `published_with_draft` for a published course with a saved draft — treat it as published. #1152 (4b): `retention` on archived courses, see «`retention` on archived rows» above. **#1140 etappe 3c (2.210.0): `newerModuleMajors`** — how many modules in the course have a newer published major than the course shows (same rule as the builder row's «Ta i bruk»); `0` for courses the caller does not manage and for archived courses) |
| `POST` | `/api/admin/content/courses` | Create a course. 2.102.0: optional `themeIds: string[]`. **#1164: `enrollmentPolicy` defaults to `RESTRICTED`** (only assigned participants see it) when omitted — product owner 2026-11-14, «Nye kurs bør ikke være åpent for alle». The same default applies to an agent token (the skill) and to `POST /courses/import` with `mode: "createNew"` (the export carries no visibility). Existing courses are unchanged; the database column default is still `OPEN` and applies only to rows created outside `createCourse` |
| `GET` | `/api/admin/content/courses/:courseId` | Course detail (modules). Open to every author (product owner 2026-09-07; the ownership guard from #943 was removed again). #934 (2.129.0): `versionMajor`, `versionMinor`, and `certificateHolders` — how many have a course certificate for the current major version (the ones a new major version applies to). #934 (2.131.0): `contentRevision` — the counter the course form sends back as `expectedRevision`. #934 (2.132.0): `majorEmailRecipients` — how many a new major version e-mails: everyone with a course certificate for the course (any major version), active and not anonymized, one per person (#1196, 2.181.4: the e-mail itself goes only to those who still see the course when it is sent; the others become `skipped` with reason `not_visible`, so the count can be higher than the e-mails sent) (`findMajorVersionRecipients`; can be higher than `certificateHolders`). #1140 (2.157.0): `hasDraft` — the course has a saved draft (fetch it with `GET …/draft`) — and `lifecycle` (`draft`, `published`, `published_with_draft`, `archived`). A published course with a draft is `published_with_draft`; an unpublished course can have a draft row left over (`lifecycle: "draft"`, `hasDraft: true`). #1165: `canManage` — whether the caller may change the course (owner or ADMINISTRATOR); the course page is read-only when it is `false` **#1140 etappe 3b (2.208.0):** `newVersions: { items, leftOut, publishable, otherCourses }` — the new versions of the reader's own items in the course that go out with the course's «Publiser» (`POST …/draft/publish`). `items`: `{ type, id, title, versionId, isNew, publishable, blockers }`; `leftOut: [{ type, id, title, reason: "not_owned" | "older_line", shownMajor?, newestMajor? }]` (`older_line`: the course shows an older major version of the module, «Ta i bruk» first). `null` when the reader cannot manage the course. |
| `PUT` | `/api/admin/content/courses/:courseId` | Update course metadata. 2.102.0: `themeIds: string[]` sets exactly those themes; omitted leaves them. An unknown id is **`400 course_theme_not_found`** and nothing is saved. The detail (`GET`) returns `themeIds`. #934 (2.129.0): a changed title or description on a course that has been published raises the minor version (compared as content, so the same text with the locale keys in another order is no change). The response carries the course after the bump. Content is NOT accepted here (an `items` field is ignored, as before) — see `PUT …/content`. #934 (2.131.0): **requires `expectedRevision`** (the detail's `contentRevision`); without it **`409 course_form_outdated`**, with a stale one **`409 course_changed`** (`details.currentRevision`) — nothing is saved. The course form no longer calls this route for an existing course |
| `PUT` | `/api/admin/content/courses/:courseId/content` | #934 (2.129.0): the course form's save when the content changed — the same fields as `PUT /:courseId` plus **required** `items` (same shape as `PUT …/items`) and optional `version: "major" \| "minor"`, in ONE transaction. The server decides the version once: changed content gets the author's answer, otherwise a changed title gives minor; no client flag can switch the bump off. A separate endpoint on purpose: during a rolling deploy an old server answers 404 instead of saving half. Response `{ course }` after the bump. **`403 content_ownership`** for a non-owner SMO. #934 (2.131.0): the course form saves an existing course ONLY here, also when the content is unchanged, with **required `expectedRevision`**: missing → `409 course_form_outdated`, stale (someone else saved after the form was opened) → `409 course_changed`; nothing is written in either case. #934 (2.132.0): optional `confirmEmailRecipients` — see `PUT …/items`. #1140 (2.157.0): a course that has a draft is locked — **`409 course_has_draft`** — for everything else that writes its fields or list: this route, `PUT /:courseId`, `PUT …/items`, `PUT …/modules`. Nothing is written. (The course import was locked too until 2.214.0; `updateExisting` now writes to the draft itself.) Without a draft the direct save works as before; the course builder saves a **published** course to `PUT …/draft` instead |
| `GET` | `/api/admin/content/courses/:courseId/draft` | #1140 (2.157.0): the draft of a published course — what the course builder has saved but not published. `{ draft: { id, revision, source, updatedById, updatedByName, updatedAt, course: { title, description, certificationLevel, enrollmentPolicy, discussionsEnabled, discussionOwnerNotifications, sortOrder, themeIds }, items: [{ type, sortOrder, moduleId, sectionId, title, discussionsEnabled, archivedAt, unpublished, missing }] } }`. A field the draft left out is filled in from the published course («as published»). `archivedAt`, `unpublished` and `missing` mark an item that stops the publish: archived or deleted after the draft was saved, or a MODULE new in the draft and not published (`unpublished` is false for an item that is already in the published course, also when it has no published version). From 2.181.5 (#1192) an unpublished SECTION is still marked `unpublished` but does not stop the publish: it enters the course hidden from participants until it is published. Open to every author, like the detail. **`404 course_draft_not_found`** without a draft. A stored draft that no longer fits the form's schema: **`409 course_draft_unreadable`** with `details: { draftId, revision }` (enough to discard it). Not reachable with an agent token **#1140 etappe 3b (2.208.0):** each module item also has `liveShownMajor` (the major version the published course shows), `shownMajor` (what the draft asks for: «Ta i bruk», otherwise as published) and `newestMajor` (the newest published); `null` = no lock or no numbered versions. The draft also has `newVersions` (same shape as the detail's, from the DRAFT's list: a module taken out in the draft is not in it; a module adopted in the draft is). **2.209.0:** each item also has `publishesWithCourse` (true when the item has no published version and is in `newVersions.items`: it is published, as 1.0, with the course's «Publiser», and an unpublished MODULE then does NOT stop the publish) and `notReady` (true when such an item fails its publish gate: it stops the whole publish with `422 course_pending_blocked`). `newVersions.otherCourses` is how many OTHER courses the new versions reach when they go out as a minor version (sections: every course they are in; modules: the courses on the line the new version is numbered in, the same selection as the publish and the module page's «til N kurs»). |
| `PUT` | `/api/admin/content/courses/:courseId/draft` | #1140 (2.157.0): save the draft. Body: the fields of `PUT …/content` (without `version`, `expectedRevision`, `confirmEmailRecipients`), **required** `items`, and **required** `loaded` — what the form loaded: `{ expectedRevision }` (no draft seen; the detail's `contentRevision`) or `{ draftId, revision }` (the draft it loaded). Nothing participants see changes. Requires a published course (**`409 course_draft_requires_published`**; an unpublished course is saved directly). `{ expectedRevision }` when a draft exists, or a `draftId`/`revision` that is not the current draft (also when the draft is gone): **`409 course_draft_changed`**; `{ expectedRevision }` that is not the course's: **`409 course_changed`**. The counters are checked first; then the list as on a direct save (`400 course_duplicate_item`, `course_item_archived`, `course_item_not_found`) and the themes (`400 course_theme_not_found`). Holds the content lock. Response `{ draft }` as `GET`. **`403 content_ownership`** for a non-owner SMO. Audited (`course_draft_saved`). Not reachable with an agent token **#1140 etappe 3b (2.208.0):** a module item may carry `shownMajor` («Ta i bruk»). Only up, and not higher than the newest published major version of the module: otherwise **`400 course_item_major_invalid`** with `details.items: [{ moduleId, title, major, shownMajor, newestMajor, reason: "lower" | "too_high" }]`, and nothing is saved. Omitted = as published («Avbryt»). |
| `DELETE` | `/api/admin/content/courses/:courseId/draft?draftId=…&revision=…` | #1140 (2.157.0): discard the draft the tab loaded (`400 validation_error` without both query values). Works also when the course is unpublished or archived. `204`. If someone else has saved, published or discarded it since: **`409 course_draft_changed`**, and nothing is discarded. **`403 content_ownership`** for a non-owner SMO. Audited (`course_draft_discarded`). Not reachable with an agent token |
| `POST` | `/api/admin/content/courses/:courseId/draft/publish` | #1140 (2.157.0), **the course's one «Publiser» since etappe 3b (2.208.0)**. Body (strict) `{ loaded: { draftId, revision } | { expectedRevision }, versionIds?: string[], version?: "major" \| "minor", confirmEmailRecipients?: number }`. `loaded` is the draft the tab loaded, or (no draft) the course's `contentRevision`. `versionIds` are the new versions the form showed (`newVersions.items[].versionId` from the draft, or from the detail when there is no draft); omitted = a tab from before 3b, which publishes only the draft. ONE transaction under the content lock (`publishCourseEdition`, 30 s), in this order: the draft and the set are checked; the section snapshot is taken; the new versions are published; the draft's fields, themes and list are written (with «Ta i bruk»); ONE version change with the course's answer; the draft is deleted and minor versions go to the other courses on the line. Changed content = changed list, a module adopted («Ta i bruk») or at least one new version; with certificate holders it needs `version`. With `"major"` the requirement is raised only for the modules adopted and for modules that became a major version (a module becomes major only when the course does, the version is unnumbered and more than the title or description changed); with `"minor"` the requirement stands. Only text changed in every new version: minor whatever the answer (#1177). Response `{ course, publishedItems: [{ type, id }], version: { kind, from, to } | null }`. Errors, nothing written in any of them: **`409 course_nothing_to_publish`** (no draft and nothing new); **`409 course_changed`** (`expectedRevision` is not the course's); **`409 course_draft_changed`**; **`409 course_draft_requires_published`**; **`409 course_draft_unreadable`**; **`409 pending_versions_changed`** (`details.currentVersionIds`); **`422 course_pending_blocked`** (all or nothing) with `details.items` — every new version in the set, each with `publishable` and `blockers` (what is missing; the course builder shows them in its blocked dialog, 2.209.0); **`400 course_draft_item_unusable`** with `details.items: [{ type, id, title, reason: "archived" \| "unpublished" \| "missing" }]` — from 2.209.0 `unpublished` is a module without a published version that is NOT in the set (someone else's, for a non-administrator, or a tab that sent no `versionIds`). A module new in the draft that the actor owns (everything, for an ADMINISTRATOR) is in `newVersions` and is published as 1.0 with the course (plan point 4; product owner 2026-12-07); **`400 course_item_major_invalid`** (checked again under the lock); **`400 course_version_required`**; `409 major_email_confirm_required`; **`422 course_translation_incomplete`** (#1178). A theme deleted since the draft was saved is dropped, not an error. **`403 content_ownership`** for a non-owner SMO. Audited (`course_draft_published` when there was a draft, the ordinary `course_updated`, and the items' own publish events). Not reachable with an agent token |
| `GET` | `/api/admin/content/themes` | 2.102.0: the themes for «Mine kurs», `{ themes: [{ id, name, courseCount, updatedAt }] }`; `name` is stored localized JSON. `courseCount` counts **active** courses; an archived course keeps its theme but is not counted (#1149). Readable by everyone in content administration |
| `POST` | `/api/admin/content/themes` | 2.102.0: create a theme. Body `{ name: { nb, nn?, "en-GB"? } }` (Bokmål required, max 80 characters). **ADMINISTRATOR only** (`403` otherwise) |
| `PUT` | `/api/admin/content/themes/:themeId` | 2.102.0: rename a theme, same body. **ADMINISTRATOR only**. `404 course_theme_not_found` |
| `GET` | `/api/admin/content/themes/:themeId/delete-preview` | #1168 (2.181.0): what deleting the theme would do, read when the delete dialog opens (before: the list's `courseCount`, active courses only and as old as the list). `{ themeId, courseCount, archivedCourseCount }`: `courseCount` counts **all** courses with the theme, as the delete does (`detachedCourseCount`); `archivedCourseCount` is how many of them are archived (a restored course comes back without the theme). **ADMINISTRATOR only**. `404 course_theme_not_found` |
| `DELETE` | `/api/admin/content/themes/:themeId` | 2.102.0: delete a theme; the courses only lose it. Response `{ detachedCourseCount }`. **ADMINISTRATOR only** |
| `PUT` | `/api/admin/content/courses/:courseId/modules` | Set the module list (legacy). Writes `CourseItem` MODULE-rader — det er ikke lenger en dual-write, `CourseItem` er eneste sannhetskilde (#502). Eventuelle SECTION-elementer bevares og re-indekseres etter modulene. **`400` hvis en modul er arkivert** (#992) — samme regel som `/items`; se under. #934 (2.131.0): samme tellerregel som `/items` |
| `GET` | `/api/admin/content/courses/:courseId/items` | Read the ordered mixed module/section sequence (#486/B2). Open to every SMO (see «Most reads are open» above) **#1140 etappe 3b (2.208.0):** module items carry `liveShownMajor`, `shownMajor` (equal here) and `newestMajor`, as in `GET …/draft`. **#1140 etappe 5b (2.219.0):** section items carry the same three fields, and `PUT …/items`, `PUT …/content` and `PUT …/draft` take `shownMajor` on a section item too («Ta i bruk»: only upwards, and not above the section's newest published major version; otherwise `400 course_item_major_invalid` with `details.items[].sectionId`). The course list has `newerSectionMajors` next to `newerModuleMajors`. |
| `PUT` | `/api/admin/content/courses/:courseId/items` | Set the ordered sequence — body `{ items: [{type:"MODULE",moduleId} \| {type:"SECTION",sectionId}] }`. Re-syncs CourseModule (#486). **`400` hvis noe av innholdet er arkivert** (#938); se under. #934 (2.129.0): optional `version: "major" \| "minor"` — the author's answer when a **published** course's content changes (an item added, taken out or moved; the per-item discussion toggle is not content). Omitted while someone holds a certificate for the current major version: **`400 course_version_required`** (`details.certificateHolders`) and nothing is saved (product owner 2026-11-02); otherwise minor. `major` with nobody holding a certificate for the current major version becomes minor (there is nobody it applies to). A major version writes a `CourseVersion` row for the version that ends (the section versions just before the change) and one for the new version, in the same transaction; a section whose version differs between the two must be read again (reads before the new version's `publishedAt` no longer count for it). The legacy `PUT …/modules` always gives minor. A course that has never been published gets no new version (it becomes 1.0 at first publish); one that has been out (published now, a `slug`, or certificates) is versioned also while unpublished. #934 (2.131.0): optional `expectedRevision`; without it the call is accepted only for a course that has never been out (an agent token, a new course from the form) — otherwise **`409 course_form_outdated`**, checked under the content lock. `versionAware` is still accepted and means nothing. #934 (2.132.0): a major version creates one `CourseVersionNotice` row per recipient (`majorEmailRecipients` in the detail) in the same transaction, also while the e-mail is switched off; the worker sends them (see `COURSE_MAJOR_EMAIL_ENABLED`). Optional `confirmEmailRecipients: number` — the count the dialog showed. Over **200** recipients (recounted under the content lock) a major version needs it, and not lower than the recount: otherwise **`409 major_email_confirm_required`** (`details.majorEmailRecipients`) and nothing is written. An old client never sends it. The new `CourseVersion` row carries `changedItemCount` (sections with a new version or new in the course, modules newly live in it). **#1140 etappe 3b (2.208.0):** a module item may carry `shownMajor` («Ta i bruk»), same rule as `PUT …/draft` (`400 course_item_major_invalid`). Adopting is changed content: the version question as for a changed list; `"major"` raises the requirement for the adopted modules only, `"minor"` leaves it. A course that has never been published adopts without the question. The same applies to `PUT …/content`. |
| `GET` | `/api/admin/content/courses/:courseId/publish-preview` | Inspect unpublished items before publishing (#734). Open to every SMO (see «Most reads are open» above). Returns `{ courseId, allPublished, publishable, unpublishedItems: [{ type, id, title, publishable, blockers: [{code,message,params?}] }] }` (`params`: the numbers the message needs, from 2.230.0 also for the module gate's codes, #1211). Read-only; the UI calls it to drive the cascade-publish confirm dialog. **#1140 etappe 3b (2.208.0):** `unpublishedItems` also lists the caller's new versions of live items in the course, marked `newVersion: true` — they go out with «Publiser kurs», which no longer stops on modules that have been published before (`course_publish_has_republished_modules` is gone). **2.210.0 (product owner 2026-12-07): the same rule for other authors' content as the course's «Publiser».** For a caller who is not an ADMINISTRATOR: a module someone else owns that has never been published is `publishable: false` with the blocker `item_not_owned` first (the owner decides when it goes out); a section someone else owns that has never been published is `publishable: true`, `blockers: []` and `staysHidden: true` — it is not published with the course and participants do not see it until its owner publishes it. Archived or missing items keep their own blocker. `allPublished` is `true` when only `staysHidden` sections are unpublished (the plain publish applies). **2.210.1:** `title` on the items is the name in the reader's language (`localizeContentText` with the request locale), here and in the same lists elsewhere: the 409/422 `details` of `POST …/publish`, `newVersions` in the detail and the draft, and `422 course_pending_blocked` (and `pending-versions` until 2.211.0). Before, it was English first for every reader. |
| `GET` | `/api/admin/content/courses/:courseId/publish-audience` | **#1164:** who sees the course after it is published — the text in the dialog before «Publiser» and «Publiser utkastet». Owner or ADMINISTRATOR (`403 content_ownership` otherwise), like the publish it precedes. `?draft=1` (or `true`): with the visibility in the course's saved draft (#1140); a draft that cannot be read falls back to the course's own. `{ audience: { policy: "OPEN" } }` for an open course (all participants), or `{ audience: { policy: "RESTRICTED", classes: [{ id, name, isSystem, memberCount }], individualCount, totalCount } }`: the course's **active** (non-archived, non-ENTRA) classes sorted by name, each with the members that can be reached (active, not anonymized; the «Alle deltakere» system class counts every active participant); `individualCount` = individually assigned participants; `totalCount` = the course audience from `resolveCourseAudience`, one per person (a person in two classes and assigned individually counts once). Read-only; computed on the server so the client never derives it |
| `POST` | `/api/admin/content/courses/:courseId/publish` | Publish course (#734). Body `{ publishItems?: boolean }`. If the course has unpublished modules/sections: without `publishItems:true` returns `409 course_has_unpublished_items` (with the preview) so the UI can confirm; with `publishItems:true` cascade-publishes the items (items → course) — but returns `422 course_publish_blocked_by_items` (with `details.unpublishedItems`) and publishes nothing if any item is un-publishable (module fails validation / no content, archived item; 2.210.0: another author's never-published module, blocker `item_not_owned`, unless the caller is an ADMINISTRATOR). `staysHidden` sections are not published (2.210.0). Enforces I1: a published course never contains unavailable content. Response `{ course, publishedItems }`. #934 (2.129.0): optional `courseVersion: "major" \| "minor"`. The cascade is ONE transaction (locked course row, snapshot, items, version, then the course); when new content goes live in a course that has been out and someone holds a certificate, the answer is required (`400 course_version_required` otherwise, nothing published). A course published for the first time becomes 1.0. `publish-preview` carries `course: { published, versionMajor, versionMinor, certificateHolders }`. A failure publishes nothing (`500 course_publish_failed`). #934 (2.132.0): `publish-preview`'s `course` also carries `majorEmailRecipients`; optional `confirmEmailRecipients` and the 200 rule as in `PUT …/items` (`409 major_email_confirm_required`, nothing published). #1178 (2.183.0): **`422 course_translation_incomplete`** when the course name, or a description that has text, is missing in nb, nn or en-GB; `details.issues: [{ code: "translation_incomplete", field: "title" | "description", missingLocales }]`. Plain and cascade alike; in the cascade nothing is published. `POST /courses/import` of a published course with such a name imports it unpublished (`heldBackByTranslationGate: true`). |
| `POST` | `/api/admin/content/courses/:courseId/unpublish` | Unpublish course (reversible soft take-down; no G3 lock, #705) |
| `POST` | `/api/admin/content/courses/:courseId/undo-major-version` | #1201 (2.222.0): undo the course's current major version, within one hour of the publish and only while no e-mail about it has been queued. The major version becomes a minor one (`3.0` → `2.(m+1)`); the published content stays. Waiting e-mails are deleted, raised module/section requirements are put back, certificates issued on the undone major are deleted (holder has the earlier one) or moved to the earlier major. Owner or administrator (`requireContentOwnership`); not reachable with an agent token. No body. `200 { undone: { from, to, emailsStopped, certificatesDeleted, certificatesMoved } }`. `409 major_undo_window_closed` (time limit passed, or the major version predates 2.222.0), `409 major_undo_email_sent` (an e-mail is queued or sent); nothing is changed on a 409. The course detail carries `majorUndo` (`{ version, backTo, publishedAt, until, emailRecipients }` or `null`) while undo is possible. |
| `GET` | `/api/admin/content/courses/:courseId/archive-preview` | #1150 (2a-1): what archiving the course would do. Read-only; same access as `POST …/archive` (course owner or ADMINISTRATOR, **`403 content_ownership`** otherwise; not reachable with an agent token). Returns `{ courseId, courseTitle, archived, published, inProgressCount, completedWithoutCertificateCount, pendingReviewCount, hasDraft, follows: [{ type, id, title, owned }], stays: [{ type, id, title, usedBy: [{ courseId, title, via: "course" \| "draft" }] }], alreadyArchived: [{ type, id, title }] }`. `inProgressCount` is the G3 number (participants «I gang» as «Mine kurs» counts them, see `course_has_active_participants`). `pendingReviewCount`: submissions on the course's modules from those participants that can still get an outcome (not `COMPLETED`/`REJECTED`/`SUPERSEDED`, or with an appeal not `RESOLVED`/`REJECTED`/`SUPERSEDED`). `follows`: the course's items (its own list, not its draft) that are not archived and not used elsewhere — in another non-archived course, or in a saved draft of one; they follow the course into the archive from 2a-2. `owned` says whether the caller owns the item (an administrator owns everything); items the caller does not own follow too. `stays`: used elsewhere, with where. `hasDraft`: the course has a saved draft (discarded on archive from 2a-2). An archived course: `archived: true`, empty lists and zero counts. `404 course_not_found`. Titles in the request's locale. #1150 (2a-2): `published` — the course is published (only then does archiving issue missing certificates, #933). `completedWithoutCertificateCount` — participants who have done every step without a certificate for the current major version; archiving issues those certificates first (when `published`). Not part of `expected`. `POST …/archive` recomputes this under the content lock and compares it with `expected`. |
| `POST` | `/api/admin/content/courses/:courseId/archive` | #1150 (2a-2): archive the course **and the modules and sections that follow it** (`archive-preview`'s `follows`). Body (optional): `{ expected: { follows: { moduleIds: string[], sectionIds: string[] }, inProgressCount: number } }` — what the author saw in the preview; order does not matter. One transaction under the content lock: the analysis is recomputed; **without `expected`** the course is archived only when nobody is mid-course and nothing follows (`400 course_has_active_participants` with `{ count }`, as before, else `409 course_archive_needs_confirmation` with `{ moduleCount, sectionCount }`); **with `expected` that does not match** `409 course_archive_preview_changed` with the current `{ inProgressCount, follows: { moduleIds, sectionIds } }`; with a match G3 is a confirmation. Then: missing certificates are issued (published course only), the course's own draft (#1140) is discarded, the course is archived (`archivedAt`, `publishedAt: null`, I3), and each followed item is archived with `archivedWithCourseId` = this course and `activeVersionIdBeforeArchive` = its live version (also items the caller does not own). Already archived: `400 course_already_archived`. `404 course_not_found`. `400 validation_error` with `issues` for a malformed body. **200** `{ course, followed: { moduleIds, sectionIds }, certificatesIssued, draftDiscarded }`. Before 2a-2 the body was ignored and the answer was `{ course }` |
| `POST` | `/api/admin/content/courses/:courseId/restore` | Restore an archived course. The course lands as a draft (`archivedAt: null`, `publishedAt: null`, I3, #705). #1150 (2a-2): in the same transaction, every item **still in the course**, still archived and marked `archivedWithCourseId` = this course comes back **published with the same version** (`activeVersionIdBeforeArchive`; for a module through `publishModuleVersion` as a minor, so an already numbered version keeps its number); if that version is gone, does not belong to the item, or (module) belongs to an older major than the highest, the item comes back as a draft (`asDraft: "version_missing"`); an item that was a draft when it followed comes back as a draft (`asDraft: "was_unpublished"`). Marks are cleared on every item that pointed at the course, including items taken out of it while archived (they stay archived). Items archived by hand, by the import, or with another course stay archived (`staysArchived`). Not archived: `400 course_not_archived`. **200** `{ course, returns: [{ type, id, title, versionId, versionLabel?, asDraft? }], staysArchived: [{ type, id, title, reason: "archived_separately" \| "archived_with_other_course" }] }`. Before 2a-2: `{ course }` |
| `GET` | `/api/admin/content/courses/:courseId/restore-preview` | #1150 (2a-2): what restoring the course would do. Read-only, same access as `POST …/restore` (course owner or ADMINISTRATOR, `403 content_ownership` otherwise). `{ courseId, courseTitle, archived, returns, staysArchived }` with the same shapes as `POST …/restore` (`versionLabel`: `"major.minor"` for a module, the version number for a section). The items are the course's own list including archived items (`findAllCourseItems`). A course that is not archived: `archived: false` and empty lists. `404 course_not_found`. Titles in the request's locale |
| `GET` | `/api/admin/content/courses/:courseId/cascade-delete-preview` | **ADMINISTRATOR-only** (403 `forbidden` otherwise). Preview a destructive course cascade delete (#762). Returns `{ courseId, courseTitle, deletableModules, deletableSections, sparedModules, sparedSections, blockers, deletable }` — each entry `{ id, title, reason }`. Deletable = exclusive to this course (its only `CourseItem` reference) with no preserved records; spared = shared with another course (only unlinked); blockers = course completions, or an exclusive module with submissions/certifications. Read-only. #1152 (4a-2): entries may carry `code` and `details` (the client translates `errors.api.<code>`; `reason` is Norwegian, a fallback) and spared entries `stays: "shared" \| "not_archived"`. Deletable now also requires the item to be archived; blockers add `course_has_completed_without_certificate`, `course_requirement_unclear` (2.169.0), `course_has_pending_reviews`, `course_has_unfinished_submissions` (2.174.0) and `delete_blocked_by_course_draft` (see `POST …/cascade-delete`). Measured without the learner locks; the delete measures again under them |
| `POST` | `/api/admin/content/courses/:courseId/cascade-delete` | **ADMINISTRATOR-only** (403 `forbidden` otherwise). #1151: only an archived course, here and in `cascade-delete-preview` (`400 delete_requires_archived`). Delete a course + the modules/sections it exclusively owns, in one transaction, all-or-nothing (#762). Never destroys preserved records: if any blocker exists returns `400 validation_error` with `details.blockers` and deletes nothing. Otherwise `200 { deletedCourseId, deletedModuleIds, deletedSectionIds, sparedModuleIds, sparedSectionIds }`. #934 (2.131.0): body **requires** `{ expectedDeletedModuleIds, expectedDeletedSectionIds }` — what the preview showed; missing → `409 course_form_outdated`, different from the analysis under the content lock → `409 course_cascade_changed`, nothing deleted. FK order (load-bearing): unlink `CourseItem`/`CourseModule` → per exclusive module null `activeVersionId` then delete `ModuleVersion`→`MCQQuestion`→`MCQSetVersion`/`RubricVersion`/`PromptTemplateVersion`→module → per exclusive section null `activeVersionId` then delete `CourseSectionVersion`→section → delete course. Shared content is spared. #1152: the `ContentOwner` rows of the course and of the deleted modules and sections go in the same transaction; spared items keep theirs. **#1152 (4a-2): the same rules as `DELETE` on each.** The course guard (`course_has_completions`, `course_has_completed_without_certificate`, `course_requirement_unclear`, `course_has_pending_reviews`, `course_has_unfinished_submissions`) is measured before anything is removed and shows up as blockers on the course (`{ id: courseId, title, reason, code, details }`, `details` as in the `DELETE` error; from 2.174.0 that includes `untilDate`). Only **archived** exclusive modules and sections are deleted; an exclusive item that is not archived (a course archived before 2.159.0, or an item restored on its own) stays, is only unlinked, and is listed in `sparedModules`/`sparedSections` with `stays: "not_archived"` (shared ones: `stays: "shared"`). An archived exclusive item named in a saved draft of an active course is a blocker with `code: "delete_blocked_by_course_draft"`. The delete runs through the same functions as `DELETE` (course first, then each module and section), in one transaction: one `module_deleted` and one `section_deleted` audit event per deleted item (`source: "course_cascade_delete"`) plus the `course_cascade_deleted` summary. The FK order above is now the module writer's (`deleteModule`) and `deleteSectionInTx`'s |
| `GET` | `/api/admin/content/courses/:courseId/enrollments` | List active enrollments for a course, each with the participant + derived status (#496/EN-2) |
| `POST` | `/api/admin/content/courses/:courseId/enrollments` | Assign — body `{ userIds?: string[], department?: string, dueAt?: string\|null }`. Individual list and/or department materialisation. Idempotent per user; audited (#496/EN-2) |
| `DELETE` | `/api/admin/content/courses/:courseId/enrollments/:userId` | Revoke (soft) a participant's enrollment; audited (#496/EN-2) |
| `GET` | `/api/admin/content/classes` | List classes (cohorts) with member + assigned-course counts (#645/CL-2) |
| `POST` | `/api/admin/content/classes` | Create a class — body `{ name, description? }` (#645/CL-2) |
| `GET` | `/api/admin/content/classes/:classId` | One class. **#1198 (2.186.0): open to every producer** (reading), like content (#1165). Carries `canManage` for the viewer (owner or administrator; the system class only for an administrator); the screen shows the class read-only when it is false. `404` for an unknown id. Every write route below stays behind ownership |
| `POST` | `/api/admin/content/classes/:classId/archive` | Archive a class (soft). System classes rejected `400` (#645/CL-2, route form from #1046) |
| `POST` | `/api/admin/content/classes/:classId/restore` | Restore an archived class |
| `DELETE` | `/api/admin/content/classes/:classId` | ⚠️ **Deletes the class permanently**, with its members, course assignments and owners (#1046: same route form as courses and sections). Only an archived class: an active one gives `400 class_not_archived`, a system class `400 system_class_immutable`. Before #1046 this route archived; do not use it to archive |
| `GET` | `/api/admin/content/classes/:classId/members` | List class members (#645/CL-2) — returns **name and e-mail**. **#1198 (2.186.0): open to every producer**, also for classes they do not own and the system class (#943 had closed it; product owner 26.11.2026 opened it, weighing the names and e-mails: producers already see participants in the course report). A participant still gets `403` (the admin-content role gate) |
| `POST` | `/api/admin/content/classes/:classId/members` | Add a member — body `{ userId }` (#645/CL-2). **`400 class_archived`** (`details: { action: "add_member", classId }`) when the class is archived (2026-11-08): the class is read with its row locked in the same transaction as the write, so an archive at the same moment either waits or is seen. Restore the class first; removing a member still works |
| `DELETE` | `/api/admin/content/classes/:classId/members/:userId` | Remove a member (#645/CL-2) |
| `GET` | `/api/admin/content/classes/:classId/courses` | List courses assigned to the class (#645/CL-2). **#1198 (2.186.0): open to every producer** (#943 had closed it). Each row carries `coursePublished` / `courseArchived` (#967) — assignments to an unreachable course are **not** hidden (a hidden row is a row nobody can remove), they are flagged so the screen can explain why nobody is progressing. **2.181.9 (#1192):** `courseVersionMajor`, so the screen can warn that a new deadline on a course at version 2+ requires the new version from holders of an older certificate |
| `POST` | `/api/admin/content/classes/:classId/courses` | Assign a course — body `{ courseId, dueAt?\|null }` (#645/CL-2). **`400 class_archived`** (`details: { action: "assign_course", classId }`) when the class is archived (2026-11-08), as for members. **2.181.8 (#1192):** on a course the class already has, this updates the deadline (the class screen's «Lagre frist»); `dueSetAt` moves only when the date changes, and `dueAt: null` removes the deadline. No assignment e-mail |
| `DELETE` | `/api/admin/content/classes/:classId/courses/:courseId` | Unassign a course (#645/CL-2) |
| `GET` | `/api/admin/content/users/search?q=` | Search users by name/email (min 2 chars, capped 20) for class membership (#645/CL-3) |

Classes (cohorts) assign a course to a group of participants dynamically: a participant is assigned a course if they belong to a class it is assigned to (evaluated at read time, never materialised). The built-in **"Alle deltakere"** system class covers all PARTICIPANT users. `GET /api/courses` and `GET /api/courses/enrollments` reflect class assignments (the latter with `source: "CLASS"`). Entra-linked classes (`kind=ENTRA`) are gated by the `classEntraLinkingEnabled` platform config (default off, CL-5).
| `POST` | `/api/admin/content/courses/localize-copy` | LLM-translate course title/description (no course id: the body carries the text). `422 translation_structure_changed` if the translation adds or drops a frame (#1109, see «The translator keeps the frames») |
| `POST` | `/api/admin/content/courses/:courseId/duplicate` | **#1169 (2.191.0).** «Dupliser kurs»: a NEW course with the **same** modules and sections (shared references, not copies; product owner 2026-11-26), built in one transaction through `createCourse` + `setCourseItems`. Open to every author (reading the source is open, #1165; no ownership guard); the caller becomes the copy's only owner. The copy: title with « (kopi)» in each locale; description, certification level, discussion settings and themes copied; `RESTRICTED`, unpublished, v1.0, no slug, no `sortOrder`, `contentRevision` 1; the items in the same order with the same `discussionsEnabled`. Not copied: owners, classes and assignments, enrollments, certificates, a pending course draft, `CourseVersion` rows. Empty body; `201 { course, links }`. `Idempotency-Key` is keyed per source course (`courses.duplicate:<courseId>`). Errors (nothing created): `404 course_not_found`, `400 course_archived` (the source), `400 course_item_archived` (`details.itemType`) or `400 course_duplicate_item` (an item). Audit: `course_created`, `course_items_updated` and `course_duplicated { courseId, sourceCourseId, itemCount }`. Not reachable with an agent token. **2.195.0:** the copy's `copiedFromId` is the source (#1153), and each module requirement (`minModuleMajor`) is the source's, not the module's current major version (product owner 2026-11-28). |
| `PATCH` | `/api/admin/content/courses/:courseId/title` | **#1169 slice 4c (2.192.0).** «Døp om» in the course list. Owner guard (`requireContentOwnership`). Body `{ title, expectedTitle }` (strict): `title` is the full locale map (the list merges), `expectedTitle` the stored text the row showed — the draft's title when a draft has one (`draftTitle` in `GET /courses`), else the course's. One content lock (`renameCourse`, courseDraft.ts): a different working title (`sameLocalizedText`) → `409 course_changed`, nothing written; the same name → nothing written. Published → the title goes into the draft (`saveCourseDraft` rules; a new draft holds only `title` and the course's items with `discussionsEnabled`, so publishing it changes only the name, minor version). Not published → written to the course (`updateCourse` with the revision). `200 { renamedIn: "draft" | "course" | "unchanged" }`. Errors: `400 validation_error`, `400 course_archived`, `404 course_not_found`, `409 course_draft_unreadable`, `409 course_has_draft` (unpublished with a draft). Audit: `course_draft_saved` or `course_updated`. Not reachable with an agent token. |
| `GET` | `/api/admin/content/courses/:courseId/export-package` | **Open to every author** (product owner 2026-09-08, #1031; #903 had made it owner-only — corrected 2026-11-15, #1165: this row still said owner-only). Export envelope (inlines modules **and** sections in order, #512). #934 (2.136.0): `course.course.versionMajor` and `versionMinor` as information; the import does not read them, and a file without them is read as before. An empty course returns `422 course_not_exportable`. Section figures/images travel inline as base64 (#749, see below) |
| `POST` | `/api/admin/content/courses/import` | Import a course envelope (recreates sections via `items`, falls back to modules-only v1). Recreates section assets + remaps `asset:` refs (#749). Larger 35 MB body limit to carry inlined assets. **#937:** also accepts a bare course payload `{ course: {…} }`; anything unrecognisable returns `400 not_an_export_envelope` (a code, not prose — clients render it in the author's language). **Modes (2.214.0, #1140 etappe 4b):** `createNew` (default) and `updateExisting` with `targetId`; `replaceExisting` is removed for courses (`400 import_mode_unsupported`). **#942 (security):** `updateExisting` requires ownership of `targetId` (403 `content_ownership` otherwise). On a published course `updateExisting` writes to the course's draft and never publishes or unpublishes. **Agent tokens (2.215.0):** only `updateExisting` with `targetId`. **#957/#996:** responsen bærer `heldBackByTranslationGate: boolean` (gjelder `createNew`). `true` betyr at kurset ble lagret som **utkast** selv om kilden var publisert, fordi minst én modul eller seksjon mangler et språk, eller (#1095) fordi en modul reiste som upublisert utkast i fila og kurset ikke kan publiseres rundt den. Uten feltet fikk forfatteren `201 Created` uten forklaring. |
| `DELETE` | `/api/admin/content/courses/:courseId` | Delete course. #1151: only an archived course (`400 delete_requires_archived`); `400 course_has_completions` when certificates were issued (the course stays archived). #1152: the course's `ContentOwner` rows are deleted with it. #1152 (4a-2), in this order after `course_has_completions`: `400 course_has_completed_without_certificate` (`details: { count }`) when participants meet the requirement without a certificate (or, 2.169.0, `400 course_requirement_unclear` when the requirement cannot be reconstructed and someone has passed or read part of what fell out), and `400 course_has_pending_reviews` (`details: { count }`) while a submission in any of the course's modules awaits assessment, manual review or appeal, and (#1185, 2.174.0) `400 course_has_unfinished_submissions` (`details: { count, untilDate }`) while a participant delivered text less than 7 days ago without finishing the module. The requirement is measured as it was when the course was archived (see the codes below). The learner locks of everyone who submitted to any of the course's modules are taken first, under the content lock, so a decision cannot land in the middle. `204` on success; `404 course_not_found` when the course no longer exists. #1156: section reads made in the course are kept without a course (`courseId` null) and still count in the other courses with the section; «completed without certificate» counts reads made in other courses only up to `archivedAt` |

#### Arkivert innhold kan ikke legges inn i et kurs (#938/#992)

Både `PUT /:courseId/items` og legacy-ruta `PUT /:courseId/modules` avviser arkiverte moduler og
seksjoner med `400`. De to feilene er **med vilje forskjellige**, fordi de krever ulik handling av
klienten:

| Situasjon | Melding |
|---|---|
| Elementet finnes, men er arkivert | `One or more modules/sections are archived and cannot be added to a course.` |
| Elementet finnes ikke | `One or more modules/sections do not exist.` |

Ingenting skrives på veien til avslaget — kontrollen skjer før transaksjonen, så en avvist forespørsel
lar kursets sekvens stå urørt.

⚠️ **Merk for integrasjonsklienter:** legacy-ruta svarte tidligere `204` uansett modulstatus. En
klient som sender en arkivert modul-ID får nå `400`. Regelen finnes fordi arkivert innhold i et
publisert kurs blokkerte fullføring permanent (#938).

Regelen gjelder **ikke** upubliserte utkast — de kan legges inn, og utelates i stedet fra deltakerens
sekvens (se `doc/DECISIONS.md`, «Upublisert innhold vises ikke for kandidater i det hele tatt»).

#### Section figures/images carried through export/import (#749, Layer A)

Course export/import now transport a section's figures/images (`SectionAsset`), so figures survive a cross-environment round-trip and the authoring skill's fallback file — not just their markdown `asset:<id>` references. The transport is **additive** to `a2-content-export/v1` (no version-marker change); asset-less files exported before #749 import unchanged.

- **Schema:** each section payload gains an OPTIONAL `assets[]`; each entry is `{ sourceId, filename, mimeType, sizeBytes, contentBase64, sourceLocale?, localizedVariants?: [{ locale, contentBase64 }] }`. `sourceId` is the source-environment `SectionAsset` id — used only to match `asset:<sourceId>` markdown refs, never persisted as an id.
- **Export** inlines each `SectionAsset` blob (and every #657 localized SVG variant) as base64. Enforced caps: **5 MB per asset** and a **25 MB total-decoded-asset budget per envelope** — export fails `400 validation_error` if the total is exceeded (a figure is never silently dropped).
- **Import** decodes each asset, enforces the **mime allowlist** (`image/svg+xml`, `image/png`, `image/jpeg`, `image/gif`, `image/webp`) and the 5 MB per-asset cap, **re-sanitises SVG** (base + variants; scripts/handlers/`foreignObject`/`<a>` stripped — defence in depth), stores it to a fresh blob under the new section, creates the `SectionAsset` row (preserving `sourceLocale`/localized variants), then **rewrites the section's active `bodyMarkdown`** so every `asset:<sourceId>` points at the new asset id. A failing asset surfaces a clear `400` naming the section/asset (no silent skip). Ordering is create-section → create-assets → re-save markdown with remapped refs, so the persisted active version never references source ids. See `doc/design/COURSE_FIGURES_AND_ASSETS.md` (Layer A). Skill figure *design* (Layer B) is a later phase.

**A picture that is missing from storage does not stop the export (2.225.0).** Before, one `SectionAsset` row whose file was gone
made the whole export answer `500` — for the course, for the section, for «Dupliser» on a section, and for a course file imported
back into its course (the import builds a fresh package to compare with). Now the file is made without what is missing, and each
section payload says what it left out:

```json
"missingAssets": [{ "sourceId": "<SectionAsset id>", "filename": "flyt.svg", "whole": true }]
```

`whole: true` — the original is gone and the picture is not in `assets[]`. `whole: false` — the picture is there, without a
translated variant or another layout that was gone. The field is absent when nothing was missing. The text still refers to the
picture (`asset:<sourceId>`), as at the source, where it was just as broken. **Import does not read the field.** Imported into the
same section the reference still points at the existing row; imported as something new it stays as it was. Only «not found»
is tolerated (`404` with error code `BlobNotFound` from blob storage, a missing file in the local folder): no access, a network
error, a missing container and anything else still fail the export, so an outage or a wrong setup cannot produce a file that
silently lacks every picture. The clients show the file names in a warning (`public/static/export-missing-assets.js`): with
«Eksportert»/«Kopi opprettet» when the file is made, and with the import receipt when a file that carries `missingAssets` is
imported (course import, section import, «Erstatt fra fil»).

#### Envelope scopes (#433, #512, #916)

`a2-content-export/v1` carries exactly one payload, named by `scope`:

| `scope` | Payload field | Endpoints |
|---|---|---|
| `module` | `module` | `GET /modules/:id/export-package` · `POST /modules/import` |
| `course` | `course` (inlines modules **and** sections in order) | `GET /courses/:id/export-package` · `POST /courses/import` |
| `section` | `section` | `GET /sections/:id/export-package` · `POST /sections/import` |

The schema refines `scope` against the payload in both directions, so an envelope can neither claim
a payload it lacks nor smuggle one it does not name; each import endpoint additionally rejects a
foreign scope with `400 scope_mismatch` rather than half-importing it. The `section` payload is the
**same object** a course envelope inlines under `items[].section` — the *payload* is byte-compatible
either way. What a course file actually holds under `items[]` is one level higher: the course ITEM
`{ type, sortOrder, section }`. Lifting one out therefore yields a fragment, not an envelope, and
until #937 that produced a raw Zod dump. All three import endpoints now **wrap what they can**
(see the import rows below), so the fragment a course file gives you imports directly. Adding `section`
did not change the format version: older files have no `section` field and validate exactly as before.

### Learning sections (#476)

| Method | Route | Description |
|---|---|---|
| `POST` | `/api/admin/content/sections` | Create a section (`title` + `bodyMarkdown`) → section + version 1. Optional `draft`, `clientRef`, `agentRunId`, and (#763, Layer B) `assets[]` inline figures/images — imported + `asset:<sourceId>` refs remapped, `assetMap` (`sourceId→assetId`) echoed back. Larger 15 MB body for inlined assets. **Auto-publish-on-save is conditional (#916):** if the translation gate finds a gap the section is created as a DRAFT and the response carries `translationGate: { heldBack: true, issues[] }` |
| `GET` | `/api/admin/content/sections` | List sections. `courses: [{ id, title }]` and `courseCount` are the **active** courses that contain the section; an archived course is not listed or counted (#1149). #1152 (4b): `retention` on archived sections, see «`retention` on archived rows» above. `versionNo` is the **published** version's number; **#1163:** `latestVersionNo` is the newest version's (the draft), which «Døp om», the bulk title translation and «Publiser» send back as `expectedVersionNo`. `title` is the working title |
| `GET` | `/api/admin/content/sections/:sectionId` | Section detail. `canManage` says whether the caller may manage the section (owner or administrator; 2.89.0) — the editor hides lifecycle and write actions when false. `bodyMarkdown` + `versionNo` come from the **newest** version (the draft the author is working in); `title` is the author's working title, raw (send it back as `expectedTitle`); `hasUnpublishedChanges` is true when the newest version is not the published one (#916). **#1163 (2.166.0):** also what participants see — `publishedVersionNo` and `publishedTitle` (the published version's number and title, `null` without one) — `draftSavedAt` (when the draft over the published version was saved, else `null`) and `courses: [{ id, title }]` (the active courses containing the section, as in the list; the publish dialog names them) |
| `PUT` | `/api/admin/content/sections/:sectionId` | **#1163 (2.166.0): the editor's one save.** Body `{ title, bodyMarkdown, expectedVersionNo, expectedTitle }` — title and text in **one** transaction under the content lock, with what the tab loaded (`versionNo` and the raw `title` from the detail; both required, `400 validation_error` without). Writes a **new, unpublished** version (title and text) and sets the working title; participants keep seeing the published version until `POST …/publish`. Courses get no new version here. Someone saved since (a newer version, or a working title changed without one): **`409 section_changed`** (`details: { expectedVersionNo, currentVersionNo, titleChanged }`) and nothing is written. Archived: `400 section_archived`. Owner or administrator. Response `{ section, altWarnings }`. **#1163 skive 2 (2.167.0):** optional `sourceLocale` (`nb`/`nn`/`en-GB`, the language the author wrote in). With it, the save also translates the **figures the draft has added**: SVG figures the new text refers to (`asset:<id>`) that the published version does **not** refer to, and that lack a language (in any layout). Only the missing languages are made; a figure keeps its stored `sourceLocale` (a figure without one gets `sourceLocale`). The language model and the image files run **before** the lock (a stale tab or an archived section is refused before any call); the `SectionAsset` rows are written in the save's transaction **after** the revision check — a `409` changes no figure and its new files are removed. A figure that cannot be translated is left as it was and counted. Response then also carries `figureTranslation: { translated, failed }`. The text itself arrives translated: the editor translates the changed fields before it saves (`POST …/sections/localize`). Without `sourceLocale` (a 2.166.0 tab, API callers) no figure is translated |
| `PATCH` | `/api/admin/content/sections/:sectionId/title` | Rename (the list's «Døp om» and «Oversett det som mangler»). **#1163 (2.166.0):** a new name is a **draft** — a new unpublished version with the new title and the newest version's text; the same name again writes nothing. **Required** `expectedVersionNo` (the list's `latestVersionNo`; `400 validation_error` without it, since 2.168.0) and optional `expectedTitle` (the row's raw `title`): stale → `409 section_changed`, nothing written. Courses get no new version here (before 2.166.0 a rename went live at once and gave them a minor version) |
| `POST` | `/api/admin/content/sections/:sectionId/publish-versioned` | #1140 etappe 5b (2.219.0): publish the newest version as a minor or a major version. Body `{ versionKind: "minor" \| "major", expectedVersionNo? }`. **Minor** goes to the courses that stand on the section's newest major version (each gets a minor course version). **Major** changes no course; each course takes it into use with `shownMajor` on the section item («Ta i bruk»). A version that has been published before cannot become a major version: `409 section_version_number_fixed`. A section that has never been published becomes 1.0 either way. Same gate and `409 section_changed` as `…/publish`. |
| `POST` | `/api/admin/content/sections/:sectionId/publish` | Re-point active version to latest (G1 needs content, #705). Blocked `422 publish_blocked_by_validation` with `issues[]` (`field` + `missingLocales`) when a participant-visible field lacks a locale (#916). **#1163 (2.166.0):** optional body `{ expectedVersionNo }` — the version the author saw in the dialog; a newer one exists → **`409 section_changed`**, nothing published. Without it (the course cascade, older tabs) the newest is published. The gate measures **the version being published** — its title and text, not the working title. Publishing is what gives the courses containing the section a minor version (once; publishing the version that is already active gives none) |
| `GET` | `/api/admin/content/sections/:sectionId/export-package` | **Open to every author** (the #943 guard was removed 2026-09-08; corrected 2026-11-15, #1165: this row still said owner-only). Standalone `a2-content-export/v1` envelope with `scope: "section"` — the same section payload a course export inlines, so the two are interchangeable. Figures/images travel inline as base64 under the 25 MB total-asset cap. A section with no version returns `422 section_not_exportable` (#916). **#1163 (2.166.0):** `title`/`bodyMarkdown`/`audit` are the **newest** version's (its own title). When a draft sits over the published version, the payload also carries `publishedVersion: { title, bodyMarkdown, audit }` — what participants see; the same in each section of a course export. `POST /courses/import` with `createNew` recreates it as it was: `publishedVersion` becomes v1 (active, through the publish gate as before), the draft v2, unpublished on top. A standalone section import, and «Oppdater dette kurset», use only the newest (they never publish); an older server ignores the field |
| `POST` | `/api/admin/content/modules/import` | Import a `scope: "module"` envelope. **#937:** also accepts a course item `{ type: "MODULE", sortOrder, module }` lifted out of a course file, or a bare module payload (recognised by `module` + `activeVersion`); both are wrapped server-side. A wrong scope returns `400 scope_mismatch`; an unrecognisable file returns `400 not_an_export_envelope` |
| `POST` | `/api/admin/content/sections/import` | Import a `scope: "section"` envelope. `mode: "createNew"` (default) creates a fresh section; `mode: "replaceExisting"` + `targetId` appends a new version to an **owned** target (403 `content_ownership` otherwise). A wrong scope returns `400 scope_mismatch`. **Accepts three shapes (#937):** a full envelope, a course item `{ type: "SECTION", sortOrder, section }` lifted out of a course file, or a bare section payload — the last two are wrapped server-side, and the synthesized envelope is recorded in the audit event as `envelopeSynthesized: true` (its `exportedAt` is the import time, not an export time). Anything else returns `400 not_an_export_envelope` with a human `message` instead of Zod issues; clients render the CODE in the author's language, never the server text. **The import always lands unpublished** (`published: false` in the response) — publishing is an explicit act after review, as for module import (#896 §9). Assets go through the same `stageSectionAssets` path as course import. Response `{ sectionId, sectionVersionId, assetCount, published, links }` (#916) |
| `POST` | `/api/admin/content/sections/:sectionId/unpublish` | Unpublish. Blocked `400 content_in_use` if the section is in an active course (G2, #705). #1149: an archived course does not block |
| `POST` | `/api/admin/content/sections/:sectionId/archive` | Archive. Blocked `400 content_in_use` if in an active course (G2); auto-unpublishes (I3, #705). #1149: an archived course does not block. #1150: a saved draft of an active course whose item list includes the section blocks too (`400 content_in_course_draft`); a draft of an archived course does not |
| `POST` | `/api/admin/content/sections/:sectionId/restore` | Restore an archived section (lands in Utkast, #705) |
| `DELETE` | `/api/admin/content/sections/:sectionId` | Delete. #1151: only an archived section (`400 delete_requires_archived` first). Blocked `400` while the section is in any course, **archived courses included** (#1149): `content_in_use` when all of them are active, `content_in_archived_course` when at least one is archived (`details` says which). Names the courses (#705). Then `content_in_issued_certificate` / `content_in_legacy_certificate`, then #1152 `400 delete_blocked_by_course_draft` when a saved draft of an active course names it. The section's `ContentOwner` rows are deleted with it (#1152) |
| `POST` | `/api/admin/content/sections/preview` | Render markdown → sanitised HTML (same F3/X1 policy as participant view). Body `{ markdown, locale?, variant? }`; `variant: "moduleText"` (2.96.1) renders a module's text — step by step, write it yourself and flashcards stay plain text, as the participant gets it. Default `"section"`. |
| `POST` | `/api/admin/content/sections/localize` | LLM-translate title + bodyMarkdown to another locale (markdown-preserving). Rate-limited. **#1109:** `422 translation_structure_changed` with `details.locale` and `details.fields[].problems` when the translation changed the frames — see «The translator keeps the frames». **#1163 skive 2:** the section editor calls it on «Lagre» (only the fields changed since the last save, from the language that changed, one call per source and target language) and from «Fyll inn det som mangler» (only the gaps the publish gate named). Nothing is written by this route |
| `POST` | `/api/admin/content/sections/:sectionId/assets` | Upload a section image (multipart `file`). PNG/JPEG/GIF/WebP/SVG, max 5 MB. SVG is sanitised server-side before storage (scripts/handlers/`foreignObject`/`<a>` stripped, #657). Returns `asset` + `ref` (`asset:<id>`). |
| `GET` | `/api/admin/content/sections/:sectionId/assets` | List section assets. |

**Icon library (#1079):** `GET /static/icons/:name.svg` serves one icon from the platform's own library (Lucide, vendored as `public/static/icons/lucide-icons.json`). Open — no authentication, no roles: icons are not content, and an `<img>` in section text cannot carry a token. `:name` is Lucide's name (`[a-z0-9]+(-[a-z0-9]+)*`); the response is `image/svg+xml` (24 × 24, stroked in the platform's text colour) with `Cache-Control: public, max-age=86400`. An unknown or malformed name gives `404 { "error": "unknown_icon" }`. Section markdown references an icon as `![](icon:<name>)`; the renderer rewrites it to this route and drops unknown names, and the agent-authoring validation reports an unknown name as `unknown_icon` (error).

The participant/preview serve endpoint `GET /api/content-assets/:assetId` accepts an optional `?locale=` query: when a translated SVG variant exists for that locale it is returned, else the original. SVG responses carry `Content-Security-Policy: …; sandbox` + `X-Content-Type-Options: nosniff` as defence-in-depth for direct navigation (#657).

**Layouts (#1079).** An SVG figure can have a narrow layout beside the wide one. `?layout=narrow` asks for it; a figure without one, and an unknown layout name, answer with the wide layout (never an error). Two response headers say what was served and what the figure has, so a client can tell from one request whether asking again at another width is any use:

| Header | Value |
|---|---|
| `X-Asset-Layout` | `wide` or `narrow` — the layout of the file in the response |
| `X-Asset-Layouts` | the layouts the figure has, comma-separated: `wide` or `wide,narrow` |

Language goes before layout: asked for the narrow layout in a language the figure has only in the wide one, the answer is the wide layout in that language (`doc/DECISIONS.md`). Access rules are the same for every layout.

The narrow layout arrives through import and the authoring API as `layoutVariants` on the asset (`[{ "layout": "narrow", "contentBase64": "…", "localizedVariants": [...] }]`), and is carried by export. It is refused with `asset_layout_unknown` (not `narrow`, or given twice), `asset_layout_not_svg` (the asset is a raster image) or `asset_layout_text_mismatch` (its labels differ from the wide figure, in the original or in a translated variant). The validate report of an authoring package reports the same codes at `…assets[n].layoutVariants`. Manual upload in the section editor is unchanged: one file, the wide layout.

---

## Admin - Modules

| Method | Route | Role(s) |
|---|---|---|
| `GET` | `/api/admin/modules` | ADMINISTRATOR, SUBJECT_MATTER_OWNER |

---

## Admin - Platform

| Method | Route | Role(s) |
|---|---|---|
| `GET` | `/api/admin/platform` | ADMINISTRATOR — includes `certificateBackground: boolean` (#580), `operationsEmails: string[]` and `operationsRecipientCount` (#1222). A count of 0 means nobody gets the operational alerts. |
| `PUT` | `/api/admin/platform` | ADMINISTRATOR — all fields optional. `operationsEmails: string[]` sets who gets the operational alerts; `[]` falls back to stored administrators (#1222). |
| `POST` | `/api/admin/platform/certificate-background` | ADMINISTRATOR — multipart `file` (PNG/JPEG/GIF/WebP, max 15 MB). Sets the platform-wide diploma background (#580). |
| `DELETE` | `/api/admin/platform/certificate-background` | ADMINISTRATOR — clears the diploma background (#580). |
| `GET` | `/api/admin/platform/failed-assessments` | ADMINISTRATOR — submissions still STUCK after assessment gave up: a FAILED job, no decision, no active job (#953). Self-clearing — a queued retry or a decision removes the row. |
| `POST` | `/api/admin/platform/course-completions/external` | ADMINISTRATOR — registrerer kursbevis for et kurs tatt utenfor plattformen (#1145, `doc/design/PLAN_1145.md`). Body `{ courseId, userIds[≤200], reference, dryRun?, relatedCourseIds?[≤5] }`; **`dryRun` er `true` når feltet mangler**. Svar `{ dryRun, course, results: [{ userId, outcome, certificateId? }] }`, utfall `would_create`/`created`/`exists`/`exists_older_version`/`exists_related_course`/`not_reachable`/`unknown_user`/`busy`. 409 for et upublisert eller arkivert kurs. Én låst transaksjon per person med revisjon (`course_completion_registered_external`); idempotent. Agent-token får 403. Beviset får `source: "external"`, `completedAt: null` i `GET /api/courses/completions[/:id]`, og telles ikke som aktivitet. |
| `GET` | `/api/admin/platform/archived-content-purge` | ADMINISTRATOR — nødstoppen for slettejobben for arkivert innhold (#1152 4c). Svar `{ enabled }`. `true` når raden `archived_content_purge_enabled` i `PlatformConfig` mangler eller er noe annet enn `false`. |
| `PUT` | `/api/admin/platform/archived-content-purge` | ADMINISTRATOR — slår slettejobben av eller på (#1152 4c). Body `{ enabled: boolean }`; svar `{ enabled }`. Skriver raden og revisjonshendelsen `archived_content_purge_toggled` i samme transaksjon. Jobben leser raden før hvert element, så en runde som pågår, stopper før neste sletting; uten omstart; overlever en infrastrukturutrulling. 400 `invalid_request` ved feil form. |
| `POST` | `/api/admin/platform/failed-assessments/:submissionId/retry` | ADMINISTRATOR — re-queues the assessment. 409 if the submission already has a decision. Separate from `POST /api/assessments/:id/run`, which is ownership-scoped to the submitter and returns 404 for an administrator (#953). #1202 (2.223.0): the audit trail records `failed_assessment_retried` (`{ submissionId, jobId }`, the administrator as actor), which is kept; the queue's own `assessment_job_enqueued` is still purged after seven days. |

**Certificate background image (#580):** the uploaded image is stored in blob (reusing F4 asset
storage) and referenced from platform key-value config — no new model. It is served
**unauthenticated** at `GET /certificate-background` (a non-sensitive branding image; `404` when
none is set), so the certificate page's CSS background and the admin preview `<img>` can load it
without auth headers. `GET /api/courses/completions/:certificateId` returns
`certificateBackgroundUrl` (`/certificate-background` or `null`).

---

## Admin - Org Sync

| Method | Route | Role(s) |
|---|---|---|
| `POST` | `/api/admin/sync/org` | ADMINISTRATOR |
| `POST` | `/api/admin/sync/org/delta` | ADMINISTRATOR. #1202 (2.223.0): logs `org_sync_started_by_admin` (`{ kind: "delta", userCount }`, the administrator as actor) before the sync runs; that event is kept, unlike `org_sync_completed`, which is purged after seven days. |
| `POST` | `/api/admin/sync/org/entra` | ADMINISTRATOR — import the configured Entra group's members (Graph, managed identity) as platform users so they're searchable before first login. `400` if `ENTRA_USER_SYNC_GROUP_ID` is unset. Runbook: `doc/ops/ENTRA_USER_SYNC_690.md` (#690). #1202 (2.223.0): logs `org_sync_started_by_admin` (`{ kind: "entra" }`) before the sync runs, also when it fails; the scheduled sync does not. |

---

## Workspace UIs

Static workspace pages are served from `public/`.
These URLs are not role-gated by Express itself; access is enforced by the authenticated API calls each page makes, and navigation visibility comes from the canonical capability contract exposed through `/participant/config`.

| URL | Primary capability roles |
|---|---|
| `/participant` | PARTICIPANT, ADMINISTRATOR, REVIEWER |
| `/participant/completed` | 301 → `/participant` (2.126.0; siden er fjernet) |
| `/review` | REVIEWER, APPEAL_HANDLER, ADMINISTRATOR |
| `/calibration` | Runtime-configurable via `calibrationWorkspace.accessRoles` (default SUBJECT_MATTER_OWNER, ADMINISTRATOR) |
| `/admin-content` | SUBJECT_MATTER_OWNER, ADMINISTRATOR |
| `/admin-content/courses` (+ `/courses/new`, `/courses/:id`) | SUBJECT_MATTER_OWNER, ADMINISTRATOR |
| `/admin-content/sections` | SUBJECT_MATTER_OWNER, ADMINISTRATOR |
| `/results` | SUBJECT_MATTER_OWNER, ADMINISTRATOR, REPORT_READER |
| `/profile` | any authenticated |
| `/admin-platform` | ADMINISTRATOR |

## Domain-rule error codes (#999)

A rule in the domain said no — as opposed to Zod rejecting the request shape. These return `400`
with a code the client can look up, and the numbers the sentence needs as **fields**, not as prose
interpolated into `message`.

| Code | Meaning | `details` |
|---|---|---|
| `content_in_use` | The module or section is part of an **active** course (not archived; published or draft) and cannot be unpublished, archived or deleted. #1149: an archived course no longer stops unpublish or archive, and is not counted or named here | `{ count, courseTitles }` |
| `content_in_archived_course` | #1149: **delete only.** The module or section is part of at least one **archived** course. Deleting counts every course, archived ones too (`CourseItem` → module/section is `onDelete: Restrict`). `courseTitles` names all the courses, `archivedCourseTitles` the archived ones. The way out is to delete the archived course first (#1152); then the item is free. Restoring the course to take the item out would cost the archived course the content it keeps | `{ count, courseTitles, archivedCount, archivedCourseTitles }` |
| `content_in_course_draft` | #1150: **archive only** (`POST …/modules/:id/archive`, `POST …/sections/:id/archive`). The module or section is used by at least one active course **only through a saved draft** of it (#1140). `courseTitles` names every course that uses it (list or draft), `draftCourseTitles` those where it is only in the draft; `uses` has one row per course with `via: "course" \| "draft"`. A separate code because `content_in_use`'s text («remove it from the courses, or unpublish them») does not help against a draft. Without drafts the answer is `content_in_use` as before. Unpublish is not affected | `{ count, courseTitles, draftCount, draftCourseTitles, uses }` |
| `content_in_issued_certificate` | The content is named in an issued certificate and can never be deleted | `{ count }` |
| `content_in_legacy_certificate` | The section is in a certificate issued before we recorded what it covered | `{ count }` |
| `course_has_active_participants` | Someone is part-way through the course, so it cannot be retired. #1150 (2a-1): «part-way» is what «Mine kurs» shows as «I gang»: no certificate for the course's **current** major version, not all steps done, and started (a submission on a non-archived module in the course, or a read that counts for the current major version). Whether the course is published, or visible to the participant, is not asked. Same number as `archive-preview`'s `inProgressCount`. #1150 (2a-2): only returned when `POST …/archive` is called **without** `expected`; with `expected` the number is a confirmation | `{ count }` |
| `course_already_archived` | #1150 (2a-2): `POST …/courses/:id/archive` on a course that is already archived | — |
| `course_not_archived` | #1150 (2a-2): `POST …/courses/:id/restore` on a course that is not archived | — |
| `course_archived` | #1151 (G5, «archived is read-only»): the course is archived. Every write to it is refused until it is restored: `PUT …/courses/:id`, `PUT …/content`, `PUT …/items` (also with an agent token), `PUT …/modules`, `PUT …/draft`, `POST …/draft/publish`, `POST …/publish` (plain and cascade), `POST …/unpublish`, and `POST …/courses/import` with `replaceExisting`/`updateExisting` on it. Before #1151 only assignment (enrollments, classes) returned it. Still allowed: restore, delete (`DELETE`, cascade), export, owners, discarding a draft, revoking an enrollment, unassigning a class | `{ id }` (assignment: none) |
| `module_version_older_minor` | #1140 etappe 3a (2.207.0): `POST …/module-versions/:id/publish` or `…/publish-versioned` on a numbered version when a higher minor of the same major exists. Restore it as a new version instead; nothing written | `{ version, newest }` |
| `module_archived` | #1151: the module is archived; every write is refused until it is restored: title, `POST …/versions`, `…/module-versions`, `…/rubric-versions` (also `/ensure`, `/sync-blueprint`), `…/prompt-template-versions`, `…/mcq-set-versions`, `…/benchmark-example-versions`, `…/module-versions/:id/restore`, `…/mcq-questions`, `…/unpublish`, calibration thresholds, and `POST …/modules/import` with `replaceExisting` on it. `POST …/module-versions/:id/publish` and `…/publish-versioned` still answer `422 publish_blocked_by_validation` with an `item_archived` issue (the gate runs before the lock); `module_archived` is the answer under the lock | `{ id }` |
| `section_archived` | #1151: the section is archived; every write is refused until it is restored: title, content, assets (upload and translated figures), publish, unpublish, and `POST …/sections/import` with `replaceExisting` on it (also a course `updateExisting` that would give it a new version). Replaces `section_archived_cannot_publish` | `{ id }` |
| `module_already_archived` / `module_not_archived` | #1151: `POST …/modules/:id/archive` on an archived module / `…/restore` on one that is not. Before: an English message under `archive_module_failed` / `restore_module_failed` | — |
| `module_has_submissions` | #1152: `DELETE …/modules/:id` on an archived module that participants have submitted to. It stays archived for good, with the results. #1176 (2.172.0): only **delivered** submissions count. A submission that was only opened (an `MCQ_ONLY` module version, status `SUBMITTED`, no AI declaration or attachment, no assessment job, decision, appeal, manual review, LLM evaluation or pass, and any MCQ attempt neither completed nor answered; `content/openedOnlySubmission.ts`) does not hold the module back, and is deleted with it. Free text that was delivered but not yet assessed always counts (in a module with free text the submission is created when the text is delivered) | `{ count }` (delivered submissions) |
| `module_has_certification` | #1152: `DELETE …/modules/:id` on an archived module that participants hold a certification for (checked after `module_has_submissions`) | `{ count }` (certification rows) |
| `delete_blocked_by_course_draft` | #1152: **delete only** (`DELETE …/modules/:id`, `DELETE …/sections/:id`). A saved draft (#1140) of an active course names the item. Same rule as archiving (`content_in_course_draft`), but only the drafts count here: the course lists have their own delete guards (all courses). A draft of an archived course does not count. Checked after the course and history guards | `{ count, draftCourseTitles }` |
| `course_has_completed_without_certificate` | #1152 (4a-2): `DELETE …/courses/:id` (and a blocker in `cascade-delete-preview`). Participants have met the course requirement without a certificate: issuing skips archived courses. The requirement is measured with the issuing rules (per-course credit with the module major, the read rule of the current major, an empty requirement completes no one), except that items archived **together with** this course count: a module that is not archived or has `archivedWithCourseId` = the course; a section participants can read now, or archived with the course with `activeVersionIdBeforeArchive` set. A module archived on its own and a section never published do not count. A certificate (not `external`) for the current major is not "without". The course must be restored and published for them to get it. When that requirement is EMPTY because its items were archived after the course without following it, see `course_requirement_unclear` | `{ count }` (participants) |
| `course_requirement_unclear` | #1152 (2.169.0): `DELETE …/courses/:id` (and a blocker in `cascade-delete-preview`). The requirement as archived is empty because its items were archived strictly after the course without following it (a shared module that followed ANOTHER course into the archive, or an item archived on its own), so what the course required cannot be reconstructed. The course is kept when a participant without a certificate has a valid pass (`ModulePass`, not invalidated) on at least one of those modules or a read of at least one of those sections, in any course and at any time (not the issuing rules: the requirement is unknown). Doubt keeps (`doc/DECISIONS.md`). Same position as `course_has_completed_without_certificate` (the two cannot both apply) | `{ count }` (participants) |
| `appeal_course_archived` | 2.170.0: `POST /api/submissions/:submissionId/appeals`. The course is archived: the submission's module is archived, or every course it is in is archived. An archived course cannot be appealed, and a fail or an appeal has no effect on it (product owner 21.11.2026, `doc/DECISIONS.md`). A module that is also in an active course, or in no course, can still be appealed. Checked under the learner lock, before anything is written | none |
| `course_has_pending_reviews` | #1152 (4a-2): `DELETE …/courses/:id` (and a blocker in `cascade-delete-preview`). Submissions in **every** module in the course's item list, archived or not and whatever its marks (a shared module archived on its own after the course has left the requirement above, but its pending case can still complete someone), from any participant, that can still change: not finished (`SUBMITTED`, `PROCESSING`, `SCORED`, `UNDER_REVIEW` = manual review) or with an appeal that is not `RESOLVED`/`REJECTED`/`SUPERSEDED`. Goes away by itself when they are resolved. Checked after `course_has_completed_without_certificate` | `{ count }` (submissions) |
| `course_has_unfinished_submissions` | #1185 (2.174.0): `DELETE …/courses/:id` (and a blocker in `cascade-delete-preview`, and `kept` in `retention`). In a module that is not `MCQ_ONLY`, the submission is created when the text is delivered and the assessment job only when the multiple choice is sent; in between it is `SUBMITTED` without a job. Such a submission in any of the course's modules holds the course back for 7 Oslo calendar days from `submittedAt` (product owner 21.11.2026). After that the course can be deleted; the module and the text stay. Comes after `course_has_pending_reviews` | `{ count, untilDate }` (participants; `YYYY-MM-DD`, the first Oslo date the course can be deleted, from the latest such delivery) |
| `purge_confirmation_outdated` | #1152 (QA gate 4a), `409`: `POST …/modules/purge-unpublished` without `expectedModuleIds` (a page from before the change). Reload and confirm again; nothing was deleted | — |
| `delete_requires_archived` | #1151 (G4 on the server): `DELETE` on a course, module or section that is not archived, and `cascade-delete` / `cascade-delete-preview` on a course that is not archived. Checked before the other delete guards. The bulk purge of unpublished modules is the opposite rule and does not use it | `{ itemType: "COURSE" \| "MODULE" \| "SECTION", id }` |

**#1150 (2a-2), `409` from `POST …/courses/:id/archive`:** `course_archive_needs_confirmation` (`{ moduleCount, sectionCount }`) — called
without `expected` (an old tab, or a direct call) while modules or sections would follow the course into the archive; the text tells
the author to reload the page to see which. `course_archive_preview_changed` (`{ inProgressCount, follows: { moduleIds, sectionIds } }`)
— `expected` no longer matches the analysis under the lock; the dialog fetches the preview again. Nothing is written in either case.

`message` is unchanged and still carries a Norwegian sentence. It is logged, and it is what an API
consumer without a translation table gets. **It is no longer what a user sees** — the client
formats the sentence from the code and `details`.

⚠️ Every route renders these through one helper (`routes/helpers/respondWithAppError.ts`), which
matches the global error middleware. Fourteen routes previously wrote `{ error, message }` by hand
and dropped `details`; the placeholders then reached the screen unfilled.

Other guards still throw `validation_error` with prose, and the client still falls back to showing
that `message`. That fallback shrinks as more guards get codes — it is not a licence to add new
prose-only errors.
