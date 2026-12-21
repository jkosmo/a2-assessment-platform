import { prisma } from "../../db/prisma.js";
import { resolveCopiedFrom } from "../content/copiedFrom.js";
import { runContentWrite, type ContentWriteTx } from "../../db/contentLock.js";
import { AppError, ConflictError, DomainRuleError, NotFoundError, ValidationError } from "../../errors/AppError.js";
import { sectionVersionTitle } from "./sectionTitle.js";
import { discardableDraft } from "../content/draftDiscard.js";
import { recordAuditEvent } from "../../services/auditService.js";
import { auditActions, auditEntityTypes, agentAuthoringAuditMetadata, type AgentAuthoringContext } from "../../observability/auditEvents.js";
import {
  assertSectionNotInActiveCourse,
  assertSectionNotInIssuedCertificate,
  courseDeleteHold,
  findAllCoursesContainingItems,
  findAllCoursesContainingSection,
  findCourseDraftDeleteBlocks,
  type CourseUse,
  type LifecycleReader,
} from "./contentLifecycle.js";
import { firstDeleteBlock, type DeleteCheck } from "../content/deleteCheck.js";
import { applyMinorVersionToCoursesContaining, sameLocalizedText } from "./courseVersioning.js";
import { activateSectionVersion, type SectionVersionKind } from "./sectionVersioning.js";
import { randomUUID } from "node:crypto";
import {
  stageSectionAssets,
  collectSectionAssetBlobPaths,
  reclaimAssetBlobs,
  prepareDraftFigureTranslations,
  applyDraftFigureTranslations,
  type IncomingSectionAsset,
  type PreparedFigureTranslation,
} from "./assetCommands.js";
import type { SupportedLocale } from "../../i18n/locale.js";
import { addContentOwner, deleteContentOwnersOf } from "../content/contentOwnershipService.js";
import { assertNotArchived, assertNotArchivedBeforeLock, deleteRequiresArchivedError } from "../content/archivedGuard.js";
import {
  validateSectionTranslationCompleteness,
  type ValidationIssue,
} from "../adminContent/contentValidationService.js";

// #763 (Layer B): the agent section-create route inlines figures/images (base64), so the JSON body
// can exceed the 5 MB global parser. Sized to cover a handful of SVG figures + localized variants
// after base64 inflation. Applied to ONLY the /sections route prefix in app.ts (mirrors the
// /courses/import pattern); every other endpoint stays at 5 MB.
export const SECTION_CREATE_BODY_LIMIT_BYTES = 15 * 1024 * 1024; // 15 MB

// One inline figure/image an agent supplies alongside a section (see authoringSectionAssetSchema).
// The same shape the import of a file takes: one type, so a field a figure can carry (#1079: its
// other layouts) cannot be known to one way in and unknown to the other.
export type SectionAssetImportInput = IncomingSectionAsset;

// #763 (Layer B): rewrite every `asset:<sourceId>` markdown reference to the created SectionAsset
// id, using the sourceId→newId map built when the assets are staged. Wider grammar ([a-zA-Z0-9_-]) than the
// import path's remap because authoring sourceIds are client-chosen ref tokens (may carry `_`/`-`),
// not DB cuids. Refs with no mapping are left untouched (a mistyped ref is not silently mangled).
export function remapAssetRefs(serializedMarkdown: string, idMap: Map<string, string>): string {
  if (idMap.size === 0) return serializedMarkdown;
  return serializedMarkdown.replace(/asset:([a-zA-Z0-9_-]+)/g, (whole, sourceId: string) => {
    const mapped = idMap.get(sourceId);
    return mapped ? `asset:${mapped}` : whole;
  });
}

// =========================================================================
// #916: the translation publish gate for sections (mirrors #896 S4 for modules)
// =========================================================================
// A section is reading material the participant meets directly, so a language hole has the same
// consequence as it does in a module — and therefore the same rule. The gate lives here, in the
// command layer, rather than on the publish route: a section reaches participants through FOUR
// doors, and a gate on one of them is a detour sign, not a gate. See
// doc/FEATURE_SURFACE_MAP.md § 23.
//
// | Door | Behaviour |
// |------|-----------|
// | `publishSection` (author's button, and the course cascade's publish step) | throws 422 `publish_blocked_by_validation` |
// | `createSection` with auto-publish (`draft` not set) | held back to DRAFT; the write succeeds |
// | standalone section import (#916) | always lands unpublished by decision, so it never reaches the gate |
//
// #1163: «Lagre» publiserer ikke lenger (`saveSection` og `updateSectionTitle` lager et utkast), så
// porten gjelder bare publiseringen — og den måler versjonen som publiseres, med dens tittel. Den gamle døra
// «lagring holdes tilbake» finnes ikke lenger. Oppretting uten `draft: true` publiserer fortsatt og har fortsatt porten (holdt
// tilbake i stedet for å kaste, så teksten aldri går tapt).
export type SectionTranslationGate = {
  /** True when the section may become (or stay) the participant-visible active version. */
  ok: boolean;
  /** Blocking issues carrying `field` + `missingLocales`, ready for the UI's gap-fill action. */
  issues: ValidationIssue[];
};

/** Run the gate over a section's stored (serialized) title + body. No DB access, no flattening. */
export function evaluateSectionTranslationGate(input: {
  title: string | null | undefined;
  bodyMarkdown: string | null | undefined;
}): SectionTranslationGate {
  const issues = validateSectionTranslationCompleteness(input);
  return { ok: issues.length === 0, issues };
}

// Section CRUD + versioning (#485/B1) for course learning sections (#476).
// #1163: som Module/ModuleVersion — en lagring lager en ny, upublisert versjon (med tittel og tekst), og «Publiser» peker
// `activeVersionId` på den. Localized fields (title, bodyMarkdown) arrive already serialized to JSON strings by the
// route layer, exactly like createCourse.

// AA-2 (#650): `draft: true` keeps the section in Utkast (activeVersionId stays
// null) — same state a restored section lands in (I3). Content lives in version 1;
// publishSection re-points to it. Default (false) preserves auto-publish-on-save.
// AA-5 (#653): creation is audited; agent-orchestrated creates carry
// source/clientRef/agentRunId in the metadata.
export async function createSection(input: {
  title: string;
  bodyMarkdown: string;
  actorId?: string;
  draft?: boolean;
  agent?: AgentAuthoringContext;
  // #796: a transactional import pre-generates the section id so its asset blobs can be staged under the
  // final `sections/<id>/…` path before the graph transaction opens. Omitted → the DB generates the id.
  id?: string;
  /** #1153: seksjonen dette er en kopi av. Slås opp før raden lages (`resolveCopiedFrom`); finnes den ikke, ingen kobling. */
  copiedFromId?: string | null;
}, tx?: ContentWriteTx) {
  // #916: door 2 of the publish gate. An explicit `draft: true` already keeps the section
  // unpublished; a language hole now does the same. `heldBackByTranslationGate` distinguishes the
  // two for the caller — the author asked for one and did not ask for the other.
  const gate = evaluateSectionTranslationGate({ title: input.title, bodyMarkdown: input.bodyMarkdown });
  const heldBackByTranslationGate = !input.draft && !gate.ok;
  const keepAsDraft = Boolean(input.draft) || heldBackByTranslationGate;

  const run = async (client: ContentWriteTx) => {
    const copiedFromId = await resolveCopiedFrom(client, "SECTION", input.copiedFromId);
    const section = await client.courseSection.create({
      data: { ...(input.id ? { id: input.id } : {}), title: input.title, ...(copiedFromId ? { copiedFromId } : {}) },
    });
    const version = await client.courseSectionVersion.create({
      data: {
        sectionId: section.id,
        versionNo: 1,
        // #1163: tittelen hører til versjonen.
        title: input.title,
        bodyMarkdown: input.bodyMarkdown,
        publishedBy: keepAsDraft ? null : input.actorId ?? null,
        publishedAt: keepAsDraft ? null : new Date(),
      },
    });
    // #931 pkt 4: `versions` (nyeste først) må med, ellers faller `toDetail` tilbake til den aktive
    // versjonen — den gaten nettopp nektet å flytte — og svaret på en tilbakeholdt lagring viser
    // gammelt (eller tomt) innhold rett etter at forfatteren skrev en side tekst.
    // #1140 etappe 5a: en seksjon som opprettes publisert, blir 1.0.
    if (!keepAsDraft) await activateSectionVersion(client, section.id, version.id);
    const result = await client.courseSection.findUniqueOrThrow({
      where: { id: section.id },
      include: { activeVersion: true, versions: { orderBy: { versionNo: "desc" }, take: 1 } },
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.courseSection,
        entityId: result.id,
        action: auditActions.section.created,
        actorId: input.actorId,
        metadata: {
          sectionId: result.id,
          draft: keepAsDraft,
          heldBackByTranslationGate,
          ...agentAuthoringAuditMetadata(input.agent),
        },
      },
      client,
    );
    // #787 slice 4a: creator becomes sole initial owner (inert until 4b enforcement).
    if (input.actorId) {
      await addContentOwner({ contentType: "SECTION", contentId: result.id, ownerUserId: input.actorId, actorUserId: input.actorId }, client);
    }
    return { ...result, heldBackByTranslationGate, translationGateIssues: gate.issues };
  };
  return tx ? run(tx) : runContentWrite(run);
}

// #763 (Layer B): create a section AND its inline figures/images in one call. Returns the section
// plus the sourceId→assetId map for the API response. Any invalid asset throws — no silent skip.
//
// ⚠️ #1089 — THE FIGURES ARE CHECKED BEFORE THE SECTION EXISTS. This used to create the section
// first and import its figures afterwards. A refused figure answered 400, and left the section
// behind: a draft without its figure, with an `asset:<ref>` in the text that pointed at nothing — and
// an agent that tried again made the section twice. The order is now the one the file import has
// always had (contentImportService): stage the figures (everything is checked before anything is
// written), then create the section and its asset rows in ONE transaction. Either all of it exists
// afterwards, or none of it does. The markdown is written with its final asset ids from the start,
// so nothing has to be patched in place afterwards.
export async function createSectionWithAssets(input: {
  title: string;
  bodyMarkdown: string;
  actorId?: string;
  draft?: boolean;
  agent?: AgentAuthoringContext;
  assets: ReadonlyArray<SectionAssetImportInput>;
}) {
  const sectionId = randomUUID();
  const staged = await stageSectionAssets(sectionId, input.assets);

  const idMap = new Map<string, string>();
  const rows = staged.map((asset) => {
    const id = randomUUID();
    idMap.set(asset.sourceId, id);
    return { id, rowData: asset.rowData };
  });

  let section: Awaited<ReturnType<typeof createSection>>;
  try {
    section = await runContentWrite(async (tx) => {
      const created = await createSection(
        {
          id: sectionId,
          title: input.title,
          bodyMarkdown: remapAssetRefs(input.bodyMarkdown, idMap),
          actorId: input.actorId,
          draft: input.draft,
          agent: input.agent,
        },
        tx,
      );
      for (const row of rows) {
        await tx.sectionAsset.create({ data: { id: row.id, sectionId, ...row.rowData } });
      }
      return created;
    });
  } catch (error) {
    // The transaction rolled back, so no row points at the staged files. Remove them.
    await reclaimAssetBlobs(staged.flatMap((asset) => asset.blobPaths));
    throw error;
  }

  const refreshed = await prisma.courseSection.findUniqueOrThrow({
    where: { id: sectionId },
    include: { activeVersion: true, versions: { orderBy: { versionNo: "desc" }, take: 1 } },
  });
  // #916: carry the gate verdict from createSection through the refresh, or the caller would see a
  // section that is quietly a draft with no explanation of why.
  return {
    section: {
      ...refreshed,
      heldBackByTranslationGate: section.heldBackByTranslationGate,
      translationGateIssues: section.translationGateIssues,
    },
    assetMap: Object.fromEntries(idMap),
  };
}

// =========================================================================
// #1163 skive 1: «Lagre» lager et utkast (doc/design/PLAN_1163_SEKSJON_UTKAST.md)
// =========================================================================
// Begge veiene som lagrer en seksjon — redigererens ene lagring (`saveSection`), og «Døp om» og masseoversettingen i lista
// (`updateSectionTitle`) — går hit:
// en NY, upublisert versjon med tittel og tekst, og arbeidstittelen (`CourseSection.title`) settes til tittelen i den. Ingenting
// når deltakerne før noen publiserer, og kursene får ingen ny versjon her (den hører til publiseringen, `publishSection`).

/** #1163 (prinsipp 6): det fanen så da den ble åpnet. Er seksjonen lagret siden, avvises skrivingen (409 `section_changed`). */
export type SectionRevisionCheck = {
  /** Nummeret på den nyeste versjonen fanen lastet (`versionNo` i detaljen, `latestVersionNo` i lista). */
  expectedVersionNo: number;
  /** Arbeidstittelen fanen lastet, slik tjeneren sendte den (rå tekst). Fanger en tittel gammel kode skrev uten ny versjon. */
  expectedTitle?: string;
};

function assertSectionRevision(
  sectionId: string,
  current: { title: string; latestVersionNo: number | null },
  revision: SectionRevisionCheck | undefined,
) {
  if (!revision) return;
  const versionChanged = (current.latestVersionNo ?? 0) !== revision.expectedVersionNo;
  const titleChanged = revision.expectedTitle !== undefined && revision.expectedTitle !== current.title;
  if (versionChanged || titleChanged) {
    throw new ConflictError(
      "section_changed",
      "The section was saved somewhere else after you opened it. Nothing was saved; copy your text and reload the section.",
      { sectionId, expectedVersionNo: revision.expectedVersionNo, currentVersionNo: current.latestVersionNo, titleChanged },
    );
  }
}

const sectionDraftInclude = { activeVersion: true, versions: { orderBy: { versionNo: "desc" as const }, take: 1 } };

/**
 * #1179: neste versjonsnummer for en seksjon som finnes. Et nummer «Forkast utkast» har slettet, brukes aldri på nytt
 * (`discardedUpToVersionNo`). Den ENE som deler ut nummer for en seksjon som finnes (test/section-version-number-guard.test.js);
 * nye seksjoner (`createSection`, `persistStagedSection`) starter på sitt eget.
 */
export async function nextSectionVersionNo(client: Pick<ContentWriteTx, "courseSection" | "courseSectionVersion">, sectionId: string) {
  const [latest, section] = await Promise.all([
    client.courseSectionVersion.findFirst({ where: { sectionId }, orderBy: { versionNo: "desc" }, select: { versionNo: true } }),
    client.courseSection.findUnique({ where: { id: sectionId }, select: { discardedUpToVersionNo: true } }),
  ]);
  return Math.max(latest?.versionNo ?? 0, section?.discardedUpToVersionNo ?? 0) + 1;
}

/** Den ene skriveren av et seksjonsutkast. Kalleren holder innholdslåsen og har sjekket at seksjonen finnes og ikke er arkivert. */
async function writeSectionDraft(
  client: ContentWriteTx,
  sectionId: string,
  _latestVersionNo: number | null,
  draft: { title: string; bodyMarkdown: string },
) {
  await client.courseSectionVersion.create({
    data: {
      sectionId,
      versionNo: await nextSectionVersionNo(client, sectionId),
      title: draft.title,
      bodyMarkdown: draft.bodyMarkdown,
      publishedBy: null,
      publishedAt: null,
    },
  });
  return client.courseSection.update({
    where: { id: sectionId },
    data: { title: draft.title, updatedAt: new Date() },
    include: sectionDraftInclude,
  });
}

/**
 * #1179 (doc/design/PLAN_1179_FORKAST_UTKAST.md; produkteier 29.11.2026): «Forkast utkast». Sletter de upubliserte versjonene over den
 * publiserte og setter arbeidstittelen tilbake til den publiserte versjonens. Deltakerne merker ingenting; figurene beholdes
 * (spørsmål 1). Fanen skal ha sett det den forkaster (409 `section_changed`); avvist for en arkivert seksjon og en uten publisert
 * versjon (`section_not_published`). Seksjonsversjoner har ingen fremmednøkler inn. Kursene får ingen ny versjon.
 */
export async function discardSectionDraft(sectionId: string, actorId: string | undefined, revision: SectionRevisionCheck) {
  return runContentWrite(async (tx) => {
    const current = await loadSectionForDraft(tx, sectionId);
    assertSectionRevision(sectionId, { title: current.title, latestVersionNo: current.latest?.versionNo ?? null }, revision);
    const section = await tx.courseSection.findUniqueOrThrow({
      where: { id: sectionId },
      select: {
        title: true,
        archivedAt: true,
        discardedUpToVersionNo: true,
        activeVersion: { select: { id: true, versionNo: true, title: true } },
        versions: { select: { id: true, versionNo: true, publishedAt: true } },
      },
    });
    if (!section.activeVersion) {
      throw new DomainRuleError("section_not_published", "The section has no published version to go back to. Archive or delete it instead.");
    }
    const draft = discardableDraft(section.activeVersion, section.versions, section.archivedAt !== null);
    if (!draft) {
      throw new ConflictError("section_changed", "There is no unpublished draft to discard, or it has changed. Nothing was discarded; reload the section.", { sectionId });
    }
    await tx.courseSectionVersion.deleteMany({ where: { id: { in: draft.versionIds }, sectionId, publishedAt: null } });
    const updated = await tx.courseSection.update({
      where: { id: sectionId },
      data: {
        title: sectionVersionTitle(section.activeVersion, section.title),
        discardedUpToVersionNo: Math.max(section.discardedUpToVersionNo ?? 0, ...draft.versionNos),
        updatedAt: new Date(),
      },
      include: sectionDraftInclude,
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.courseSection,
        entityId: sectionId,
        action: auditActions.section.draftDiscarded,
        actorId,
        metadata: { sectionId, discardedVersionNos: draft.versionNos, keptVersionNo: draft.keepsVersionNo },
      },
      tx,
    );
    return updated;
  });
}

/** Seksjonen og nummeret på den nyeste versjonen, etter låsen. Kaster `section_not_found` og `section_archived` (#1151). */
async function loadSectionForDraft(client: ContentWriteTx, sectionId: string) {
  const existing = await client.courseSection.findUnique({ where: { id: sectionId }, select: { id: true, title: true } });
  if (!existing) {
    throw new NotFoundError("CourseSection", "section_not_found", "Course section not found.");
  }
  // #1151: en arkivert seksjon lagres ikke og får ikke nytt navn (også omdøping i lista).
  await assertNotArchived(client, { type: "SECTION", id: sectionId });
  const latest = await client.courseSectionVersion.findFirst({
    where: { sectionId },
    orderBy: { versionNo: "desc" },
    select: { versionNo: true, title: true, bodyMarkdown: true },
  });
  return { title: existing.title, latest };
}

/**
 * #1163: redigererens lagring. Tittel og tekst i ÉN transaksjon under innholdslåsen, med det fanen lastet (`revision`).
 * Lager en ny, upublisert versjon; ingenting skrives ved 409.
 *
 * Skive 2 (prinsipp 3): med `sourceLocale` (språket forfatteren skrev på) oversettes figurene utkastet har lagt til
 * (`prepareDraftFigureTranslations`, assetCommands.ts). Språkmodellen og bildefilene FØR låsen; radene i samme transaksjon som
 * utkastet, etter revisjonssjekken. Avvises lagringen, endres ingen figur, og de nye filene ryddes bort. Teksten oversettes i
 * redigereren før den sendes (admin-content-localized-copy.js), så den er ferdig oversatt her.
 */
export async function saveSection(
  sectionId: string,
  input: { title: string; bodyMarkdown: string },
  revision: SectionRevisionCheck,
  options: { sourceLocale?: SupportedLocale } = {},
) {
  let prepared: PreparedFigureTranslation[] = [];
  let failedFigures: string[] = [];
  if (options.sourceLocale) {
    // Forhåndssjekk før de betalte kallene: en utdatert fane eller en arkivert seksjon får svaret sitt med en gang. Sjekkene som
    // gjelder, står i transaksjonen under.
    const before = await prisma.courseSection.findUnique({ where: { id: sectionId }, select: { title: true } });
    if (!before) throw new NotFoundError("CourseSection", "section_not_found", "Course section not found.");
    await assertNotArchivedBeforeLock({ type: "SECTION", id: sectionId });
    const latest = await prisma.courseSectionVersion.findFirst({ where: { sectionId }, orderBy: { versionNo: "desc" }, select: { versionNo: true } });
    assertSectionRevision(sectionId, { title: before.title, latestVersionNo: latest?.versionNo ?? null }, revision);
    ({ prepared, failed: failedFigures } = await prepareDraftFigureTranslations(sectionId, input.bodyMarkdown, options.sourceLocale));
  }
  let notWritten: PreparedFigureTranslation[] = [];
  let section: Awaited<ReturnType<typeof writeSectionDraft>>;
  let translated: string[] = [];
  try {
    ({ section, translated, notWritten } = await runContentWrite(async (tx) => {
      const current = await loadSectionForDraft(tx, sectionId);
      assertSectionRevision(sectionId, { title: current.title, latestVersionNo: current.latest?.versionNo ?? null }, revision);
      const saved = await writeSectionDraft(tx, sectionId, current.latest?.versionNo ?? null, input);
      const figures = await applyDraftFigureTranslations(tx, sectionId, prepared);
      return { section: saved, translated: figures.applied, notWritten: figures.skipped };
    }));
  } catch (error) {
    // Ingen rad peker på de nye filene: lagringen ble ikke skrevet (409, arkivert, låsen …).
    await reclaimAssetBlobs(prepared.flatMap((figure) => figure.newPaths));
    throw error;
  }
  await reclaimAssetBlobs(notWritten.flatMap((figure) => figure.newPaths));
  return {
    section,
    figureTranslation: options.sourceLocale ? { translated: translated.length, failed: failedFigures.length } : undefined,
  };
}

/**
 * «Døp om» og masseoversettingen av titler i lista (#894). #1163: et nytt navn er et utkast som alt annet — en ny versjon med
 * den nye tittelen og teksten i det siste utkastet. Samme navn som før gir ingen ny versjon.
 *
 * `revision` er det lista så (påkrevd fra 2.168.0).
 */
export async function updateSectionTitle(sectionId: string, title: string, revision: SectionRevisionCheck) {
  // #934 skive 4a: innholdslåsen først.
  return runContentWrite(async (tx) => {
    const current = await loadSectionForDraft(tx, sectionId);
    assertSectionRevision(sectionId, { title: current.title, latestVersionNo: current.latest?.versionNo ?? null }, revision);
    const unchanged = sameLocalizedText(current.title, title) && sameLocalizedText(sectionVersionTitle(current.latest, current.title), title);
    if (unchanged || !current.latest) {
      // En seksjon har alltid minst én versjon (`createSection`); uten en finnes det ingen tekst å legge et utkast på.
      return tx.courseSection.update({ where: { id: sectionId }, data: unchanged ? { updatedAt: new Date() } : { title }, include: sectionDraftInclude });
    }
    return writeSectionDraft(tx, sectionId, current.latest.versionNo, { title, bodyMarkdown: current.latest.bodyMarkdown });
  });
}

export function getSection(sectionId: string) {
  return prisma.courseSection.findUnique({
    where: { id: sectionId },
    include: {
      // Den publiserte versjonen: det deltakerne ser (tekst og, #1163, tittel).
      activeVersion: true,
      // #916/#1163: redigereren viser det forfatteren sist LAGRET — den nyeste versjonen, publisert eller ikke.
      versions: { orderBy: { versionNo: "desc" }, take: 1 },
    },
  });
}

export function listSections() {
  return prisma.courseSection.findMany({
    orderBy: { updatedAt: "desc" },
    include: {
      activeVersion: { select: { id: true, versionNo: true, publishedAt: true } },
      // #1046 steg B: nyeste versjon, så `lifecycle` kan si «published_with_draft» som for moduler.
      // #1163: og nummeret, som «Døp om» og masseoversettingen sender med (`expectedVersionNo`).
      // #1179: `publishedAt` for `discardable` i lista.
      versions: { orderBy: { versionNo: "desc" }, take: 1, select: { id: true, versionNo: true, publishedAt: true } },
    },
  });
}

// #705: enhetlig livssyklus for seksjoner (symmetri med modul/kurs): samme Publiser/Avpubliser/Arkiver/Gjenopprett-vokabular.
// #1163: lagring publiserer ikke lenger; «Publiser» er det eneste som gjør en ny versjon synlig for deltakerne.

// Publiser: re-pek activeVersionId til siste versjon (krever at det finnes en versjon med innhold).
// #934 skive 3: `tx` lar «Publiser nye versjoner» publisere alle elementene og øke kursets versjon i ÉN
// transaksjon — alt eller ingenting, så en levende ny tekst aldri står uten versjonen som hører til.
export async function publishSection(
  sectionId: string,
  actorId?: string,
  tx?: ContentWriteTx,
  // #934 skive 3: «Publiser nye versjoner» og «Publiser kurs» avgjør kursets versjon selv, med forfatterens
  // svar. Alle andre (seksjonens egen side) gir kursene seksjonen ligger i en mindre versjon.
  // #1163: `expectedVersionNo` er versjonen forfatteren så i dialogen. Er det kommet en nyere, publiseres ingenting (409
  // `section_changed`). Uten den (kurskaskaden, faner fra før utrullingen) publiseres den nyeste, som før.
  options?: PublishSectionOptions,
) {
  // #934 skive 4a: sjekkene og skrivingen i samme låste transaksjon.
  return tx ? publishSectionLocked(tx, sectionId, actorId, options) : runContentWrite((locked) => publishSectionLocked(locked, sectionId, actorId, options));
}

// #1140 etappe 5b: `versionKind` er forfatterens valg (seksjonssida, `publish-versioned`) eller kursets («Publiser» på kurset).
// Utelatt: mindre, som før 5b (den gamle ruta, faner fra før, importen).
type PublishSectionOptions = { courseVersionHandledByCaller?: boolean; expectedVersionNo?: number; versionKind?: SectionVersionKind };

async function publishSectionLocked(
  reader: ContentWriteTx,
  sectionId: string,
  actorId: string | undefined,
  options?: PublishSectionOptions,
) {
  const section = await reader.courseSection.findUnique({
    where: { id: sectionId },
    select: { id: true, title: true, archivedAt: true, activeVersionId: true },
  });
  if (!section) {
    throw new NotFoundError("CourseSection", "section_not_found", "Course section not found.");
  }
  // #1151: den felles vakta (`section_archived`). Den erstatter `section_archived_cannot_publish` (#999); teksten til den gamle
  // koden står igjen i klienten for faner fra før.
  await assertNotArchived(reader, { type: "SECTION", id: sectionId });
  const latest = await reader.courseSectionVersion.findFirst({
    where: { sectionId },
    orderBy: { versionNo: "desc" },
    select: { id: true, versionNo: true, title: true, bodyMarkdown: true, publishedAt: true },
  });
  if (!latest) {
    // #999: se forklaringen over.
    throw new DomainRuleError(
      "section_has_no_content",
      "The section has no content to publish.",
    );
  }
  // #1163: publiseringen gjelder versjonen forfatteren så.
  if (options?.expectedVersionNo !== undefined && latest.versionNo !== options.expectedVersionNo) {
    throw new ConflictError(
      "section_changed",
      "The section was saved somewhere else after you opened it. Nothing was published; reload the section.",
      { sectionId, expectedVersionNo: options.expectedVersionNo, currentVersionNo: latest.versionNo, titleChanged: false },
    );
  }
  // #916: door 1 — the explicit publish action, and the step the course cascade calls. Blocking,
  // not a warning: this is the moment the text reaches a participant who may not read the one
  // language it exists in. The issues carry `field` + `missingLocales` so the UI can offer to
  // translate exactly the gaps (#896 S4's contract), not re-parse a sentence.
  // #1163: porten måler versjonen som publiseres — dens tittel og tekst.
  const gate = evaluateSectionTranslationGate({ title: sectionVersionTitle(latest, section.title), bodyMarkdown: latest.bodyMarkdown });
  if (!gate.ok) {
    throw new AppError(
      "publish_blocked_by_validation",
      422,
      "Pre-publish validation found blocking issues. See `issues` for details.",
      { issues: gate.issues },
    );
  }
  // #934 skive 3: et nytt forsøk på en versjon som alt er aktiv, setter ingenting live — ingen ny kursversjon
  // (QA-porten). Leses FØR skrivingen: inne i den er `section` den oppdaterte raden.
  const changed = section.activeVersionId !== latest.id;
  const tx = reader;
  {
    // 2.101.0: versjonen merkes publisert. Bare pekeren ble flyttet før, så eksporten meldte en
    // levende seksjon som upublisert (`audit.publishedAt: null`) — funnet av stage-testen for
    // «Publiser alle». Står datoen alt (publisert ved lagring, eller tidligere), beholdes den.
    if (!latest.publishedAt) {
      await tx.courseSectionVersion.update({
        where: { id: latest.id },
        data: { publishedAt: new Date(), ...(actorId ? { publishedBy: actorId } : {}) },
      });
    }
    // #1140 etappe 5a/5b: versjonen blir levende og får tall, mindre eller hovedversjon. En mindre versjon går til kursene som
    // står på linja (under); en hovedversjon når ingen kurs, for ingen står på den ennå.
    await activateSectionVersion(tx, sectionId, latest.id, options?.versionKind ?? "minor");
    const section = await tx.courseSection.findUniqueOrThrow({ where: { id: sectionId }, include: { activeVersion: true } });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.courseSection,
        entityId: sectionId,
        action: auditActions.section.published,
        actorId,
        metadata: { sectionId },
      },
      tx,
    );
    if (changed && !options?.courseVersionHandledByCaller) await applyMinorVersionToCoursesContaining(tx, { sectionId }, actorId);
    return section;
  }
}

// Avpubliser: nullstill activeVersionId. G2 — kan ikke avpublisere en seksjon som ligger i et aktivt kurs
// (#1149: et arkivert kurs stopper ikke).
export async function unpublishSection(sectionId: string, actorId?: string) {
  // #934 skive 4a: «ligger ikke i noe kurs» sjekkes etter innholdslåsen, i samme transaksjon som skrivingen.
  const updated = await runContentWrite(async (tx) => {
    await assertSectionExists(sectionId, tx);
    // #1151: en arkivert seksjon er alt avpublisert (I3); en avpublisering ville bare skrevet en hendelse som ikke er sann.
    await assertNotArchived(tx, { type: "SECTION", id: sectionId });
    await assertSectionNotInActiveCourse(sectionId, "avpubliseres", tx);
    const section = await tx.courseSection.update({
      where: { id: sectionId },
      data: { activeVersionId: null },
      include: { activeVersion: true },
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.courseSection,
        entityId: sectionId,
        action: auditActions.section.unpublished,
        actorId,
        metadata: { sectionId },
      },
      tx,
    );
    return section;
  });
  return updated;
}

// Arkiver: G2-vakt + auto-avpubliser (I3). Gjenopprett lander i Utkast.
export async function archiveSection(sectionId: string, actorId?: string) {
  // #934 skive 4a: alt etter innholdslåsen. Sjekket før, kunne seksjonen bli lagt inn i et kurs mellom
  // sjekken og arkiveringen (Codex runde 1 nr. 2).
  const updated = await runContentWrite(async (tx) => {
    const existing = await tx.courseSection.findUnique({
      where: { id: sectionId },
      select: { id: true, archivedAt: true },
    });
    if (!existing) {
      throw new NotFoundError("CourseSection", "section_not_found", "Course section not found.");
    }
    if (existing.archivedAt) {
      // #999: se forklaringen over.
      throw new DomainRuleError("section_already_archived", "The section is already archived.");
    }
    // #1149: bare aktive kurs stopper arkiveringen.
    await assertSectionNotInActiveCourse(sectionId, "arkiveres", tx);
    // #1150 skive 2a-2: arkivering for hånd setter IKKE merket fra kursarkiveringen, og nullstiller et som gammel kode lot stå.
    const section = await tx.courseSection.update({
      where: { id: sectionId },
      data: { archivedAt: new Date(), activeVersionId: null, archivedWithCourseId: null, activeVersionIdBeforeArchive: null },
      include: { activeVersion: true },
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.courseSection,
        entityId: sectionId,
        action: auditActions.section.archived,
        actorId,
        metadata: { sectionId },
      },
      tx,
    );
    return section;
  });
  return updated;
}

// Gjenopprett: nullstill archivedAt (lander i Utkast — forfatteren re-publiserer bevisst).
export async function restoreSection(sectionId: string, actorId?: string) {
  const updated = await runContentWrite(async (tx) => {
    const existing = await tx.courseSection.findUnique({
      where: { id: sectionId },
      select: { id: true, archivedAt: true },
    });
    if (!existing) {
      throw new NotFoundError("CourseSection", "section_not_found", "Course section not found.");
    }
    if (!existing.archivedAt) {
      // #999: se forklaringen over.
      throw new DomainRuleError("section_not_archived", "The section is not archived.");
    }
    // #1150 skive 2a-2: gjenopprettet alene lander seksjonen som utkast (I3), og merkene fra kursarkiveringen nullstilles.
    const section = await tx.courseSection.update({
      where: { id: sectionId },
      data: { archivedAt: null, archivedWithCourseId: null, activeVersionIdBeforeArchive: null },
      include: { activeVersion: true },
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.courseSection,
        entityId: sectionId,
        action: auditActions.section.restored,
        actorId,
        metadata: { sectionId },
      },
      tx,
    );
    return section;
  });
  return updated;
}

/**
 * #1150 skive 2a-2: seksjonen følger kurset inn i arkivet. Som «Arkiver» (I3: ingen aktiv versjon), men kurset og versjonen som
 * var publisert, huskes. Den ENE skriveren for seksjoner som setter merkene til noe annet enn null. Kalles bare fra
 * `archiveCourse` (courseArchive.ts), i dens transaksjon, etter at analysen har sagt at seksjonen ikke brukes andre steder og
 * forfatteren har bekreftet lista (test/content-in-use-guard.test.js passer på kallerne).
 */
export async function archiveSectionWithCourse(tx: ContentWriteTx, sectionId: string, courseId: string, actorId: string | undefined, now: Date) {
  const current = await tx.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { activeVersionId: true } });
  const section = await tx.courseSection.update({
    where: { id: sectionId },
    data: { archivedAt: now, archivedWithCourseId: courseId, activeVersionIdBeforeArchive: current.activeVersionId, activeVersionId: null },
    select: { id: true, activeVersionIdBeforeArchive: true },
  });
  await recordAuditEvent(
    {
      entityType: auditEntityTypes.courseSection,
      entityId: sectionId,
      action: auditActions.section.archived,
      actorId,
      metadata: { sectionId, archivedWithCourseId: courseId, activeVersionIdBeforeArchive: section.activeVersionIdBeforeArchive },
    },
    tx,
  );
  return section;
}

/**
 * #1150 skive 2a-2: seksjonen kommer tilbake med kurset den fulgte inn i arkivet, PUBLISERT med samme versjon (produkteier
 * 13.11.2026, unntak fra I3 bare for elementer som fulgte et kurs). Ingen ny versjon av noe kurs: ingenting er endret, og
 * seksjonen lå bare i dette kurset da den ble arkivert (et arkivert element kan ikke legges inn i et kurs eller et utkast).
 * Finnes ikke versjonen lenger, eller hører den ikke til seksjonen, lander seksjonen som utkast. Merkene nullstilles alltid.
 * Kalles bare fra `restoreCourse` (courseArchive.ts).
 */
export async function restoreSectionWithCourse(
  tx: ContentWriteTx,
  sectionId: string,
  courseId: string,
  actorId: string | undefined,
): Promise<{ activeVersionId: string | null; asDraft?: "was_unpublished" | "version_missing" }> {
  const current = await tx.courseSection.findUniqueOrThrow({ where: { id: sectionId }, select: { activeVersionIdBeforeArchive: true } });
  const versionId = current.activeVersionIdBeforeArchive;
  const version = versionId ? await tx.courseSectionVersion.findUnique({ where: { id: versionId }, select: { sectionId: true } }) : null;
  const usable = versionId !== null && version?.sectionId === sectionId;
  const result: { activeVersionId: string | null; asDraft?: "was_unpublished" | "version_missing" } = usable
    ? { activeVersionId: versionId }
    : { activeVersionId: null, asDraft: versionId === null ? "was_unpublished" : "version_missing" };
  await tx.courseSection.update({
    where: { id: sectionId },
    data: { archivedAt: null, archivedWithCourseId: null, activeVersionIdBeforeArchive: null, activeVersionId: null },
  });
  // #1140 etappe 5a: versjonen blir levende igjen gjennom den ene skriveren (den har tall fra før, og beholder det).
  if (result.activeVersionId) await activateSectionVersion(tx, sectionId, result.activeVersionId);
  await recordAuditEvent(
    {
      entityType: auditEntityTypes.courseSection,
      entityId: sectionId,
      action: auditActions.section.restored,
      actorId,
      metadata: { sectionId, restoredWithCourseId: courseId, activeVersionId: result.activeVersionId, ...(result.asDraft ? { asDraft: result.asDraft } : {}) },
    },
    tx,
  );
  return result;
}

export async function deleteSection(sectionId: string, actorId?: string) {
  // #934 skive 4a: alt etter innholdslåsen, i samme transaksjon som slettingen. Sjekket før, kunne seksjonen
  // bli lagt inn i et kurs mellom sjekken og slettingen.
  const result = await runContentWrite((tx) => deleteSectionInTx(tx, sectionId, { actorId }));
  if (!result.deleted) throw new NotFoundError("CourseSection", "section_not_found", "Course section not found.");
  // After commit: reclaim the storage (best-effort — a failed blob delete never fails the delete).
  await reclaimAssetBlobs(result.blobPaths);
}

/**
 * #1152 skive 4a-2: «Slett» for en seksjon i kallerens transaksjon (som holder innholdslåsen): les på nytt, vurder, slett. Knappen
 * (`deleteSection`) og kaskaden går hit. Finnes seksjonen ikke lenger: `not_found`, ingen feil (se `DeleteInTxResult`,
 * courseCommands.ts). Svarer med bildefilene; kalleren rydder dem ETTER commit (`reclaimAssetBlobs`).
 */
export async function deleteSectionInTx(
  tx: ContentWriteTx,
  sectionId: string,
  options: { actorId?: string; source?: string } = {},
): Promise<{ deleted: true; blobPaths: string[] } | { deleted: false; reason: "not_found" }> {
  // #1152 skive 4b: «kan seksjonen slettes?» er den samme utregningen som lista over arkiverte viser (`checkSectionDelete`).
  const check = await checkSectionDelete(sectionId, tx);
  if (check.status === "not_found") return { deleted: false, reason: "not_found" };
  if (check.status === "blocked") throw check.error;
  // #961: tittelen hentes FØR slettingen (`check.title`). Etterpå finnes den ingen steder — revisjonsraden er alt
  // som er igjen, og en id alene lar ingen kjenne igjen hva som forsvant (samme form som
  // modul-sletting, adminContentCommands.ts:376).
  // #758: capture the section's asset blob paths before the delete — SectionAsset rows cascade away
  // with the section, so afterwards there is nothing left to look them up from.
  const blobPaths = await collectSectionAssetBlobPaths([sectionId], tx);
  // Detach activeVersion FK before deleting versions to avoid the self-reference.
  await tx.courseSection.update({ where: { id: sectionId }, data: { activeVersionId: null } });
  await tx.courseSectionVersion.deleteMany({ where: { sectionId } });
  await tx.courseSection.delete({ where: { id: sectionId } });
  // #1152: eierradene går med seksjonen.
  await deleteContentOwnersOf(tx, "SECTION", [sectionId]);
  // #961: sporet committes i SAMME transaksjon som slettingen — mønsteret fra #803
  // (courseCommands.deleteCourse). Et spor som committes utenfor transaksjonen er verre enn
  // ingen: da kan det finnes et spor for noe som ble rullet tilbake, eller mangle for noe som
  // faktisk ble slettet. Sletting var den siste livssyklushandlingen på en seksjon uten spor.
  // #1152: kaskaden skriver også én hendelse per seksjon, med `source`.
  await recordAuditEvent(
    {
      entityType: auditEntityTypes.courseSection,
      entityId: sectionId,
      action: auditActions.section.deleted,
      actorId: options.actorId,
      metadata: { sectionId, title: check.title, archivedAt: check.archivedAt.toISOString(), ...(options.source ? { source: options.source } : {}) },
    },
    tx,
  );
  return { deleted: true, blobPaths };
}

type SectionDeleteSummary = { id: string; title: string; archivedAt: Date | null };
const sectionDeleteSummarySelect = { id: true, title: true, archivedAt: true } as const;

/**
 * #1152 skive 4b: «kan seksjonen slettes?». REGLENE bor her, én gang; dataene leses av `checkSectionDelete` (én seksjon, «Slett», på
 * transaksjonen som holder innholdslåsen) eller `checkSectionDeletes` (mange, lista over arkiverte, uten lås). Vaktene i rekkefølge;
 * den første som slår til, er svaret. `coursesDeletedFirst`: bare lista sender det (se `withoutCoursesDeletedFirst`, contentLifecycle.ts).
 */
async function sectionDeleteRules(
  sectionId: string,
  section: SectionDeleteSummary | null,
  courses: CourseUse[],
  draftBlock: AppError | null,
  reader: LifecycleReader,
  coursesDeletedFirst?: ReadonlySet<string>,
): Promise<DeleteCheck<{ title: string }>> {
  if (!section) return { status: "not_found" };
  // #1151 (G4): bare en arkivert seksjon kan slettes. Før sto regelen bare i klienten.
  if (!section.archivedAt) return { status: "blocked", error: deleteRequiresArchivedError({ type: "SECTION", id: sectionId }) };
  // G2, sletting: ALLE kurs teller, også arkiverte (#1149; `CourseItem` → seksjon er `onDelete: Restrict`).
  // Svaret navngir kursene, og sier hvilke som er arkiverte.
  const inCourses = courseDeleteHold("Seksjonen", courses, coursesDeletedFirst);
  if (inCourses) return { status: "blocked", error: inCourses.error, heldBy: inCourses.courses };
  // #938: G2 over dekker «ligger i et kurs NÅ». Denne dekker «sto i et kursbevis DA» — innhold
  // som er fjernet fra kurset, men som et utstedt diplom fortsatt hviler på.
  const certificate = await firstDeleteBlock([() => assertSectionNotInIssuedCertificate(sectionId, "slettes", reader)]);
  if (certificate) return { status: "blocked", error: certificate };
  // #1152: et lagret utkast til et kurs teller som bruk, som ved arkivering.
  if (draftBlock) return { status: "blocked", error: draftBlock };
  return { status: "deletable", archivedAt: section.archivedAt, title: section.title };
}

/** «Kan seksjonen slettes?» for én seksjon: «Slett» (`deleteSectionInTx`) spør her, på transaksjonen som holder innholdslåsen. */
export async function checkSectionDelete(sectionId: string, reader: LifecycleReader = prisma): Promise<DeleteCheck<{ title: string }>> {
  const [section, courses, drafts] = await Promise.all([
    reader.courseSection.findUnique({ where: { id: sectionId }, select: sectionDeleteSummarySelect }),
    findAllCoursesContainingSection(sectionId, reader),
    findCourseDraftDeleteBlocks({ moduleIds: [], sectionIds: [sectionId] }, reader),
  ]);
  return sectionDeleteRules(sectionId, section, courses, drafts.sections.get(sectionId) ?? null, reader);
}

/**
 * «Kan seksjonen slettes?» for mange seksjoner: lista over arkiverte (archivedRetention.ts). Samme regler som «Slett»
 * (`sectionDeleteRules`); seksjonene, kursene og utkastene leses i én omgang, kursbevisene per seksjon, fire om gangen.
 */
export async function checkSectionDeletes(
  sectionIds: readonly string[],
  reader: LifecycleReader = prisma,
  options: { coursesDeletedFirst?: ReadonlyMap<string, ReadonlySet<string>> } = {},
): Promise<Map<string, DeleteCheck<{ title: string }>>> {
  const ids = [...new Set(sectionIds)];
  const result = new Map<string, DeleteCheck<{ title: string }>>();
  if (ids.length === 0) return result;
  const [sections, courses, drafts] = await Promise.all([
    reader.courseSection.findMany({ where: { id: { in: ids } }, select: sectionDeleteSummarySelect }),
    findAllCoursesContainingItems({ moduleIds: [], sectionIds: ids }, reader),
    findCourseDraftDeleteBlocks({ moduleIds: [], sectionIds: ids }, reader),
  ]);
  const byId = new Map(sections.map((section) => [section.id, section]));
  for (let i = 0; i < ids.length; i += 4) {
    const chunk = ids.slice(i, i + 4);
    const checks = await Promise.all(
      chunk.map((id) => sectionDeleteRules(id, byId.get(id) ?? null, courses.sections.get(id) ?? [], drafts.sections.get(id) ?? null, reader, options.coursesDeletedFirst?.get(id))),
    );
    chunk.forEach((id, j) => result.set(id, checks[j]!));
  }
  return result;
}

async function assertSectionExists(sectionId: string, reader: Pick<ContentWriteTx, "courseSection"> | typeof prisma = prisma) {
  const section = await reader.courseSection.findUnique({ where: { id: sectionId }, select: { id: true } });
  if (!section) {
    throw new NotFoundError("CourseSection", "section_not_found", "Course section not found.");
  }
}
