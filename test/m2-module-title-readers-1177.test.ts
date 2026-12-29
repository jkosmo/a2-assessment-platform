// #1177 skive 2 (doc/design/PLAN_1177_MODUL_TITTEL_I_UTKASTET.md, «Leserkartet for skive 2»; produkteier 28.11.2026, doc/DECISIONS.md
// «Modulens tittel i utkastet», spørsmål 1): leserne tar tittelen i versjonen, ikke arbeidstittelen.
//
// Fiksturen er tilstanden skive 3 lager (en omdøping i et utkast): arbeidstittelen («ARBEID») skiller seg fra hver versjon («V1»,
// «V2»). Til skive 3 er bygget, speiler lagringen navnet i den aktive versjonen, så tilstanden settes rett i databasen.
//   - deltakeren: modullista og modulsida (den aktive, eller den kurset har låst), kursdetaljen (`items` og `modules`; en modul uten
//     aktiv versjon viser den nyeste publiserte), resultatene og «Min statistikk» (innleveringens versjon), e-posten om anke;
//   - forfatteren (`adminFacing`) ser arbeidstittelen;
//   - eksporten skriver den eksporterte versjonens tittel; publiseringsporten måler tittelen i versjonen som publiseres.
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { criterionInAllLanguages } from "./support/criteria.js";

const RUN = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const L = (text: string) => ({ "en-GB": `${text} EN`, nb: text, nn: `${text} NN` });
const J = (text: string) => JSON.stringify(L(text));
let seq = 0;
const tag = (name: string) => `1177s2 ${name} ${RUN}-${seq++}`;
const show = (r: request.Response) => JSON.stringify(r.body).slice(0, 400);
const admin = { "x-user-id": "admin-1", "x-user-email": "admin@company.com", "x-user-name": "Platform Admin", "x-user-roles": "ADMINISTRATOR", "x-locale": "nb" };

afterAll(async () => {
  await prisma.$disconnect();
});

async function learner() {
  const suffix = `${RUN}-${seq++}`;
  const headers = {
    "x-user-id": `t-1177-${suffix}`, "x-user-email": `t.1177.${suffix}@x.test`, "x-user-name": "Person",
    "x-user-department": "Learning", "x-user-roles": "PARTICIPANT", "x-locale": "nb",
  };
  const user = await prisma.user.create({
    data: { externalId: headers["x-user-id"], email: headers["x-user-email"], name: headers["x-user-name"], department: headers["x-user-department"] },
    select: { id: true },
  });
  return { headers, userId: user.id };
}

/**
 * En modul med publiserte versjoner (major.minor) og hver sin tittel («<navn> V<n>»). Den siste er aktiv, med mindre `active: false`.
 * Arbeidstittelen er «<navn> ARBEID».
 */
async function moduleWithVersions(name: string, numbers: Array<[number, number]>, options: { active?: boolean } = {}) {
  const source = await prisma.moduleVersion.findFirstOrThrow({
    where: { module: { activeVersionId: { not: null } } },
    select: { rubricVersionId: true, promptTemplateVersionId: true, mcqSetVersionId: true },
    orderBy: { createdAt: "asc" },
  });
  const base = tag(name);
  const module = await prisma.module.create({ data: { title: J(`${base} ARBEID`), description: J("Arbeidsbeskrivelse") }, select: { id: true } });
  const ids: string[] = [];
  for (const [index, [major, minor]] of numbers.entries()) {
    const version = await prisma.moduleVersion.create({
      data: {
        moduleId: module.id, versionNo: index + 1, versionMajor: major, versionMinor: minor,
        title: J(`${base} V${index + 1}`), description: J(`Beskrivelse V${index + 1}`),
        taskText: J("Oppgave"), assessorExpectedContent: J("Fasit"),
        rubricVersionId: source.rubricVersionId, promptTemplateVersionId: source.promptTemplateVersionId, mcqSetVersionId: source.mcqSetVersionId,
        publishedAt: new Date(),
      },
      select: { id: true },
    });
    ids.push(version.id);
  }
  if (options.active !== false) await prisma.module.update({ where: { id: module.id }, data: { activeVersionId: ids[ids.length - 1] } });
  return { moduleId: module.id, base, ids, nb: (n: number) => `${base} V${n}` };
}

/**
 * Et kurs med modulen. `shown` utelatt: modulens høyeste publiserte hovedversjon (det tilbakefyllingen i 3a ga, og det en ny rad
 * får). Feltet er påkrevd fra 2.212.0 (#1140 3e), så det finnes ikke lenger et ulåst tilfelle med tomt felt.
 */
async function courseWith(moduleId: string, shown?: number) {
  const newest = (await prisma.moduleVersion.aggregate({ where: { moduleId, publishedAt: { not: null } }, _max: { versionMajor: true } }))._max.versionMajor;
  const course = await prisma.course.create({
    data: {
      title: J(tag("kurs")), enrollmentPolicy: "OPEN", publishedAt: new Date(),
      items: { create: [{ itemType: "MODULE", moduleId, sortOrder: 0 }] },
      moduleRequirements: { create: [{ moduleId, minModuleMajor: 1, shownModuleMajor: shown ?? newest ?? 1 }] },
    },
    select: { id: true },
  });
  return course.id;
}

async function passedSubmission(userId: string, moduleId: string, moduleVersionId: string) {
  const submission = await prisma.submission.create({
    data: { userId, moduleId, moduleVersionId, deliveryType: "text", submissionStatus: "COMPLETED", submittedAt: new Date(Date.now() - 60_000), locale: "nb" },
    select: { id: true },
  });
  await prisma.assessmentDecision.create({
    data: {
      submissionId: submission.id, moduleVersionId, mcqScaledScore: 1, practicalScaledScore: 1, totalScore: 80, redFlagsJson: "[]",
      passFailTotal: true, decisionType: "AUTOMATIC", decisionReason: "Fikstur for #1177.", finalisedAt: new Date(),
    },
  });
  return submission.id;
}

describe("#1177 skive 2: deltakerne ser tittelen i versjonen", () => {
  it("modullista og modulsida: den aktive versjonens tittel og beskrivelse; forfatteren (adminFacing) ser arbeidstittelen", async () => {
    const { headers } = await learner();
    const m = await moduleWithVersions("liste", [[1, 0], [2, 0]]);
    await courseWith(m.moduleId);
    const list = await request(app).get("/api/modules").set(headers);
    expect(list.status).toBe(200);
    const row = (list.body.modules as Array<{ id: string; title: string; description: string | null; activeVersion: Record<string, unknown> }>).find((x) => x.id === m.moduleId);
    expect(row?.title).toBe(m.nb(2));
    expect(row?.description).toBe("Beskrivelse V2");
    // Versjonens rå tekst (et lokalisert kart) sendes ikke med.
    expect(row?.activeVersion).not.toHaveProperty("title");
    const page = await request(app).get(`/api/modules/${m.moduleId}`).set(headers);
    expect(page.body.module.title).toBe(m.nb(2));

    const author = await request(app).get("/api/modules?adminFacing=true").set(admin);
    expect((author.body.modules as Array<{ id: string; title: string }>).find((x) => x.id === m.moduleId)?.title).toBe(`${m.base} ARBEID`);
  });

  it("et kurs som har låst hovedversjon 1: modulsida og kursdetaljen viser v1 sin tittel, i items og modules", async () => {
    const { headers } = await learner();
    const m = await moduleWithVersions("laast", [[1, 0], [2, 0]]);
    const courseId = await courseWith(m.moduleId, 1);
    const page = await request(app).get(`/api/modules/${m.moduleId}?courseId=${courseId}`).set(headers);
    expect(page.status, show(page)).toBe(200);
    expect(page.body.module.title).toBe(m.nb(1));
    const detail = await request(app).get(`/api/courses/${courseId}`).set(headers);
    expect(detail.status, show(detail)).toBe(200);
    const item = (detail.body.course.items as Array<{ moduleId?: string; title: string }>).find((x) => x.moduleId === m.moduleId);
    expect(item?.title).toBe(m.nb(1));
    expect((detail.body.course.modules as Array<{ moduleId: string; title: string }>).find((x) => x.moduleId === m.moduleId)?.title).toBe(m.nb(1));

    // KONTROLL: et kurs på hovedversjon 2 viser den aktive (v2).
    const open = await courseWith(m.moduleId);
    const openDetail = await request(app).get(`/api/courses/${open}`).set(headers);
    expect((openDetail.body.course.items as Array<{ moduleId?: string; title: string }>).find((x) => x.moduleId === m.moduleId)?.title).toBe(m.nb(2));
  });

  it("en modul uten aktiv versjon i kursdetaljen: den nyeste PUBLISERTE versjonens tittel, ikke arbeidstittelen", async () => {
    const { headers } = await learner();
    const m = await moduleWithVersions("uten aktiv", [[1, 0], [1, 1]], { active: false });
    // Et nyere utkast med annet navn skal ikke vises.
    await prisma.moduleVersion.create({
      data: {
        moduleId: m.moduleId, versionNo: 3, title: J("Upublisert utkast"), description: null, taskText: J("Oppgave"), assessorExpectedContent: J("Fasit"),
        ...(await prisma.moduleVersion.findUniqueOrThrow({ where: { id: m.ids[0] }, select: { rubricVersionId: true, promptTemplateVersionId: true, mcqSetVersionId: true } })),
      },
    });
    const courseId = await courseWith(m.moduleId);
    const detail = await request(app).get(`/api/courses/${courseId}`).set(headers);
    expect(detail.status, show(detail)).toBe(200);
    const item = (detail.body.course.items as Array<{ moduleId?: string; title: string }>).find((x) => x.moduleId === m.moduleId);
    expect(item?.title).toBe(m.nb(2));
  });

  it("resultatene og «Min statistikk»: tittelen i versjonen deltakeren leverte og besto på", async () => {
    const { headers, userId } = await learner();
    const m = await moduleWithVersions("resultat", [[1, 0], [2, 0]]);
    await courseWith(m.moduleId);
    await passedSubmission(userId, m.moduleId, m.ids[0]!);

    const history = await request(app).get("/api/submissions/history").set(headers);
    expect(history.status, show(history)).toBe(200);
    const entry = (history.body.history as Array<{ module: { id: string; title: string } }>).find((s) => s.module.id === m.moduleId);
    expect(entry?.module.title).toBe(m.nb(1));

    const stats = await request(app).get("/api/me/stats").set(headers);
    expect(stats.status, show(stats)).toBe(200);
    const passed = JSON.stringify(stats.body);
    expect(passed).toContain(m.nb(1));
    expect(passed).not.toContain(`${m.base} ARBEID`);
  });

  it("e-posten om anke: tittelen i versjonen deltakeren leverte på", async () => {
    const { headers, userId } = await learner();
    const m = await moduleWithVersions("anke", [[1, 0], [2, 0]]);
    await courseWith(m.moduleId);
    const submissionId = await passedSubmission(userId, m.moduleId, m.ids[0]!);
    const appeal = await request(app).post(`/api/submissions/${submissionId}/appeals`).set(headers).send({ appealReason: "Jeg mener vurderingen er feil, fordi svaret dekker kriteriene." });
    expect(appeal.status, show(appeal)).toBe(201);
    const events = await prisma.outboxEvent.findMany({ where: { payloadJson: { contains: appeal.body.appeal.id as string } }, select: { payloadJson: true } });
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((e) => JSON.parse(e.payloadJson).moduleTitle)).toContain(m.nb(1));
  });
});

describe("#1177 skive 2: e-postene når anken tas og avgjøres, og når sensor overstyrer", () => {
  const handler = { "x-user-id": `h-1177-${RUN}`, "x-user-email": `h.1177.${RUN}@x.test`, "x-user-name": "Ankebehandler", "x-user-roles": "APPEAL_HANDLER", "x-locale": "nb" };
  const reviewer = { "x-user-id": `r-1177-${RUN}`, "x-user-email": `r.1177.${RUN}@x.test`, "x-user-name": "Sensor", "x-user-roles": "REVIEWER", "x-locale": "nb" };
  const titlesFor = async (needle: string) =>
    (await prisma.outboxEvent.findMany({ where: { payloadJson: { contains: needle } }, select: { payloadJson: true } }))
      .map((e) => JSON.parse(e.payloadJson).moduleTitle as string | undefined);

  it("anken tas og avgjøres: begge e-postene har tittelen i versjonen deltakeren leverte på", async () => {
    const { headers, userId } = await learner();
    const m = await moduleWithVersions("anke flyt", [[1, 0], [2, 0]]);
    await courseWith(m.moduleId);
    const submissionId = await passedSubmission(userId, m.moduleId, m.ids[0]!);
    const appeal = await request(app).post(`/api/submissions/${submissionId}/appeals`).set(headers).send({ appealReason: "Jeg ber om en ny vurdering av den praktiske delen." });
    expect(appeal.status, show(appeal)).toBe(201);
    const appealId = appeal.body.appeal.id as string;
    const claimed = await request(app).post(`/api/appeals/${appealId}/claim`).set(handler);
    expect(claimed.status, show(claimed)).toBe(200);
    // Arbeidsflaten (valgt under byggingen): versjonen deltakeren leverte på.
    const workspace = await request(app).get(`/api/appeals/${appealId}`).set(handler);
    expect(workspace.status, show(workspace)).toBe(200);
    expect(JSON.stringify(workspace.body)).toContain(m.nb(1));
    expect(JSON.stringify(workspace.body)).not.toContain(`${m.base} ARBEID`);
    const resolved = await request(app).post(`/api/appeals/${appealId}/resolve`).set(handler).send({
      passFailTotal: true, decisionReason: "Vurderingen står etter ny gjennomgang.",
    });
    expect(resolved.status, show(resolved)).toBe(200);
    const titles = await titlesFor(appealId);
    // Opprettet, tatt og avgjort: tre e-poster, alle med v1 sin tittel.
    expect(titles.filter((t) => t !== undefined).length).toBeGreaterThanOrEqual(3);
    expect(titles.filter((t) => t !== undefined).every((t) => t === m.nb(1)), JSON.stringify(titles)).toBe(true);
  });

  it("sensor overstyrer: e-posten har tittelen i versjonen deltakeren leverte på", async () => {
    const { userId } = await learner();
    const m = await moduleWithVersions("overstyring", [[1, 0], [2, 0]]);
    await courseWith(m.moduleId);
    const submission = await prisma.submission.create({
      data: { userId, moduleId: m.moduleId, moduleVersionId: m.ids[0]!, deliveryType: "text", submissionStatus: "UNDER_REVIEW", submittedAt: new Date(Date.now() - 60_000), locale: "nb" },
      select: { id: true },
    });
    await prisma.assessmentDecision.create({
      data: {
        submissionId: submission.id, moduleVersionId: m.ids[0]!, mcqScaledScore: 1, practicalScaledScore: 1, totalScore: 50, redFlagsJson: "[]",
        passFailTotal: false, decisionType: "AUTOMATIC", decisionReason: "Fikstur for #1177.", finalisedAt: new Date(),
      },
    });
    const review = await prisma.manualReview.create({ data: { submissionId: submission.id, triggerReason: "Fikstur for #1177." }, select: { id: true } });
    expect((await request(app).post(`/api/reviews/${review.id}/claim`).set(reviewer)).status).toBe(200);
    const override = await request(app).post(`/api/reviews/${review.id}/override`).set(reviewer)
      .send({ passFailTotal: true, decisionReason: "Sensor vurderte svaret som godt nok." });
    expect(override.status, show(override)).toBe(200);
    const titles = (await titlesFor(submission.id)).filter((t) => t !== undefined);
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.every((t) => t === m.nb(1)), JSON.stringify(titles)).toBe(true);
  });
});

describe("#1177 skive 2: rapportene og køene viser den nyeste publiserte versjonens tittel", () => {
  it("rapportene, køene og kalibreringen: v2 (nyeste publiserte), ikke v1 (innleveringen) og ikke arbeidstittelen", async () => {
    const { headers, userId } = await learner();
    const m = await moduleWithVersions("rapport", [[1, 0], [2, 0]]);
    const courseId = await courseWith(m.moduleId);
    const submissionId = await passedSubmission(userId, m.moduleId, m.ids[0]!);
    const appeal = await request(app).post(`/api/submissions/${submissionId}/appeals`).set(headers).send({ appealReason: "Jeg ber om en ny vurdering av svaret mitt." });
    expect(appeal.status, show(appeal)).toBe(201);
    // En egen innlevering i manuell vurdering, så vurderingskøen har modulen.
    const underReview = await prisma.submission.create({
      data: { userId, moduleId: m.moduleId, moduleVersionId: m.ids[0]!, deliveryType: "text", submissionStatus: "UNDER_REVIEW", submittedAt: new Date(), locale: "nb" },
      select: { id: true },
    });
    await prisma.manualReview.create({ data: { submissionId: underReview.id, triggerReason: "Fikstur for #1177." } });
    // En innlevering som står fast (feilet vurdering, ikke noe vedtak), for listen over feilede vurderinger.
    const stuck = await prisma.submission.create({
      data: { userId, moduleId: m.moduleId, moduleVersionId: m.ids[0]!, deliveryType: "text", submissionStatus: "PROCESSING", submittedAt: new Date(), locale: "nb" },
      select: { id: true },
    });
    await prisma.assessmentJob.create({ data: { submissionId: stuck.id, status: "FAILED", attempts: 3, errorMessage: "Fikstur for #1177." } });
    // Et flervalgssvar på et spørsmål i modulen, for kvalitetsrapporten for flervalg.
    const set = await prisma.mCQSetVersion.create({ data: { moduleId: m.moduleId, versionNo: 1, title: J("Sett") }, select: { id: true } });
    const question = await prisma.mCQQuestion.create({
      data: { mcqSetVersionId: set.id, moduleId: m.moduleId, stem: J("Spørsmål?"), optionsJson: JSON.stringify([J("A"), J("B")]), correctAnswer: J("A") },
      select: { id: true },
    });
    const attempt = await prisma.mCQAttempt.create({ data: { submissionId, mcqSetVersionId: set.id, startedAt: new Date(), completedAt: new Date() }, select: { id: true } });
    await prisma.mCQResponse.create({ data: { mcqAttemptId: attempt.id, questionId: question.id, selectedAnswer: J("A"), isCorrect: true } });

    // Avgrenset til modulen eller kurset der ruta kan det, og med største side i køene (de står eldste først): i den fulle
    // kjøringen legger andre testfiler inn anker og vurderinger samtidig.
    const only = `moduleId=${m.moduleId}`;
    const reports = [
      `/api/reports/completion?${only}`,
      `/api/reports/pass-rates?${only}`,
      `/api/reports/manual-review-queue?${only}`,
      `/api/reports/appeals?${only}`,
      `/api/reports/activity/users/${userId}/recent`,
      `/api/reports/courses?courseId=${courseId}`,
      `/api/reports/mcq-quality?${only}`,
      "/api/admin/platform/failed-assessments",
      "/api/appeals?limit=200",
      "/api/reviews?limit=200",
      `/api/calibration/workspace?moduleId=${m.moduleId}`,
    ];
    const problems: string[] = [];
    for (const url of reports) {
      const res = await request(app).get(url).set(admin);
      const body = JSON.stringify(res.body);
      if (res.status !== 200) problems.push(`${url}: ${res.status} ${body.slice(0, 160)}`);
      else if (!body.includes(m.nb(2))) problems.push(`${url}: mangler v2 (${body.includes(m.nb(1)) ? "har v1" : body.includes(`${m.base} ARBEID`) ? "har arbeidstittelen" : "modulen ikke med"})`);
      else if (body.includes(`${m.base} ARBEID`) || body.includes(m.nb(1))) problems.push(`${url}: har også v1 eller arbeidstittelen`);
    }
    expect(problems).toEqual([]);
  });
});

describe("#1177 skive 2: eksporten og publiseringsporten følger versjonen", () => {
  it("eksporten skriver den eksporterte versjonens tittel og beskrivelse, ikke arbeidstittelen", async () => {
    // Eksporten krever modulens egne komponenter: modulen lages gjennom rutene, og tekstene settes så hver for seg.
    const created = await request(app).post("/api/admin/content/modules").set(admin).send({ title: L(tag("eksport")), certificationLevel: "basic" });
    expect(created.status, show(created)).toBe(201);
    const moduleId = created.body.module.id as string;
    const saved = await request(app).post(`/api/admin/content/modules/${moduleId}/versions`).set(admin).send({
      taskText: L("Oppgave"), assessorExpectedContent: L("Fasit"),
      rubric: { criteria: { relevance: criterionInAllLanguages() }, scalingRule: { practical_weight: 70, max_total: 20 } },
      promptTemplate: { systemPrompt: L("Sys"), userPromptTemplate: L("Eval"), examples: [] },
      mcqSet: { title: L("MCQ"), questions: [{ stem: L("1+1?"), options: [L("2"), L("3")], correctAnswer: L("2"), rationale: L("Matte") }] },
    });
    expect(saved.status, show(saved)).toBe(201);
    const base = tag("eksport");
    await prisma.module.update({ where: { id: moduleId }, data: { title: J(`${base} ARBEID`), description: J("Arbeidsbeskrivelse") } });
    await prisma.moduleVersion.update({ where: { id: saved.body.moduleVersion.id as string }, data: { title: J(`${base} V1`), description: J("Beskrivelse V1") } });
    const m = { moduleId, nb: (n: number) => `${base} V${n}` };
    const exported = await request(app).get(`/api/admin/content/modules/${m.moduleId}/export-package`).set(admin);
    expect(exported.status, show(exported)).toBe(200);
    const envelope = exported.body.envelope ?? exported.body;
    expect(envelope.module.module.title).toEqual(L(m.nb(1)));
    expect(envelope.module.module.description).toEqual(L("Beskrivelse V1"));
  });

  it("kursets publisering med moduler måler tittelen i modulens nyeste versjon; KONTROLL: med alle språk er den publiserbar", async () => {
    const m = await moduleWithVersions("kursport", [[1, 0]], { active: false });
    // Bare fritekst, med egne kriterier: flervalgssettet og kriteriene fiksturen låner fra seedingen, er ikke oversatt, og ville blokkert
    // av en annen grunn (#1217).
    const rubric = await prisma.rubricVersion.create({
      data: { moduleId: m.moduleId, versionNo: 1, criteriaJson: JSON.stringify({ relevance: criterionInAllLanguages() }), scalingRuleJson: "{}" },
    });
    await prisma.moduleVersion.update({
      where: { id: m.ids[0] },
      data: { publishedAt: null, versionMajor: null, versionMinor: null, assessmentMode: "FREETEXT_ONLY", mcqSetVersionId: null, rubricVersionId: rubric.id, title: JSON.stringify({ "en-GB": "Draft EN", nb: "Utkast" }) },
    });
    const course = await prisma.course.create({
      data: { title: J(tag("kurs port")), enrollmentPolicy: "OPEN", items: { create: [{ itemType: "MODULE", moduleId: m.moduleId, sortOrder: 0 }] } },
      select: { id: true },
    });
    const item = async () => {
      const preview = await request(app).get(`/api/admin/content/courses/${course.id}/publish-preview`).set(admin);
      expect(preview.status, show(preview)).toBe(200);
      return (preview.body.unpublishedItems as Array<{ id?: string; moduleId?: string; publishable: boolean; blockers?: Array<{ field?: string }> }>).find((i) => (i.id ?? i.moduleId) === m.moduleId);
    };
    const before = await item();
    expect(before?.publishable).toBe(false);
    // Det er tittelen som mangler, ikke noe annet.
    expect(before?.blockers?.map((b) => b.field), JSON.stringify(before)).toEqual(["title"]);
    await prisma.moduleVersion.update({ where: { id: m.ids[0] }, data: { title: J("Utkast komplett") } });
    const after = await item();
    expect(after?.publishable, JSON.stringify(after)).toBe(true);
  });

  it("porten måler tittelen i versjonen som publiseres; KONTROLL: med alle språk i versjonen slipper den gjennom", async () => {
    const m = await moduleWithVersions("port", [[1, 0]]);
    const source = await prisma.moduleVersion.findUniqueOrThrow({ where: { id: m.ids[0] }, select: { rubricVersionId: true, promptTemplateVersionId: true, mcqSetVersionId: true } });
    // Utkastet mangler nynorsk i tittelen; arbeidstittelen har alle tre.
    const draft = await prisma.moduleVersion.create({
      data: {
        moduleId: m.moduleId, versionNo: 2, title: JSON.stringify({ "en-GB": "Draft EN", nb: "Utkast" }), description: null,
        taskText: J("Oppgave"), assessorExpectedContent: J("Fasit"), ...source,
      },
      select: { id: true },
    });
    const blocked = await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions/${draft.id}/publish`).set(admin).send({});
    expect(blocked.status, show(blocked)).toBe(422);

    await prisma.moduleVersion.update({ where: { id: draft.id }, data: { title: J("Utkast komplett") } });
    const ok = await request(app).post(`/api/admin/content/modules/${m.moduleId}/module-versions/${draft.id}/publish`).set(admin).send({});
    expect(ok.status, show(ok)).toBe(200);
  });
});
