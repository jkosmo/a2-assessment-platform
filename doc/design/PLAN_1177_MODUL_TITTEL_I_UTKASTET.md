# Modulens tittel i utkastet, oversetting bare av det som er endret, og konfliktsjekk (#1177) — plan

Kartlagt i koden 28.11.2026 (2.195.0), med full liste over lesere og skrivere (agent). Følger prinsipp 2, 3 og 6 i «Oversetting,
lagring, publisering og «Avbryt»: felles prinsipper» (doc/DECISIONS.md, produkteier 15.11.2026). Mønsteret er seksjonens (#1163,
`sectionTitle.ts`, doc/DECISIONS.md «Valgt under byggingen av #1163»).

## Kort fortalt

Tittel og beskrivelse flyttes inn i modulversjonen (`ModuleVersion.title`, `.description`). `Module.title` blir forfatterens
arbeidstittel. Deltakerne leser tittelen i versjonen de ser (den publiserte, eller den kurset har låst, #1140). Lagringen
oversetter bare feltene som er endret, fra språket som ble endret. To lagringer samtidig gir `409`.

## Slik er det i dag

- Tittel, beskrivelse og nivå skrives rett på modulen ved lagring (`composeModuleVersion` → `updateModuleTitle`,
  `updateModuleDetails`) og ved «Døp om» i lista (`PATCH /modules/:id/title`). En ny, maskinoversatt tittel når deltakerne før
  innholdet er publisert.
- Lagringen oversetter alle andre språk fra språket skjemaet viser, også når bare ett felt er endret, og alle spørsmålene når
  modulen har dem (2–6 KI-kall). Ingen konfliktsjekk: den siste lagringen vinner.
- Over 60 steder leser `Module.title`: deltakerflatene (modulsida og lista, kursdetaljen, resultater, «Min statistikk»,
  e-postene om vurdering, manuell behandling og anke), forfatterflatene, publiseringsportene, eksport og import, rapportene,
  revisjonsloggen. Ni steder lager modulversjoner (`createModuleVersion`, gjenoppretting, «Legg til spørsmål», kalibrering).

## Skivene

**1. Feltet og skriverne (ingen endring i det som vises).**
- Migrering, bare tillegg: `ModuleVersion.title` og `.description` (valgfrie). Samme migrering fyller dem fra `Module` for alle
  versjoner som finnes.
- Alle som lager en versjon, skriver tittel og beskrivelse: fra skjemaet når det er en lagring, ellers kopiert fra versjonen den
  bygger på (gjenoppretting, «Legg til spørsmål», kalibrering, import).
- `moduleTitle.ts`, som `sectionTitle.ts`: `moduleVersionText(version, module)`. **`title === null` er det eneste merket på en rad
  gammel kode skrev** (planlesingen, blokker): da leses både tittel og beskrivelse fra modulen. En versjon med tittel leses alltid fra
  seg selv, også når beskrivelsen er tom (tom beskrivelse er en gyldig verdi; en reserve på den ville vist deltakerne et upublisert
  utkasts beskrivelse).
- **Til skive 3 er bygget, speiles hver skriving av `Module.title` i versjonen** (planlesingen, blokker): «Døp om» i lista,
  «Oversett titlene som mangler» og `localizedTitleCleanup` skriver også tittelen i den aktive og den nyeste versjonen. Ellers ville
  en omdøping etter fyllingen gitt deltakerne det gamle navnet så snart skive 2 leser versjonen.
- Hver vei som lager en versjon, og hva den kopierer (planlesingen):
  - lagringen: skjemaets tittel og beskrivelse;
  - gjenoppretting av vN: vN sin tittel og beskrivelse (spørsmål 4); arbeidstittelen settes i skive 3. Til da (gjennomgangen av
    skive 1): en lagring etter gjenopprettingen tar modulens tittel, og «Døp om» skriver over utkastets; begge løses i skive 3;
  - «Legg til spørsmål» (bygger på den aktive): tittelen i den **nyeste** versjonen, så en omdøping i et utkast ikke forsvinner;
  - kalibreringen (kloner den aktive og publiserer): tittelen i den aktive; et nyere utkast blir liggende som før (kjent i dag:
    det står da eldre enn den aktive og vises ikke som «Nyere utkast»; ført som eksisterende mangel);
  - importen: fila sin tittel (`module.title`, som betyr «den eksporterte versjonens tittel»).
- Vakt over skriverne: en ny vei som lager en versjon uten tittel, eller som skriver `Module.title` uten å speile, er rød.

**2. Leserne.**
- **Fra gjennomgangen av skive 1:** om lag 50 testoppsett lager versjoner med `prisma.moduleVersion.create` uten tittel; en test i
  skive 2 som bygger på dem, måler bare reserven. Testene for skive 2 lager versjonene gjennom rutene, eller setter tittelen.
  Speilingen rører ikke en eldre hovedversjon et kurs har låst: en omdøping før skive 3 når ikke deltakere i låste kurs etter skive 2
  (som i sluttdesignet).
- **Deltakerne:** tittelen og beskrivelsen i versjonen de ser. Modulsida og lista går gjennom `withShownVersions` (#1140: kursets
  låste hovedversjon; `moduleSummarySelect.activeVersion` må ta med tittel og beskrivelse). **Kursdetaljen** viser versjonen kurset
  er låst til, slik modulsida gjør (ikke et valg: ellers står modulen med to navn i samme kurs). Resultatene, «Min statistikk» og
  e-postene: spørsmål 1.
- **En arkivert modul** har ingen aktiv versjon (arkiveringen tømmer `activeVersionId`): tittelen er da den nyeste **publiserte**
  versjonens, ikke arbeidstittelen (som kan være en omdøping som aldri ble publisert).
- **Publiseringsportene** (modulen, kursets publisering med moduler, importen) sjekker tittelen i versjonen som publiseres.
- **Eksport og import:** `module.title` i pakken betyr «tittelen i den eksporterte versjonen» (i dag skriver eksporten
  arbeidstittelen over den aktive versjonens innhold). Ingen ny nøkkel inne i versjonen: `authoringModulePayloadSchema` er
  `.strict()`, og skillen og eldre tjenere ville avvist den. «Oppdater kurs» sammenligner tittelen også, og en fil uten tittel teller
  som uendret. `replaceExisting` tar fila sin tittel inn i den nye versjonen.
- **Rapportene** (fullføring, bestått, aktivitet, anker, kalibrering, vurderingskøene): se spørsmål 1.
- **Forfatterflatene** (lista, modulsida, kursbyggeren, kopier, sletting): arbeidstittelen, som nå.

**Leserkartet for skive 2** (agent, 28.11.2026, etter skive 1; om lag 45 steder, ingen rå SQL på modulens tittel). «NPV» = den nyeste
publiserte versjonen: høyeste `versionNo` med `publishedAt` satt. Hvert utvalg må hente `description` også (reserven trenger begge).
- *Deltakerne:* modullista og modulsida (`moduleSummarySelect.activeVersion` + `withShownVersions`, bare når `participantFacing`;
  sorteringen står på arbeidstittelen i databasen, ført som kjent mangel i 2.197.0); kursdetaljen `items[]` og `modules[]` (`courses.ts`, kursets
  låste hovedversjon per modul, NPV for en arkivert); resultatene (`submissionRepository`, innleveringens versjon); «Min statistikk»
  (`loadActivitySources` får `moduleVersionId`, beståttens versjon); e-postene om vurdering (`assessmentJobService`, alt lastet),
  manuell overstyring og de tre ankee-postene (innleveringens versjon). Utboksen fryser tittelen når hendelsen legges inn: ingen
  endring der, rader som alt står i køen, beholder sin.
- *Rapporter og køer (NPV):* fullføring, beståtte, deltakerrapporter, vurderings- og ankerapporten, sertifiseringsstatus,
  flervalgsrapporten, kursrapporten, aktivitetstidslinja (`getActivityRecent`), kalibreringen, ankekøen og vurderingskøen (søket på
  tittel følger den valgte), feilede vurderinger (`adminPlatform`).
- *Valgt under byggingen (ikke avgjort av produkteier):* arbeidsflatene for én anke eller én manuell vurdering viser innleveringens
  versjon (vurdereren leser den versjonens oppgave); `/api/admin/modules` og `?adminFacing=true` (ingen klient funnet) beholder
  arbeidstittelen; etiketten i kursets publiseringsport (`coursePublishService`) er for forfatteren og beholder arbeidstittelen.
- *Portene:* modulens publisering (`evaluateModuleVersionGate`: `getModuleContentBundle` får teksten i `versions`; velg teksten før
  `decodeLocalizedText`), kursets publisering med moduler (den nyeste versjonen den alt henter). Importporten trenger ingen endring.
- *Eksport og import:* eksporten skriver den eksporterte versjonens tekst (`buildModuleExportEnvelope`); «Oppdater kurs»
  sammenligner også tittel og beskrivelse, og en fil uten tittel teller som uendret.
- *Forfatterflatene:* ingen endring (biblioteket, arkivet, redigereren, kursbyggeren, kopier, sletting, rydding, agentens navnesjekk).

**3. Utkastet og konfliktsjekken.**
- **Fra gjennomgangen av skive 2** (tas her): (a) en fyllemigrering som kan kjøres på nytt (`UPDATE … SET title = m.title … WHERE
  mv.title IS NULL`), i utrullingen ETTER skive 1, som #1163 gjorde: versjoner gammel kode lager under prod-utrullingen, får ellers
  `title = NULL`, og etter skive 3 viser reserven da arbeidstittelen (en upublisert omdøping) for alltid; (b)
  `findCourseItemsForParticipant` (`courseRepository.ts`) gir fortsatt `module.title` = arbeidstittelen; bare kursdetaljen overstyrer
  den. Teksten flyttes inn i oppslaget, som for seksjonene, så neste kaller ikke kan vise et upublisert navn.
- Lagringen (`composeModuleVersion`) skriver tittel og beskrivelse i den nye versjonen og som arbeidstittel; den publiserte
  versjonen er urørt til den publiseres.
- «Døp om» i lista på en publisert modul gir et utkast: en ny, upublisert versjon med den nye tittelen (kopi av den nyeste; samme
  rubrikk, prompt og spørsmålssett, som gjenopprettingen), eller ny tittel i utkastet som alt ligger der. **«Utkastet» betyr en
  versjon med `publishedAt IS NULL`**: en versjon som har vært publisert, kan ha innleveringer og beståtte og endres aldri.
  Meldingen sier det, som for seksjoner.
- Konfliktsjekk: lagringen og «Døp om» sender nyeste `versionNo` og den lagrede arbeidstittelen (rå tekst; lista sender i dag en
  oversatt tittel, så den må sende den lagrede) skjemaet lastet; er det endret, `409 module_changed`, ingenting skrevet. **En fane fra
  før utrullingen** (sender ikke tallet) lagrer som før uten sjekk i én utrulling, som #1163 valgte (en 409 ville tatt lagringen fra
  den). Innstillingsfanen (lagrer uten tittel) og «Oversett titlene som mangler» sender tallet de også.

**4. Oversettingen (klienten).**
- **Kartlagt 29.11.2026 (agent, etter skive 3):** brødtekstfeltene og flervalgstekstene tar alt imot et delvis språkkart, og et
  språk som feilet, lagres alt tomt der (kommentaren i `commit` i admin-content-shell.js er utdatert). Porten melder manglende
  språk, og modulen har alt utfyllingen (`translateMissingLocalesThenPublish`). Det som gjenstår:
  - **Tittel og beskrivelse slås sammen med det gamle** (`mergeLocalized`, `resolveNextModuleTitle`). Ny valgfri `replaceText: true` på
    lagringen: da erstatter kartet det lagrede, så et språk som feilet, står tomt. Uten flagget som før (faner fra før utrullingen,
    «Døp om», importen).
  - **Lagringen i redigereren** (`previewEditConfirm`) oversetter bare feltene som er endret siden sist lagret
    (`changedFieldTranslations` mot en grunnlinje fra bundelen, som byttes ut når et generert utkast tas inn), og bare spørsmålene som
    er endret (sammenlignet på innhold i redigeringsspråket, ikke på plass). Oversettingene tas inn i fanen først når lagringen lyktes
    (prinsipp 5; en 409 skal ikke etterlate oversettelser ingen har lagret).
  - **Fanebyttet slår sammen spørsmålene per språk** (i dag skrives tekstene i redigeringsspråket over de oversatte; det har vært
    skjult fordi hver lagring oversatte alt).
- **Valgt under byggingen (likt seksjonene, ikke spurt):** en rettelse i nynorsk oversettes til de andre språkene, som for seksjoner
  (`changedFieldTranslations`; regelen kan ikke skille «rette en oversettelse» fra «endre innholdet»). Testlinja «en rettelse i
  nynorsk oversetter ingenting» under er erstattet. Knappen heter «Fyll inn det som mangler», som for seksjoner. Egne saker, utenfor
  #1177: kommandoen «oversett» i samtalen (prinsipp 3 sier at slike ikke skal finnes), og at innstillingsfanen lagrer tekst deltakerne
  ser (eksempelsvaret, plassholderne) uten oversetting.
- Lagringen oversetter bare feltene som er endret siden sist lagret (`changedFieldTranslations`, som seksjonen), fra språket som
  ble endret. Spørsmålene oversettes bare når de er endret.
- Et språk som ikke ble oversatt (oversettingen feilet), står tomt i versjonen, som for seksjoner; publiseringsporten sier fra og
  tilbyr «Fyll inn det som mangler» (spørsmål 5). I dag slår lagringen sammen med modulens gamle tekst, så en gammel oversetting
  blir stående ved siden av en ny tekst.

## Veier inn, samtidighet, utrulling

- **Lås:** alle skrivingene går som før under innholdslåsen (`runContentWrite`). Konfliktsjekken leser versjonen og tittelen inne
  i låsen.
- **Utrulling, skive 1:** additiv; gammel kode skriver ikke kolonnene, og reserven leser `Module.title` for en versjon uten tittel.
  Skive 2 og 3 rulles ut hver for seg til stage; prod etter at alle fire er sett over.
- **Skillen og agent-API-et** lager moduler gjennom `POST /modules` og importen: de får tittelen i versjonen fra skive 1, uten endring.
- **E-post:** tittelen fryses i utboksen når hendelsen legges inn; den riktige tittelen må velges der.

## Avgjort av produkteier 28.11.2026: «1-5 følg anbefaling» (doc/DECISIONS.md)

1. **Tittelen der det finnes en innlevering.** For deltakeren (resultater, «Min statistikk», e-post om vurdering og anke):
   tittelen i versjonen hen leverte på (anbefalt: samme regel som modulsida og kursdetaljen, som viser versjonen kurset er låst til;
   e-postens tittel hentes alt derfra). For administratorens rapporter og vurderingskøene: den nyeste publiserte tittelen (anbefalt:
   én modul, ett navn i en rapport). Merk: migreringen fyller alle gamle versjoner med dagens tittel, så «tittelen i versjonen» er
   historisk riktig bare for innleveringer etter endringen.
2. **En versjon der bare tittelen eller beskrivelsen er endret, publiseres alltid som mindre** (anbefalt: en omdøping skal ikke
   kreve at noen tar modulen på nytt, og ikke sende e-post om ny hovedversjon). En modulpublisering gir kursene en mindre versjon
   fra før, så det spørsmålet var allerede avgjort.
3. **Nivå, omfang og gyldighet** lagres i dag rett på modulen, og nivået ses av deltakerne. Inn i utkastet nå, eller i en egen sak
   (anbefalt: egen sak; de styrer vurderingen og har egne regler, og #1177 holder seg til tittel og beskrivelse).
4. **«Gjenopprett v3»** tar med v3 sin tittel og beskrivelse, og arbeidstittelen blir den (anbefalt: en gjenoppretting er hele
   versjonen), eller beholder dagens tittel.
5. **Et språk som ikke ble oversatt,** står tomt, og publiseringen sier fra (anbefalt: som seksjonene, #1163), eller den gamle
   oversettingen blir stående (som nå).

## Tester (per skive)

- 1: migreringen fyller; hver vei som lager en versjon, skriver tittelen (integrasjon); vakta; reserven bare for `null`.
- 2: deltakeren ser den publiserte tittelen mens et utkast har en ny (modulsida, lista, kursdetaljen, resultatene, e-posten); et
  kurs låst til en eldre hovedversjon viser den versjonens tittel; porten ser utkastets tittel; eksport/import tur-retur med tittel.
- 3: lagring og «Døp om» endrer ikke det deltakerne ser før publisering; 409 ved samtidig lagring; kontroll: samme fane to ganger;
  «Gjenopprett vN» setter arbeidstittelen, og en lagring eller «Døp om» etterpå beholder vN sin tittel.
- 4: e2e: ingen endring gir ingen oversetting; en endret bokmålstittel oversetter bare tittelen; brødtekst alene rører ikke tittelen;
  spørsmål bare når endret (bare det endrede); et språk som feiler, mangler i lagringen; fanebytte og så lagring beholder
  spørsmålenes språk; generert utkast og så en endring oversetter endringen. Integrasjon: `replaceText` lar et språk stå tomt.
- Mutasjoner per skive.

Status: lest av en uavhengig agent 28.11.2026: to blokkere (skive 1 var ikke nøytral; reserven for beskrivelsen ville vist et utkast),
sju bør-rettes (kursdetaljen og den låste versjonen, arkivert modul, hvilken tittel hver versjonsvei kopierer, «utkast» = upublisert,
409 for gamle faner, eksport/import-formen, språk som ikke ble oversatt). Lagt inn over; spørsmålene er skrevet om.

Status 29.11.2026: alle fire skivene er bygget og på stage (2.196.0–2.199.0), hver med gjennomgang, mutasjoner og stage-test. Prod får dem
samlet. Fyllingen etter utrullingen gjør workeren selv fra 2.200.1 (`ModuleVersionTextRefillMonitor`), ikke et manuelt skript. Lukk #1177
når det er i prod.
