// 2.225.0: `getAssetIfExists` gir `null` BARE når fila ikke finnes. Grenen for Azure (assetStorageMode «blob») kan ikke kjøres
// mot ekte lagring i testene, så SDK-en er byttet ut: 404 gir `null`, alt annet kastes. Formen på feilen (`statusCode` på en
// `RestError`) er lest fra SDK-en; at Azure faktisk svarer 404 for en blob som mangler, er målt på stage (doc/VERSIONS.md).
import { afterEach, describe, expect, it, vi } from "vitest";
import { warmModuleGraph } from "../support/moduleGraphWarmup.js";

const downloadToBuffer = vi.fn();

vi.mock("@azure/storage-blob", () => ({
  BlobServiceClient: class {
    getContainerClient() {
      return { getBlockBlobClient: () => ({ downloadToBuffer }) };
    }
  },
}));
vi.mock("@azure/identity", () => ({ DefaultAzureCredential: class {} }));

// #994: modulen leses én gang utenfor testenes tidsbudsjett (testene laster den på nytt med `vi.resetModules`).
warmModuleGraph(() => import("../../src/modules/course/assetStorage.js"));

async function loadBlobMode() {
  vi.resetModules();
  process.env.COURSE_ASSETS_BLOB_ENDPOINT = "https://example.invalid";
  return import("../../src/modules/course/assetStorage.js");
}

describe("getAssetIfExists mot Azure", () => {
  const before = process.env.COURSE_ASSETS_BLOB_ENDPOINT;
  afterEach(() => {
    downloadToBuffer.mockReset();
    if (before === undefined) delete process.env.COURSE_ASSETS_BLOB_ENDPOINT;
    else process.env.COURSE_ASSETS_BLOB_ENDPOINT = before;
  });

  it("KONTROLL: en fil som finnes, kommer som den er", async () => {
    const storage = await loadBlobMode();
    expect(storage.assetStorageMode).toBe("blob");
    downloadToBuffer.mockResolvedValueOnce(Buffer.from("bilde"));
    expect((await storage.getAssetIfExists("sections/s/a.png"))?.toString()).toBe("bilde");
  });

  it.each([
    // Slik SDK-en gir den: koden i `details.errorCode` (svarhodet), også når svaret ikke har kropp og `code` er tom.
    ["koden i details.errorCode", { statusCode: 404, details: { errorCode: "BlobNotFound" } }],
    ["koden i code", { statusCode: 404, code: "BlobNotFound" }],
  ])("404 BlobNotFound (%s) gir null", async (_navn, felt) => {
    const storage = await loadBlobMode();
    downloadToBuffer.mockRejectedValueOnce(Object.assign(new Error(""), { name: "RestError" }, felt));
    expect(await storage.getAssetIfExists("sections/s/a.png")).toBeNull();
  });

  it.each([
    // QA-porten 23.12.2026: Azure svarer 404 også når hele beholderen mangler. Det er et feiloppsett, ikke et manglende bilde.
    ["beholderen mangler", { statusCode: 404, details: { errorCode: "ContainerNotFound" } }],
    ["404 uten feilkode", { statusCode: 404 }],
    ["BlobNotFound uten 404", { statusCode: 500, details: { errorCode: "BlobNotFound" } }],
    ["ingen tilgang", { statusCode: 403, code: "AuthorizationPermissionMismatch" }],
    ["lageret er nede", { statusCode: 503, code: "ServerBusy" }],
    ["nettfeil uten statuskode", { code: "ENOTFOUND" }],
    // Lokalt betyr ENOENT «fila finnes ikke». Mot Azure er det en nettfeil eller noe annet, og skal ikke leses som «mangler».
    ["ENOENT mot Azure", { code: "ENOENT" }],
  ])("%s kastes videre", async (_navn, felt) => {
    const storage = await loadBlobMode();
    const feil = Object.assign(new Error("x"), felt);
    downloadToBuffer.mockRejectedValueOnce(feil);
    await expect(storage.getAssetIfExists("sections/s/a.png")).rejects.toBe(feil);
  });
});
