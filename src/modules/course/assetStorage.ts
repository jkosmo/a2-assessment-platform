import { promises as fs } from "node:fs";
import path from "node:path";
import { BlobServiceClient, type ContainerClient } from "@azure/storage-blob";
import { DefaultAzureCredential } from "@azure/identity";

// Storage backend for course learning-section assets (#483/F4).
// - In Azure (COURSE_ASSETS_BLOB_ENDPOINT set): private blob storage, authenticated via the
//   web app's managed identity (DefaultAzureCredential) — no account key/SAS exists.
// - Locally / in CI (no endpoint): filesystem fallback, so dev + tests work without Azure.

const blobEndpoint = process.env.COURSE_ASSETS_BLOB_ENDPOINT;
const containerName = process.env.COURSE_ASSETS_CONTAINER ?? "course-assets";
const localDir = process.env.COURSE_ASSETS_LOCAL_DIR ?? path.resolve(process.cwd(), ".course-assets-local");

export const assetStorageMode: "blob" | "local" = blobEndpoint ? "blob" : "local";

let containerClient: ContainerClient | null = null;
function getContainerClient(): ContainerClient {
  if (!containerClient) {
    const service = new BlobServiceClient(blobEndpoint as string, new DefaultAzureCredential());
    containerClient = service.getContainerClient(containerName);
  }
  return containerClient;
}

export async function putAsset(blobPath: string, buffer: Buffer, contentType: string): Promise<void> {
  if (assetStorageMode === "blob") {
    const block = getContainerClient().getBlockBlobClient(blobPath);
    await block.uploadData(buffer, { blobHTTPHeaders: { blobContentType: contentType } });
    return;
  }
  const full = path.join(localDir, blobPath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, buffer);
}

export async function getAsset(blobPath: string): Promise<Buffer> {
  if (assetStorageMode === "blob") {
    return getContainerClient().getBlockBlobClient(blobPath).downloadToBuffer();
  }
  return fs.readFile(path.join(localDir, blobPath));
}

/**
 * Som `getAsset`, men `null` når fila ikke finnes i lageret (2.225.0).
 *
 * ⚠️ BARE «fila finnes ikke» gir `null`: `BlobNotFound` fra bildelageret, eller en fil som mangler i den lokale mappa. Ingen
 * tilgang, nettfeil, en beholder som mangler, og alt annet kastes som før. Den som kaller, lager noe UTEN bildet (en eksportfil); ble et brudd i lageret lest som «mangler»,
 * ville fila stille mangle alle bildene, og en import tilbake ville sett ut som om forfatteren hadde fjernet dem.
 */
export async function getAssetIfExists(blobPath: string): Promise<Buffer | null> {
  try {
    return await getAsset(blobPath);
  } catch (error) {
    if (isAssetNotFound(error)) return null;
    throw error;
  }
}

function isAssetNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const found = error as { statusCode?: unknown; code?: unknown; details?: { errorCode?: unknown } };
  // Lokalt: `ENOENT` fra `fs.readFile`.
  if (assetStorageMode !== "blob") return found.code === "ENOENT";
  // Azure: `RestError` med 404 OG feilkoden `BlobNotFound`. Koden står i `details.errorCode` (fra svarhodet `x-ms-error-code`,
  // så den finnes også når svaret ikke har kropp), som SDK-en selv leser i `deleteIfExists`.
  // ⚠️ Hviteliste (QA-porten 23.12.2026): Azure svarer 404 også når hele BEHOLDEREN mangler (`ContainerNotFound`). Det er et
  // feiloppsett, ikke «dette bildet mangler», og ville gitt en fil uten et eneste bilde.
  const errorCode = found.details?.errorCode ?? found.code;
  return found.statusCode === 404 && errorCode === "BlobNotFound";
}

// #758: reclaim a stored blob when its owning section/asset is deleted, so we stop paying for
// orphaned figure/image storage. Idempotent — a missing blob is not an error (`deleteIfExists` /
// `rm` with `force`), so double-deletes and already-gone paths are safe.
export async function deleteAsset(blobPath: string): Promise<void> {
  if (assetStorageMode === "blob") {
    await getContainerClient().getBlockBlobClient(blobPath).deleteIfExists();
    return;
  }
  await fs.rm(path.join(localDir, blobPath), { force: true });
}
