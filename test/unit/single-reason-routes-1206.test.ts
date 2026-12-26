import supertest from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { warmModuleGraph } from "../support/moduleGraphWarmup.js";

// #1206: ett begrunnelsesfelt. Prøvd gjennom rutene, med tjenestene byttet ut: hva godtas, og hva sendes videre?
// Lagringen og e-posten prøves mot databasen i m2-manual-review, m2-appeal-flow og m2-email-links-1141.

const finalizeManualReviewOverride = vi.fn();
const resolveAppeal = vi.fn();

vi.mock("../../src/repositories/userRepository.js", () => ({
  upsertUserFromPrincipal: vi.fn().mockResolvedValue({ id: "behandler-1" }),
  syncEntraGroupRoles: vi.fn().mockResolvedValue(undefined),
  getActiveRoles: vi.fn().mockResolvedValue([]),
}));
vi.mock("../../src/middleware/consentMiddleware.js", async (original) => {
  const actual = await original<Record<string, unknown>>();
  return Object.fromEntries(Object.entries(actual).map(([name, value]) => [
    name, typeof value === "function" ? (_req: unknown, _res: unknown, next: () => void) => next() : value,
  ]));
});
vi.mock("../../src/modules/review/index.js", async (original) => ({ ...(await original<object>()), finalizeManualReviewOverride }));
vi.mock("../../src/modules/appeal/index.js", async (original) => ({ ...(await original<object>()), resolveAppeal }));

const { app } = await import("../../src/app.js");
warmModuleGraph(() => import("../../src/app.js"));

const as = (role: string) => ({ "x-user-id": "b", "x-user-email": "b@test.internal", "x-user-name": "B", "x-user-roles": role });

beforeEach(() => {
  finalizeManualReviewOverride.mockReset().mockResolvedValue({ ok: true });
  resolveAppeal.mockReset().mockResolvedValue({ ok: true });
});

describe.each([
  { name: "manuell vurdering", url: "/api/reviews/sak-1/override", role: "REVIEWER", oldField: "overrideReason", service: finalizeManualReviewOverride, ids: { reviewId: "sak-1", reviewerId: "behandler-1" } },
  { name: "anke", url: "/api/appeals/sak-1/resolve", role: "APPEAL_HANDLER", oldField: "resolutionNote", service: resolveAppeal, ids: { appealId: "sak-1", handlerId: "behandler-1" } },
])("#1206 $name", ({ url, role, oldField, service, ids }) => {
  const body = { passFailTotal: false, decisionReason: "Svaret mangler et eksempel." };
  const passedOn = { ...ids, isAdmin: false, ...body };

  it("ett felt er nok", async () => {
    const response = await supertest(app).post(url).set(as(role)).send(body);
    expect(response.status).toBe(200);
    expect(service.mock.calls).toEqual([[passedOn]]);
  });

  it("det gamle feltet fra en åpen fane godtas, også når det er for kort, og sendes ikke videre", async () => {
    for (const value of ["Notat fra den gamle siden.", ""]) {
      const response = await supertest(app).post(url).set(as(role)).send({ ...body, [oldField]: value });
      expect(response.status).toBe(200);
    }
    expect(service.mock.calls).toEqual([[passedOn], [passedOn]]);
  });

  it("kontroll: uten begrunnelse til deltakeren, eller med en for kort, avvises kallet", async () => {
    for (const bad of [{ passFailTotal: false, [oldField]: "Bare det gamle feltet." }, { passFailTotal: false, decisionReason: " kort " }]) {
      const response = await supertest(app).post(url).set(as(role)).send(bad);
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("validation_error");
    }
    expect(service).not.toHaveBeenCalled();
  });
});
