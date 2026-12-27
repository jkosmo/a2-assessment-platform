import { describe, expect, it } from "vitest";
import { extractSourceMaterialText } from "../../src/modules/adminContent/sourceMaterialExtractionService.js";
import { resolveSubmissionResponseJson } from "../../src/modules/assessment/documentParsingService.js";
import { buildDocx, buildPdf } from "../support/buildOfficeFiles.js";
import { buildPptx, shape } from "../support/buildPptx.js";

// #1209: de ekte leserne på ekte filer. De andre testene av dokumentlesingen bruker etterligninger (`adapters`), så en ny versjon av
// mammoth, pdf-parse eller officeparser som sluttet å virke, ville gått gjennom alle fire suitene.

const TEXT = "Kontrolltekst for dokumentleseren";
const b64 = (file: Buffer) => file.toString("base64");

describe("vedlegg til en besvarelse", () => {
  // PDF er ikke med: `pdf-parse` 2 har ikke lenger funksjonen koden kaller, så et PDF-vedlegg har aldri latt seg lese. Ingen skjerm
  // sender vedlegg (#1210).
  it("docx leses av den ekte leseren", async () => {
    const outcome = await resolveSubmissionResponseJson({ attachmentFilename: "svar.docx", attachmentBase64: b64(buildDocx([TEXT, "Andre avsnitt"])) });
    expect(outcome.parser).toMatchObject({ status: "parsed", format: "docx", reason: null });
    expect(outcome.resolvedResponseJson.response).toContain(TEXT);
    expect(outcome.resolvedResponseJson.response).toContain("Andre avsnitt");
  });
});

describe("kildemateriale fra forfatteren", () => {
  const les = async (format: "docx" | "pdf" | "pptx", file: Buffer) => {
    const result = await extractSourceMaterialText({ fileName: `kilde.${format}`, contentBase64: b64(file) });
    expect(result.format).toBe(format);
    expect(result.extractedText).toContain(TEXT);
  };

  it.each([
    ["docx", buildDocx([TEXT])],
    ["pptx", buildPptx([{ shapes: [shape([40, 40, 400, 80], { text: [TEXT], textBox: true })] }])],
  ] as const)("%s leses av den ekte leseren", les);

  // officeparser peker pdfjs til en sti som Node på Windows ikke godtar («c:»). CI, stage og prod kjører Linux.
  it.skipIf(process.platform === "win32")("pdf leses av den ekte leseren", () => les("pdf", buildPdf(TEXT)));
});
