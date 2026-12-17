# Kopier husker opphavet (#1153, etappe 5 av #1148) — plan

> **Merk (2026-12-17, #1140 etappe 4, 2.213.0–2.216.0):** det dette notatet sier om kursimporten, er endret. «Oppdater dette
> kurset» skriver til kursets utkast, andres innhold som fila endrer blir en klon (ikke bytte med en publisert kopi, og originalen
> arkiveres ikke), og `replaceExisting` finnes ikke lenger for kurs. Se `doc/design/PLAN_1140_E4.md`.

Kartlagt i koden 28.11.2026 (2.194.0). Siste etappe i #1148.

## Kort fortalt

En kopi får en kobling til originalen (`copiedFromId`, valgfri, i samme tabell). Listene og det åpnede elementet viser «Kopi av
«…»» med lenke, og originalen viser hvor mange kopier den har. Gjelder moduler, seksjoner og (nytt siden saken ble skrevet) kurs.
Koblingen settes av «Dupliser», og av import fra fil bare når originalen finnes på denne installasjonen.

## Slik er det i dag

- **Moduler og seksjoner:** «Dupliser» går gjennom eksportpakken og importen (`content-duplicate.js`: `/export-package` →
  `POST /modules/import` eller `POST /sections/import`, `createNew`). Pakken har ikke originalens id, så tjeneren vet ikke hva
  kopien kom fra. Navnet får « (kopi)».
- **Kurs:** `POST /courses/:id/duplicate` (2.191.0) vet kilden; revisjonsloggen har `sourceCourseId`. Kurseksporten har
  `origin.courseId` og `origin.moduleId`/`sectionId` per element.
- Ingen tabell har et felt for opphav. Det eneste som varsler om like elementer, er agent-API-ets `possible_duplicate_title`.

## Forslaget

**Databasen (bare utvidelse, én migrering):** `copiedFromId String?` på `Module`, `CourseSection` og `Course`, med relasjon til
samme tabell (`onDelete: SetNull`) og indeks. Gammel kode leser ikke feltet; ny kode tåler at det er tomt.

**Når koblingen settes** (etter planlesingen 28.11.2026):

Regelen: **bare på en rad som lages, bare av den som lager den, og aldri endret etterpå.** `copiedFromId` er et eget argument til
`createModule`, `createSection` og `createCourse` (de eneste stedene radene lages), ikke noe importen leser rett fra fila. Ellers
kunne `replaceExisting` skrevet over målets kobling, eller pekt målet på seg selv (A→A).

1. **Import fra fil med `createNew`** (modul, seksjon, og elementene en kursimport lager): modul- og seksjonseksporten får
   `origin: { moduleId }` / `{ sectionId }` **på konvolutten** (ikke i `moduleExportPayloadSchema`, så kurseksporten ikke får den
   to ganger), slik kurseksporten har per element. Finnes originalen her, settes koblingen; ellers ikke (en fil fra en annen
   installasjon). Id-en slås opp i samme tabell inne i `runContentWrite` før raden lages: en ukjent id eller en id av en annen type
   gir ingen kobling og ingen feil (et rått fremmednøkkelbrudd ville rullet tilbake hele importen).
2. **«Dupliser» av modul og seksjon** er da bare en import av en fil med `origin`: klienten sender ingen egen id.
3. **«Dupliser kurs»:** tjeneren setter den selv (`duplicateCourse`).
4. **«Oppdater kurs», et element forfatteren ikke eier** (`replacedUnownedIds`, contentImportService.ts): elementet byttes ut med
   en kopi som importøren eier, og originalen arkiveres. Det er en kopi, og den kobles til originalen (spørsmål 5).
5. **Ikke:** `replaceExisting` og `updateExisting` (modul, seksjon, kurs; «Erstatt fra fil» lager nye elementer av kursets egen
   eksport, og de er erstatninger, ikke kopier), og en import med agent-token (agenten lager nytt innhold; `origin` ses bort fra).
6. Eldre filer uten `origin` (formatet `modules[]`, og elementer `normalizeImportPayload` løfter ut av en kursfil) gir ingen kobling.
7. Revisjonsloggen ved opprettelse får `copiedFromId`.

**Det som vises:**
- **Lista** (modul, seksjon, kurs): under navnet «Kopi av «…»», lenke til originalen. Har elementet kopier: «2 kopier» (ikke lenke),
  der arkiverte kopier ikke telles (spørsmål 6).
- **Det åpnede elementet:** «Kopi av «…»» i hodet, under navnet, med lenke. Originalen: «Kopiert til: «…», «…»» med lenker.
- **Originalen arkivert:** «Kopi av «…» (arkivert)», lenken åpner den skrivebeskyttet (#1151).
- **Originalen slettet:** koblingen blir tom (`SetNull`), og ingenting vises (se spørsmål 1).
- Navnet i «Kopi av» er originalens navn nå, på visningsspråket, ikke det den het da kopien ble laget.

**Tjeneren:** listene og detaljene sender `copiedFrom: { id, title, archived } | null` og `copyCount`. Listene henter alle rader alt
(også arkiverte), så navnet og antallet regnes i minnet fra dem, uten nye spørringer; testen er en enhetstest av den omformingen.
Tittelen følger lista: seksjonslista sender lagret tekst, modul- og kurslista oversatt; for kurs den publiserte tittelen. Detaljen for
alle tre sender kopiene (`copies: [{ id, title, archived }]`).

## Veier inn, samtidighet, utrulling

- **Skrivere av feltet:** importtjenesten (modul, seksjon, kurs med elementer), `duplicateCourse`. En vakt (som
  `archived-is-readonly-guard`) lister skrivestedene, så en ny vei må legges inn med vilje.
- **Lesere:** listene, detaljene. Ikke kursbevis, fremdrift, rapporter, slettevakta: opphavet påvirker ingen regel.
- **Sletting og arkivering:** `SetNull` lar originalen slettes (også av slettejobben, #1152) uten å røre kopien. Kopien holder
  ikke originalen igjen. `SetNull` skriver i en arkivert kopi uten å gå gjennom vakta for arkivert innhold (G5); det er godtatt,
  fordi det bare tømmer en henvisning. I motsetning til `archivedWithCourseId` (ingen fremmednøkkel med vilje) har dette feltet en,
  så en slettet original aldri står som en død id.
- **Prisma:** selvrelasjonen får navn på begge sider (`@relation("ModuleCopies")` osv., som `DecisionLineage`).
- **Vakt:** skrivestedene for feltet sjekkes på feltnivå (som `setsMark` i `content-in-use-guard.test.js`): bare de tre
  `create`-funksjonene, aldri en `update`.
- **Samtidighet:** koblingen skrives i samme transaksjon som kopien lages. Slettes originalen samtidig, får kopien tom kobling.
- **Utrulling:** migreringen er additiv (expand). Ingen eksisterende kopier får kobling (vi vet ikke opphavet). En klient fra før
  sender ikke `copiedFromId`; tjeneren lager kopien som før.

## Det produkteier må avgjøre (5 og 6 fra planlesingen)

1. **Originalen slettet:** vis ingenting (anbefalt: koblingen er tom, og en død henvisning hjelper ikke til rydding), eller «Kopi av
   et element som er slettet» (krever at navnet lagres i kopien da den lages).
2. **Import fra fil:** koble bare når originalen finnes på denne installasjonen (anbefalt), eller aldri (bare «Dupliser»).
3. **Kurs også:** ja, «Dupliser kurs» og kursimport kobler som moduler og seksjoner (anbefalt: samme regel overalt), eller bare
   moduler og seksjoner som saken sa.
4. **Filteret «Har kopier»** i listene: ikke nå (anbefalt: lista viser antallet, og et filter kan komme når noen trenger det), eller
   nå.
5. **«Oppdater kurs» som bytter ut en annens element med en kopi:** koble kopien til originalen (anbefalt: det er en kopi, og den
   arkiverte originalen er nettopp det ryddingen trenger å se), eller ikke.
6. **Arkiverte kopier i «2 kopier»:** telles ikke (anbefalt: arkivert er ute av veien, #1148), eller telles.

## Tester

- Integrasjon gjennom rutene: «Dupliser» modul og seksjon med `copiedFromId` → koblet; ukjent id → ikke koblet, ingen feil; import
  av en fil med `origin` som finnes / ikke finnes; «Dupliser kurs» → koblet; kursimport `createNew` → elementene koblet etter regelen;
  originalen arkivert → `archived: true`; originalen slettet → kopien står, `copiedFrom: null`; listene sender `copyCount` med ett
  fast antall spørringer.
- E2e: «Kopi av «…»» i lista og hodet for modul, seksjon og kurs, lenka åpner originalen; «2 kopier» på originalen; arkivert original.
- Vakt: skrivestedene for `copiedFromId`, på feltnivå.
- Fra planlesingen: `replaceExisting` og `updateExisting` setter aldri koblingen, også når `origin` er målet selv; «Oppdater kurs»
  med en annens element kobler kopien; en import med agent-token kobler ikke; en id av en annen type gir ingen kobling og ingen feil.
- Mutasjoner: sett ikke koblingen ved «Dupliser», godta en ukjent id, `Cascade` i stedet for `SetNull`, antallet per rad.

Status: lest av en uavhengig agent 28.11.2026 (én blokker: «Oppdater kurs» lager kopier; fire bør-rettes; lagt inn over). Bygget i
2.195.0. Valgt under byggingen: navnet i `copiedFrom` er på visningsspråket i alle tre listene (også seksjonslista).
