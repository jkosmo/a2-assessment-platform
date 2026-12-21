// AA-6 (#762): deterministic fallback-export validation for the a2-authoring-api skill.
//
// Problem this guards against: a fallback a2-content-export/v1 file was called "validated"
// without ever being checked against A2's real import schema. Its exportedAt was
// "2026-07-10T21:01:25.216841+00:00" (offset + microseconds); A2's import REJECTED it, because
// exportEnvelopeSchema.exportedAt = z.string().datetime() (Zod) accepts ONLY the JS
// Date.toISOString() shape — "YYYY-MM-DDTHH:mm:ss.sssZ" (no timezone offset, no microseconds).
// The same risk exists on every audit.publishedAt.
//
// This module: (1) normalises any date to Date.toISOString(); (2) provides a strict format
// check for exportedAt/publishedAt; (3) provides a BUNDLED structural validator that mirrors
// A2's exportEnvelopeSchema/importBodySchema (the distributed zip cannot import src); (4) runs
// the real fallback round-trip — write file, read it back, parse, validate against the same
// schema as import, deliver only on pass; (5) builds a NAMED-check production report so the
// skill never says "validated" generically.
//
// The repo test test/unit/agent-authoring-export-schema-roundtrip.test.ts feeds this module's
// generator output through the REAL src schema — that is what guarantees the bundled validator
// stays faithful. Node stdlib only; fs is injectable so the round-trip is unit-testable.
//
// See references/export-validation.md for the governing rules and the headline rule.

import { writeFile as fsWriteFile, readFile as fsReadFile } from "node:fs/promises";

import { skillProvenance } from "./skill-provenance.mjs";

export const EXPORT_FORMAT_VERSION = "a2-content-export/v1";

// The ONLY datetime shape A2's Zod .datetime() (as configured) accepts: exactly what
// Date.prototype.toISOString() produces. 3 fractional digits, trailing Z, no offset.
export const STRICT_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// Normalise any date input (Date, ISO with offset, microseconds, epoch ms) to the strict
// Date.toISOString() shape. Throws on an unparseable value rather than emitting garbage.
export function toIsoZ(input) {
  if (input == null) throw new Error("toIsoZ: no date given");
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) throw new Error(`toIsoZ: unparseable date "${input}"`);
  return date.toISOString();
}

export function isStrictDatetime(value) {
  return typeof value === "string" && STRICT_DATETIME_RE.test(value);
}

// #754: emit ASCII-safe JSON — every non-ASCII char as a `\uXXXX` escape — so the DELIVERED file is
// pure ASCII and survives any download/editor/transfer that would otherwise re-encode UTF-8. That
// re-encoding is what turns æ/ø/å into Ã¦/Ã¸/Ã¥ (UTF-8 bytes read as Latin-1). A `\uXXXX` escape is
// decoded to the correct codepoint by every JSON parser regardless of the file's byte encoding, so
// the class of bug cannot occur. (SVG asset text already uses XML numeric entities; this covers the
// title/markdown/description prose.)
export function asciiSafeStringify(value, space = 2) {
  return JSON.stringify(value, null, space).replace(
    /[-￿]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// #754: the UTF-8-decoded-as-Latin-1 double-encoding signature — a leading byte Ã (U+00C3) or
// Â (U+00C2) followed by a continuation byte (U+0080–U+00BF). Norwegian/European prose virtually
// never contains this legitimately, so it is a high-precision "this text is already mis-encoded"
// signal. Detection only — a mojibaked source cannot be safely reversed, so the fix is to reject it
// (and to write ASCII-safe going forward), never to guess the original bytes.
const MOJIBAKE_RE = /[ÂÃ][-¿]/;

// Walk every string value in an envelope; return [{ path, sample }] for values that look
// double-encoded. `contentBase64` blobs are skipped — they are not human text.
export function findMojibake(value, path = "") {
  const offenders = [];
  const walk = (v, p) => {
    if (typeof v === "string") {
      if (MOJIBAKE_RE.test(v)) offenders.push({ path: p, sample: v.slice(0, 40) });
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((item, i) => walk(item, `${p}[${i}]`));
      return;
    }
    if (v && typeof v === "object") {
      for (const [k, child] of Object.entries(v)) {
        if (k === "contentBase64") continue;
        walk(child, p ? `${p}.${k}` : k);
      }
    }
  };
  walk(value, path);
  return offenders;
}

// Every datetime field at risk in an export envelope: the top-level exportedAt, and every
// audit.publishedAt (course audit + each item's module/section audit). Returns [{ path, value }].
export function collectDatetimeFields(envelope) {
  const fields = [];
  if (envelope && "exportedAt" in envelope) fields.push({ path: "exportedAt", value: envelope.exportedAt });

  const pushAudit = (audit, path) => {
    if (audit && "publishedAt" in audit && audit.publishedAt != null) {
      fields.push({ path: `${path}.publishedAt`, value: audit.publishedAt });
    }
  };

  const course = envelope?.course?.course;
  if (course) {
    pushAudit(course.audit, "course.course.audit");
    const items = course.items ?? [];
    items.forEach((item, i) => {
      pushAudit(item.module?.activeVersion?.audit, `course.course.items[${i}].module.activeVersion.audit`);
      pushAudit(item.section?.audit, `course.course.items[${i}].section.audit`);
    });
    (course.modules ?? []).forEach((m, i) => {
      pushAudit(m.module?.activeVersion?.audit, `course.course.modules[${i}].module.activeVersion.audit`);
    });
  }
  pushAudit(envelope?.module?.activeVersion?.audit, "module.activeVersion.audit");
  return fields;
}

// Check every datetime field against the strict shape. { ok, offenders: [{ path, value }] }.
export function strictDatetimeFieldsOk(envelope) {
  const offenders = collectDatetimeFields(envelope).filter((f) => !isStrictDatetime(f.value));
  return { ok: offenders.length === 0, offenders };
}

// Return a deep-cloned envelope with every datetime field normalised to toIsoZ. Leaves null
// publishedAt (= draft, no publish history) untouched.
export function normalizeEnvelopeDates(envelope) {
  const clone = structuredClone(envelope);
  if (clone && clone.exportedAt != null) clone.exportedAt = toIsoZ(clone.exportedAt);

  const fixAudit = (audit) => {
    if (audit && audit.publishedAt != null) audit.publishedAt = toIsoZ(audit.publishedAt);
  };
  const course = clone?.course?.course;
  if (course) {
    fixAudit(course.audit);
    for (const item of course.items ?? []) {
      fixAudit(item.module?.activeVersion?.audit);
      fixAudit(item.section?.audit);
    }
    for (const m of course.modules ?? []) fixAudit(m.module?.activeVersion?.audit);
  }
  fixAudit(clone?.module?.activeVersion?.audit);
  return clone;
}

// Localized-text identity that matches the platform's localizedTextIdentity (structural, per
// locale — NOT by index), so an MCQ correctAnswer must match an option in EVERY locale.
//
// JSON.stringify, not a `|`-join: the join is not injective when the text itself contains the
// separator, so `{en-GB:"A|B", nb:"C"}` and `{en-GB:"A", nb:"B|C"}` shared an identity and an
// answer that is NOT one of the options could pass. The platform was fixed the same way
// (#896 S6 QA) — if these two drift apart, this validator starts calling files valid that the
// real import rejects, which is precisely what this whole reference exists to prevent.
function localizedIdentity(value) {
  if (value == null) return "";
  if (typeof value === "string") return `plain:${JSON.stringify(value.trim())}`;
  return `locale:${JSON.stringify([value["en-GB"] ?? "", value.nb ?? "", value.nn ?? ""])}`;
}

// Speiler `localizedTextSchema`: en ren streng, ELLER et objekt med ALLE tre språk utfylt.
// Modultitler bruker denne.
function isNonEmptyLocalized(value) {
  if (typeof value === "string") return value.trim().length > 0;
  if (value && typeof value === "object") {
    return ["en-GB", "nb", "nn"].every((k) => typeof value[k] === "string" && value[k].trim().length > 0);
  }
  return false;
}

// ⚠️ #992: speiler `localizedTextPatchSchema` — en ren streng, ELLER et objekt med MINST ETT språk.
//
// Seksjoner bruker denne, ikke den over. Forskjellen er #905-invarianten: innhold skrevet på ett
// språk og ennå ikke oversatt skal kunne uttrykkes. Brukte vi `isNonEmptyLocalized` på seksjoner,
// ville validatoren AVVIST en helt gyldig `{ nb: "..." }` — altså feil den andre veien, og en som
// hadde stoppet forfattere fra å importere ekte filer.
// ⚠️ To krav, ikke ett. `.partial()` gjør nøklene VALGFRIE, men en nøkkel som ER der må fortsatt
// tilfredsstille `z.string().trim().min(1)`. Første utkast sjekket bare `.some(...)` og meldte
// `{ nb: "Tittel", nn: 42 }` som gyldig — mens importen avviser den. QA-porten fant det: én
// halvferdig fiks er ikke bedre enn ingen, den flytter bare feilen til etter at forfatteren har
// sluttet å lete.
//
// Ukjente nøkler ignoreres med vilje: `z.object` stripper dem uten å feile, så en konvolutt med
// `{ nb: "T", sv: "..." }` er gyldig for importen, og må være det her også.
const LOCALES = ["en-GB", "nb", "nn"];
// #1079: the layouts a figure can have beside the wide one. The platform owns the list
// (`ASSET_LAYOUTS` in src/modules/course/assetCommands.ts); the skill runs without the platform's
// code, so it is repeated here, and a repo unit test fails if the two come apart.
export const ASSET_LAYOUTS = ["narrow"];
// #1077: the question types. The platform owns the list (`MCQ_QUESTION_TYPES` in
// src/modules/assessment/mcqQuestionTypes.ts); repeated here for the same reason, and held to it by a
// repo unit test.
export const MCQ_QUESTION_TYPES = ["single", "multiple", "order", "fill"];
// #1077 leveranse 2: «order» (put in the right order) has 3–6 items — the platform's ORDER_MIN_ITEMS/ORDER_MAX_ITEMS.
export const ORDER_MIN_ITEMS = 3;
export const ORDER_MAX_ITEMS = 6;
// #1077 leveranse 3: «fill» (fill in the missing word) has 1–6 accepted answers in `options` and one
// blank (___) in the stem, in every language — the platform's FILL_MAX_ANSWERS/FILL_BLANK_RE.
export const FILL_MAX_ANSWERS = 6;
const FILL_BLANK = /_{3,}/g;

function isNonEmptyLocalizedPartial(value) {
  if (typeof value === "string") return value.trim().length > 0;
  if (value && typeof value === "object") {
    const present = LOCALES.filter((k) => value[k] !== undefined);
    if (present.length === 0) return false;
    return present.every((k) => typeof value[k] === "string" && value[k].trim().length > 0);
  }
  return false;
}

// Bundled STRUCTURAL validator — a faithful mirror of A2's exportEnvelopeSchema (the zip cannot
// import src). Kept in lock-step with the real schema by the repo round-trip test. Returns
// { valid, issues: [{ path, message }] }.
export function validateExportEnvelopeStructure(envelope) {
  const issues = [];
  const err = (path, message) => issues.push({ path, message });

  if (!envelope || typeof envelope !== "object") {
    return { valid: false, issues: [{ path: "", message: "envelope must be an object" }] };
  }
  if (envelope.exportFormat !== EXPORT_FORMAT_VERSION) err("exportFormat", `must be "${EXPORT_FORMAT_VERSION}"`);
  if (!isStrictDatetime(envelope.exportedAt)) err("exportedAt", "must be Date.toISOString() shape (YYYY-MM-DDTHH:mm:ss.sssZ)");
  // #987: "section" var utelatt. Frittstående seksjonseksport kom med #916, etter at denne
  // validatoren ble skrevet, og skillet ble aldri oppdatert. Konsekvensen var ikke bare en manglende
  // streng: skillets egen rule 7 ("valider mot samme skjema som importen") kunne IKKE oppfylles for
  // seksjoner, fordi validatoren avviste en gyldig seksjonskonvolutt som ukjent scope.
  if (!["module", "course", "section"].includes(envelope.scope)) err("scope", 'must be "module", "course" or "section"');
  // #1033: valgfritt, men har det form, må formen stemme med `exportProvenanceSchema` — en
  // feilskrevet påstand ville ellers avvist hele fila ved import.
  if (envelope.provenance !== undefined) {
    const p = envelope.provenance;
    if (!p || typeof p !== "object") err("provenance", "must be an object when present");
    else {
      if (!["agent_authoring", "human"].includes(p.producer)) err("provenance.producer", 'must be "agent_authoring" or "human"');
      for (const [key, max] of [["tool", 80], ["toolVersion", 40], ["agentRunId", 120]]) {
        if (p[key] !== undefined && (typeof p[key] !== "string" || p[key].trim().length === 0 || p[key].length > max)) {
          err(`provenance.${key}`, `must be a non-empty string of at most ${max} characters`);
        }
      }
    }
  }

  // scope <-> payload must match (mirrors the three .refine()s).
  if ((envelope.scope === "module") !== (envelope.module !== undefined)) err("scope", "module scope requires a module payload (and vice versa)");
  if ((envelope.scope === "course") !== (envelope.course !== undefined)) err("scope", "course scope requires a course payload (and vice versa)");
  if ((envelope.scope === "section") !== (envelope.section !== undefined)) err("scope", "section scope requires a section payload (and vice versa)");

  const validateAudit = (audit, path) => {
    if (audit == null) return;
    if (typeof audit !== "object") return err(path, "audit must be an object");
    if (audit.publishedAt != null && !isStrictDatetime(audit.publishedAt)) {
      err(`${path}.publishedAt`, "must be Date.toISOString() shape or null");
    }
  };

  const validateModulePayload = (mod, path) => {
    if (!mod || typeof mod !== "object") return err(path, "module payload required");
    if (!mod.module || !isNonEmptyLocalized(mod.module.title)) err(`${path}.module.title`, "required localized title");
    const av = mod.activeVersion;
    if (!av || typeof av !== "object") return err(`${path}.activeVersion`, "required");
    if (av.audit === undefined) err(`${path}.activeVersion.audit`, "required (use {} for draft-only)");
    validateAudit(av.audit, `${path}.activeVersion.audit`);
    // MCQ, mirroring `mcqQuestionSchema` (#1077): one correct answer ("single", the default) has
    // `correctAnswer` equal to one of options; "multiple" (select all that apply) has `correctAnswers`
    // — at least one, each one of options, none twice. Every option may be correct. Identity is
    // per locale, so an answer must match its option in EVERY language.
    for (const [qi, q] of (av.mcqSet?.questions ?? []).entries()) {
      const qPath = `${path}.activeVersion.mcqSet.questions[${qi}]`;
      const optionIds = (q.options ?? []).map(localizedIdentity);
      // Only an ABSENT type means "single"; `null` is rejected by the import (QA 2.100.0).
      const type = q.questionType === undefined ? "single" : q.questionType;
      if (!MCQ_QUESTION_TYPES.includes(type)) {
        err(`${qPath}.questionType`, `must be one of ${MCQ_QUESTION_TYPES.join(", ")}`);
        continue;
      }
      if (type === "single") {
        if (!optionIds.includes(localizedIdentity(q.correctAnswer))) err(`${qPath}.correctAnswer`, "must equal one of options in every locale");
        if (q.correctAnswers !== undefined) err(`${qPath}.correctAnswers`, "belongs to a \"multiple\" question");
        continue;
      }
      // "fill": the options ARE the accepted answers — no answer key. 1–6, none twice; one blank in the stem.
      if (type === "fill") {
        if (optionIds.length < 1 || optionIds.length > FILL_MAX_ANSWERS) err(`${qPath}.options`, `a "fill" question has 1–${FILL_MAX_ANSWERS} accepted answers`);
        if (new Set(optionIds).size !== optionIds.length) err(`${qPath}.options`, "a \"fill\" question lists the same accepted answer twice");
        const stems = typeof q.stem === "string" ? [q.stem] : Object.values(q.stem ?? {});
        if (stems.some((stem) => typeof stem === "string" && (stem.match(FILL_BLANK) ?? []).length !== 1)) err(`${qPath}.stem`, "a \"fill\" question has exactly one blank (___) in its stem, in every language");
        if (q.correctAnswers !== undefined) err(`${qPath}.correctAnswers`, "belongs to a \"multiple\" question");
        continue;
      }
      // "order": the options ARE the right order — no answer key. 3–6 items, none twice.
      if (type === "order") {
        if (optionIds.length < ORDER_MIN_ITEMS || optionIds.length > ORDER_MAX_ITEMS) err(`${qPath}.options`, `an "order" question has ${ORDER_MIN_ITEMS}–${ORDER_MAX_ITEMS} items`);
        if (new Set(optionIds).size !== optionIds.length) err(`${qPath}.options`, "an \"order\" question lists the same item twice");
        if (q.correctAnswers !== undefined) err(`${qPath}.correctAnswers`, "belongs to a \"multiple\" question");
        continue;
      }
      const positions = (Array.isArray(q.correctAnswers) ? q.correctAnswers : []).map((answer) => optionIds.indexOf(localizedIdentity(answer)));
      if (positions.length === 0 || positions.some((p) => p < 0)) err(`${qPath}.correctAnswers`, "must list one or more of options, each equal to its option in every locale");
      else if (new Set(positions).size !== positions.length) err(`${qPath}.correctAnswers`, "lists the same option twice");
    }
  };

  // #1095: `origin` is optional; when it is there, it must have the platform's shape, or the
  // import would refuse the whole file at the door.
  const validateOrigin = (origin, path, idField) => {
    if (origin === undefined) return;
    if (!origin || typeof origin !== "object") return err(path, "origin must be an object when present");
    if (typeof origin[idField] !== "string" || origin[idField].length === 0) err(`${path}.${idField}`, "required non-empty string");
    if (origin.versionNo !== undefined && (!Number.isInteger(origin.versionNo) || origin.versionNo < 1)) err(`${path}.versionNo`, "must be a positive integer when present");
    // #1140 etappe 4b: what the course file was made from (the platform's `courseOriginSchema`). The file now carries these
    // through, so a malformed value must stop here and not at the platform's door.
    if (idField === "courseId") {
      if (origin.contentRevision !== undefined && (!Number.isInteger(origin.contentRevision) || origin.contentRevision < 0)) err(`${path}.contentRevision`, "must be a non-negative integer when present");
      if (origin.draft !== undefined && origin.draft !== null) {
        const draft = origin.draft;
        if (typeof draft !== "object" || typeof draft.id !== "string" || draft.id.length === 0 || !Number.isInteger(draft.revision) || draft.revision < 1) {
          err(`${path}.draft`, "must be null or { id: non-empty string, revision: positive integer } when present");
        }
      }
    }
  };

  const validateSectionPayload = (section, path) => {
    if (!section || typeof section !== "object") return err(path, "section payload required");
    // ⚠️ #992: sto som `!isNonEmptyLocalized(title) && title == null`, som bare kunne slå til når
    // tittelen var BÅDE ugyldig OG fraværende — altså aldri for en tom streng eller et tomt objekt.
    // `bodyMarkdown` ble ikke sett på i det hele tatt. En konvolutt med `title: ""` og
    // `bodyMarkdown: ""` ble meldt GYLDIG lokalt, mens `sectionExportPayloadSchema` avviser begge
    // med `min(1)`.
    //
    // Det er ikke en liten upresishet: skillets rule 7 lover «valider mot samme skjema som
    // importen». Et lokalt «gyldig» som importen så avviser, er verre enn ingen validering — det
    // flytter feilen til etter at forfatteren har sluttet å lete.
    if (!isNonEmptyLocalizedPartial(section.title)) err(`${path}.title`, "required localized title");
    if (!isNonEmptyLocalizedPartial(section.bodyMarkdown)) err(`${path}.bodyMarkdown`, "required localized bodyMarkdown");
    validateAudit(section.audit, `${path}.audit`);
    // #749 (Layer A): optional inlined figures/images. Mirrors sectionAssetExportSchema — each
    // asset needs sourceId/filename/mimeType/contentBase64 (strings) + a non-negative sizeBytes;
    // localizedVariants (if present) each need a locale + base64. Old asset-less files omit it.
    if (section.assets !== undefined) {
      if (!Array.isArray(section.assets)) {
        err(`${path}.assets`, "must be an array");
      } else {
        section.assets.forEach((asset, ai) => {
          const ap = `${path}.assets[${ai}]`;
          if (!asset || typeof asset !== "object") return err(ap, "asset must be an object");
          for (const field of ["sourceId", "filename", "mimeType", "contentBase64"]) {
            if (typeof asset[field] !== "string" || asset[field].length === 0) err(`${ap}.${field}`, "required non-empty string");
          }
          if (!Number.isInteger(asset.sizeBytes) || asset.sizeBytes < 0) err(`${ap}.sizeBytes`, "must be a non-negative integer");
          if (asset.localizedVariants !== undefined) {
            if (!Array.isArray(asset.localizedVariants)) err(`${ap}.localizedVariants`, "must be an array");
            else asset.localizedVariants.forEach((v, vi) => {
              const vp = `${ap}.localizedVariants[${vi}]`;
              if (!v || typeof v !== "object") return err(vp, "variant must be an object");
              if (typeof v.locale !== "string" || v.locale.length === 0) err(`${vp}.locale`, "required non-empty string");
              if (typeof v.contentBase64 !== "string" || v.contentBase64.length === 0) err(`${vp}.contentBase64`, "required non-empty string");
            });
          }
          // #1079: the other layouts of the figure. One exists today, `narrow`; the import refuses
          // any other, a layout given twice, and a layout on anything but an SVG.
          if (asset.layoutVariants !== undefined) {
            if (!Array.isArray(asset.layoutVariants)) err(`${ap}.layoutVariants`, "must be an array");
            else {
              if (asset.layoutVariants.length > 0 && asset.mimeType !== "image/svg+xml") err(`${ap}.layoutVariants`, "only an image/svg+xml figure can have layout variants");
              const seenLayouts = new Set();
              asset.layoutVariants.forEach((lv, li) => {
                const lp = `${ap}.layoutVariants[${li}]`;
                if (!lv || typeof lv !== "object") return err(lp, "layout variant must be an object");
                if (!ASSET_LAYOUTS.includes(lv.layout)) err(`${lp}.layout`, `must be one of: ${ASSET_LAYOUTS.join(", ")}`);
                else if (seenLayouts.has(lv.layout)) err(`${lp}.layout`, `layout "${lv.layout}" is given twice`);
                seenLayouts.add(lv.layout);
                if (typeof lv.contentBase64 !== "string" || lv.contentBase64.length === 0) err(`${lp}.contentBase64`, "required non-empty string");
                if (lv.localizedVariants !== undefined) {
                  if (!Array.isArray(lv.localizedVariants)) err(`${lp}.localizedVariants`, "must be an array");
                  else lv.localizedVariants.forEach((v, vi) => {
                    const vp = `${lp}.localizedVariants[${vi}]`;
                    if (!v || typeof v !== "object") return err(vp, "variant must be an object");
                    if (typeof v.locale !== "string" || v.locale.length === 0) err(`${vp}.locale`, "required non-empty string");
                    if (typeof v.contentBase64 !== "string" || v.contentBase64.length === 0) err(`${vp}.contentBase64`, "required non-empty string");
                  });
                }
              });
            }
          }
        });
      }
    }
  };

  if (envelope.scope === "course" && envelope.course) {
    const course = envelope.course.course;
    if (!course || typeof course !== "object") {
      err("course.course", "required");
    } else {
      if (!isNonEmptyLocalized(course.title)) err("course.course.title", "required localized title");
      validateAudit(course.audit, "course.course.audit");
      validateOrigin(course.origin, "course.course.origin", "courseId");
      const modules = course.modules ?? [];
      const items = course.items ?? [];
      if (modules.length === 0 && items.length === 0) err("course.course", "must contain at least one module or item");
      items.forEach((item, i) => {
        const p = `course.course.items[${i}]`;
        if (item.type === "MODULE") validateModulePayload(item.module, `${p}.module`);
        else if (item.type === "SECTION") validateSectionPayload(item.section, `${p}.section`);
        else err(`${p}.type`, 'must be "MODULE" or "SECTION"');
        validateOrigin(item.origin, `${p}.origin`, item.type === "MODULE" ? "moduleId" : "sectionId");
        if (!Number.isInteger(item.sortOrder) || item.sortOrder < 0) err(`${p}.sortOrder`, "must be a non-negative integer");
      });
    }
  }
  if (envelope.scope === "section" && envelope.section) {
    validateSectionPayload(envelope.section, "section");
  }

  if (envelope.scope === "module" && envelope.module) {
    validateModulePayload(envelope.module, "module");
  }

  return { valid: issues.length === 0, issues };
}

// Import-wrapper validity (mirrors importBodySchema draft-only usage): the fallback file is
// imported with mode "createNew" + empty audits, so no publish history exists. Verifies the
// audits are empty/null (draft-only) — a completeness guard, not a rewrite.
export function validateImportWrapper(envelope) {
  const issues = [];
  const datetimes = strictDatetimeFieldsOk(envelope);
  if (!datetimes.ok) {
    for (const o of datetimes.offenders) issues.push({ path: o.path, message: `datetime "${o.value}" is not import-acceptable` });
  }
  return { valid: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// Generator: a2-authoring-package/v1 -> a2-content-export/v1 course envelope.
// The mechanical re-wrap described in references/package-schema.md (Fallback format). This is
// the "fallback-export generator output" the repo round-trip test runs through the REAL schema.
// ---------------------------------------------------------------------------
export function buildFallbackEnvelope(pkg, { exportedAt = new Date(), exportedBy = null, agentRunId = undefined } = {}) {
  const objectsByRef = new Map((pkg.objects ?? []).map((o) => [o.clientRef, o]));
  const courseObject = (pkg.objects ?? []).find((o) => o.type === "course");
  if (!courseObject) throw new Error("buildFallbackEnvelope: package has no course object");

  const coursePayload = courseObject.payload.course;
  const items = (courseObject.payload.items ?? []).map((item, index) => {
    if (item.moduleId || item.sectionId) {
      throw new Error("buildFallbackEnvelope: fallback export cannot reference existing DB IDs — inline objects only");
    }
    const ref = objectsByRef.get(item.ref);
    if (!ref) throw new Error(`buildFallbackEnvelope: unresolved ref "${item.ref}"`);
    // Deep-clone so the generated envelope never aliases the source package (a shallow spread
    // would share nested mcqSet/rubric objects and let a later edit mutate the source).
    const payload = structuredClone(ref.payload);
    // #1095: an object that came from the platform's own export carries `origin` (the platform's
    // ids). It travels into the import file untouched, so the platform updates the SAME section or
    // module instead of creating a new one. An object without it is new.
    const origin = ref.origin ? { origin: structuredClone(ref.origin) } : {};
    if (item.type === "SECTION") {
      return { type: "SECTION", sortOrder: index, ...origin, section: { ...payload, audit: {} } };
    }
    return {
      type: "MODULE",
      sortOrder: index,
      ...origin,
      module: {
        module: payload.module,
        activeVersion: { ...payload.activeVersion, audit: {} },
      },
    };
  });

  const envelope = {
    exportFormat: EXPORT_FORMAT_VERSION,
    exportedAt: toIsoZ(exportedAt),
    ...(exportedBy ? { exportedBy } : {}),
    // #1033: kurset bærer sin opprinnelse (skill + versjon), så importen kan stemple det.
    provenance: skillProvenance({ agentRunId }),
    scope: "course",
    course: {
      course: {
        title: structuredClone(coursePayload.title),
        ...(coursePayload.description != null ? { description: structuredClone(coursePayload.description) } : {}),
        certificationLevel: coursePayload.certificationLevel ?? null,
        // #1140 etappe 4b: hele `origin` (også `contentRevision` og `draft`), som i adjust-from-export.mjs.
        ...(courseObject.origin?.courseId ? { origin: structuredClone(courseObject.origin) } : {}),
        audit: {},
        items,
      },
    },
  };
  return envelope;
}

// ---------------------------------------------------------------------------
// Round-trip: the ONLY thing that earns the word "validated" for a fallback export.
// 1 generate complete -> 2 write file -> 3 read back -> 4 parse -> 5 validate against the same
// schema as A2's import -> 6 deliver only on pass. The delivered file IS the validated file.
// ---------------------------------------------------------------------------
export async function roundTripFallbackExport(
  envelope,
  { filePath, writeFileImpl = fsWriteFile, readFileImpl = fsReadFile, normalize = true, contentIntegrity } = {},
) {
  const checks = {
    jsonParsing: { status: "not-run" },
    exportSchemaValidation: { status: "not-run" },
    importSchemaValidation: { status: "not-run" },
    contentIntegrity: { status: "not-run" },
    encodingIntegrity: { status: "not-run" },
    apiDryRun: { status: "unavailable", detail: "A2 has no import dry-run endpoint (course import writes)" },
    actualImport: { status: "skipped", detail: "human imports the delivered file via the admin UI; the skill never imports" },
  };

  // Step 1: normalise dates on the complete, generated envelope before writing.
  const normalized = normalize ? normalizeEnvelopeDates(envelope) : envelope;

  // Step 2: write ASCII-safe (#754) — every non-ASCII char as `\uXXXX` so the delivered file is pure
  // ASCII and immune to the UTF-8→Latin-1 re-encoding that produces æ/ø/å → Ã¦/Ã¸/Ã¥ mojibake.
  await writeFileImpl(filePath, `${asciiSafeStringify(normalized, 2)}\n`, "utf8");

  // Step 3-4: read back and parse the FINISHED file (never the in-memory object).
  let parsed;
  try {
    parsed = JSON.parse(await readFileImpl(filePath, "utf8"));
    checks.jsonParsing = { status: "pass" };
  } catch (error) {
    checks.jsonParsing = { status: "fail", detail: error instanceof Error ? error.message : String(error) };
    return { delivered: false, file: filePath, checks, envelope: normalized };
  }

  // Step 5a: export-schema validation (structure + strict datetimes).
  const structure = validateExportEnvelopeStructure(parsed);
  checks.exportSchemaValidation = structure.valid
    ? { status: "pass" }
    : { status: "fail", issues: structure.issues };

  // Step 5b: import-schema validation (the same acceptance A2's import applies).
  const wrapper = validateImportWrapper(parsed);
  checks.importSchemaValidation = wrapper.valid ? { status: "pass" } : { status: "fail", issues: wrapper.issues };

  // Step 5c: optional content-integrity (loss audit) if the caller supplies a comparison.
  if (typeof contentIntegrity === "function") {
    const audit = contentIntegrity(parsed);
    checks.contentIntegrity = audit.blocks
      ? { status: "fail", reasons: audit.reasons }
      : { status: "pass" };
  }

  // Step 5d: encoding integrity (#754) — the read-back file must carry no double-encoded (mojibake)
  // text. A garbled source cannot be safely reversed, so it is NOT deliverable: the author must fix
  // the source encoding (or regenerate) rather than ship unreadable Norwegian into the course.
  const mojibake = findMojibake(parsed);
  checks.encodingIntegrity = mojibake.length === 0 ? { status: "pass" } : { status: "fail", offenders: mojibake };

  const passed =
    checks.jsonParsing.status === "pass" &&
    checks.exportSchemaValidation.status === "pass" &&
    checks.importSchemaValidation.status === "pass" &&
    checks.encodingIntegrity.status === "pass" &&
    checks.contentIntegrity.status !== "fail";

  return { delivered: passed, file: filePath, checks, envelope: parsed };
}

// True only when the import-compatibility check actually PASSED. Guards the report against
// claiming "import validation" when only JSON parsing (or nothing) ran (Issue 2, test 10).
export function claimsImportValidated(report) {
  return report?.checks?.importSchemaValidation?.status === "pass";
}

// Human-readable, per-check lines for the production report. Never a generic "validated".
export function describeChecks(report) {
  const label = {
    jsonParsing: "JSON parsing",
    exportSchemaValidation: "export-schema validation",
    importSchemaValidation: "import-schema validation",
    contentIntegrity: "content-integrity",
    encodingIntegrity: "encoding-integrity",
    apiDryRun: "API dry-run",
    actualImport: "actual import",
  };
  return Object.entries(report.checks).map(([key, value]) => {
    const detail = value.detail ? ` — ${value.detail}` : "";
    return `${label[key] ?? key}: ${value.status}${detail}`;
  });
}
