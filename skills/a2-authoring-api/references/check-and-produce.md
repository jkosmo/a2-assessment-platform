# Gates 5 and 6 — the independent check, and production

Contents: [Gate 5 — independent check](#gate-5--independent-check) ·
[Gate 6 — production](#gate-6--production) · [Reading the report](#reading-the-report) ·
[Delivering](#delivering) · [A lone section or module](#a-lone-section-or-module) ·
[Through the API](#through-the-api) · [Rules that hold in production](#rules-that-hold-in-production)

## Gate 5 — independent check

A second opinion on whether the course delivers the objectives. It reads the source again; it
does not take the course's word for it.

**Who does it.** Where you can start a separate agent, do: give it only the confirmed sources,
the objectives and the finished course. It has not seen the dialogue, so it is not anchored on
your choices. In a single chat, do the same as a deliberate fresh pass: derive from the source
what a learner should be able to do, without looking at the objectives, then compare.

**What it checks.**

- Each objective is **taught** (a section covers it) and **tested** (a module asks for it).
- **Nothing is claimed that the source does not support.** A claim without support is softened to
  what the source says or marked `[Avklaring: …]` — never given invented support.
- **One language throughout:** every title, text, task, criterion, question and figure label.
- **No exercise gives away a test answer:** a «sjekk deg selv», a case or a «finn parene» that asks
  what a module question asks, in the same situation or with the same numbers.
- **The learner reads the course as it is:** no sentence about the export, the import, an earlier
  version or how the course was made; the course's description and its modules agree with the
  sections.
- **The figures:** each shows what the approved text says and nothing more; labels are short.
- **From a presentation:** the slide check is clean
  (`node scripts/slide-coverage.mjs work/treatment.json work/package.json`), and for each slide
  that became something, the section says what the slide and its notes meant — the script checks
  that the form and the expressions are there, not that the meaning is.

**Report to the author** what was checked, what was found, and what you propose to change. Fix
what the author agrees to, then ask for approval to produce. (Adjusting a course does not wait
here: [adjust-course.md](../workflows/adjust-course.md#gate-4--independent-check).)

## Gate 6 — production

Start only when every element is approved and stored in full in the course state
([content-preservation.md](content-preservation.md)).

1. **Translate** to the other two languages — text, questions, figure labels:
   [localization.md](localization.md). Each section gets a file per language beside the first
   (`sections/<clientRef>.nn.md`, `sections/<clientRef>.en-GB.md`).
2. **Complete the package**, `work/package.json`: every section and module in three languages, and
   the course that orders them ([package-schema.md](package-schema.md)). Texts, pictures and
   figures point at their files. Put the confirmed sources and the author's stated requirements
   in `constraints`.
3. **Run production:**

   ```
   node scripts/produce-course.mjs work/package.json --out work/kurs-<navn>.json --state work/course-state.json
   ```

   From a presentation, add `--slides work/treatment.json`.

   The command attaches the pictures, runs every check, and — only when all pass — builds the
   import file, writes it, reads it back and validates it against the import's own rules. The
   file it names after `DELIVER` is the file that was validated.
4. **Fix every `FAIL`** where the report points, and run again. Do not work round a failing
   check, and do not build the import file another way.

**After the file is delivered.** The command records the delivery beside the package
(`work/delivered-course.json`) — a new course and an update alike, wherever `--out` wrote the file.
If the author later asks for more changes to the same course, a second production from the same
package stops (**changes** below): ask whether they imported the first file. If they did, ask for a
fresh export of the course and continue in [adjust-course.md](../workflows/adjust-course.md): your
working copy is behind the platform. A new course made again has no ids and is imported as a
**second** course; an update made again carries the versions from before the first one, and the
platform refuses it as out of date. `adjust-from-export.mjs` clears the record when it unpacks an
export made after the delivery; it refuses an older export, and a file the skill delivered. Add
`--not-imported` only when the author says the first file was never imported, or when you have not
handed it to them yet; do not add it to get past the check. A **different** course made in the same
conversation is built in its own folder (`work/<other-course>/package.json`), so its delivery does
not stop the first one's.

## Reading the report

```
OK   package        2 section(s), 1 module(s), one course
OK   pictures       2 picture(s) and figure(s), 18 kB with every layout and language; 3 icon(s) from the platform library
OK   figures        9 drawing(s) measured
OK   learner text   2 section(s) read for the learner's voice and card frames
OK   questions      4 question(s) in 1 set(s)
OK   languages      nb, nn, en-GB — written in nb
OK   approved text  20 item(s) in place, 0 moved to an attachment, 0 removed with the author's consent
OK   objectives     4 question(s) and task(s) linked to 2 objective(s)
OK   slides         7 row(s) in the slide list
OK   import file    1 file(s) written, read back and validated

DELIVER work/kurs-motereferat.json  —  the author imports it at Innholdsforvaltning → Kurs → «Importer kurs»
```

| Check | A `FAIL` means | Fix it in |
|---|---|---|
| **package** | an item of the course is not in the package, something in the package is not in the course, a `clientRef` is wrong or used twice | [package-schema.md](package-schema.md) |
| **pictures** | a file is not found; the text shows a picture the section does not have, or the section has one the text does not show (in some language); a file is too large (over 5 MB) or too heavy for a phone (over 600 kB); an `icon:` name the platform does not know | [section-content.md](section-content.md#pictures-from-the-source) |
| **figures** | a label does not fit, or an animated figure is not the template — in the figure, a layout or a language variant | [figure-design.md](figure-design.md#measure-and-look) |
| **learner text** | a sentence points at the source ("som vist på lysark 4"); a frame (`:::kort`, `:::tenk`, `:::sjekk`, `:::steg`, `:::skriv`, `:::repetisjon`, `:::par`, `:::feil`) is not closed, has text right above it, or is opened inside another; a `:::sjekk` question without two options or exactly one `- [x]`; a `:::steg` or `:::repetisjon` with fewer than two headings, a flashcard without a back, a `:::skriv` without an example answer; a `:::par` with a line that is not a pair, fewer than three pairs, or a repeated term or explanation | [section-content.md](section-content.md#the-source-stays-behind-the-text), frames: [section-content.md](section-content.md#think-first) |
| **questions** | an option gives the answer away; a module has fewer questions than the sections it follows (and fewer than three) | [modules.md](modules.md#multiple-choice-questions) |
| **summaries** | a section has more than one summary heading («Formål», «Nøkkelpoeng», «Kort oppsummering») — keep one | [section-content.md](section-content.md#teach-not-catalogue) |
| **languages** | a language is missing, a text was copied instead of translated, the right answer differs between languages, a step, card, checklist point, pair or feedback line was lost, a formula or address was lost, a `[LABEL]` is translated in some places and left in others | [localization.md](localization.md) |
| **approved text** | something the author approved is gone | [content-preservation.md](content-preservation.md) |
| **objectives** | a question or the free-text task is not linked to an objective and a section; a link names an objective or a section that is not in the course, or a section that comes after the test; a link names a question the module no longer has | [course-design.md](course-design.md#linking-questions-to-objectives) |
| **slides** | a slide did not get what the slide list says; a picture has no kind, a prompt screenshot was kept as a picture, a click screenshot was left out without a reason; a slide with text became only a picture | [from-presentation.md](../workflows/from-presentation.md) |
| **changes** | (adjusting a course) an element listed `unchanged` differs from the export — text, title or a picture — or the course's own title, description or level differs while `course` is `unchanged`, or the elements stand in another order while `order` is `unchanged`; one listed `changed` is word for word the same; a `new` element carries an `origin`; a removed element is still in the package, or an element of the export is gone without being listed `removed`; an element is not in the list at all. (A new course or an update) the same package already delivered a course file — see *After the file is delivered* above | [adjust-course.md](../workflows/adjust-course.md) |
| **import file** | the written file did not pass when read back | the line under it names the field |

A line that starts with `--` was **not run**. Without `--state`, nobody has checked that the
approved text is all there, nor that the questions are linked to the objectives: say so in your
report, in those words.

A line that starts with `NOTE` does not stop the delivery. Tell the author what it found, and change
it if they agree:

| Check | A `NOTE` means | Read |
|---|---|---|
| **find errors** | the course has no «finn feilene» | [section-content.md](section-content.md#find-the-errors) |
| **direct address** | a long section hardly says «du» — it reads as a report | [section-content.md](section-content.md#writing-the-text) |
| **focus** | a section has more than one box, a list of nine points or more, or describes itself («Denne seksjonen viser …») | [section-content.md](section-content.md#teach-not-catalogue) |
| **objectives** | an objective no question or task tests; when adjusting a course whose state has no objectives, the changed tests are not linked — ask the author whether the course should get objectives | [course-design.md](course-design.md#linking-questions-to-objectives) |

## Delivering

(A course adjusted from its export, sent with a token: [adjust-course.md](../workflows/adjust-course.md#delivering)
says what to do instead — the author does not import a file you already sent.)

Give the author the file named after `DELIVER`, and say:

- **what was made:** the course's name, its sections and modules in order;
- **which checks ran, by name,** and which did not. Never "validert" on its own — say what was
  checked. The checks run here cannot stand in for the platform's own: the import is the last
  check, and the author does it;
- **where to import it:** the place the report names — *Innholdsforvaltning → Kurs → «Importer
  kurs»*. Each kind of file has its own page; a course file uploaded on the modules page is
  refused. For a course adjusted from its export, the report adds that the author chooses
  **«Oppdater dette kurset»** in the dialog — in a published course everything lands in the
  course's draft, and goes out with the course's «Publiser»
  ([adjust-course.md](../workflows/adjust-course.md#delivering));
- anything marked `[Avklaring: …]` that the author must settle before publishing;
- the closing line: *"Alt er opprettet som utkast — gjennomgå og publiser manuelt i admin-UI."*

## A lone section or module

When the author asked for one section, one module or one test — not a course — the package has no
course object. The same command then writes one import file per object into the folder given by
`--out`, and names where each is imported: sections at *Seksjoner → «Importer seksjon»*, modules
at *Moduler → «Importer modul»*.

## Through the API

Where you can reach the author's installation and have an agent token, create the drafts directly
instead of handing over a file. Run production with `--package-out work/package.complete.json`
(the package with every picture attached), then follow [api-flow.md](api-flow.md).

A course **adjusted from its export** is not created again: with a token you send the produced
file as an update of the course ([api-flow.md](api-flow.md#updating-a-course-that-exists)).

## Rules that hold in production

- **Never publish.** No `…/publish` endpoint, no publish fields.
- **Stop on an error.** Show the field path and fix the content. Never drop a field to get
  through.
- **Never overwrite existing content.** No `mode: "replaceExisting"`. To add questions to a module
  that exists, use the endpoint made for it ([api-flow.md](api-flow.md#adding-questions-to-an-existing-module));
  to adjust a course, send its update file (`updateExisting`), which lays the changes ready for the author to publish.
- **On a partial failure through the API:** stop at the failed step. Report per step — done,
  failed, skipped — with ids and links of what was created, the error, and the run id. Delete
  nothing.
- **A token is never written down:** not in the package, not in `constraints`, not in a file, not
  in your report.
