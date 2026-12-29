import request from "supertest";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { parseRubricCriteriaForPrompt } from "../src/modules/assessment/AssessmentInputFactory.js";

// #1217: vurderingskriteriene må finnes på alle tre språk før modulen kan publiseres. Kravet er likt fra modulsida, fra kurset og ved
// import. Oversettelsen endrer bare ordene: KI-vurdereren får samme kriterier, skala og trinn før og etter.

const headers = {
  "x-user-id": "admin-criteria-1217",
  "x-user-email": "admin-criteria-1217@company.com",
  "x-user-name": "Criteria Admin",
  "x-user-roles": "ADMINISTRATOR",
};
const C = "/api/admin/content";
const tre = (base: string) => ({ "en-GB": `${base} EN`, nb: `${base} NB`, nn: `${base} NN` });

// Slik skillet leverte kriteriene til og med 2.235.0: ren tekst, på ett språk. Det ene har skalaen 0–2.
const FRA_SKILLET = {
  begrunnelse: "0–4: 0 = mangler; 2 = delvis; 4 = full",
  kilder: "0–2: 0 = ingen; 1 = én; 2 = flere",
};

const post = (path: string, body: object = {}) => request(app).post(`${C}${path}`).set(headers).send(body);

async function lagModul(criteria: Record<string, unknown>) {
  const laget = await post("/modules", { title: tre("Kriterier"), certificationLevel: "foundation" });
  expect(laget.status).toBe(201);
  const moduleId = laget.body.module.id as string;
  await lagreVersjon(moduleId, criteria);
  return moduleId;
}

async function lagreVersjon(moduleId: string, criteria: Record<string, unknown>) {
  const versjon = await post(`/modules/${moduleId}/versions`, {
    assessmentMode: "FREETEXT_ONLY",
    taskText: tre("Oppgave"),
    assessorExpectedContent: tre("Fasit"),
    rubric: { criteria, scalingRule: { practical_weight: 100, max_total: 6 } },
    promptTemplate: { systemPrompt: "Du er sensor.", userPromptTemplate: "Vurder." },
  });
  expect(versjon.status, JSON.stringify(versjon.body)).toBe(201);
}

async function lagretVersjon(moduleId: string) {
  return prisma.moduleVersion.findFirstOrThrow({
    where: { moduleId },
    orderBy: { versionNo: "desc" },
    select: { id: true, rubricVersion: { select: { criteriaJson: true } } },
  });
}

const publiserModul = async (moduleId: string) => post(`/modules/${moduleId}/module-versions/${(await lagretVersjon(moduleId)).id}/publish`);

async function lagKurs(moduleId: string) {
  const kurs = await post("/courses", { title: tre("Kurs"), description: tre("Beskrivelse") });
  expect(kurs.status).toBe(201);
  const courseId = kurs.body.course.id as string;
  expect((await request(app).put(`${C}/courses/${courseId}/items`).set(headers).send({ items: [{ type: "MODULE", moduleId }] })).status).toBe(204);
  return courseId;
}

async function stoppIKurset(courseId: string, moduleId: string) {
  const svar = await request(app).get(`${C}/courses/${courseId}/publish-preview`).set(headers);
  expect(svar.status).toBe(200);
  return (svar.body.unpublishedItems as Array<{ id: string; blockers: unknown[] }>).find((i) => i.id === moduleId)?.blockers ?? [];
}

const original = { mode: env.LLM_MODE, endpoint: env.AZURE_OPENAI_ENDPOINT, key: env.AZURE_OPENAI_API_KEY, deployment: env.AZURE_OPENAI_DEPLOYMENT, fetch: global.fetch };
afterEach(() => {
  env.LLM_MODE = original.mode;
  env.AZURE_OPENAI_ENDPOINT = original.endpoint;
  env.AZURE_OPENAI_API_KEY = original.key;
  env.AZURE_OPENAI_DEPLOYMENT = original.deployment;
  global.fetch = original.fetch;
});
afterAll(async () => {
  await prisma.$disconnect();
});

type Tekst = { id: string; label?: string; description?: string };

/** Språkmodellen byttes ut på nettverket, så ruta, ledeteksten og kontrollen av svaret er de ekte. `null` gir en feil fra modellen. */
function modellen(oversett: (kriterier: Tekst[], til: string) => Tekst[] | null, generert?: unknown) {
  env.LLM_MODE = "azure_openai";
  env.AZURE_OPENAI_ENDPOINT = "https://example.openai.azure.com";
  env.AZURE_OPENAI_API_KEY = "test-key";
  env.AZURE_OPENAI_DEPLOYMENT = "test-deployment";
  global.fetch = (async (_url: unknown, init: { body: string }) => {
    const ledetekst = JSON.parse(init.body).messages[1].content as string;
    let innhold: unknown = generert;
    if (ledetekst.startsWith("Translate the following assessment criteria")) {
      const til = /to (British English|Norwegian Bokmål|Norwegian Nynorsk)\./.exec(ledetekst)![1]!;
      const kilde = JSON.parse(ledetekst.split("## Source criteria")[1]!.split("## Return format")[0]!) as Tekst[];
      const criteria = oversett(kilde, til);
      if (!criteria) return new Response("nei", { status: 400 });
      innhold = { criteria };
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(innhold) } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
}

/** Bytter ordene og beholder tall og tegn, som en god oversettelse. */
const godt = (kriterier: Tekst[], til: string): Tekst[] => {
  const ord = (tekst: string) => tekst.replace(/\p{L}{2,}/gu, (o) => `${o}${til === "British English" ? "x" : "y"}`);
  return kriterier.map((k) => ({ id: k.id, ...(k.label ? { label: ord(k.label) } : {}), ...(k.description ? { description: ord(k.description) } : {}) }));
};

describe("#1217: kriterier på ett språk stopper publiseringen, likt fra alle dørene", () => {
  const punkt = expect.objectContaining({ code: "translation_incomplete", field: "rubricCriteria", missingLocales: ["en-GB", "nn"] });

  it("modulsida og kurset stopper på samme modul, med ett punkt for alle kriteriene", async () => {
    const moduleId = await lagModul(FRA_SKILLET);
    const fraModulen = await publiserModul(moduleId);
    expect(fraModulen.status).toBe(422);
    expect((fraModulen.body.issues as Array<{ severity: string }>).filter((i) => i.severity === "blocking")).toEqual([punkt]);

    const courseId = await lagKurs(moduleId);
    const stopp = await stoppIKurset(courseId, moduleId);
    expect(stopp).toEqual([punkt]);
    expect((stopp[0] as { message: string }).message).toContain("vurderingskriteriene");
    expect((await post(`/courses/${courseId}/publish`, { publishItems: true })).status).toBe(422);
    expect((await prisma.module.findUniqueOrThrow({ where: { id: moduleId } })).activeVersionId).toBeNull();
  });

  it("kontroll: med alle tre språk slipper modulen gjennom begge steder", async () => {
    const hele = { begrunnelse: { nb: FRA_SKILLET.begrunnelse, nn: FRA_SKILLET.begrunnelse, "en-GB": "0–4: 0 = missing; 2 = partial; 4 = full" } };
    expect((await publiserModul(await lagModul(hele))).status).toBe(200);
    const moduleId = await lagModul(hele);
    expect((await post(`/courses/${await lagKurs(moduleId)}/publish`, { publishItems: true })).status).toBe(200);
  });

  it("importen: en publisert modul med kriterier på ett språk kommer inn som utkast; med alle språk blir den publisert", async () => {
    const hele = { begrunnelse: tre("0–4: 0 = a; 2 = b; 4 = c") };
    const kilde = await lagModul(hele);
    expect((await publiserModul(kilde)).status).toBe(200);
    const pakke = (await request(app).get(`${C}/modules/${kilde}/export-package`).set(headers)).body.envelope;
    const aktiv = async (criteria: unknown) => {
      pakke.module.activeVersion.rubric.criteria = criteria;
      const svar = await post("/modules/import", { payload: pakke, mode: "createNew" });
      expect(svar.status, JSON.stringify(svar.body)).toBe(201);
      return (await prisma.module.findUniqueOrThrow({ where: { id: svar.body.moduleId } })).activeVersionId;
    };
    expect(await aktiv(FRA_SKILLET)).toBeNull();
    expect(await aktiv(hele)).not.toBeNull();
  });
});

describe("#1217: oversettingen", () => {
  it("fyller hullet, og KI-vurdereren får samme kriterier, skala og trinn før og etter", async () => {
    const moduleId = await lagModul(FRA_SKILLET);
    const før = (await lagretVersjon(moduleId)).rubricVersion!.criteriaJson;

    modellen(godt);
    const criteria: Record<string, Record<string, string>> = Object.fromEntries(Object.entries(FRA_SKILLET).map(([id, tekst]) => [id, { nb: tekst }]));
    for (const targetLocale of ["nn", "en-GB"]) {
      const svar = await post("/generate/rubric/localize", {
        criteria: Object.entries(FRA_SKILLET).map(([id, description]) => ({ id, description })),
        sourceLocale: "nb",
        targetLocale,
      });
      expect(svar.status, JSON.stringify(svar.body)).toBe(200);
      expect(svar.body.rejected).toEqual([]);
      for (const c of svar.body.criteria as Array<{ id: string; description: string }>) criteria[c.id]![targetLocale] = c.description;
    }
    await lagreVersjon(moduleId, criteria);
    const publisert = await publiserModul(moduleId);
    expect(publisert.status, JSON.stringify(publisert.body)).toBe(200);

    const etter = (await lagretVersjon(moduleId)).rubricVersion!.criteriaJson;
    expect(parseRubricCriteriaForPrompt(etter, "nb")).toEqual(parseRubricCriteriaForPrompt(før, "nb"));
    const form = (json: string, locale: "nb" | "nn" | "en-GB") => parseRubricCriteriaForPrompt(json, locale).map(({ id, scaleMax, steps }) => ({ id, scaleMax, trinn: steps?.map((s) => s.step) }));
    expect(form(før, "nb")).toEqual([
      { id: "begrunnelse", scaleMax: null, trinn: [0, 2, 4] },
      { id: "kilder", scaleMax: 2, trinn: [0, 1, 2] },
    ]);
    for (const locale of ["nn", "en-GB"] as const) expect(form(etter, locale)).toEqual(form(før, "nb"));
    // Og teksten er på det språket, ikke den norske.
    expect(parseRubricCriteriaForPrompt(etter, "en-GB")[0]!.description).toContain("manglerx");
  });

  it("ruta: en endret skala forkastes, en feil fra modellen er en feil, og en tom liste avvises", async () => {
    const body = { criteria: Object.entries(FRA_SKILLET).map(([id, description]) => ({ id, description })), sourceLocale: "nb", targetLocale: "en-GB" };
    modellen((kriterier, til) => godt(kriterier, til).map((k) => (k.id === "kilder" ? { ...k, description: "0–4: 0 = none; 1 = one; 2 = more" } : k)));
    const svar = await post("/generate/rubric/localize", body);
    expect(svar.status).toBe(200);
    expect(svar.body.rejected).toEqual(["kilder"]);
    expect(svar.body.criteria.map((c: Tekst) => c.id)).toEqual(["begrunnelse"]);

    modellen(() => null);
    expect((await post("/generate/rubric/localize", body)).status).toBe(500);
    expect((await post("/generate/rubric/localize", { ...body, criteria: [] })).status).toBe(400);
  });

  it("genererte kriterier lagres på alle språkene; et språk som feiler, står tomt og stopper publiseringen", async () => {
    const generert = {
      criteria: ["one", "two", "three"].map((id) => ({ id, label: `Label ${id}`, description: "0 = missing; 2 = partial; 4 = full", maxScore: 4, candidateVisible: true })),
      generatedFromTask: true,
      assessorNotes: "",
    };
    const moduleId = await lagModul({ begrunnelse: tre("0–4: 0 = a; 2 = b; 4 = c") });
    const lag = async () => {
      const svar = await post(`/modules/${moduleId}/rubric-versions/ensure`, {
        taskText: "Task", assessorExpectedContent: "Answer", certificationLevel: "basic", locale: "en-GB", force: true,
      });
      expect(svar.status, JSON.stringify(svar.body)).toBe(201);
      expect(svar.body.autoGenerated).toBe(true);
      const lagret = await prisma.rubricVersion.findUniqueOrThrow({ where: { id: svar.body.rubricVersion.id } });
      return JSON.parse(lagret.criteriaJson) as Record<string, { label: Record<string, string>; description: Record<string, string>; maxScore: number }>;
    };

    modellen(godt, generert);
    const alle = await lag();
    expect(Object.keys(alle)).toEqual(["one", "two", "three"]);
    for (const c of Object.values(alle)) {
      expect(Object.keys(c.label).sort()).toEqual(["en-GB", "nb", "nn"]);
      expect(Object.keys(c.description).sort()).toEqual(["en-GB", "nb", "nn"]);
      expect(c.description["en-GB"]).toBe("0 = missing; 2 = partial; 4 = full");
      expect(c.maxScore).toBe(4);
    }

    modellen((kriterier, til) => (til === "Norwegian Nynorsk" ? null : godt(kriterier, til)), generert);
    const utenNynorsk = await lag();
    for (const c of Object.values(utenNynorsk)) expect(Object.keys(c.description).sort()).toEqual(["en-GB", "nb"]);
    await lagreVersjon(moduleId, utenNynorsk);
    const stoppet = await publiserModul(moduleId);
    expect(stoppet.status).toBe(422);
    expect((stoppet.body.issues as Array<{ severity: string }>).filter((i) => i.severity === "blocking")).toEqual([
      expect.objectContaining({ field: "rubricCriteria", missingLocales: ["nn"] }),
    ]);
  });
});
