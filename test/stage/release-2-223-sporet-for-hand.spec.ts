import { expect, test } from "@playwright/test";
import { readAuth, stageBaseUrl } from "./stageAuth.js";
import { forventMinstVersjon } from "./versjon.js";
import { vent } from "./pace.js";

// 2.223.0 mot UTRULLET stage: #1202 — sporet beholder hvilken administrator som startet noe for hånd.
//   - en synkronisering av brukere startet for hånd (ruta «Importer brukere fra fil» bruker) går gjennom som før, etter at den nye
//     hendelsen er skrevet. Testen sender en TOM liste: ingen brukere opprettes eller endres.
//   - uten administratorrollen avvises ruta som før.
//
// Hva testen IKKE kan se: selve raden i revisjonssporet (ingen rute viser den for denne typen), og at den står etter sju dager.
// Begge er dekket av integrasjonstesten (`m2-admin-manual-actions-audit-1202`). Den andre handlingen, «Prøv igjen» på en feilet
// vurdering, krever en feilet vurdering og prøves ikke her.
// ⚠️ Tokenet leses fra den gitignorerte `.stage-auth.json` (eller `.stage-service-auth.json`) og skal ALDRI logges.

const { auth, reason } = readAuth();
const BASE = stageBaseUrl(auth);

test.skip(!auth, `hopper over: ${reason}`);

async function delta(rolle?: string) {
  await vent();
  const svar = await fetch(`${BASE}/api/admin/sync/org/delta`, {
    method: "POST",
    headers: { authorization: `Bearer ${auth!.accessToken}`, "content-type": "application/json", ...(rolle ? { "x-stage-test-role": rolle } : {}) },
    body: JSON.stringify({ source: "stage-test-2-223", users: [] }),
  });
  const tekst = await svar.text();
  let json: any = {};
  try { json = JSON.parse(tekst); } catch { /* ikke JSON */ }
  return { status: svar.status, json, tekst };
}

test("versjonen er minst 2.223.0", async () => {
  await forventMinstVersjon(BASE, "2.223.0");
});

test("en tom synkronisering startet for hånd som administrator går gjennom; uten rollen avvises den", async () => {
  const somAdmin = await delta("ADMINISTRATOR");
  expect(somAdmin.status, somAdmin.tekst.slice(0, 300)).toBe(200);
  expect(somAdmin.json.run).toMatchObject({ userCount: 0, createdCount: 0, updatedCount: 0, failedCount: 0 });
  // Testkontoen er fagansvarlig uten hodet: ruta er administratorens.
  expect((await delta()).status).toBe(403);
});
