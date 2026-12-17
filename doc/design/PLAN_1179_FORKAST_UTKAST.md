# «Forkast utkast» for moduler og seksjoner (#1179) — plan

Kartlagt i koden 29.11.2026 (2.199.0, agent). Følger prinsipp 5 i «Oversetting, lagring, publisering og «Avbryt»: felles prinsipper»
(doc/DECISIONS.md, produkteier 15.11.2026). Mønsteret er kursets «Forkast utkast» (#1140, `discardCourseDraft` i `courseDraft.ts`).

## Kort fortalt

«Forkast utkast» sletter de upubliserte versjonene OVER den publiserte, og setter arbeidstittelen (og modulens beskrivelse) tilbake
til den publiserte versjonens. Deltakerne merker ingenting: de ser den publiserte versjonen hele tiden. Knappen vises bare når
elementet er publisert og har et nyere utkast («Publisert · Nyere utkast»).

## Hva er utkastet

- **Det som slettes:** versjoner med `versionNo` over den aktive, `publishedAt IS NULL`, `versionMajor IS NULL` og uten innleveringer
  (planlesingen: gamle rader kan ha innleveringer uten `publishedAt`, moduleVersioning.ts:136-145, og fremmednøklene er `Restrict`;
  finnes en, svarer tjeneren 409 i stedet for 500).
- **Tjeneren sier hva som kan forkastes** (planlesingen, blokker): `discardable: { versionNos, keepsVersionNo } | null` i lista, i
  modulbunten og i seksjonsdetaljen. Knappen og bekreftelsen leser bare det. «Nyere utkast» betyr bare at den nyeste ikke er den
  aktive (lifecycle.ts:43), også når den nyeste er en publisert versjon over den aktive; da vises ikke knappen. Feltet er også
  funksjonssjekken under utrullingen (en ny klient mot en gammel tjener viser ingen knapp).
- **Det som står:** upubliserte versjoner UNDER den aktive (historikk: mellomlagringer, og kalibreringen som publiserer over et
  utkast), og en publisert, ikke aktiv versjon over den aktive (den kan ha innleveringer).
- **Ingen deltaker står på et utkast:** innleveringen krever en publisert versjon (`versionToSubmitOn`, `findShownVersion`), så
  ingen innlevering, vurdering, flervalgsforsøk eller bestått henger på et utkast. Kursene peker på modulen eller seksjonen, ikke på
  versjonen; kursets låste hovedversjon er et tall, og utkast har ikke nummer. «Publiser nye versjoner» regnes ut på nytt (en
  gammel dialog får `409 pending_versions_changed`). Seksjonsversjoner har ingen fremmednøkler inn.

## Versjonsnummeret fortsetter å stige

Nummeret er i dag `max(versionNo) + 1`. For moduler deler bare `getNextVersionNo("module")` ut (lagringen, importen, «Døp om»,
gjenopprettingen, påfyllingen, kalibreringen); for seksjoner `writeSectionDraft` og `appendInactiveSectionVersion` (én felles
funksjon for neste nummer, med en vakt-test). Nye seksjoner (`createSection`, `persistStagedSection`) og kopier berøres ikke. Uten mer ville neste lagring etter en forkasting
fått det samme nummeret som det forkastede utkastet, og en gammel fane som så det, ville passert konfliktsjekken (A-B-A).
Revisjonsloggen ville også hatt to «v5». Derfor: et valgfritt `discardedUpToVersionNo` på `Module` og `CourseSection` (migrering,
bare tillegg), skrevet bare av forkastingen; hver som deler ut nummer, leser `max(versionNo, discardedUpToVersionNo) + 1`.
Konfliktsjekkene, publiseringens `expectedVersionNo` og importens `origin_stale` leser det IKKE (de sammenligner med det som finnes;
ellers ville alle filer eksportert før forkastingen blitt avvist). Å merke versjoner som forkastet i stedet for å slette dem ville
kreve et filter i om lag 20 spørringer etter «nyeste versjon» (lister, porter, eksport, import, `courseUpdateBasis`).

## Etter forkastingen

- **Kriteriene (planlesingen, blokker):** `ensure-rubric` og `syncActiveRubricBlueprintHash` tar i dag modulens NYESTE rubrikkrad, uansett
  versjon (adminContentRepository.ts:290-307, adminContentCommands.ts:773-787, :865). Etter en forkasting er den utkastets, og neste
  lagring ville tatt de forkastede kriteriene tilbake. Bygget: forkastingen merker kriteriene bare utkastet brukte, som ikke aktive, og
  oppslaget tar den nyeste AKTIVE raden («den nyeste modulversjonens» ville mistet raden «Behold kriteriene» lager før neste lagring).
  Hullet etter «Gjenopprett vN» står som kjent mangel (gjenopprettingen merker ingen rader).
- `Module.title`/`.description` = den aktive versjonens tekst (`moduleVersionText`), `CourseSection.title` = den aktive versjonens.
  Nivå, omfang og gyldighet er ikke i versjonen (#1177, spørsmål 3) og endres ikke.
- Lista og hodet følger av seg selv (`published`, ingen «Nyere utkast»). Redigereren laster på nytt og tømmer det ulagrede
  (`sessionDraft`, innstillingsfanen, og id-en for sist lagrede versjon, ellers peker «Publiser» på en slettet versjon).
- Revisjonslogg: `module_draft_discarded` / `section_draft_discarded` med versjonsnumrene. Kursene får ingen ny versjon.

## Veier inn og samtidighet

- `POST /api/admin/content/modules/:id/discard-draft` og `POST /api/admin/sections/:id/discard-draft`, eier eller administrator.
  Kroppen `{ expectedVersionNo, expectedTitle }` er PÅKREVD (fanen skal ha sett det den forkaster): 409 `module_changed` /
  `section_changed` når noe er lagret siden, eller når det ikke finnes noe utkast over den aktive. Under innholdslåsen.
- Avvist: arkivert (`assertNotArchived`, #1151), aldri publisert / avpublisert (`…_not_published`; bruk arkiver og slett, eller
  «Gjenopprett vN»).
- Klienten: modulens hode og radens «Mer», seksjonens redigerer og rad. Bekreftelse med versjonsnummeret som står igjen (kursets
  dialog); ulagrede endringer i fanen går med i samme bekreftelse. En gammel fane som publiserer etterpå, får 404
  `module_version_not_found`: meldingen sier «last på nytt», som for 409.
- Rutene: `POST /api/admin/content/modules/:id/discard-draft` og `POST /api/admin/content/sections/:id/discard-draft` (POST, ikke
  kursets `DELETE …?revision`: `expectedTitle` er rå lokalisert JSON og hører ikke i adressen). Agent-tokenet slipper ikke til
  (agentTokenScope.ts), test 403.
- **Bevisst avvik fra kurset:** kursets forkasting virker også på arkiverte og avpubliserte kurs, «så et utkast aldri blir stående uten
  en vei ut» (courseDraft.ts:324-328). For moduler og seksjoner finnes den veien alt: et avpublisert element har «Gjenopprett vN» og
  arkiver/slett, og et arkivert er skrivebeskyttet (#1151).

## Vakter

`archived-is-readonly-guard` (nye skrivinger med `by(discard…)`), `content-lock-write-guard` (skriveren tar `ContentWriteTx`),
`module-version-text-guard` (gjenbruk repositoryets tekstskrivere; versjonenes tittel røres ikke).

## Skivene

1. Tjeneren, moduler: migrering, skriver, kommando, rute, revisjonslogg, vakter. Integrasjon gjennom rutene: utkastene slettes,
   tittelen settes tilbake, lista sier publisert; kontroll: et utkast under den aktive og en publisert versjon over står; 409 for
   gammelt nummer og tittel; arkivert; aldri publisert; 403 for andre; «Publiser nye versjoner» med gammel liste gir 409; neste lagring
   får et nytt nummer. Mutasjoner.
2. Tjeneren, seksjoner: det samme, og figurene står og vises.
3. Klienten, moduler: knappen (når den vises), kroppen som sendes, bekreftelsen, ny lasting, 409, «Publiser» etterpå. E2e med mock.
4. Klienten, seksjoner: det samme.
5. Stage-test (publiser, lagre et utkast, forkast; deltakeren ser det samme hele veien), dokumentasjon, versjon.

## Avgjort av produkteier 29.11.2026: «1-4 følg anbefaling» (doc/DECISIONS.md)

1. **Figurer og deler (kriterier, ledetekst, spørsmålssett) som bare utkastet brukte.** Beholdes til elementet slettes (anbefalt:
   ingen ny opprydding med referansetelling på tvers av historikken, og slik løse rader har det alltid vært; forutsetter rettingen av
   kriteriene over, ellers ville de forkastede kriteriene kommet tilbake), eller slettes med utkastet. Figurer bare utkastet viste,
   følger fortsatt med i eksporten (den tar alle) og teller mot taket på 15 MB.
2. **Hvor knappen vises.** Bare på «Publisert · Nyere utkast» (anbefalt). Ikke på en avpublisert modul eller seksjon (der finnes
   «Gjenopprett vN» og arkiver/slett), og ikke på arkiverte.
3. **Nivå, omfang og gyldighet** følger ikke med (de er ikke i versjonen); dialogen sier at det er tittelen, beskrivelsen og innholdet
   som forkastes (anbefalt), i stedet for å legge dem i versjonen nå (egen sak, #1177 spørsmål 3).
4. **En eksportfil som har med et forkastet utkast** (kurseksporten tar den nyeste versjonen; i skillet går fila fram og tilbake).
   Avvises ved import med en melding om å eksportere på nytt (anbefalt: forkastingen skal ikke kunne angres ved et uhell), eller
   godtas som en ny versjon (som i dag for en fil som er like ny som det som finnes).

Status: lest av en uavhengig agent 29.11.2026: to blokkere (kriteriene kom tilbake; knappen og tjeneren var uenige om hva et utkast
er), seks bør-rettes, ett nytt spørsmål (4). Lagt inn over.
