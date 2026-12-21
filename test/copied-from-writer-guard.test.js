// #1153 (doc/design/PLAN_1153_KOPIER_HUSKER_OPPHAVET.md): `copiedFromId` settes bare når en rad LAGES, av de tre som lager radene
// (`createModule`, `createSection`, `createCourse`), og endres aldri etterpå. Ellers kunne en import med `replaceExisting` skrevet
// over målets kobling, eller pekt målet på seg selv. Vakta leser kildekoden: ingen `update`, `updateMany` eller `upsert` nevner feltet,
// og bare de navngitte filene skriver det i en `create`.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(process.cwd(), "src");
const ALLOWED_CREATE_WRITERS = new Set([
  // createModule → repo.createModule({ …, copiedFromId }) → client.module.create({ data })
  "modules/adminContent/adminContentCommands.ts",
  "modules/adminContent/adminContentRepository.ts",
  // createSection → client.courseSection.create({ data: { …, copiedFromId } })
  "modules/course/sectionCommands.ts",
  // createCourse → client.course.create({ data: { …, copiedFromId } })
  "modules/course/courseCommands.ts",
]);

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

const sources = files(SRC).map((full) => ({ file: path.relative(SRC, full).split(path.sep).join("/"), text: fs.readFileSync(full, "utf8") }));

describe("#1153: hvem skriver copiedFromId", () => {
  it("ingen update, updateMany eller upsert nevner feltet", () => {
    const hits = [];
    for (const { file, text } of sources) {
      const re = /\.(update|updateMany|upsert)\(\{/g;
      let match;
      while ((match = re.exec(text))) {
        // Argumentet til kallet: fram til parentesen som lukker det (enkel balansering).
        let depth = 0;
        let end = match.index + match[0].length - 1;
        for (; end < text.length; end += 1) {
          if (text[end] === "(") depth += 1;
          if (text[end] === ")") { depth -= 1; if (depth < 0) break; }
        }
        if (/copiedFromId/.test(text.slice(match.index, end))) hits.push(`${file}: ${match[1]}`);
      }
    }
    expect(hits, "copiedFromId skal bare settes når raden lages").toEqual([]);
  });

  it("bare de tre som lager radene, skriver feltet; KONTROLL: de gjør det", () => {
    // Enhver `.create(` eller `.createMany(` der argumentet nevner feltet (gjennomgangen 2.195.0: vakta så bare én skriveform).
    const unexpected = [];
    for (const { file, text } of sources) {
      if (ALLOWED_CREATE_WRITERS.has(file)) continue;
      const re = /\.(create|createMany)\(\{/g;
      let match;
      while ((match = re.exec(text))) {
        let depth = 0;
        let end = match.index + match[0].length - 1;
        for (; end < text.length; end += 1) {
          if (text[end] === "(") depth += 1;
          if (text[end] === ")") { depth -= 1; if (depth < 0) break; }
        }
        if (/copiedFromId/.test(text.slice(match.index, end))) unexpected.push(`${file}: ${match[1]}`);
      }
    }
    expect(unexpected, "en ny skriver av copiedFromId; legg den inn med vilje").toEqual([]);
    for (const file of ALLOWED_CREATE_WRITERS) {
      expect(sources.find((s) => s.file === file)?.text ?? "", `${file} skal skrive feltet`).toMatch(/copiedFromId/);
    }
  });
});
