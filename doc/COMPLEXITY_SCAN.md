# Kompleksitetsskanning

Månedlig måling av om kodebasen samler opp slitasje. Mekanisme 4 i kompleksitetsbremsen.

> **Sist kjørt: 2026-12-27** · neste forfaller **2027-01-27**

⚠️ Datoen over er den eneste kilden. `AGENTS.md` og `CLAUDE.md` peker hit — de gjentar den ikke.
To kopier av samme faktum som må oppdateres i takt er nøyaktig feilklassen skanningen leter etter.

## Hvorfor månedlig, og hva tallet betyr

Verdien er ikke funnene alene — det er **trenden**. Gikk «hvor mange steder svarer på dette
spørsmålet» opp eller ned siden sist? Det er det eneste tallet som sier om bremsen virker.

En enkeltstående skanning forteller bare at kodebasen har slitasje. Det har alle kodebaser.

## Logg

| Dato | Funn | Områder | Toppfunn | Notat |
|---|---|---|---|---|
| 2026-08-21 | 48 | 6 av 6 | Kursimport uten eierskapssjekk (#942) | Første kjøring. Utløst av #938, ikke av rutinen. 45 saker under #941 |
| 2026-10-21 | 40 | 6 av 6 | Org-synken angrer pseudonymiseringen og kobler identitet på e-post | Andre kjøring (én måned forsinket). Fire tyngste verifisert for hånd. 4 trenger produkteiers avgjørelse. Første kjøring med steder per spørsmål (under) |
| 2026-11-23 | 41 | 6 av 6 | Modulsida publiserer uten å spørre om ulagrede endringer; rettelsen forsvinner | Tredje kjøring (to dager forsinket). 17 fra oktober står, 7 rettet, 4 avklart som beslutning; 24 nye. Fire verifisert for hånd. 4 nye trenger produkteiers avgjørelse. Funnene holder seg flate, men **«kursinnhold» og «fullført» vokste igjen**: de nye stedene kom med kursversjoner, kursutkast, arkivering og ukentlig e-post |
| 2026-12-27 | 50 | 6 av 6 | Kursets «Publiser» kan stoppes av en regel som modulens egen «Publiser» aldri ser | Fjerde kjøring (fire dager forsinket), på 2.229.0. Av de 41 fra november er 15 rettet eller avklart, og 26 står (16 av dem lave); 24 nye, ingen høye. **Ingen av tellingene gikk opp, likt talt**, selv om #1140, #1177 og #1201 kom inn i mellomtiden. Ett nytt sted for «synlig» (`moduleCredit.ts`) står utenfor tallet. De tyngste er kontrollert i koden, to av dem i nettleser |

**Trenden** — steder som SELV avgjør svaret (et kall til den kanoniske funksjonen teller ikke):

| Spørsmål | 2026-08-21 | 2026-10-21 | 2026-11-23 | 2026-12-27 | Kanonisk funksjon |
|---|---|---|---|---|---|
| Hva inneholder dette kurset? | 25 | 9 | **14** ↑ | **14** | `findCourseItemsForParticipant` / `findAllCourseItems` + `sectionAvailability.ts`; klient `participant-console-state.js` |
| Er brukeren privilegert nok? | 12 | 14 (tjener 5, klient 9) | **16** ↑ (tjener 5, klient 11) | **16** (tjener 5, klient 11) | `roleSets.ts` `hasAnyRole`, `capabilities.ts` `rolesFor` |
| Er dette forsøket bestått? | 8 | 3 | **2** ↓ | **2** | `submissionOutcome.ts` `isSettledSubmission` + siste vedtak; klient `outcome.js` |
| Er kurset synlig for deltakeren? | 8 | 7 | **7** (9 med to steder oktober ikke talte) | **7** (12 med alle steder) | `enrollmentService` `filterVisibleCourseIds` / `isCourseVisibleToUser` |
| Er skjemaet endret? | 5 | 7 | **7** (12 med alle steder) | **7** (12 med alle steder) | `form-page.js` `state.dirty` / `markDirty` |
| Er kurset fullført? | 5 | 3 | **8** ↑ | **8** | `CourseCompletion`-raden (`enrollmentService.deriveStatus`) |
| Hvilken lokale gjelder nå? | 4 svar | 4 svar (19 steder) | **4 svar (22 steder)** ↑; utvidet telling 5 svar / 51 | **4 svar (12 steder)** ↓; utvidet telling 43 (53 med samme liste i november) | `requestLocale.ts`, `recipientLocale.ts`; klient `i18n-locale.js` |

Nytt spørsmål fra 2026-11-23, ikke talt før: **«Har deltakeren bestått modulen?» — 4 regler** (kurs/kursbevis: en bestått står til
modulen revideres, svar f; modulrapportene: siste forsøk; `CertificationStatus`: siste vedtak med vakt; profilen: ethvert bestått).

⚠️ Nullpunktet listet ikke stedene, så august-tallene er talt på en ukjent måte. «Privilegert» er trolig
talt bare på tjeneren i august (da: 12 → 5). «Lokale» i august var antall ulike *svar* (reserver), ikke
steder. Fra 2026-10-21 står hvert sted under, så neste måned kan telle likt.

**2026-12-27:** «Har deltakeren bestått modulen?» gikk fra 4 til **2 regler** (#1192). Begge leser `ModulePass`, og forskjellen mellom
dem er vedtatt. To nye spørsmål er talt for første gang: «Hvilken frist gjelder for denne deltakeren?» **4** (ett av dem død kode), og «Hvilken
tilstand har dette innholdet?» i klienten **30**. Det siste kommer av at seksjonsdetaljen og modulpakken ikke sender `lifecycle`,
slik listene og kursdetaljen gjør.

### Steder 2026-12-27

- **Kursinnhold (14):** alle fra november står: `myCoursesProgress.ts:88`, `routes/courses.ts:213`, `courseCompletionService.ts:71`,
  `courseReport.ts:197`, `:296-298`, `courseRepository.ts:126-132`, `:135-141`, `:241-248`, `courseCommands.ts:67-112`,
  `adminCourses.ts:713-775`, `courseDeleteGuard.ts:81-117`, `admin-content-courses.js:304-307` (død), `:1051`, `:2545`/`:2566`.
  Utenfor tallet: telleskriptet `countModuleCreditVisibility.ts:54`.
- **Privilegert (16):**
  - Tjener (5): `appeals.ts:72`, `:94`, `reviews.ts:71`, `:93`, `reporting/scope.ts:33`.
  - Klient (11): `deltakere-subnav.js:10`, `results.js:313`, `review.js:358`, `:362`, `profile.js:503`, `admin-content-courses.js:96-97`,
    `admin-content-classes.js:802-805`, `admin-content-library.js:810`, `admin-content-shell.js:5355`, `admin-content-themes.js:39`,
    `api-client.js:175`.
- **Bestått forsøk (2):** `calibrationWorkspaceService.ts:276`, `result-summary.js:59`.
- **Bestått modul (2 regler):** `moduleCredit.ts:30` (i kurset) og `:311` (for modulen). Utenfor tallet: `certificationStatusService.ts:49-71`
  (leses bare av innsynseksporten, `me.ts:175`), `moduleCredit.ts:78`, `courseDeleteGuard.ts:137`, `participant.js:1312`,
  `participant-console-state.js:184`.
- **Synlig (7 likt talt, 12 i alt):**
  - Står: `discussionService.ts:114-129`, `enrollmentService.ts:496-502`, `:580-586`, `courseReminderService.ts:226-240`,
    `routes/courses.ts:521`, `learnerVisibility.ts:120-194`, `courseAssignmentNotice.ts:163`.
  - Utenfor tallet: `myCoursesProgress.ts:47-50`, `routes/courses.ts:85-91`, `moduleCredit.ts:248`/`:268` (ny, 2.192.0),
    `enrollmentService.ts:422-429`, `sectionReadCredit.ts:209`/`:236`.
- **Skjema endret (7 / 12):** `admin-content-shell.js:3679`, `:2972`, `:4247`, `:4465`, `:3221`, `admin-content-settings-tab.js:1136`, `:1080`.
  Med alle steder også `shell.js:4382`, `:874`, `:5432`, `:4063`, `:4922`.
- **Fullført (8):** `courseQueries.ts:3-9`, `courseReport.ts:164-174`, `:479-483`, `participant.js:4795`, `weeklyDigestContent.ts:97`/`:100`,
  `contentLifecycle.ts:635-660`, `courseDeleteGuard.ts:205-214`, `courseAssignmentNotice.ts:188-207`.
- **Frist (4, nullpunkt):** `enrollmentService.ts:369-382`, `:295-305` (død), `courseAssignmentNotice.ts:205-207`, `:628-656`. Den felles
  regelen er `effectiveDeadline.ts:45-65`.
- **Innholdets tilstand i klienten (30, nullpunkt):** modul 11, kurs 4, elementer i kursbyggeren 3, seksjon 9, klasse 3. Telleregel: én per
  funksjon som selv leser `activeVersionId`, `publishedAt`, `archivedAt` eller `hasUnpublishedChanges`.
- **Lokale (4 svar / 12 steder):** `appealReadModels.ts:54`, `manualReviewReadModels.ts:76`, `submissionReadModels.ts:126`,
  `appealService.ts:152`, `calibrationWorkspaceService.ts:384`, `manualReviewService.ts:42`, `contentBlocks.ts:389-396`,
  `courseArchive.ts:104`, `:168`, `toast.js:29`, `workspace-help.js:66`, `api-error.js:123`. De åtte på tjeneren utenom
  `contentBlocks.ts` er døde reserver.

### Funn 2026-12-27

✔ = kontrollert i koden for hånd. ✔✔ = også målt i nettleser. ❓ = trenger produkteiers avgjørelse.

**Nye (24), ingen høye:**

| Risiko | Område | Funn |
|---|---|---|
| middels ✔ | 2 | (#1211) Kursets «Publiser» sammenligner antall flervalgsspørsmål med vurderingsplanen (`coursePublishService.ts:201`, `:284`, `contentValidationService.ts:187-204`). Modulens egen «Publiser» får aldri planen, fordi modulpakken utelater den (`adminContentQueries.ts:134-162`, `adminContent.ts:1104`). Porten ser heller ikke på modultypen, så en ren fritekstmodul med plan (0 spørsmål) stopper kurset. Planen slettes dessuten når modulen lagres etter en omlasting. |
| middels ✔ | 1 | (#1212) En anke som erstattes av et nytt forsøk, lar innleveringen stå som `UNDER_REVIEW` (`appealService.ts:426-450`; søsteren `manualReviewService.ts:304` setter `SUPERSEDED`). Kurset kan da ikke slettes, fordi en besvarelse «venter på vurdering» uten at noen kø har den. Eksisterende rader må rettes én gang. |
| middels ✔✔ | 5 | (#1213) Et bilde lastet opp i en seksjon merkes ikke som ulagret (`admin-content-sections.js:1673-1710`). «Lagre» er grå, og sida spør ikke når den forlates. |
| middels ✔✔ | 5 | (#1214) Bytte av menyspråk i et åpent kurs forkaster det ulagrede uten spørsmål (`admin-content-courses.js:3859-3872`). Seksjon, klasse og modul er rettet før. |
| middels ✔ | 4 | (#1215, avgjort: teksten rettes) Skjermen og DECISIONS 2026-11-26 sier at deltakerne får e-post når et kurs tildeles «Alle deltakere» (`admin-content-translations.js:793`, `:939`), men `courseAssignmentNotice.ts:111`, `:182` utelater klassen med vilje. |
| middels ✔ | 3 | (#1216, avgjort: eieren skal inn) Eieren får e-post om spørsmål i et begrenset kurs, men lenka åpner ikke tråden når eieren ikke selv er tildelt kurset (`discussionNotificationService.ts:35-60`, `enrollmentService.ts:620-637`). Godtatt som kjent mangel 2026-11-06, før begrenset ble standard for nye kurs (#1164). |
| middels ✔ | 6 | (#1217, avgjort: kreves) Publiseringsporten sjekker ikke om vurderingskriteriene finnes på alle tre språk (`modulePublishGate.ts:96-110`). Genererte kriterier lagres på ett språk, og deltakeren ser dem i «Slik vurderes svaret ditt». |
| lav–middels ✔ | 1 | (#1218, avgjort: anken lukker saken) En åpen manuell vurdering overlever en avgjort anke og kan overstyre den (`appealService.ts:345-420`, `manualReviewService.ts:118`). |
| lav–middels ❓ | 2 | «Importer som nytt kurs» publiserer en seksjon som aldri har vært publisert (`contentImportService.ts:1352`). Kjent mangel fra 2.166.0, eldre enn #1192 punkt 4. |
| lav–middels ✔ | 6 | Et endret eksempelsvar oversettes ikke, og den gamle teksten står på de andre språkene (`admin-content-settings-tab.js:1291-1304`). |
| lav–middels ✔ | 6 | Tidspunktet i e-posten om resultatet formateres uten tidssone (`notificationMessages.ts:80`), trolig UTC. Se på en ekte e-post før den rettes. |
| lav–middels ✔ | 4 | Kursrapportens detalj og sammendrag er uenige når en ny hovedversjon ikke krever noe deltakeren mangler (`courseReport.ts:479-483` mot `:164-174`). |
| lav–middels | 5 | «Fyll inn det som mangler» tegner skjemaet på nytt over tekst skrevet etterpå (`admin-content-sections.js:1436-1449`, `admin-content-courses.js:537-543`). |
| lav–middels | 3 | Varsel om svar i en tråd går til den som har mistet kurset, og kan da ikke slås av (`discussionNotificationService.ts:110-126`, `discussionService.ts:607`). |
| lav–middels ❓ | 4 | Påminnelsen til den som må ta en ny hovedversjon, sier ikke hvorfor (`notificationMessages.ts:308-337`). |
| lav ✔ | 1 | Kontrollspørringen i `PRODUCTION_RESTORE_RUNBOOK.md:299` leser en kolonne som er fjernet, og feiler under en gjenoppretting. |
| lav | 1–6 | 8 til: innsynseksporten kan si noe annet enn skjermen om bestått; ingenting sier at bestått fortsatt gjelder etter et mislykket nytt forsøk ❓; «hvilken versjon viser kurset» skrevet flere steder med samme svar; utdaterte kommentarer om versjoner; e-posten om ny hovedversjon ser ikke etter bevis tatt i ventetimen; «Eksporter» med ulagrede endringer er ulik for modul, seksjon og kurs ❓; fast norsk tekst tre steder; språk vist som kode noen steder og navn andre steder |

**Rettet eller avklart siden november (15):**
- **Rettet:** modulsidas spørsmål om ulagret (#1189), «Deltakere» i menyen (#1190), klientens startspråk (#1191), bestått modul med fire regler,
  ny frist etter ny hovedversjon og frist fra arkivert klasse (#1192), kriterier som ikke vistes som ulagret (#1193), `nb-NO` og vakta fra #984
  (#1194), oversettelsestabellene (#1195), e-post om ny hovedversjon uten synlighet (#1196), modulredigereren og reservespråket (#1177).
- **Avklart:** upublisert seksjon i et publisert kurs (#1192 punkt 4).

**Fortsatt åpne (26):**
- **Middels eller ❓ (10):**
  - klienten skjuler «Publiser» for kurs uten moduler (`admin-content-courses.js:1051`, `:2566`), i strid med DECISIONS;
  - «Rydd upubliserte» på tvers av eiere;
  - terskelkalibreringen over et ulagret utkast;
  - importerte brukere uten lagret rolle;
  - «forfalt» på selve fristdagen (tre regler);
  - datofilteret som viser sertifiserte som «Ikke startet»;
  - rå servertekst i deltakerflaten (ett sted igjen, `participant.js:2306`);
  - ren tekst uten språkmerke lagt under feil språk (`admin-content-sections.js:143`, `admin-content-settings-tab.js:1300`);
  - ❓ Status mot Resultater;
  - ❓ forfalt-e-posten én gang for alltid, nå også når kurset er åpnet igjen med ny frist (`courseReminderDedup.ts:24`).
- **Lave (16):** de tolv lave fra november, vurderingsvinduet tre steder, agent-token ved rolleendring, Resultater leser rolle fra et felt, og
  den døde «utilgjengelig»-grenen (ikke avgjort hvilken).

**Kan forenkles (søkt, ikke fjernet):** den gamle publiseringsdialogen fra #997 (ca. 150 linjer), `module-status-logic.js` (163),
`PUT /courses/:courseId/modules` (ca. 100), oversettelser ingen leser i `calibration-translations.js` (ca. 200), `completedSubmissionStatuses`
(ca. 55), `findCreditedModules` (ca. 48), døde språkreserver, og enkeltfunksjoner uten kallere i kursdelen (ca. 160).

### Steder 2026-11-23

- **Kursinnhold (14):**
  - Alle ni fra oktober står fortsatt: `myCoursesProgress.ts:82` (flyttet fra `courses.ts:85`), `routes/courses.ts:225`,
    `courseCompletionService.ts:70`, `courseReport.ts:172`, `:273-275`, `courseRepository.ts:221-227`, `courseCommands.ts:49-100`,
    `admin-content-courses.js:371-373`, `:1096`.
  - Nye: `admin-content-courses.js:2445`/`:2468` (tredje kopi av `moduleCount > 0`), `adminCourses.ts:574-613` (#1140),
    `courseDeleteGuard.ts:81-117` (#1152), `courseRepository.ts:115-121` `findLiveModuleIds` (#934),
    `courseRepository.ts:106-112` `findModuleItemsForCourses` (#1156, tar med arkiverte moduler for «påbegynt»).
- **Privilegert (16):**
  - Tjener (5): `appeals.ts:72`, `:94`, `reviews.ts:71`, `:93`, `reporting/scope.ts:33`.
  - Klient (11): `deltakere-subnav.js:10`, `results.js:312`, `review.js:360`, `:364`, `profile.js:503`,
    `admin-content-courses.js:90-91`, `admin-content-classes.js:657-660`, `admin-content-library.js:784`, `admin-content-shell.js:5011`.
  - Nye: `admin-content-themes.js:39` og `api-client.js:175`.
- **Bestått (2):**
  - Står: `calibrationWorkspaceService.ts:275` og `result-summary.js:59`.
  - Borte: `courseReport.ts` leser nå `moduleProgress` og `isSettledSubmission`.
- **Synlig (7 likt talt, 9 i alt):**
  - Står: `discussionService.ts:111-128`, `enrollmentService.ts:442-448`, `:526-532`, `courseReminderService.ts:229-235`,
    `routes/courses.ts:536`.
  - Nye: `learnerVisibility.ts:120-194` `findLearnersSeeingCourses` (andre utgave av regelen, ingen test mot
    `filterVisibleCourseIds`) og `courseAssignmentNotice.ts:169-199` (SQL, med vilje strengere, testet).
  - Ikke talt i oktober: `myCoursesProgress.ts:44-46` og `routes/courses.ts:86-94` `/enrollments`.
  - Borte: `courseCompletionService.ts:46`, `:140`.
- **Skjema endret (7 / 12):**
  - `admin-content-shell.js:3484`, `:2827`, `:3892`, `:4123-4128`, `admin-content-settings-tab.js:1131`, `:1075`.
  - Ny: `shell.js:3068-3077` `editFormSnapshot().changed` (andre definisjon ved siden av `hasOpenEditForm` `:4040`).
  - Med alle steder også: `:4040`, `:865`, `:5088`, `:3770`, `:4578`.
- **Fullført (8):**
  - Står: `courseQueries.ts:3-9`, `courseReport.ts:455-459`, `participant.js:4795-4796`.
  - Nye: `courseReport.ts:183` (bare bevis), `weeklyDigestContent.ts:94`/`:97` (#1139), `contentLifecycle.ts:635`/`:657-660` (#1150),
    `courseDeleteGuard.ts:205-213` (#1152), `courseAssignmentNotice.ts:179-180` (#1146).
- **Lokale (4 svar / 22 steder):**
  - De 19 fra oktober står, på nye linjer.
  - Nye: `courseArchive.ts:104`, `:168` (døde) og `api-error.js:123`.
  - Utvidet telling (5 svar / 51 steder) i rapporten fra område 6: blant annet `i18n-locale.js:22`, ti `setLocale`-vakter med `"en-GB"`,
    `contentValidationService.ts` (fire `sourceLocale = "nb"`) og `schema.prisma:347`.

### Funn 2026-11-23

**Rettet siden oktober (7):**
- org-synken (#1114);
- utboksen som merket feilet e-post som levert (#1115);
- kursrapportens egen bestått-regel (#1116);
- eksport/duplisering for ikke-eiere (#1165, #1180);
- I3 i `publishCourse` og i seksjonslagringen (#1151);
- benchmark-ruta uten eierskap (#1151).

**Avklart som beslutning (4):**
- arkivert klasse (DECISIONS 2026-11-08);
- klasse tildeler uten kurseierskap (#1166);
- G3 teller andre kurs (dokumentert, nå en bekreftelse);
- `CertificationStatus` uten versjon (kjente mangler #48/#49 i DESIGN_934).

**Nye (24).** ✔ = verifisert for hånd. ❓ = trenger produkteiers avgjørelse.

| Risiko | Område | Funn |
|---|---|---|
| middels ✔ | 5 | Modulsida: «Publiser»/«Avpubliser»/«Importer» spør ikke om ulagrede endringer (`admin-content-shell.js:3790-3801`, `admin-content-publish.js:599`). Den lagrede versjonen publiseres, og rettelsen i skjemaet er borte etter omtegning. Kurs lagrer først, seksjon og klasse spør. |
| middels ✔ | 3 | «Deltakere» i toppmenyen er synlig for vurderer, ankebehandler og rapportleser, men lander på `/deltakere/klasser` (`capabilities.ts:194-205`). Klasse-API-et gir 403, og undermenyen fjerner bare lenken. |
| middels ✔ | 6 | Klientens startspråk er en-GB for «no», «da» og «sv» (`i18n-locale.js:22`). Det lagres som `preferredLocale`, og den ukentlige e-posten går ut på engelsk hver uke (oktober-funn, nå tyngre). |
| middels ✔❓ | 4 | Arkivert klasse: dialogen lover at «påminnelsene stopper», men den ukentlige e-posten tar fristen fra alle klasser, også arkiverte (`classService.ts:420-427`, `weeklyDigestContent.ts:99`, `:109`). Det gir «Fristen har gått ut» hver mandag, og en tidligere frist fra den arkiverte klassen slår en senere aktiv. |
| middels ❓ | 1 | «Har deltakeren bestått modulen?» har fire regler etter svar f (se trenden). Kursrapporten sier bestått, modulrapportene sier `FAILED`, `/recertification` sier `NOT_CERTIFIED`, og profilen viser modulen som bestått, alt for samme person. |
| middels ❓ | 4 | Ny hovedversjon pluss ny frist: «frivillig til noen setter en ny frist» (DESIGN_934) er ikke bygget. Ethvert bevis gir COMPLETED for alltid. Tildelings-e-posten sier «nytt kurs», Status sier «Fullført», og Resultater sier «Må ta ny versjon». |
| middels ❓ | 2 | Kursbyggeren tilbyr upubliserte seksjoner til et publisert kurs, og lagringen godtar dem, men «Publiser utkastet» avviser dem (`adminCourses.ts:599-602`). Valgt under #1140, mot PO-beslutningen 2026-08-23. Importen (`updateExisting`) legger dem rett inn. |
| middels | 5 | Kriterier som legges til, fjernes eller genereres på nytt i Innstillinger, vises ikke som ulagret. Lukkes fanen, kommer ingen advarsel (`admin-content-criteria.js:111-150`, `form-page.js:233`). |
| lav–middels | 4 | E-posten om ny hovedversjon sjekker ikke om deltakeren fortsatt ser kurset (`courseMajorVersionEmail.ts:63-73`). Lenken gir 404. |
| lav–middels | 6 | Vakta fra #984 ser bare én skrivemåte. 8 rutesteder har egen reserve (`courses.ts:49` m.fl.), og `?locale=nb-NO` gir fortsatt 500. |
| lav–middels | 6 | Paritetstest finnes for 3 av 12 oversettelsestabeller. Ankebehandlerens tabell mangler fortsatt 64 nøkler på nb og nn. |
| lav–middels | 2 | Klienten skjuler «Publiser» for kurs uten moduler; tjeneren og #1001 tillater rene lesekurs (tre klientkopier). |
| lav | 1–6 | 12 til: Kalibreringens roller hardkodet to steder; `MODULE_ADMIN_READERS` lover mer enn brukerne får; rollevakta ser ikke `(roles ?? []).includes(`; org-synk-dokumentasjonen beskriver `merge_by_email`; dokumentasjon om `SUPERSEDED`-regelen som ble fjernet i 2.146.0; vakta mot nedgradering stanser alltid et stryk på samme innlevering; datakvalitetsrapporten flagger flervalgsvedtak; `completedSubmissionStatuses` uten leser; «fullført uten bevis» regnes ulikt ved arkivering og sletting; rå ACS-tekst ved «Send til meg»; to definisjoner av «skjemaet er endret»; utdaterte kommentarer (`participant.js:5615`, `courseArchive.ts:172`, `unsavedTabSwitchKind`) |

**Fra oktober, fortsatt åpne (17):**
- **Middels:**
  - «Rydd upubliserte» (delvis; fortsatt på tvers av eiere);
  - terskelkalibreringen over et ulagret utkast;
  - importerte brukere uten lagret rolle;
  - fristen i påminnelsene mot Status-siden (nå tre regler med den ukentlige e-posten);
  - datofilteret som viser sertifiserte som «Ikke startet»;
  - rå servertekst i deltakerflaten (2 steder);
  - modulredigereren lagrer reservespråket;
  - seksjonsredigereren og rene strenger (fem klientkopier, én svarer feil).
- **❓:**
  - Status mot Resultater;
  - forfalt-e-posten én gang for alltid;
  - publisert kurs med upublisert seksjon (se N1 over).
- **Lav:**
  - vurderingsvinduet tre steder;
  - agent-token ved rolleendring;
  - Resultater leser rolle fra et felt;
  - død «utilgjengelig»-gren;
  - startspråket (over);
  - `nb-NO` (over).

### Steder 2026-10-21

- **Kursinnhold (9):** `src/routes/courses.ts:85`, `:260`, `courseCompletionService.ts:52`,
  `courseReport.ts:145`, `:238` (fem egne filtre på arkiverte moduler — aksessorene `findCourseById`,
  `findPublishedCourses*` filtrerer ikke) · `courseRepository.ts:123` (`listCourses` teller arkiverte) ·
  `courseCommands.ts:412` (unntak, #992) · `admin-content-courses.js:367`, `:1339`.
- **Privilegert (14):** tjener `routes/appeals.ts:72`, `:94`, `routes/reviews.ts:71`, `:93`
  (`(roles ?? []).includes(` — `role-set-guard.test.js` ser ikke den formen), `reporting/scope.ts:33` ·
  klient `deltakere-subnav.js:10`, `results.js:311`, `review.js:360`, `:364`, `profile.js:375`,
  `admin-content-courses.js:85`, `admin-content-classes.js:566`, `admin-content-library.js:731`,
  `admin-content-shell.js:4486`.
- **Bestått (3):** `courseReport.ts:367-371` (svarteliste `=== "UNDER_REVIEW"`, og vedtaket i stedet for
  `CertificationStatus`) · `calibrationWorkspaceService.ts:275` (`!== "UNDER_REVIEW"`) ·
  `public/static/result-summary.js:59` (tredje kopi av avgjorte statuser).
- **Synlig (7):** `discussionService.ts:111`, `enrollmentService.ts:363`, `:422`,
  `courseReminderService.ts:233`, `routes/courses.ts:538` (selvinnmelding, dokumentert),
  `courseCompletionService.ts:46`, `:140`.
- **Skjema endret (7):** `admin-content-shell.js:3113` (`moduleDirtyKind`), `:3515`, `:2809`, `:3367`,
  `:3601`, `admin-content-settings-tab.js:1021`, `:1076`.
- **Fullført (3):** `courseQueries.ts:5` `computeCourseStatus` (brukt av `routes/courses.ts:103`, `:379`),
  `courseReport.ts:388`, `participant.js:3637` `isCourseCompleted`.
- **Lokale (4 svar / 19 steder):** svar `"en-GB"`, `"nb"`, `env.DEFAULT_LOCALE`, `sourceLocale = "nb"`.
  Ruter `routes/courses.ts:40`, `:166`, `:197`, `:240`, `:429` (`?? "en-GB"`), `adminPlatform.ts:135`,
  `cohortStatus.ts:23` (`?? "nb"`), `adminContent.ts:252`, `:1063`; read-modeller og tjenester
  `appealReadModels.ts:36`, `manualReviewReadModels.ts:58`, `submissionReadModels.ts:113`,
  `appealService.ts:124`, `calibrationWorkspaceService.ts:382`, `manualReviewService.ts:38`,
  `contentBlocks.ts:340-346`; klient `admin-content-calibration.js:32`, `toast.js:25`, `workspace-help.js:60`.

### Funn 2026-10-21

Risiko · område · tittel. ✔ = verifisert for hånd. ❓ = trenger produkteiers avgjørelse (ikke en defekt
før det er avgjort; hører i `DECISIONS.md` når det er bestemt).

| Risiko | Område | Funn |
|---|---|---|
| høy ✔ | 3 | Org-synken (`orgSyncService.ts:128-163`) sjekker ikke `isAnonymized` og skriver navn, e-post og `activeStatus` tilbake på en pseudonymisert bruker; standard `merge_by_email` kobler identitet på e-post, som påloggingen nekter (#386) |
| høy ✔ | 4 | Utboksen merker en feilet e-post som levert: `notifyAssessmentResult`/`notifyAppealStatusTransition` kaster ikke ved `delivered:false` — resultat-/ankevarsel går tapt; tidsfrist 20 s mot ACS' 30 s kan gi dobbel e-post |
| høy ✔ | 1, 4 | Kursrapporten har egen bestått-regel (`courseReport.ts:362-372`): svarteliste og vedtak i stedet for `CertificationStatus` — etter en revisjon (#997) viser detaljen «Fullført» der bevisporten nekter |
| middels–høy ✔ | 2 | «Rydd upubliserte» sletter alle moduler uten aktiv versjon som ikke er arkivert, ikke i kurs og uten innleveringer — også en fagansvarligs utkast med versjoner og avpubliserte moduler, på tvers av eiere; enkeltsletting nekter derimot en arkivert modul med versjoner |
| middels ✔ | 6 | Ankebehandlerens tabell (`appeal-handler-translations.js`) har 90 nøkler på en-GB, 26 på nb og nn — detaljpanelet og valideringen står på engelsk; ingen paritetstest |
| middels | 1 | Bestått-vedtak på en gammel versjon etter revisjon gjør deltakeren bestått igjen (`certificationStatusService.ts:47-49`) |
| middels | 2 | Terskelkalibrering publiserer en kopi av den aktive versjonen over et ulagret utkast (`adminContentCommands.ts:1220-1296`) |
| middels | 3 | Arkivert klasse gir fortsatt synlighet og frist, men telles ikke og gir ikke påminnelser (`classRepository.ts:103-105`) |
| middels | 3 | Importerte brukere (#690) uten lagret deltakerrolle får ikke påminnelser for «Alle deltakere» |
| middels | 3 | Kurs kan tildeles via klasse uten kurseierskap, men ikke enkeltvis (`adminClasses.ts:173` mot `adminCourses.ts:630`) |
| middels | 4 | Påminnelsesjobben og Status-siden velger ulik frist for samme person; «forfalt» på fristdagen regnes ulikt (UTC-midnatt) |
| middels | 4 | Detaljvisning med datofilter viser en sertifisert deltaker som «Ikke startet» |
| middels | 5 | Eksport/duplisering for ikke-eiere: tre regler i tre lister, i strid med beslutningen 2026-09-08 |
| middels | 5 | Modulimport og gjenoppretting ser ikke et åpent redigeringsskjema — ulagrede endringer forsvinner |
| middels | 5 | Deltakerflaten viser fortsatt rå servertekst når feilen mangler kode (`participant.js:1847-1862`) — ned fra 40+ til 2 steder |
| middels | 6 | Modulredigereren fyller felt med reservespråket og lagrer det som målspråket; seksjonsredigereren legger en ren streng under visningsspråket i stedet for nb (#892) — må verifiseres ved kjøring |
| middels | 6 | Klientens startspråk faller til en-GB, ikke organisasjonens nb — gir engelske e-poster til brukere med «no»/«da»/«sv» |
| ❓ | 1 | Et nytt forsøk som stryker, tar fra deltakeren en bestått modul («bestått forblir bestått» mot «bare siste forsøk teller») |
| ❓ | 2 | Kan et publisert kurs inneholde en upublisert seksjon? Ja (byggeren), nei (publiseringskaskaden), nei og kurset tas ned (import) |
| ❓ | 4 | Status-siden og Resultater teller ulike personer; kommentaren sier de er like |
| ❓ | 4 | Forfalt-e-posten sendes én gang per person og kurs, for alltid (også etter forlenget frist) |
| lav | 1–6 | 19 til: vurderingsvindu regnet to steder, utdaterte kommentarer (fraseliste, «minst én modul», `outstandingBeforeFinish`), I3 mangler i `publishCourse`/`updateSectionContent`, G3-vakta teller andre kurs, benchmark-ruta uten eierskap, agent-token trekkes ikke ved app-rolleendring, analyserapportene teller per forsøk, `?locale=nb-NO` gir 500, 422-begrunnelsen vises bare på seksjonssiden, Resultater leser rolle fra forhåndsutfylt felt, død «utilgjengelig»-gren |

Rammereglene (`contentBlocks.ts`, `frame-structure.mjs`, `produce-course.mjs`) er sammenlignet regel for
regel uten avvik; vakta fra 2.98.0 stopper en ny ramme som bare legges ett sted.

## Slik kjøres den

Seks agenter, ett område hver, samme leteinstruks. Kjør dem parallelt — de rører ikke hverandres
filer, og en samlet kjøring tar under ti minutter.

### Områdene

1. **Vurdering og poenggiving** — `src/modules/assessment/`, `src/modules/submission/`, `CertificationStatus`
2. **Modul- og innholdslivssyklus** — `src/modules/adminContent/`, publiseringsgater, `contentLifecycle.ts`
3. **Autorisasjon, roller, eierskap** — `src/auth/`, `contentOwnershipService.ts`, rollesjekker i `src/routes/`
4. **Varsling, rapport og kull** — påminnelser, `cohortStatusService.ts`, `courseReport.ts`, outbox
5. **Frontend-tilstand** — `public/participant.js`, `admin-content-*.js`, CSS-en i `participant.html`
6. **Lokalisering på tvers** — begge lag, `#892`-invarianten, nn-tabellene

### De seks mønstrene

Rekkefølgen er prioriteringen. Hvert mønster har et bevis fra første kjøring — ta dem med i
prompten, de gjør instruksen konkret i stedet for abstrakt.

| # | Mønster | Beviset fra 2026-08-21 |
|---|---|---|
| 1 | **Divergerende definisjoner** — samme spørsmål besvart flere steder med ulike regler | Porten filtrerer arkiverte seksjoner, kurskortet gjør det ikke (#938) |
| 2 | **Ueid policy** — aksessor som returnerer alt og overlater filtreringen til kallerne | `findCourseItems` henter `archivedAt` og filtrerer ingenting — 8 kallere, 5 regler |
| 3 | **Lag på lag** — en fiks oppå en fiks | `markFinalSectionReadSilently` som nødløsning for en manglende knapp |
| 4 | **Redundante eller unåbare vakter** | Tre innganger til bevisporten, hvorav en sveip begrunnet med at hendelsene «can miss» |
| 5 | **Servertekst vist rått** | 40+ kallere dumper hele JSON-kroppen i grensesnittet |
| 6 | **Løfter som ikke holdes** — kommentar eller felt som lover noe koden ikke gjør | `wrapped`-feltet som ble satt og aldri lest |

### Kravet til hvert funn

- **fil:linje for HVERT sted regelen er implementert.** «Dette finnes flere steder» uten liste er verdiløst
- **et konkret scenario** der uenigheten gir feil resultat for en bruker. Ingen funn uten dette
- **risiko** — høy / middels / lav

Maks 8 funn per område. Få og godt belagte slår mange svake.

## Etterarbeidet — dette er halve verdien

**1 · Verifiser de tyngste funnene selv.** Agentene leser koden, de kjører den ikke. Første kjøring
hadde ett funn som var feil: `EXPIRED` teller som bestått ble meldt som en bug, men er et bevisst
valg i #820. Det er en **udokumentert beslutning**, ikke en defekt — og forskjellen avgjør hva man
skal gjøre med den.

**2 · Skill defekt fra beslutning.** Alt som viser seg å være et valg hører hjemme i
`doc/DECISIONS.md`, ikke i en feilrapport.

**3 · Oppdater datoen og loggen over.** Det er «resetten»: uten den vet ingen når neste forfaller,
og uten funn-tallet finnes ingen trend.

## Når den forfaller

`scripts/ai-qa.ps1` leser datoen over og sier fra når skanningen er over en måned gammel. Den
**blokkerer ikke** — en forfalt skanning er ikke en grunn til å stoppe en deploy, bare til å vite det.

Porten kjøres uansett foran hver stage-deploy, så påminnelsen kommer der man allerede ser etter.
Det er med vilje: en rutine som krever sin egen rituelle sjekk blir ikke utført.
