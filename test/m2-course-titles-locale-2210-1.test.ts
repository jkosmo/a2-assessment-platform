import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { preBodyApiLimiter } from "../src/middleware/rateLimiting.js";
import { localizeContentText } from "../src/i18n/content.js";
import { courseRevision, withRevision } from "./support/courseRevision.js";

// 2.210.1 (#1140, stage-testen 2026-12-11): modul- og seksjonsnavnene i dialogene for kursets publisering stod på engelsk for norske
// lesere. Titlene ble laget med `flattenStoredLocalized`, som velger engelsk først fordi den er laget for MÅLING. Nå lokaliseres de
// med leserens språk (`localizeContentText`), i tjenesten (`displayTitle` i coursePublishService.ts).
//
// Hver vei inn der en slik tittel lages, prøves her gjennom ruta, på nb, nn og en-GB. Titlene er ulike på hvert språk, så en tittel
// som kommer ut på feil språk, gir feil tekst:
//   1. GET  …/publish-preview          (forhåndsvisningen i «Publiser kurs»)       `unpublishedItems[].title`
//   2. POST …/publish                  409 course_has_unpublished_items            `unpublishedItems[].title`
//   3. POST …/publish {publishItems}   422 course_publish_blocked_by_items         `details.unpublishedItems[].title`
//   4. GET  …/:courseId                kursdetaljen («Dette går ut med kurset»)   `course.newVersions.items[].title`
//   5. GET  …/draft                    utkastet (versjonsdialogen)                 `draft.newVersions.items|leftOut[].title`
//   6. POST …/draft/publish            422 course_pending_blocked (sperredialogen) `details.items[].title`
//   7. GET  …/pending-versions         (gammel rute til 3d)                        `items|notOwnedItems[].title`

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const T = (text: string) => ({ "en-GB": text, nb: text, nn: text });
let seq = 0;
const tag = (name: string) => `${name} 22101 ${RUN}-${seq++}`;
/** En tittel som er ulik på hvert språk. */
const tri = (name: string) => ({ "en-GB": `EN ${name}`, nb: `NB ${name}`, nn: `NN ${name}` });
const LOCALES = ["nb", "nn", "en-GB"] as const;
type Locale = (typeof LOCALES)[number];
const PREFIX: Record<Locale, string> = { nb: "NB", nn: "NN", "en-GB": "EN" };

function smo() {
  const suffix = `${RUN}-${seq++}`;
  return { "x-user-id": `e22101-smo-${suffix}`, "x-user-email": `e22101.smo.${suffix}@x.test`, "x-user-name": "Fagansvarlig", "x-user-roles": "SUBJECT_MATTER_OWNER", "x-locale": "nb" };
}
type Headers = Record<string, string>;
const on = (as: Headers, locale: Locale) => ({ ...as, "x-locale": locale });

beforeEach(async () => {
  for (const ip of ["::ffff:127.0.0.1", "127.0.0.1", "::1"]) preBodyApiLimiter.resetKey(ip);
});
afterAll(async () => {
  await prisma.$disconnect();
});

type Item = { type: "MODULE"; moduleId: string } | { type: "SECTION"; sectionId: string };
type Titled = { id: string; title: string | null };
const C = "/api/admin/content/courses";
const show = (body: unknown) => JSON.stringify(body).slice(0, 600);
const titleOf = (list: Titled[] | undefined, id: string) => list?.find((item) => item.id === id)?.title;

async function newVersion(as: Headers, moduleId: string) {
  const set = await request(app).post(`/api/admin/content/modules/${moduleId}/mcq-set-versions`).set(as).send({
    title: T("Sett"),
    questions: [{ stem: T("Hva er riktig?"), options: [T("Riktig"), T("Galt")], correctAnswer: T("Riktig"), rationale: T("Fordi.") }],
  });
  expect(set.status, show(set.body)).toBe(201);
  const version = await request(app).post(`/api/admin/content/modules/${moduleId}/module-versions`).set(as).send({
    assessmentMode: "MCQ_ONLY",
    mcqSetVersionId: set.body.mcqSetVersion.id,
    assessmentPolicy: { passRules: { mcqMinPercent: 50 }, mcq: { reviewAfterSubmit: true, shuffleQuestions: false } },
  });
  expect(version.status, show(version.body)).toBe(201);
  return version.body.moduleVersion.id as string;
}

/** En modul med én versjon, ikke publisert. `title` uten et språk gjør den uferdig (porten krever alle tre). */
async function unpublishedModule(as: Headers, title: Record<string, string>) {
  const created = await request(app).post("/api/admin/content/modules").set(as).send({ title, certificationLevel: "basic" });
  expect(created.status, show(created.body)).toBe(201);
  const moduleId = created.body.module.id as string;
  return { moduleId, v1: await newVersion(as, moduleId) };
}

async function publishedModule(as: Headers, title: Record<string, string>) {
  const m = await unpublishedModule(as, title);
  const published = await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions/${m.v1}/publish`).set(as).send({});
  expect(published.status, show(published.body)).toBe(200);
  return m;
}

async function unpublishedSection(as: Headers, title: Record<string, string>) {
  const created = await request(app).post("/api/admin/content/sections").set(as).send({ title, bodyMarkdown: T("Innhold."), draft: true });
  expect(created.status, show(created.body)).toBe(201);
  return created.body.section.id as string;
}

async function course(as: Headers, items: Item[], options: { publish?: boolean } = {}) {
  const created = await request(app).post(C).set(as).send({ title: T(tag("kurs")), certificationLevel: "basic", sortOrder: 2, enrollmentPolicy: "OPEN" });
  expect(created.status, show(created.body)).toBe(201);
  const courseId = created.body.course.id as string;
  const set = await request(app).put(`${C}/${courseId}/items`).set(as).send(await withRevision(courseId, { items, version: "minor" }));
  expect(set.status, show(set.body)).toBe(204);
  if (options.publish !== false) {
    const published = await request(app).post(`${C}/${courseId}/publish`).set(as);
    expect(published.status, show(published.body)).toBe(200);
  }
  return courseId;
}

describe("2.210.1: modul- og seksjonsnavn i «Publiser kurs» (kaskaden) på leserens språk", () => {
  it("forhåndsvisningen, 409 og 422 gir nb på nb, nn på nn og engelsk på en-GB, for modul og seksjon. KONTROLL: ingenting er publisert", async () => {
    const author = smo();
    const colleague = smo();
    const ownName = tag("egen modul");
    const sectionName = tag("seksjon");
    const theirName = tag("kollegas modul");
    const own = await unpublishedModule(author, tri(ownName));
    const section = await unpublishedSection(author, tri(sectionName));
    const theirs = await unpublishedModule(colleague, tri(theirName));
    const courseId = await course(author, [
      { type: "MODULE", moduleId: own.moduleId },
      { type: "SECTION", sectionId: section },
      { type: "MODULE", moduleId: theirs.moduleId },
    ], { publish: false });

    for (const locale of LOCALES) {
      const as = on(author, locale);
      const p = PREFIX[locale];

      // 1. Forhåndsvisningen.
      const preview = await request(app).get(`${C}/${courseId}/publish-preview`).set(as);
      expect(preview.status, show(preview.body)).toBe(200);
      const listed = preview.body.unpublishedItems as Titled[];
      expect(titleOf(listed, own.moduleId), `forhåndsvisningen, egen modul, ${locale}`).toBe(`${p} ${ownName}`);
      expect(titleOf(listed, section), `forhåndsvisningen, seksjon, ${locale}`).toBe(`${p} ${sectionName}`);
      expect(titleOf(listed, theirs.moduleId), `forhåndsvisningen, kollegas modul, ${locale}`).toBe(`${p} ${theirName}`);

      // 2. «Publiser kurs» uten bekreftelse: 409 med elementene.
      const asked = await request(app).post(`${C}/${courseId}/publish`).set(as).send({});
      expect(asked.status, show(asked.body)).toBe(409);
      expect(asked.body.error).toBe("course_has_unpublished_items");
      expect(titleOf(asked.body.unpublishedItems, own.moduleId), `409, egen modul, ${locale}`).toBe(`${p} ${ownName}`);
      expect(titleOf(asked.body.unpublishedItems, section), `409, seksjon, ${locale}`).toBe(`${p} ${sectionName}`);

      // 3. Med bekreftelse: kollegas modul stopper (2.210.0), 422 med elementene.
      const blocked = await request(app).post(`${C}/${courseId}/publish`).set(as).send({ publishItems: true });
      expect(blocked.status, show(blocked.body)).toBe(422);
      expect(blocked.body.error).toBe("course_publish_blocked_by_items");
      const reported = blocked.body.details.unpublishedItems as Titled[];
      expect(titleOf(reported, theirs.moduleId), `422, kollegas modul, ${locale}`).toBe(`${p} ${theirName}`);
      expect(titleOf(reported, own.moduleId), `422, egen modul, ${locale}`).toBe(`${p} ${ownName}`);
    }

    // KONTROLL: 422-ene publiserte ingenting.
    const row = await prisma.course.findUniqueOrThrow({ where: { id: courseId }, select: { publishedAt: true } });
    expect(row.publishedAt).toBeNull();
    expect((await prisma.module.findUniqueOrThrow({ where: { id: own.moduleId }, select: { activeVersionId: true } })).activeVersionId).toBeNull();
  });
});

describe("2.210.1: modulnavn i kursets «Publiser» (nye versjoner) på leserens språk", () => {
  it("kursdetaljen, utkastet (også det som står igjen), sperren 422 og den gamle `pending-versions` gir leserens språk", async () => {
    const author = smo();
    const colleague = smo();
    const ownName = tag("egen publisert");
    const theirName = tag("kollegas publisert");
    const newName = tag("uferdig ny");
    const own = await publishedModule(author, tri(ownName));
    const theirs = await publishedModule(colleague, tri(theirName));
    const courseId = await course(author, [{ type: "MODULE", moduleId: own.moduleId }, { type: "MODULE", moduleId: theirs.moduleId }]);
    // Nye versjoner av begge, lagt klar etter at kurset er publisert: den egne går ut med kurset, kollegas står igjen (`not_owned`).
    await newVersion(author, own.moduleId);
    await newVersion(colleague, theirs.moduleId);
    // En ny modul uten nynorsk tittel: den stopper kursets «Publiser» (`course_pending_blocked`). Nynorsk faller tilbake som
    // `localizeContentText` gjør (standardspråket, så engelsk).
    const unfinishedTitle = { "en-GB": `EN ${newName}`, nb: `NB ${newName}` };
    const unfinished = await unpublishedModule(author, unfinishedTitle);

    for (const locale of LOCALES) {
      const as = on(author, locale);
      const p = PREFIX[locale];

      // 4. Kursdetaljen (uten utkast).
      const detail = await request(app).get(`${C}/${courseId}`).set(as);
      expect(detail.status, show(detail.body)).toBe(200);
      expect(titleOf(detail.body.course.newVersions?.items, own.moduleId), `kursdetaljen, ${locale}`).toBe(`${p} ${ownName}`);
      expect(titleOf(detail.body.course.newVersions?.leftOut, theirs.moduleId), `kursdetaljen, står igjen, ${locale}`).toBe(`${p} ${theirName}`);

      // 7. Den gamle ruta (til 3d).
      const pending = await request(app).get(`${C}/${courseId}/pending-versions`).set(as);
      expect(pending.status, show(pending.body)).toBe(200);
      expect(titleOf(pending.body.items, own.moduleId), `pending-versions, ${locale}`).toBe(`${p} ${ownName}`);
      expect(titleOf(pending.body.notOwnedItems, theirs.moduleId), `pending-versions, andres, ${locale}`).toBe(`${p} ${theirName}`);
    }

    // Et utkast med den uferdige nye modulen.
    const saved = await request(app).put(`${C}/${courseId}/draft`).set(author).send({
      loaded: { expectedRevision: await courseRevision(courseId) },
      items: [{ type: "MODULE", moduleId: own.moduleId }, { type: "MODULE", moduleId: theirs.moduleId }, { type: "MODULE", moduleId: unfinished.moduleId }],
    });
    expect(saved.status, show(saved.body)).toBe(200);

    for (const locale of LOCALES) {
      const as = on(author, locale);
      const p = PREFIX[locale];
      const expectedUnfinished = localizeContentText(locale, JSON.stringify(unfinishedTitle));

      // 5. Utkastet.
      const draft = await request(app).get(`${C}/${courseId}/draft`).set(as);
      expect(draft.status, show(draft.body)).toBe(200);
      const newVersions = draft.body.draft.newVersions;
      expect(titleOf(newVersions.items, own.moduleId), `utkastet, ${locale}`).toBe(`${p} ${ownName}`);
      expect(titleOf(newVersions.items, unfinished.moduleId), `utkastet, uferdig, ${locale}`).toBe(expectedUnfinished);
      expect(titleOf(newVersions.leftOut, theirs.moduleId), `utkastet, står igjen, ${locale}`).toBe(`${p} ${theirName}`);
      expect(newVersions.publishable).toBe(false);

      // 6. «Publiser»: 422 med elementene (sperredialogen).
      const blocked = await request(app).post(`${C}/${courseId}/draft/publish`).set(as).send({
        loaded: { draftId: draft.body.draft.id, revision: draft.body.draft.revision },
        versionIds: (newVersions.items as Array<{ versionId: string }>).map((item) => item.versionId),
      });
      expect(blocked.status, show(blocked.body)).toBe(422);
      expect(blocked.body.error).toBe("course_pending_blocked");
      expect(titleOf(blocked.body.details.items, unfinished.moduleId), `422, uferdig, ${locale}`).toBe(expectedUnfinished);
      expect(titleOf(blocked.body.details.items, own.moduleId), `422, egen, ${locale}`).toBe(`${p} ${ownName}`);
    }
  });
});
