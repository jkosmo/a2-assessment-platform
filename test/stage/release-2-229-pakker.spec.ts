import { expect, test } from "@playwright/test";
import { buildDocx, buildPdf } from "../support/buildOfficeFiles.js";
import { buildPptx, shape } from "../support/buildPptx.js";
import { vent } from "./pace.js";
import { readServiceAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";

// #1209 mot UTRULLET stage: pakkene som er oppdatert, i bruk på ekte.
//
//   A. En nettside hentes som kildemateriale (`undici` sammen med `fetch` i Node 22, som stage og prod kjører). De lokale testene
//      bytter ut `fetch`, så de ser ikke om de to passer sammen.
//   B. KONTROLL: en intern adresse avvises fortsatt.
//   C. Word, PDF og PowerPoint leses av tolketjenesten.
//   D. Bakgrunnen til kursbeviset: opplastingen leses, og en tekstfil avvises på typen. Bakgrunnen på stage byttes ikke.
//
// Bilder og SVG-figurer (`multer`, `dompurify`) er dekket av `release-2-78-x.spec.ts`. Testen lagrer ingenting på stage.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-service-auth.json` og skal ALDRI logges.

const { auth, reason } = readServiceAuth();
const BASE = stageBaseUrl(auth);
test.skip(!auth, `hopper over: ${reason}`);

const RUTE = "/api/admin/content/source-material";
async function api(metode: string, sti: string, kropp?: unknown) {
  await vent();
  const svar = await fetch(`${BASE}${sti}`, {
    method: metode,
    headers: { authorization: `Bearer ${auth!.accessToken}`, "x-stage-test-role": "ADMINISTRATOR", "x-locale": "nb", "content-type": "application/json" },
    ...(kropp === undefined ? {} : { body: JSON.stringify(kropp) }),
    signal: AbortSignal.timeout(60_000),
  });
  return { status: svar.status, json: (await svar.json()) as Record<string, unknown> };
}

test("versjonen er minst 2.229.0", async () => {
  await forventMinstVersjon(BASE, "2.229.0");
});

test("A og B: en offentlig nettside hentes, en intern adresse avvises", async () => {
  const hentet = await api("POST", `${RUTE}/fetch-url`, { url: "https://example.com/" });
  expect(hentet.status, JSON.stringify(hentet.json).slice(0, 300)).toBe(200);
  expect(String(hentet.json.extractedText)).toMatch(/domain/i);
  const avvist = await api("POST", `${RUTE}/fetch-url`, { url: "http://127.0.0.1/" });
  expect(avvist.status).toBe(400);
  expect(avvist.json.error).toBe("private_address");
});

const TEKST = "Kontrolltekst for dokumentleseren";
for (const [filtype, fil] of [
  ["docx", buildDocx([TEKST])],
  ["pdf", buildPdf(TEKST)],
  ["pptx", buildPptx([{ shapes: [shape([40, 40, 400, 80], { text: [TEKST], textBox: true })] }])],
] as const) {
  test(`C: ${filtype} leses av tolketjenesten`, async () => {
    const sendt = await api("POST", `${RUTE}/extract`, { fileName: `stage-test.${filtype}`, contentBase64: fil.toString("base64") });
    expect(sendt.status, JSON.stringify(sendt.json).slice(0, 300)).toBe(202);
    let resultat: Record<string, unknown> = {};
    await expect
      .poll(async () => {
        resultat = (await api("GET", `${RUTE}/extract/${String(sendt.json.jobId)}`)).json;
        return resultat.status;
      }, { timeout: 60_000 })
      .not.toBe("pending");
    expect(resultat, JSON.stringify(resultat).slice(0, 300)).toMatchObject({ status: "done", format: filtype });
    expect(String(resultat.extractedText)).toContain(TEKST);
  });
}

test("D: opplasting av bakgrunn til kursbeviset leses, og feil filtype og feil feltnavn avvises", async () => {
  const last = async (felt: string) => {
    const skjema = new FormData();
    skjema.append(felt, new Blob(["ikke et bilde"], { type: "text/plain" }), "notat.txt");
    await vent();
    const svar = await fetch(`${BASE}/api/admin/platform/certificate-background`, {
      method: "POST",
      headers: { authorization: `Bearer ${auth!.accessToken}`, "x-stage-test-role": "ADMINISTRATOR" },
      body: skjema,
    });
    return { status: svar.status, error: ((await svar.json()) as { error: string }).error };
  };
  // Kom fram til typesjekken: da er fila lest. Feil feltnavn stoppes før det, av selve opplastingen.
  const type = await last("file");
  expect(type.error).toBe("asset_unsupported_type");
  expect(type.status).toBeGreaterThanOrEqual(400);
  expect(type.status).toBeLessThan(500);
  expect(await last("feil-felt")).toEqual({ status: 400, error: "upload_error" });
});
