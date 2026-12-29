# Translation — one language while writing, three in the delivery

Contents: [The rule](#the-rule) · [What is translated](#what-is-translated) ·
[What a translation must keep](#what-a-translation-must-keep) · [Figures](#figures) ·
[Pictures](#pictures) · [What the check catches](#what-the-check-catches)

## The rule

The course is written and approved in **one** language. After that, and before production, every
text a learner sees is translated to the other two. The platform's languages are **nb** (bokmål),
**nn** (nynorsk) and **en-GB** (British English).

A delivered course is complete in all three — **sections included**. The import accepts a section
written in one language only, so nothing on the platform will stop you; the check here does. What
you leave untranslated, a person must later have translated on the platform, one text at a time.

## What is translated

| In | Fields |
|---|---|
| the course | `title`, `description` |
| a section | `title`, `bodyMarkdown` |
| a module | `title`, `description`, `taskText`, `assessorExpectedContent`, `modelAnswer`, `candidateTaskConstraints`, the labels and placeholders of `submissionSchema.fields[]`, `promptTemplate.systemPrompt` and `userPromptTemplate` |
| the assessment criteria | every criterion in `rubric.criteria` (below) |
| a multiple-choice set | `title`, and per question `stem`, every entry in `options`, `correctAnswer` (or every entry in `correctAnswers`), `rationale` |
| a figure | every label (below) |

Each of these is written as `{ "nb": "…", "nn": "…", "en-GB": "…" }`. A plain string is only for
a value that is the same in every language — a product name, a number.

**The assessment criteria** are written the same way. The learner reads them, and the assessor (an AI)
reads them in the language of the answer. The platform refuses to publish a module whose criteria lack
a language. The scale and every step are the same in all three, only the words change:

```json
"kontroll": {
  "nb": "0–2: 0 = ingen kontroll; 1 = sier at resultatet må sjekkes; 2 = sier hvordan det kontrolleres mot kildene",
  "nn": "0–2: 0 = ingen kontroll; 1 = seier at resultatet må sjekkast; 2 = seier korleis det blir kontrollert mot kjeldene",
  "en-GB": "0–2: 0 = no check; 1 = says the result must be checked; 2 = says how it is checked against the sources"
}
```

`rubric.scalingRule` is numbers and has no languages.

## What a translation must keep

- **The meaning and the level.** A translation makes no new claim and is neither easier nor
  harder than the original.
- **The right answer.** `correctAnswer` equals one of the `options` in every language — the same
  option, in the same position. After translating a question, check again which option is right.
  In a select-all-that-apply question the same holds for every entry in `correctAnswers`: the same
  options, in the same positions, in every language.
- **The number and order of options**, questions and criteria.
- **A criterion's scale and steps:** the same `0–4`, the same step numbers, and text at every step. A step that is lost or
  moved gives the same answer different points in two languages.
- **Every formula, code, identifier, file name and address**, unchanged.
- **The markdown:** the same headings, lists, tables, boxes and `![…](asset:…)` references in
  every language. Alt texts are translated; the `asset:` reference is not.
- **The frames:** the marker word on the opening line stays as it is (`:::kort`, `:::tenk`,
  `:::sjekk`, `:::steg`, `:::skriv`, `:::repetisjon`, `:::par`, `:::feil`); the text after it is translated. The
  same number of steps and cards (`###` headings) in a `:::steg` or `:::repetisjon`, the `- [x]` on the
  same option in a `:::sjekk` — and each feedback line still indented under its option —, every `- [ ]`
  point of a `:::skriv` checklist, every `- term = explanation` line of a `:::par`, and the `- [x]` on the
  same sentence of a `:::feil` — with its explanation still indented under it.
- **A prompt** is translated, so that the learner can use it in their language. Names of menus
  and buttons in a product stay as the product shows them.

Write natural Nynorsk and natural British English, not Bokmål with the words swapped.

## Figures

A figure with labels in one language breaks the promise as surely as untranslated text. Every
figure with labels gets a drawing per language, with identical geometry: the same number of
labels in the same places, only the words changed. How to draw them:
[figure-design.md](figure-design.md#the-other-languages).

A figure's narrow layout needs the same languages as the wide one.

## Pictures

A screenshot or photo is the same file in all three languages; text inside it cannot be
translated. Where that text matters and is in another language than the reader's, the sentence
before the picture says what it shows ([section-content.md](section-content.md#pictures-from-the-source)).

## What the check catches

`produce-course.mjs` runs the check under **languages**. It fails on

- a field that lacks one of the three languages;
- a text that is identical in all three — copied, not translated. Short words, names and numbers
  that are rightly the same ("GDPR", "72") are not counted;
- an assessment criterion with another scale or other steps in some language, or a step without text;
- a right answer that sits in a different position, or matches no option, in some language — also
  the `- [x]` in a «sjekk deg selv» frame;
- a «steg», «skriv», «repetisjon» or «par» frame with another number of steps, checklist points, cards
  or pairs in some language, or missing from it; a «sjekk deg selv» option that has its feedback line in
  one language and not in another — and any frame («tenk», «kort» too) that is missing from a language
  or appears only in one. The rules are the platform's own: its translator runs the same check
  (`frame-structure.mjs`) and refuses a translation that breaks a frame;
- a formula, address, identifier or file name that is in the primary language and missing from a
  translation;
- a label in brackets and capitals (`[KILDEBASERT]`) that a text translates in some places and leaves
  in the primary language in others — in a table, a «finn parene» and a prompt the learner should
  meet the same label. A label left the same everywhere (a placeholder, a word that is the same in
  Nynorsk) is accepted;
- a figure that lacks a language, has a different number of pieces of label text in one, or whose
  English labels are the Norwegian ones (or the other way round); a narrow layout whose labels
  differ from the wide figure's. Labels that are the same in Bokmål and Nynorsk are accepted:
  between those two, a short label is often rightly the same word.

It cannot judge whether a translation is good. That is your reading, and part of the independent
check where the reviewer reads all three languages.
