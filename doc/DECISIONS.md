# Beslutninger

Regler som ikke kan leses ut av koden alene — fordi de er **valg**, ikke konsekvenser.

## Hvorfor denne fila finnes

#938 tok en hel kveld å forstå. Ikke fordi koden var vanskelig, men fordi ingen kunne si hva regelen
var *ment* å være. Når det ikke står noe sted, kan man ikke avgjøre om et avvik er en feil eller en
beslutning — og da må hver diskusjon starte med å rekonstruere hensikten fra implementasjonen.

Alle tre reglene som styrte kursbevis lå i koden, ingen av dem sto skrevet:

| Regel | Hvor den bodde |
|---|---|
| `EXPIRED` teller som bestått | en kommentar i #820 |
| Et kursbevis er permanent | `if (existing) return` |
| Arkivert innhold teller ikke | ett filter på én av fem lesere |

## Hva som hører hjemme her

En beslutning der **et annet valg ville vært like forsvarlig**. Ikke hvordan noe er implementert —
det står i koden. Ikke hvorfor en feil ble fikset — det står i saken.

Skriv den når beslutningen tas. Én linje er nok; det er *at* den står som betyr noe.

**Format:** hva · hvorfor · hvor den håndheves · sak · dato · status.
Status er `avklart` eller `åpent spørsmål`.

---

## Kursbevis

### Et kursbevis er permanent og har ikke tilbakevirkende kraft

Har man bestått, forblir man bestått — også om kurset senere får nytt innhold. En ny versjon av
kurset gjelder pågående og framtidige kandidater, ikke de som allerede er ferdige.

**Hvorfor:** produkteier, 2026-08-20. «Skulle en innholdsprodusent lage en ny versjon av kurset der
man legger til moduler og seksjoner, vil det ikke ha tilbakevirkende kraft for de som allerede har
bestått kurset.»

**Håndheves:** `courseCompletionService.ts` — `if (existing) return`.
**Sak:** #933/#934 · **Dato:** 2026-08-20 · **Status:** avklart

**Presisert 2026-11-01 (#934, `doc/DESIGN_934.md`):** kurs har nå hovedversjon og mindre versjon, og
innholdsansvarlig velger ved publisering. Et kursbevis er fortsatt permanent, men gjelder **sin
hovedversjon**. En mindre versjon har ingen konsekvens for utstedte bevis. En ny hovedversjon gir
mulighet for et nytt bevis; det gamle står og er gyldig for sin versjon, men kurset regnes ikke som
fullført i den nye før det nye er tatt. «Har deltakeren bevis?» betyr derfor «for kursets nåværende
hovedversjon» der det handler om fullført — `if (existing) return` spør etter den. En oppfylt frist
står likevel som oppfylt.

⚠️ Konsekvens som er lett å snuble i: `courseStatus` kan falle tilbake til `IN_PROGRESS` for en
deltaker som *har* bevis, fordi `/api/courses` teller det nye innholdet inn i `total`. Derfor må
«er kurset fullført» leses som **bevis ELLER status**, aldri status alene (`isCourseCompleted()` i
`participant.js`). Å lese bare statusen ga et kurs som sto under «Fullført» og rendret seg som
pågående, uten sertifikatlenke.

### En fullført rad kan fortsatt åpnes — og skal kunne det

Et fullført kurs vises som én grønn rad (#939), men raden er ikke en blindvei: den kan ekspanderes,
og innhold som er lagt til ETTER at beviset ble utstedt er synlig og kan tas frivillig.

**Hvorfor:** verifisert av produkteier mot ekte data 2026-08-22, med begrunnelsen «kan ta dette
skulle jeg ønske». Beviset er permanent og skal ikke kreve mer arbeid — men nytt innhold skal
heller ikke være utilgjengelig for den som vil ha det.

**Håndheves:** `.course-done-row` beholder sjevronen og `focusCourse`-handleren
(`participant.js`); `.course-accordion-item--done:not(.is-focused) .course-accordion-body` skjuler
bare kroppen når kurset ikke er fokusert.

**Sak:** #939 · **Dato:** 2026-08-22 · **Status:** avklart

⚠️ Verdt å vite for den som senere vil «forenkle» den fullførte raden: å fjerne ekspanderingen ville
gjøre nytt kursinnhold utilgjengelig for alle som allerede har bestått. Raden ser ferdig ut, men
den er en inngang.

### Kravet måles på utstedelsestidspunktet, og lagres

Man har bestått når man har bestått alle moduler kurset inneholdt **da**, og bekreftet lest alle
seksjoner kurset inneholdt **på det tidspunkt**.

**Hvorfor:** produkteier, 2026-08-20. Uten et lagret øyeblikksbilde er halve regelen uetterprøvbar.

**Håndheves:** `CourseCompletion.moduleSnapshotJson` + `sectionSnapshotJson` — lista porten faktisk
målte mot, ikke en ny utledning.
**Sak:** #933 · **Dato:** 2026-08-19 (v2.23.0) · **Status:** avklart

⚠️ `sectionSnapshotJson` er nullbar med vilje og **ikke bakfylt**. `null` betyr ærlig «utstedt før vi
registrerte dette» — å bakfylle med `[]` ville påstått at gamle kurs var seksjonsfrie.

### Utstedelse skjer bare for publiserte kurs

**Håndheves:** `courseCompletionService.ts` — `if (!course.publishedAt || course.archivedAt) return`.
**Sak:** #934 · **Dato:** 2026-08-19 · **Status:** avklart

### Arkivert innhold teller ikke i kravet

Arkivering er måten innhold tas ut av sirkulasjon på. Å kreve at en deltaker leser en arkivert
seksjon er å kreve noe hen ikke kan gjøre — og et krav som aldri kan oppfylles er verre enn ikke
noe krav.

**Hvorfor:** produkteier, 2026-08-20, på spørsmål om arkivert innhold skulle telle: «Nei.»

**Håndheves:** i dag inkonsistent — porten filtrerer arkiverte seksjoner, men ikke arkiverte
moduler, og framdriftsvisningen filtrerer ingen av delene.
**Sak:** #938/#944/#945 · **Dato:** 2026-08-20 · **Status:** **implementert** i v2.26.1/v2.26.2

### Innhold som står i et utstedt kursbevis kan aldri slettes

Arkivert materiale var en del av pensum da diplomet ble utdelt og må bevares som grunnlaget for
det. Arkivering er greit — sletting er det ikke.

**Hvorfor:** produkteier, 2026-08-21. «Arkivert materiale var naturligvis del av pensum når diplom
ble utdelt og må bevares som grunnlag for diplom, men ellers ikke.»

**Håndheves:** ikke ennå. G2 nekter sletting mens innholdet ligger i et kurs, men når det er fjernet
derfra er sletting tillatt — og ingenting sjekker om en `CourseCompletion` peker på det.
**Sak:** #938 · **Dato:** 2026-08-21 · **Status:** **implementert** i v2.26.2 (kun seksjoner — moduler var allerede dekket av `certificationStatuses`-sjekken i `deleteModule`)

⚠️ Bevisst bivirkning: innhold noen har fått diplom på blir permanent uslettbart.

### En seksjon deltakeren ikke kan åpne vises ikke i sekvensen i det hele tatt

Upublisert og arkivert lesestoff **utelates** fra deltakersekvensen. Det merkes ikke som
utilgjengelig — det er ikke der.

**Hvorfor:** hvert annet svar var allerede «nei». Begge deltakerrutene (`GET`/`POST
.../sections/:id`) svarer 404, bevisporten krever den ikke, og framdriften teller den ikke. #944 ga
seksjonen et `available`-flagg i stedet, men #992 viste at klienten ignorerer flagget for seksjoner
(`const available = isSection || entry.available !== false`) — raden så klikkbar ut og endte i 404.
Et halvt løfte er verre enn ingen: enten er elementet der og virker, eller så er det ikke der.

⚠️ **Moduler er UNNTATT, og det er en annen beslutning.** En avpublisert modul står igjen i
sekvensen med `available: false`, fordi klienten faktisk rendrer den som deaktivert, tilstanden er
midlertidig, og modulen teller i `moduleTotal` og i kursbevisets krav. Å skjule den ville endret hva
beviset krever.

**Håndheves:** `courseRepository.findCourseItemsForParticipant` — regelen er i spørringen, og
returtypen bærer ikke feltene den bygger på, så ingen kaller kan utlede en egen variant.
**Sak:** #958, utløst av #992 · **Dato:** 2026-08-23 · **Status:** avklart

⚠️ Ikke bekreftet med produkteier — skrevet ned som den regelen refaktoreringen i #958 håndhever, ut
fra at alle andre flater allerede oppførte seg slik. Skulle produkteier heller ville se det
utilgjengelige lesestoffet, er det klientens `available`-håndtering som må fikses (#992), ikke denne
døra som må åpnes.

---

## Sertifisering

### Moduler utløper ikke — de gjelder til de revideres

En bestått modul forblir bestått. Det finnes ingen utløpsdato og ingen resertifisering. Vil man at
innhold skal gjelde på nytt, reviderer man modulen.

**Kurs kan fortsatt ha tidsrom.** Innmeldinger har `dueAt` — en frist for å bli *ferdig*. Det er noe
annet enn en utløpsdato på kunnskap, og den røres ikke.

**Hvorfor:** produkteier, 2026-08-22. «Å tvinge folk å ta samme modul om og om igjen er bare mas.»

Avgjørende for beslutningen var at mekanismen kostet uten å virke:

| | |
|---|---|
| Alle moduler utløp etter 365 dager | global verdi i `config/assessment-rules.json`, ikke per modul |
| Utløpt blokkerte **ingenting** | `EXPIRED` telte som bestått i kursbevisporten |
| Følgen | påminnelser om å fornye noe ingenting krevde fornyet |

⚠️ **Å fjerne resertifisering endrer derfor ingen bestått-avgjørelse.** Ikke én. Porten ignorerte
allerede utløp, så mekanismen kan tas ut uten at noen får et annet resultat enn i dag.

**`passedAt` beholdes** — når en modul ble bestått har verdi i seg selv. Det er bare utregningen av
utløp og forfall som forsvinner.

**Ingen krav utenfra** krever dokumentert resertifisering (bekreftet med produkteier). Skulle det
komme et slikt krav, er dette beslutningen som må gjøres om.

**Sak:** #989, oppløser #947 · **Dato:** 2026-08-22 · **Status:** avklart, ikke implementert

### «Bestått en modul» = enhver livssyklustilstand unntatt `NOT_CERTIFIED`

`CERTIFICATION_PASSED_STATUSES` inneholder `EXPIRED`. En utløpt modulsertifisering teller altså
fortsatt mot et kursbevis.

**Hvorfor:** #820 formulerer det som robusthet — å liste beståtte tilstander eksplisitt holder
sjekken riktig hvis en ny ikke-bestått tilstand legges til senere.

**Håndheves:** `certificationRepository.ts:9-18`, brukt av `countPassedModulesForUser`.
**Sak:** #820, gjenåpnet som #947 · **Dato:** 2026-08-21 · **Status:** **åpent spørsmål**

⚠️ Konsekvensen er ikke uttalt noe sted: hvis «bestått» er en historisk kjensgjerning som ikke
utløper, betyr resertifisering noe annet enn navnet antyder, og `deriveRecertificationStatus` er
uten konsekvens for kursporten. Trenger et ja eller nei fra produkteier.

---

## Innholdsleveranse fra agent

### Fil-eksport/-import er hovedveien; API-veien beholdes som mulighet

Agent-authoring-API-et (`/agent-authoring/validate` + opprettelse) er bygd, testet og utrullet på
både stage og prod. Det er likevel **ikke** veien innhold faktisk kommer inn: produkteier bruker
fil-eksport og -import, og det fungerer godt for kurs.

**Hvorfor:** API-veien krever et agent-token som aldri er utstedt, og at agenten har nettverk til
verten — noe en agent i en sandkasse-chat ikke har. Filveien har ingen av delene som forutsetning.

**Beslutning (produkteier, 2026-08-22):** behold API-veien som en mulighet for framtiden, ikke fjern
den. Men **filveien er den som skal virke**, og den må dekke isolerte moduler og seksjoner — ikke
bare kurs.

⚠️ Konsekvens for skillet: det som `SKILL.md` kaller «fallback» er i praksis hovedveien. Den ble
aldri oppdatert da frittstående seksjonseksport kom (#916), og derfor finnes `scope: "section"`
ingen steder i skillet. Det er årsaken til #987 — ikke en glipp i én fil, men at den mest brukte
stien var dokumentert som unntaket.

**Sak:** #987 · **Dato:** 2026-08-22 · **Status:** avklart, ikke implementert

## Innhold og språk

### Ren streng betyr «ett språk, ikke oversatt ennå»

Et lokalisert felt som er en **ren streng** betyr at teksten finnes på ett språk og ikke er oversatt.
Et **objekt** med hull betyr genuint manglende oversettelse. De to må aldri forveksles.

**Hvorfor:** skillet er den eneste kilden til «hva er faktisk oversatt». Kode som fyller alle tre
språk med kildeteksten ødelegger informasjonen permanent — den kan ikke gjenskapes fra dataene.

**Håndheves:** `localizedTextMaybeUntranslatedSchema` kontra `localizedTextSchema`,
`missingLocalesFor` (leser en ren streng som `nb`).
**Sak:** #892 · **Status:** avklart, brytes tre steder i dag (#981, #982)

### Feilkoden er kontrakten, ikke teksten

Backend returnerer en **kode**; klienten slår den opp i sin egen tabell og rendrer på brukerens
språk. Serverens `message` er en engelsk reserve for API-konsumenter uten tabell — aldri det som
vises.

**Hvorfor:** konsollene er trespråklige og defaulter til `en-GB`. En norsk setning fra serveren
vises da ordrett til en engelsk forfatter, og omvendt.

**Håndheves:** `public/static/api-error.js` (alle koder slås opp i `errors.api.*`; `validation_error`
er bare formfeil), `DomainRuleError` for domeneregler, ratsjen `test/unit/domain-error-codes-999.test.ts`.
**Sak:** `FEATURE_SURFACE_MAP` §24, #937, #999 · **Status:** gjelder uten forbehold fra 2.71.0 —
unntaket som viste serverens `message` som overskrift (#996) er fjernet; de siste avsenderne fikk
egne klasser (`not_configured` 503, `module_version_unavailable` 409).

## Tilgjengelighet av innhold

### Upublisert innhold vises ikke for kandidater i det hele tatt

En seksjon uten aktiv versjon — utkast, eller holdt tilbake av oversettelsesgaten — **utelates fra
deltakerens kurssekvens**. Ikke nedtonet, ikke merket «utilgjengelig»: borte. SMO ser den i
kursbyggeren som før.

Den skal heller ikke ha konsekvenser: ikke telle i framdriften, ikke kreves for kursbeviset, ikke
stoppe «Avslutt kurset».

**Hvorfor:** produkteier 2026-08-23, på spørsmål om vi heller burde nekte forfatteren å legge et
utkast inn i et publisert kurs: *«La oss ikke vise utkastseksjoner for kandidater før de er
publisert, SMOer kan se dem … utkastseksjoner skal ikke ha konsekvenser for kandidater før de er
publisert.»*

Det er det motsatte valget av å blokkere, og det er begrunnet i arbeidsflyten: forfatteren skal
kunne sette sammen et kurs og fylle det med innhold i den rekkefølgen hen vil. Prisen for å blokkere
ville vært å tvinge fram «skriv ferdig først, sett sammen etterpå».

⚠️ Dette **erstatter** #944-tilnærmingen, som viste en nedtonet rad. Den var et kompromiss: raden
skulle fortelle deltakeren at «det er noe her» i stedet for at noe forsvant. Men for en kandidat som
aldri har sett seksjonen, finnes det ingenting å forklare — raden var en beskjed om vår egen
redigeringstilstand.

⚠️ **Moduler er ikke det samme, og endres ikke.** En avpublisert eller arkivert modul vises fortsatt
som en ikke-klikkbar rad (#502-followup). Forskjellen er historikk: deltakeren kan allerede ha
bestått modulen, og da er raden hens egen fortid, ikke vår redigering. Den teller likevel ikke som
krav (#945).

**Håndheves:** `courses.ts` (sekvensen filtreres), `isSectionAvailableToParticipant`,
`test/m2-course-section-read.test.ts`.
**Sak:** #944, #992 · **Status:** avklart 2026-08-23

### Manglende `available` fra serveren betyr «vis den», ikke «skjul den»

Klientens `isEntryAvailable` tolker `undefined` som tilgjengelig. Bare et eksplisitt `false` skjuler
noe.

**Hvorfor:** feltet er PÅKREVD i DTO-en, så det mangler bare når klienten snakker med en eldre
server — typisk midt i en utrulling. Tolket vi `undefined` som utilgjengelig, ville en
versjonsmismatch skjult **hele kurset** for deltakeren. Det er verre enn den blindveien regelen
finnes for å hindre, og feilen ville sett ut som datatap.

Det motsatte valget er like forsvarlig i teorien («feil på den sikre siden»), men her er «den sikre
siden» å vise for mye, ikke for lite: serveren nekter uansett med 404 på lesestien, så en klient som
viser en rad for mye gir en feilmelding — en klient som skjuler alt gir et tomt kurs.

**Håndheves:** `public/participant-console-state.js`,
`test/participant-sequence-predicate-guard.test.js`.
**Sak:** #992 · **Status:** avklart

### «Neste» hopper over utilgjengelig innhold i stedet for å stoppe

`nextEntryAfter` går videre til første tilgjengelige element, ikke til neste rad.

**Hvorfor:** alternativet — å stoppe ved det utilgjengelige — låser deltakeren bak innhold hen ikke
kan gjøre noe med. Regelen «et krav som aldri kan oppfylles er verre enn ikke noe krav» (#944) er
den samme; her gjelder den navigasjonen. Elementet vises fortsatt i sekvensen, men som ikke-klikkbart:
deltakeren skal se at det er der, ikke lure på om noe forsvant.

**Håndheves:** `test/e2e/participant-section-advance.spec.ts`.
**Sak:** #992 · **Status:** avklart

### Detaljer fra serveren vises til forfattere, ikke til deltakere

Toastens detaljfelt beholder Zod-utdata på admin-flatene og er fjernet på deltakerflaten.

**Hvorfor:** ikke et sikkerhetsskille, men et nyttighetsskille. En forfatter kan bruke
`path: ["bodyMarkdown"]` til å finne feilen i fila si; en kandidat midt i en test kan ikke, og for
hen er dumpen bare støy som ser ut som en systemfeil. Å fjerne feltet begge steder ville gjort
importfeil vanskeligere å diagnostisere uten å hjelpe noen.

**Håndheves:** `test/e2e/participant-section-advance.spec.ts` (deltaker, ingen `.toast__detail`),
`test/e2e/section-portability-916.spec.ts` (forfatter, detaljfeltet skal være der).
**Sak:** #988, #992 · **Status:** avklart

## Kapasitet og drift

### Piloten kjøres ferdig på B1 — oppskalering venter til etter den

**Hvorfor:** produkteier 2026-08-28, etter at målingen under ble lagt fram: *«vi avventer til vi er
ferdig med pilot og skal oppskalere»*.

Web, worker og parser deler én B1-instans (1,75 GB) i prod. Målt over et døgn ligger minnet på
**79,5 % i snitt og topper på 92 %**, med CPU-topper på 100 %. Det er ikke driftsmargin, det er en
terskel — og en utrulling starter en ny prosess ved siden av den gamle, altså når det er minst plass.

Det er likevel en bevisst avveining, ikke en forglemmelse: piloten har få samtidige brukere, og
kostnaden ved å bytte plattform midt i en pilot er større enn ubehaget den gir. **Utløseren er
oppskaleringen etter pilot**, og hva som skal kjøpes står i #808.

⚠️ **Kjøp B2, ikke S1.** S1 koster 560 kr mer i måneden og gir *nøyaktig like mye minne som i dag* —
det man betaler for er utrullingsspor. #808 ble opprinnelig skrevet om nedetid ved utrulling, og da
var spor riktig svar. Målingen viser at også den daglige driften er trang, og for det problemet
kjøper S1 ingenting. B2 dobler minnet for under halvparten av prisen.

**Sak:** #808 · **Status:** utsatt 2026-08-28, utløses av oppskalering etter pilot

### ⚠️ Databasen skal ikke oppgraderes — symptomet peker feil vei

Opplevelsen er at «databasen sliter hver gang vi gjør ting». Den første hypotesen — også min — var
kredittstruping: prod-databasen er `Standard_B1ms` i Burstable-klassen, som kjører på CPU-kreditter
og strupes hardt når de tar slutt. Det er en god forklaring.

**Den er feil.** Kredittene står på 288 av 288 hver eneste time i 24 timer, uten et eneste dropp, og
CPU ligger på 8,5 % i snitt. Databasen er uvirksom. Årsaken er apptjenesten over.

Dette står her fordi feilslutningen er lett å gjøre om igjen: symptomet — trege eller feilende
forespørsler — ser ut som en database under press uansett hvor flaskehalsen faktisk er. **Sjekk
begge før du konkluderer**, og ikke betal for et problem som ikke finnes.

**Sak:** #808 · **Status:** målt 2026-08-28

## Roller og innsyn

### Fagansvarlige deler innsyn — manglende eierskapsvakt på leseruter er med vilje (2026-11-02)

Produkteier ønsker størst mulig deling mellom fagansvarlige (SUBJECT_MATTER_OWNER) i organisasjonen
(avgjort 2026-09-07, bekreftet 2026-11-02). En leserute uten eierskapsvakt — for eksempel
kursdetaljen `GET /api/admin/content/courses/:courseId`, som fra 2.129.0 (#934) også viser hvor mange som
har kursbevis — er derfor et valg, ikke et hull, og skal ikke meldes som funn. Skriveruter er fortsatt
eierskapsvaktet. Dette blir først relevant om plattformen får flere organisasjoner; da må lesevaktene på
plass.

### Revisjonssporet leses av alle med et oppfølgingsforhold til kandidaten

`SUBMISSION_AUDIT_READERS` (`src/auth/roleSets.ts`) inneholder fem roller: ADMINISTRATOR,
SUBJECT_MATTER_OWNER, REVIEWER, APPEAL_HANDLER og REPORT_READER. Det er et valg, ikke en
forglemmelse.

**Hvorfor:** produkteier 2026-08-23 begrunnet de to som så uventede ut:

- **SUBJECT_MATTER_OWNER** er *«å regne som en lærer som har det praktiske pedagogiske ansvaret for
  oppfølging av kandidater.»*
- **REPORT_READER** er *«potensielt kandidaters mentorer som skal kunne følge opp kompetansemål
  avtalt i eksempelvis medarbeidersamtaler.»*

Settet er altså ikke «alle som er litt privilegerte». Det er alle med et **oppfølgingsforhold** til
en kandidat. Et revisjonsspor viser hva som faktisk skjedde med en innlevering — når den kom, hvem
som vurderte, hva som ble overstyrt — og det er nettopp det de fem trenger.

⚠️ QA-porten meldte dette som en divergens mot `/api/reports`, som kun er ADMINISTRATOR og
REPORT_READER. Den er tilsynelatende: de to svarer på **ulike spørsmål**. `/api/reports` er analyse
på tvers av organisasjonen; revisjonssporet er oppfølging av ett menneske. At mentoren finnes begge
steder, og læreren bare det ene, følger av nettopp det.

### ⚠️ Det avgjørelsen ikke løser — og som den gjør skarpere

Begge begrunnelsene hviler på et **forhold**: «mine kandidater», «mine mentees». Det forholdet
finnes ikke i datamodellen.

Konsekvensen er at hver av de fem rollene ser **enhver** innlevering i **ethvert** kurs. En mentor
med ansvar for tre personer kan lese revisjonssporet til alle. REVIEWER og APPEAL_HANDLER får alt,
ikke bare saker de er tildelt.

**Rollene er riktige. Avgrensningen mangler.** Det er et datamodellspørsmål, ikke et
rollespørsmål — og derfor en egen sak, ikke en justering av dette settet.

**Håndheves:** `test/role-set-guard.test.js` fester settene, så en endring må gjøres bevisst i
stedet for å oppdages i en nattskanning.
**Sak:** #962, #1000, #941 · **Status:** avklart 2026-08-23

### Sensor og klagebehandler avgrenses IKKE til tildelte saker

**Hvorfor:** produkteier 2026-08-28, på spørsmålet om `REVIEWER` og `APPEAL_HANDLER` bør begrenses
til saker de faktisk er tildelt: **nei.**

Koblingen finnes i datamodellen — `ManualReview.reviewerId` og `Appeal.resolvedById` — så
avgrensningen ville vært den billigste av alle å innføre. Den skal likevel ikke innføres.

⚠️ **Grunnen er at det å se på en kollegas sak er en LEGITIM arbeidsflyt**, ikke et smutthull:
kalibrering, opplæring, og å steppe inn ved sykdom. En avgrensning her ville brutt noe som virker,
for å lukke et hull som ikke er der.

Dette snevrer inn #1000: spørsmålet om «hvem hører til hvem» gjelder bare `SUBJECT_MATTER_OWNER` og
`REPORT_READER`.

**Sak:** #1000 · **Status:** avklart 2026-08-28

### «Mine mentees» har ingen datakilde i dag — og det blokkerer avgrensningen

**Hvorfor:** produkteier 2026-08-28: `User.manager` er **ikke fylt** i produksjon i dag, men *«det
vil være ønskelig å populere det i fremtiden»*.

Feltet finnes (`prisma/schema.prisma:74`) og HR-synken kan skrive til det
(`orgSyncService.ts:171`), men det står tomt.

⚠️ **Rekkefølgen følger av dette, og den er ikke valgfri:** en avgrensning av `REPORT_READER` mot en
tom relasjon gir **null tilgang til alle**. Ingen mentor ville kunne følge opp noen. Feltet må
fylles først, og forholdet må vise seg å være det riktige, før håndhevingen kan skrus på.

Inntil da er tilgangen **bevisst åpen og målt**, ikke uregulert: hver lesing av et revisjonsspor
logges med hvilket forhold som faktisk knyttet leseren til innleveringen, og `roleOnly: true` når
ingen gjorde det (#1000, v2.42.0).

**Sak:** #1000 · **Status:** avklart 2026-08-28, avventer at `manager` fylles

### Tilgangen står åpen mens den måles

**Hvorfor:** produkteier 2026-08-28, på spørsmålet om det er greit å la de fem rollene beholde full
lesetilgang mens vi samler måledata: **ja.**

Avveiningen er mellom personvern og at systemet virker. Å stramme inn først ville betydd at en
lærer ikke får se en kandidat hen faktisk følger opp — og det oppdages først når noen klager.

⚠️ Dette er et **tidsavgrenset** valg, ikke en permanent tilstand. Det henger på at målingen faktisk
leses: se `roleOnly` i hendelsen `submission_audit_trail_read`.

**Sak:** #1000 · **Status:** avklart 2026-08-28

## Publisering av kurs

### Et kurs kan publiseres uten moduler — seksjoner alene er nok

`publishCourse` krevde minst ett element med `itemType: "MODULE"`. Et kurs som bare består av
lesestoff kunne ikke publiseres, uansett hvor mange publiserte seksjoner det hadde.

Regelen fjernes. Kravet blir **minst ett element**, av hvilken som helst type.

**Hvorfor:** produkteier 2026-08-24, på spørsmål om dette var tilsiktet: *«jeg tviler på at rene
seksjonskurs vil trengs, men det krever kompleksitet å aktivt hindre det samt at vi ville måtte
forklare brukere begrensningen som også krever mer.»*

⚠️ Merk formen på begrunnelsen: beslutningen er ikke at rene lesekurs er *ønsket*. Den er at
**å hindre dem koster mer enn å tillate dem** — kode som skal vedlikeholdes, pluss en forklaring
til brukeren om hvorfor knappen ikke virker. En regel må tjene til livets opphold.

Regelen ga mening da et kurs var en beholder for moduler. Etter #916 er seksjoner likeverdige
kurselementer med egen publiseringsgate, og da var kravet blitt vilkårlig.

⚠️ **Kodebasen motsa seg selv i mellomtiden**, og det er slik dette ble oppdaget:

- `courseReport.ts` har en test som heter *«reports a completion rate for a module-free reading
  course»* — #969 fikset nevneren nettopp for det tilfellet. Rapporten regnet altså ut
  fullføringsgrad for et kurs porten nektet å publisere.
- `test/m2-section-export-import-916.test.ts` måtte legge inn en dummy-modul kalt «QA modul» for å
  komme forbi porten, med en kommentar om at blokkertesten ellers ville bestått av feil grunn.

**Det kravet IKKE blir:** null elementer. Et tomt kurs skal fortsatt ikke kunne publiseres — den
delen av den gamle porten var reell beskyttelse, ikke vilkårlighet, og den beholdes.

**Sak:** #1001 · **Status:** avklart 2026-08-24

### Nye versjoner fra en kursoppdatering publiseres samlet, med ett revisjonssvar

Avgjørelsen fra 12.10 (#1095) står: importen publiserer ingenting, og det skal en bevisst handling
til. Nytt er at handlingen er **én** for hele kurset, ikke én per modul, og at «Er dette en
revisjon?» besvares **én gang for alle modulene**. Dialogen åpnes straks etter importen.

**Hvorfor:** produkteier 2026-10-25: *«så må man manuelt inn i hver modul og publisere dette. Vi
trenger et samlet spørsmål om å publisere alle, man må da også ta hensyn til spørsmålet om "Er dette
en revisjon" der svar gis samlet for alle moduler i kurset.»*

Valg tatt i gjennomføringen, som produkteier kan snu:

- **Alt eller ingenting.** Mangler ett element et språk, publiseres ingenting — som når et kurs
  publiseres (#734). Ellers kan en ny test stå bak den gamle seksjonen den prøver.
- **Bare egne elementer.** Andres moduler og seksjoner i kurset (#903) publiseres av eieren; de nevnes
  i dialogen og stopper ikke resten.

**Hvor:** `publishCoursePendingVersions` i `coursePublishService.ts` · **Versjon:** 2.101.0 ·
**Status:** avklart 2026-10-25

## Vurdering

### MCQ-beståttgrensen er 70 %, med mindre modulen sier noe annet

`assessmentPolicy.passRules.mcqMinPercent` avgjør. Mangler den, er grensen **70 %**.

**Hvorfor:** produkteier 2026-08-24: *«50% er veeeldig lavt. MCQ spørsmålene er jevnt over for enkle,
så 70% er et minimum med mindre noe annet er eksplisitt satt for modulen.»*

⚠️ Dette er ikke en ny regel — det er regelen `decisionService` allerede brukte for å fatte vedtaket.
Det som var galt, var at `mcqService` regnet ut visningsfeltet `passFailMcq` med en **hardkodet
50 %-grense** og lagret den. En kandidat med 60 % fikk dermed vedtaket «ikke bestått, under 70 %»
side om side med raden «MCQ bestått: Ja» i ankebehandlerens skjermbilde.

⚠️ **Hvor 50-tallet kom fra, og hvorfor det er lærerikt:** linja ble stående igjen av commiten
`refactor: forenkle vurderingsmodell til én terskel (#257)`. Commiten som forenklet til ÉN terskel
er den som etterlot den andre. En opprydding som fjerner en modell må lete etter avledede verdier
som fortsatt regnes etter den gamle.

**Konsekvens for lagrede rader:** `passFailMcq` er en avledet verdi som lagres, og det er selve
feilklassen. Riktig kur er å utlede den ved lesing fra `percentScore` + policyen, ikke å bakfylle.
Produkteier bemerket at bare siste forsøk har konsekvens, og lesestedene viser allerede bare det.

**Sak:** #949 · **Status:** avklart 2026-08-24

### Historiske vurderingsdata rettes ikke retroaktivt i pilotfasen

Et feil beregnet visningsfelt på gamle rader (#949 sitt `passFailMcq`) rettes **ikke** med et
backfill-skript. Skrivingen rettes, og gamle rader står som de står.

**Hvorfor:** produkteier 2026-08-24: *«Det er så lite reelle data både på stage og prod at noen
unøyaktigheter ikke har betydning, vi er fortsatt kun i tidlig pilot, det viktige er at ting blir
riktig fremover.»*

⚠️ Beslutningen kom av spørsmålet *«Et vedlikeholdsskript som endrer sensur av tidligere vurderte
moduler?»* — stilt om et skript som var ferdig bygget og testet. Skriptet endret teknisk sett ingen
sensur (`AssessmentDecision` er urørt, og ingen beslutningslogikk leser feltet), men spørsmålet
avdekket at begrunnelsen for å velge backfill framfor utledning var **implementasjonsbekvemmelighet**,
ikke et prinsipielt argument.

⚠️ **Generaliseringen, som er den varige verdien her:** et vedlikeholdsskript som muterer
vurderingsdata og som ikke bør kjøres, er en felle som ligger i repoet og venter på noen som ikke
leser hele historikken. Bygg det ikke «for sikkerhets skyld».

Dette gjelder pilotfasen. Med reelle volumer må avveiningen tas på nytt — da kan et feil visningsfelt
i en ankesak ha konsekvenser en tørrkjørt, reverserbar retting ikke har.

**Sak:** #949, #1005 · **Status:** avklart 2026-08-24

### Anke kan sendes også mens saken er til manuell vurdering

`appealService` krever ikke at innleveringen er `COMPLETED`, og **det skal den ikke**. Klienten
tilbyr anke så snart det finnes et strykvedtak, uansett status.

**Hvorfor:** produkteier 2026-08-24: *«Anke er kraftigere lut enn manuell behandling, jeg kan heller
ikke se negative konsekvenser av dette, så la oss ikke lage en regel uten skjellig grunn.»*

En anke er altså ikke et NESTE steg etter manuell vurdering — den er et sterkere virkemiddel, og
kandidaten skal kunne velge det med en gang.

⚠️ **Dette er en korreksjon av #978.** To innganger til samme handling ga to svar: resultatbanneret
tilbød anke under vurdering, `participant-completed.js` krevde `COMPLETED`. Jeg kanoniserte den
strengeste, med begrunnelsen «man kan ikke anke noe som fortsatt vurderes» — som hørtes riktig ut,
men var en regel jeg fant på. Divergensen er nå løst i **permissiv** retning.

⚠️ **Retningen betyr noe.** Klienten var i ferd med å bli strengere enn serveren, og det er den
farlige varianten: regelen SER håndhevet ut, mens ethvert kall som ikke er vår egen nettleser går
rundt den. Er de to uenige, skal de bringes i takt — ikke låses fast hver for seg.

⚠️ Dobbeltanke er ikke en risiko: `appealService` avviser en ny anke når det allerede finnes en åpen
på innleveringen. Sperren ligger der den skal.

**Sak:** #978, #1002 · **Status:** avklart 2026-08-24

### Anken kan vente — men bare på et stryk, og den hører til modulen

Deltakeren skal kunne anke et resultat senere, ikke bare i øyeblikket det kommer. Anke på noe man har
bestått gir ingen mening, så den hører ikke hjemme ved de fullførte kursene.

**Hvorfor:** produkteier 2026-11-01: *«Man bør ha mulighet for å kunne senere anke på et resultat, det
bør ikke være en beslutning man må ta der og da. Men å anke på en modul eller kurs man har bestått gir
ingen mening, så å vise det under fullført er feil sted.»*

**Håndheves:** en modul som åpnes, viser siste resultat og anke-knappen ved et avgjort stryk
(`earlierResultToShow` i `participant-console-state.js`, `showEarlierResult` i `participant.js`).
Anken gjelder siste innlevering: tar deltakeren et nytt forsøk, er det det nye resultatet som kan ankes.
Ingen frist — serveren har ingen, og produkteier har ikke bedt om en. Siden «Fullførte», som var den
eneste veien til en senere anke, er fjernet.

En modul som er tatt ut av sirkulasjon — avpublisert, arkivert eller fjernet fra kurset — kan ikke
åpnes, og et stryk på den kan derfor ikke ankes fra appen. Det er ønsket, ikke et hull: produkteier
2026-11-01, *«Hvorfor i all verden skal man anke et kurs eller en modul som er tatt ut av
sirkulasjon?»*

**Sak:** — (2.126.0) · **Status:** avklart 2026-11-01

### Kjente mangler etter 2.140.0 (trinnvalg og delpoeng)

2.140.0 retter at et trinnvalg modellen la inne i begrunnelsene, felte vurderingen, og at det lagrede
praktiske delpoenget ikke fulgte de rettede kriteriepoengene. Dette står igjen, ført av QA-porten:

- **Et kriterium som heter som et felt i svarkontrakten** (`criterion_steps`, `confidence_note`, `rubric_total`
  …) kan miste begrunnelsen: den leses som et feilplassert felt når den ikke er tekst, eller når feltet mangler
  på toppnivå. Krever at en forfatter gir et kriterium akkurat et slikt navn. Poenget står. Heter kriteriet
  `evidence_sufficiency` og begrunnelsen er «insufficient», kan den bli et signal i vedtaket (QA runde 4).
- **Den fulle deltakerflyten med et feilformet KI-svar** har ingen automatisk test: e2e-suiten bruker falske
  API-er og ser aldri vurdereren. Den er målt på stage med `maal-format.mjs` (seks fritekstsvar).
- **`pass_fail_practical` er modellens eget flagg**, også når kriteriepoengene er rettet. Vedtaket bruker
  det ikke (det har egne grenser), men flagget lagres med KI-vurderingen og kan vises på vurderingsflaten.
- **Benchmarken** (`runModelComparisonBenchmark`) kan ikke beskrive kriterier med trinn, så den ber aldri om
  trinnvalg og måler modellens rå tall, ikke det plattformen ville gitt.
- **Andre vurdering sammenligner modellens egen sum** (`rubric_total`). Har to vurderinger like kriteriepoeng,
  men én modell summerte feil med minst tre, meldes de uenige, og svaret går til sensor. Summen skrives ikke
  om, for vedtaket bruker nettopp en feil sum som tegn på at et menneske bør se saken.
- **En modul uten kriterier** får modellens eget praktiske delpoeng i KI-resultatet. Vedtaket regner sitt eget
  fra `scalingRule.max_total`, og det er vedtakets som vises.

**Status:** kjent mangel, 2026-11-07

---

## Forfattere kan lese alt kursinnhold — juks er den enkeltes eget ansvar

Produkteier 2026-09-08:

> *«Jeg tror vi sier at dette skal være enkelt: er man SMO skal man kunne se alt kursinnhold. Hvis
> de benytter dette til å jukse, så er det til slutt deres eget problem. Dette er et verktøy for
> kompetansebygging, og å motivere for kompetansebygging — hvis noen ønsker å omgå dette er det
> deres eget problem.»*

Og om seksjoner særskilt:

> *«Når det gjelder seksjoner så er det i alle fall ingen grunn til å beskytte mot lesing, vi ønsker
> at så mange som mulig leser seksjoner.»*

### Hva som var tilstanden

Systemet gjorde tre ulike ting med samme spørsmål:

| Innhold | Lesing før | |
|---|---|---|
| Seksjoner | vaktet | motsatt av det vi vil |
| Kurs | vaktet etter #943 | motsatt av det vi vil |
| Moduler | fasit tilgjengelig for enhver forfatter | tilfeldigvis riktig |

⚠️ **Modulene lekket allerede.** Målt 2026-09-08: en SMO som kaller `GET /api/modules?adminFacing=true`
får **117 moduler, 17 med `assessorExpectedContent`** — ingen eierskapsfilter. MCQ-fasiten
(`correctAnswer`, `rationale`, `systemPrompt`) følger derimot ikke med.

Den lekkasjen er nå **tilsiktet**, ikke oversett. Produkteier har veid den mot kompleksiteten ved å
stenge den, og valgt enkelhet.

### Hva #943 egentlig beskyttet mot, og hvorfor det ikke gjelder

#943 la vakt på kursenes leseruter. Begrunnelsen var ikke at kolleger ikke skal se hverandres
arbeid, men **rekognosering**: lesetilgangen skulle gjøre et eierskapshull i kursimporten
utnyttbart. `POST /courses/import` krever i dag eierskap for `replaceExisting`, så hullet er tettet
og begrunnelsen faller bort.

### MCQ-fasiten ble vurdert særskilt — og også den er åpen

Målingen viste at kurseksporten inlines hver moduls fulle innhold: **4 av 7 vellykkede
kurseksporter ga `correctAnswer`** til en SMO som ikke eide noe av det. Jeg foreslo å strippe
fasiten for den som ikke eier modulen.

Produkteier:

> *«Hvis noen ønsker å jukse så er det fritt frem — det er bare å laste ned modulen og legge den
> inn i en LLM, så får de fasit. Vi skal ikke ta høyde for å sikre oss mot juks, det er umulig.»*

Argumentet avgjør saken: oppgaveteksten og alternativene gir en språkmodell svaret uansett om vi
sender `correctAnswer` eller ikke. Strippingen ville vært en kostnad uten en beskyttelse — og #392
viste allerede hva den koster: en sikkerhetskopi som mistet svarene ved import.

⚠️ **Dette er en vurdert og forkastet beskyttelse, ikke en oversett lekkasje.** Forskjellen betyr
noe for den som møter dette senere.

### Grensene som står

⚠️ **Skriving er fortsatt vaktet.** Beslutningen gjelder å SE, ikke å endre.

⚠️ **`/enrollments` er fortsatt vaktet.** Den lister navn, e-post og avdeling på deltakere.
«Juks er deres eget problem» er en beslutning om innhold, ikke om andres personopplysninger. Skal
den også åpnes, er det en egen beslutning.

### Hvorfor det finnes en test

`test/content-read-open-by-decision.test.ts` fester dette. #943 ble innført i god tro etter et funn
fra nattskanningen, og en senere skanning vil se det samme mønsteret igjen — åpen lesing ved siden
av vaktet skriving — og foreslå det samme. Uten en test som sier at asymmetrien er tilsiktet, er den
bare et funn som venter på å bli lukket på nytt.

**Sak:** #943, #1031 · **Status:** avklart 2026-09-08

## Bokmål er organisasjonens standardspråk (2026-09-11)

`DEFAULT_LOCALE=nb` på web og worker (bicep-parameter `defaultLocale`). Gjelder to ting: en
forespørsel uten `x-locale` og uten gjenkjennelig `Accept-Language`, og e-post til en bruker som
ikke har logget inn siden `User.preferredLocale` kom (#970). Kodens egen reserve forblir `en-GB` —
plattformen kan kjøre for andre organisasjoner; dette er A-2s konfigurasjon.

## Én listeside for forfatterflaten (2026-09-12)

Moduler, Kurs, Seksjoner og Klasser var fire håndskrevne utgaver av samme side. Hver runde av
#1046 rettet samme ting fire steder — den feilklassen vi har sett gjentatte ganger. Nå eier
`public/static/list-page.js` alt som er likt (sidehode, søk, filterknapper, kursfilter, tabell,
sortering, rader, «Mer»-meny, klikk, tom-tilstand, filtrering i minnet), og hver side leverer bare
en oppskrift: kolonner, hvordan lese status, hvilke handlinger, tekster, hvilket kall som henter.
`test/dom/list-page-1046.dom.test.js` måler regelen og forbyr at en side får en kopi igjen.

Det som ble valgt bort: å la sidene beholde egne varianter «der de trengte det». Ingen av
avvikene var valgt — de var lag i tid. Neste steg (steg B) er én tilstand i API-et: alle fire
listekallene skal levere samme `lifecycle`-felt, så oppskriftenes status-adaptere kan fjernes.

## Én tilstand for alt innhold i forfatterlistene (2026-09-12, steg B)

Alle fire listekallene (moduler, kurs, seksjoner, klasser) leverer nå `lifecycle`, regnet ut ett
sted på tjeneren (`src/modules/content/lifecycle.ts`): `draft · published · published_with_draft ·
archived` for innhold, `active · archived` for klasser. Klienten leser ordet; den regner ikke ut
tilstand selv lenger. Filterknappene og statusmerket (med «Nyere utkast») følger dermed samme regel
på alle listene. Modulenes gamle `status`-felt (fem verdier) og kursenes/seksjonenes råfelter står
til klientene har gått over; da fjernes de (kontraktfasen).

## Skjemaskjermene: lag nytt rett i et tomt element; lagre med knapp (2026-09-12)

Produkteier valgte for #1046 nivå to (`doc/UI_FORM_LEVEL.md`):

1. **Å lage nytt = åpne et tomt element** (som Ny seksjon i dag). Ingen dialog eller egen «hva skal
   det hete»-side først. Elementet lages på tjeneren ved første lagring.
2. **Alle skjemaer har en Lagre-knapp**, sida sier «Alt lagret» / «Ulagrede endringer», og spør før man
   forlater med noe ulagret. Gjelder også klasse. Handlinger som er operasjoner og ikke felt (legg til
   medlem, tildel kurs, publiser) utføres fortsatt i det de gjøres.

Det som ble valgt bort: dialog først (modulens mønster) og «alt lagres fortløpende» (klassens mønster).

## Bokmål er det påkrevde språket for innhold (2026-09-12)

Produkteier: «Ja til NB som påkrevd.» Tre ting følger:

1. **Lesing:** mangler en tekst på leserens språk, vises organisasjonens standardspråk
   (`DEFAULT_LOCALE`, nb hos A-2) — ikke engelsk. Engelsk er siste utvei. Regelen bor ett sted på
   tjeneren (`contentFallbackOrder`/`pickLocalizedValue` i `src/i18n/content.ts`) og ett sted på
   klienten (`pickLocalizedText` i `public/static/i18n-locale.js`, som leser standardspråket fra
   `/participant/config`).
2. **Skjema:** bokmål er merket «(påkrevd)» og står først; et kurs kan ikke lagres uten navn på bokmål.
   En ren streng uten språkmerke leses som bokmål på klienten også (som #930 på tjeneren).
3. **Publisering:** uendret — gaten krever fortsatt alle tre språk. Utkast kan være delvise.

Kodens egen reserve forblir `en-GB` for plattformer som kjører uten standardspråk.

## Skjemahodet: Lagre og Avbryt først i handlingsraden; samtaleruta på forespørsel (2026-09-13)

Produkteier, etter omgang 3 på stage:

1. **Lagre og Avbryt står først i handlingsraden i hodet** på alle skjemaene (modul, kurs, seksjon,
   klasse), ved siden av «Alt lagret / Ulagrede endringer». Diskré grønn (Lagre) og rød (Avbryt) tone
   når det finnes noe å lagre eller forkaste; grå og slått av ellers. Avbryt = forkast det ulagrede og
   vis det som er lagret — ikke navigering. Lagrelinja nederst i skjemaet er borte. Modulen har én
   Lagre for Rediger, Innstillinger og et generert utkast.
2. **Korte ord på modulens handlinger**, samme ord som de andre elementene: Publiser · Avpubliser ·
   Generer innhold · Generer spørsmål · Rediger i chat · Eksporter · Importer. Typen står i tittelen;
   «modul» og «pakke» gjentas ikke i knappen. Publiser/Avpubliser først.
3. **Versjonsfaktaene som merker i hodet** («Publisert v2 · Utkast v4»); «Forhåndsvisning viser …»
   står i Forhåndsvisning-fanen. Modulens egen tilstandslinje tegnes ikke lenger.
4. **GDPR-varselet som én linje under oppgavefeltet**, som folder ut hele teksten. Ikke «vis én gang»:
   da mister nye forfattere av gamle moduler det.
5. **Samtaleruta i Rediger er skjult til assistenten trenger et svar** (valg, skjema, avbrytbar
   framdrift) og kan skjules igjen. Utfallet av handlinger (lagret, importert, avvist) kommer som
   toast når ruta er skjult — som på de andre skjemasidene.

## Kommentarer sier regelen, ikke historien (2026-09-16)

Fjerde og siste punkt i oppryddingsplanen etter #1046. Forfattersidenes kommentarer (24–31 % av
linjene i modulskallet og fanene) fortalte ofte HVA som sto der før, i hvilken versjon, og hvilken
QA-runde som fant det — og pekte på flater som ikke finnes lenger (samtaleloggen, Avansert-sida,
tilstandslinja, «Rediger direkte», «Neste», forslag som parkeres, ekstern-LLM-overlevering).
Regelen som gjelder nå: en kommentar sier hva som gjelder og hvorfor, i presens; saksnummeret
beholdes som spor; versjonsnummer, rundenummer og «pleide å» går ut; gravsteiner over slettet kode
går ut — den regelen koden skulle verne, står igjen som regel. Rent kommentararbeid: kodelinjene er
byte for byte de samme (diff uten kommentarer er tom).

## Ett tekstsystem for forfattersidene (2026-09-16)

Fem sider hadde hver sin `t`/`tf` og hver sin utregning av menyspråket (skallets `tf` byttet bare
første forekomst av en plassholder); seksjonssida hadde i tillegg en privat LABELS-tabell med 86
ord på tre språk, og kurs- og klassesida hadde skjemaordene (Lagre, Avbryt, «Alt lagret», …) som
bokmålsstrenger i koden — fire kopier av de samme ni ordene. Nå: `createTranslator` og
`resolveInitialLocale` i `i18n-locale.js` for alle, `form.*` for skjemaordene (gjennom
`formPageTexts(t, …)`), `courses.*` / `classes.*` / `library.*` for listesidenes skjelett, og
`sections.*` for seksjonssidas ord — alt i `admin-content-translations.js`, som paritetstesten
holder lik på tre språk. Sju nøkler i skallet som var de samme ordene, er borte.

Det som står igjen er innhold, ikke mekanisme: ~180 tekster i Moduler/Kurs/Klasser er fortsatt
bokmål i koden (#1063). Med engelsk menyspråk får forfatteren nå engelsk hode og bokmål i resten —
et skritt fram fra «alt bokmål uansett», men ikke i mål.

## Modulskallet deles etter fane: Innstillinger først (2026-09-14)

`admin-content-shell.js` var 7 200 linjer med alt på modulsida i én fil. Innstillinger-fanen
(1 440 linjer: panelet, kriterie-, instruks- og skjemaseksjonene, versjonshistorikken, lagringen)
er skilt ut til `admin-content-settings-tab.js`. Snittet er en `ctx`: tilstanden skallet eier
(`bundle`, `sessionDraft`, `contentLocale` …) som get/set-egenskaper, så begge sider ser samme
verdi uten kopier, og skallets funksjoner som referanser. Fanen svarer med det skallet trenger
(`renderSettingsPanel`, `hasUnsavedSettingsEdits`, …); tilstanden skallet før nullstilte direkte
(`settingsCriteriaState` m.fl.) er metoder. `LEGACY_STRING_LOCALE` og `mergeLocaleInto` — brukt av
begge — ligger i `localized-value.js`. Koden i fanen er flyttet, ikke skrevet om; kommentarene
følger med.

16.09, to skiver til med samme snitt: **kriteriene og planavviket** (#450 B3: editor, «Behold /
Regenerer / Vis hva som ville endret seg», diff-modal, sammenslåing, regenerering — 680 linjer →
`admin-content-criteria.js`) og **publisering med publiseringsgaten** (#896 S4: publiser,
avpubliser, «Oversett det som mangler» — 460 linjer → `admin-content-publish.js`). Skallet er
7 200 → 4 650 linjer. Redigeringsskjemaet (`enterPreviewEditMode`, ~470 linjer) står igjen med
vilje: det leser og skriver 15 av skallets tilstander og kaller 24 av funksjonene — en modul med
det snittet er skallet under et annet navn. Flytteverktøyet (`split_range`) bytter bare navn i
kode, ikke i strenger og kommentarer; første skive lærte oss det (`/api/…/ctx.modules/`).

## En revisjon er noe forfatteren merker, og tidligere bestått blir SUPERSEDED (2026-09-19)

**Regel:** Ved publisering av en modulversjon kan forfatteren krysse av for at versjonen erstatter
tidligere bestått (av som standard). Gjør hen det, settes alle `ACTIVE`-sertifiseringer for modulen
til `SUPERSEDED` — statusen bevares med dato, men teller ikke som bestått, fordi verdien står
utenfor `CERTIFICATION_PASSED_STATUSES`. Deltakeren ser modulen tilgjengelig igjen med en
forklaring, får e-post (gjennom outboxen, på sitt eget språk), og statusrapporten viser «må tas på
nytt» som egen kategori — ikke som stryk.

**Hvorfor:** #989 lovet «en bestått modul gjelder til den revideres», men koden hadde ingen
definisjon av revisjon (#997). Forfatteren vet hva en endring betyr faglig; en utledet terskel ville
latt en rettet skrivefeil ta fra folk en bestått status. Samme resonnement som #928: en gjetning
skal stille et spørsmål, ikke handle.

**Sak:** #997, `doc/DESIGN_997.md` · **Status:** bygget 2026-09-19 (2.73.0). Flagget står på publiseringsruta;
`SUPERSEDED` er med vilje utenfor `CERTIFICATION_PASSED_STATUSES`, pinnet av
`test/unit/course-certificate-gate-invariant.test.ts`.

## Importpakken bærer sin opprinnelse — som påstand, ikke bevis (2026-09-18)

**Regel:** En `a2-content-export/v1`-konvolutt kan si hvem som laget den (`provenance`: produsent,
verktøy, verktøyversjon, kjøre-id). Importen fører en `agent_authoring`-påstand inn i sin egen
revisjonsrad med samme `source: "agent_authoring"` som API-veien gir, pluss `provenanceClaimed: true`.
Skillets emittere skriver feltet alltid. Et ekte agent-token vinner over filas påstand når begge
finnes. Kursimporten fører også id-ene til modulene den opprettet.

**Hvorfor:** #1033. Filveien er skillets hovedvei, og den ga aldri noe spor — 6 av 348 flervalgs-
spørsmål på stage bar stempelet. Da kan ingen måle om en strammere instruks (#1032) faktisk virket:
ny og gammel produksjon er umulige å skille.

**Grensen:** Feltet er en påstand fra fila; hvem som helst kan skrive det. Til måling er det nok. Til
noe med rettsvirkning er det ikke det — da er API-veien med agent-token den eneste som gjelder.
Innhold fra før feltet får ikke stempel med tilbakevirkende kraft; målingen i #1032 gjelder derfor
bare innhold laget etter 2.71.0.

## Modulens hode tegnes av form-page.js; Avbryt tar alt ulagret (2026-09-14)

Oppfølging av «Skjemahodet: Lagre og Avbryt først» (13.09): modulen hadde fortsatt sin egen utgave
av hodet — egen HTML, egne Lagre/Avbryt-knapper, eget merke, egen språkvelger og fanelinje med egen
tastaturhåndtering — som *så* lik ut som de tre andre. Nå er det `form-page.js` som tegner det, og
form-page fikk det modulen trengte og de andre manglet: piltaster/Home/End i fanelinja (én tabstopp),
`aria-controls` mot paneler utenfor, avledet «ulagret» (`isDirty`) og «opptatt» (Lagre, Avbryt og
språkpiller står stille mens noe genereres). Modulen fikk «forlate sida?»-vakten (E3) på kjøpet.

Avbryt på modulen: alt ulagret bort, modulen inn fra det lagrede. Å bare lukke skjemaet holdt ikke —
etter en tur innom Innstillinger sto det skrevne også i utkastet, og skjemaet åpnet igjen med det.
Et nytt element (uten modul) går tilbake til utkastet sitt; et nytt utkast uten skjema går til lista.

## SMO ser resultater for egne kurs — også personnivå (2026-09-13)

Produkteier: SUBJECT_MATTER_OWNER skal kunne lese Resultater for kurs hen eier. Først foreslått som
«tallene, ikke personene»; justert samme dag med henvisning til 23.08-avgjørelsen om revisjonssporet:
SMO er «en lærer med pedagogisk oppfølgingsansvar» og ser allerede enkeltpersoner per innlevering, så
det er ikke konsistent å skjule dem i Resultater. Ingen særregler for små grupper — det holder
kompleksiteten nede. Sak: #1058.

Konkret: de seks rapportene Resultater bruker (og eksportene av dem) åpnes for SMO filtrert på
eierskap (ContentOwner på kurset, og modulene i kurset). Administrator og rapportleser ser alt som før.
Resten av `/api/reports` er uendret.

Gjennomført 13.09 (#1058): `/api/reports` er montert for administrator, rapportleser og fagansvarlig;
fagansvarlig får bare de seks Resultater-rapportene (og eksportene av dem), avgrenset til kurs hen eier
(`src/modules/reporting/scope.ts`). Rutene for analyse på tvers av organisasjonen krever fortsatt
`REPORT_READERS`. Et kurs utenfor settet gir tom rapport, ikke 403. Samtidig rettet: kursfilteret på
Resultater gjaldt bare kursrapporten — modultabellene ignorerte det. Nå avgrenser «Kurs: X» alt.

## Modulskjemaet: fanebytte uten å lagre, navn som felt, ny modul åpner på Innstillinger (2026-09-13)

Produkteier, etter omgang 5/6 på stage:

1. **Fanebytte er ikke navigering og spør ikke** — også for modulen (kurs, seksjon og klasse hadde
   det). Det som er skrevet i Rediger følger med til Innstillinger og tilbake; Forhåndsvisning viser
   det som er skrevet (ulagret); Innstillinger-verdier, også kriterier, står der ved retur. Dialogen
   «Forkast og bytt» er borte. Én Lagre lagrer det som er ulagret der du står; Avbryt forkaster.
2. **Navnet er et vanlig felt** («Navn (påkrevd)») øverst i Rediger — ikke en understreket tittel
   som ser ut som en overskrift. Uten navn stopper Lagre før noe rives ned.
3. **Ny modul åpner på Innstillinger**: navn, modultype (fritekst + flervalg / bare fritekst / bare
   flervalg) og sertifiseringsnivå — typen er det første valget. Lagre oppretter modulen; Rediger
   viser så feltene for valgt type.
4. **Lagring åpner ikke samtaleruta.** Framdriften vises som toast med «Avbryt» så lenge ruta er
   skjult; ruta åpnes bare når assistenten spør (valg, skjema).
5. Seksjon: tjeneren krever både navn og innhold for en versjon. Kravet står nå i etiketten
   («Innhold (Markdown) (påkrevd)») og i meldingen, med markøren i det som mangler.

## Spørsmål redigeres i skjemaet; samtalen gjentar ikke handlingsraden (2026-09-13)

Produkteier, etter omgang 7 på stage: «P.t. er det bare i samtale man kan legge til spørsmål … Ingen
funksjoner som er i handlingsmeny bør vises i samtale, og man bør unngå gjentagende status.»

1. Flervalgsdelen i Rediger vises alltid når modultypen har flervalg — også tom — med «Legg til
   spørsmål» og «Fjern spørsmål». Generering i samtalen er én vei inn, ikke den eneste.
2. Samtalen tilbyr ikke valg som alt står i handlingsraden. Ved en stoppet lagring sier meldingen
   hva som mangler (toast + én linje i loggen) og sender forfatteren til feltet.
3. Faste hint («Rediger feltene til venstre …») loggføres ikke; «ingenting å revidere» er en toast.

## Samtalen erstattes av to dialoger (2026-09-13)

Produkteier: «Jeg tror vi skal redusere samtalebasert. Den gir liten mening som den er nå.» Det som
gir mening er «Generer innhold» med kildemateriale, og å be om en endring med vanlige ord. Type og
nivå er alt valgt under Innstillinger og skal ikke spørres om.

Steg 1 (gjort): to dialoger — **«Generer innhold»** (lim inn / last opp / URL / crawl, antall
spørsmål og alternativer når typen har flervalg, Generer) og **«Be om endring»** (én instruks, med
eksempler å trykke på). Begge sier eksplisitt at resultatet legges i skjemaet som ulagret utkast —
Lagre beholder, Avbryt går tilbake til det lagrede (produkteier valgte «alltid nytt utkast», ikke
«erstatt med spørsmål først»). Vurderingsplanen og framdriften vises fortsatt i den reduserte
samtaleruta; spørsmålene om type, nivå, scenario og antall er borte fra flyten.

Steg 2 (gjort 2026-09-14): samtaleruta er fjernet. Vurderingsplanen er steg 2 i «Generer
innhold»-dialogen (mål og temaer kan redigeres, «Bruk denne planen» / «Generer på nytt»),
publiseringsgaten og andre spørsmål som trenger svar går i én valgdialog, og framdrift og
resultat meldes som toast (framdrift med «Avbryt»). Forslagsmekanismen (#926) er borte: det som
står i skjemaet tas med i utkastet før generering/endring, så resultatet legges rett inn — slik
dialogen sier. Skjemaet står alene i full bredde.

## En figur i to oppsett: bredt og smalt (2026-10-04)

### Språk går foran oppsett

Blir det smale oppsettet bedt om på et språk figuren bare har i det brede, leveres det **brede**
på riktig språk — ikke det smale på feil språk. En figur som er liten, kan leses; en på feil språk
kan ikke. Rekkefølgen er: ønsket oppsett på ønsket språk → bredt på ønsket språk → ønsket oppsett
slik det ble tegnet → bredt slik det ble tegnet.

**Hvorfor:** det motsatte valget (alltid det smale på telefon) er like enkelt å bygge, og gir en
penere figur med etiketter leseren ikke forstår.
**Håndheves:** `chooseAssetFile` i `src/modules/course/assetCommands.ts`, alle tolv kombinasjonene
målt i `test/m2-section-asset-layouts-1079.test.ts`. Sak #1079. Status: åpent spørsmål — bygget slik
etter utviklerens vurdering; produkteier har ikke tatt stilling.

### Grensa for smalt oppsett er én fast bredde: 640 px

Klienten viser det smale oppsettet når spalten figuren står i, er under 640 px. Tallet er det samme
for alle figurer, ikke utledet av hver figurs bredde.

**Hvorfor:** produkteier, 2026-10-04 (godkjent designforslag i #1079). Den bredeste figuren skillet
tegner, er 848 bred med 12 px etiketter; under 640 px blir de mindre enn 9 px på skjermen. Samme
tall setter taket på åtte steg per figur i `draw-flow-figure.mjs`. Det skal måles på en ekte telefon
og et nettbrett før det regnes som endelig.
**Håndheves:** `ASSET_NARROW_BELOW` i `public/api-client.js`. Sak #1079. Status: avklart, med måling
på ekte enheter utestående.

⚠️ **Erstattet 2026-10-22** (produkteier, «Ja»): grensa regnes nå **per figur**, med samme krav —
det smale oppsettet tar over der det brede oppsettets 12 px etiketter ville blitt under 9 px, altså
under 0,75 × figurens bredde. Åtte steg (848) bytter fortsatt ved 636 px; tre steg (328) først under
246 px. Den faste grensa ga korte flyter på to linjer i «Smal»-visningen (549 px), der de hadde plass.
Tjeneren sier bredden på det brede oppsettet (`X-Asset-Wide-Width`); 640 er bare gjetningen før
første svar. **Håndheves:** `wantedAssetLayout` i `public/api-client.js`, `wideLayoutWidth` i
`assetCommands.ts`. Status: avklart.

### «Velg alle som stemmer»: alle alternativene kan være riktige (#1077, 2026-10-24)

Et «velg alle» trenger minst ett riktig alternativ, men ikke noe galt. **Hvorfor:** produkteier —
antallet riktige oppgis ikke, så «alle stemmer» er et svar deltakeren må tenke seg fram til; det er
nettopp den vurderingen spørsmålstypen skal kreve. Kravet om minst ett galt var et designvalg uten
avgjørelse bak, og ga en lagringsfeil på stage. **Håndheves:** `mcqQuestionSchema` i
`adminContentSchemas.ts` (minst ett riktig), `firstBadMultipleIndex` i Rediger. Status: avklart.

### KI og «velg alle som stemmer»: plattformen trekker en tilfeldig plan (#1077, 2026-10-24)

**Erstatter generering i oppføringen under.** Ved generering (plattformens KI og skillet) er et
tilfeldig antall spørsmål, mellom 10 % og 50 % av settet, på tilfeldige plasser, «velg alle», og hvert
av dem har et tilfeldig antall riktige — fra ett til alle. Plattformen trekker planen, og modellen
konstruerer de spørsmålene: den leter i kilden etter fakta som bærer akkurat det antallet. Følger svaret
ikke planen, får modellen ett forsøk til med beskjed om hva som avvek; deretter en advarsel til
forfatteren. **Hvorfor:** «kilden avgjør» ga null «velg alle» av tretti spørsmål på stage, også fra en
kilde med tydelige lister. Produkteier snudde det: en andel skal ha formatet, og KI-en skal finne
faktaene. Faste plasser (produkteiers neste innspill) gir færre nye forsøk enn at modellen teller selv;
tilfeldig antall og antall riktige (det siste innspillet) hindrer et mønster deltakeren kan lære.
Ett riktig er tatt med i spennet, ellers kan deltakeren regne med minst to. **Håndheves:**
`planMultipleQuestions` og `multiplePlanProblems` i `llmContentGenerationService.ts`; i skillet
`scripts/mcq-plan.mjs` (samme trekning, låst av en test). Revisjon er uendret (under). Status: avklart.

### KI og «velg alle som stemmer»: kilden avgjør, høyst 50 % ved revisjon (#1077, 2026-10-24)

⚠️ **Generering erstattet samme dag** (over). Revisjonsregelen gjelder.

Generering: ett riktig svar er standard; KI lager «velg alle» bare der kilden lister flere ting som alle
stemmer, høyst omtrent hvert tredje spørsmål. Revisjon: typen beholdes, men ber forfatteren om det
generelt, vurderer KI selv hvor mange ut fra vanskelighetsgrad — høyst 50 % av settet, uten at det må
bes om per spørsmål. Skillet følger samme regel. **Hvorfor:** produkteier valgte at kilden avgjør
(framfor at forfatteren velger andel på forhånd eller bare på forespørsel), og at en generell
forespørsel holder. Prod venter til dette og skillet er klart. **Håndheves (2.100.0):**
`maxMultipleForGeneration` (advarsel over hvert tredje) og `revisionMultipleCap` (avslag over
halvparten, etter ett nytt forsøk) i `llmContentGenerationService.ts`; i skillet `multiple_share` i
`mcq-cue-check.mjs` (over halvparten). «Gjør testen vanskeligere» regnes som en generell
forespørsel (DESIGN_1077). Status: avklart.

### Nye spørsmålstyper: rett eller galt, ingen antall, enkel normalisering (#1077, 2026-10-24)

Produkteier valgte anbefalingen på alle fire spørsmål i `doc/DESIGN_1077.md`:
- **Rett eller galt per spørsmål**, ikke delpoeng. Poengsum, `mcqMinPercent`, rapporter og
  gjennomgang regner som i dag; `isCorrect` forblir boolsk.
- **«Velg alle som stemmer» oppgir ikke antallet riktige** — antallet ville vært et hint.
- **«Fyll inn» sammenligner med forfatterens liste over godkjente svar per språk**, med store/små
  bokstaver og mellomrom likt, ellers eksakt. Ingen KI, ingen toleranse for skrivefeil.
- **Rekkefølge:** velg alle som stemmer → sett i rekkefølge → fyll inn, én leveranse om gangen.
Status: avklart.

### Plattformen stopper figurer som går i løkke (#1073, 2026-10-23)

En animert figur tas bare imot i flytmalens form: én gang, ferdig innen fem sekunder. Alt annet som
beveger seg, avvises ved lagring (`asset_svg_motion_not_allowed`); stillestående figurer tas alltid imot.
**Hvorfor:** produkteier, 2026-10-23: «animasjon er greit, men blir distraksjon hvis den går i løkke,
så hard stopp» — vei B i #1073 (plattformen håndhever) framfor A (skillet er bare en hjelp). Kontrollen
er skillets egen (`#figure-motion`), kjørt på den rensede figuren, så den ser det plattformen lagrer.
**Håndheves:** `svgMotionProblems` i `svgSanitizer.ts`, kalt fra `storedSvg` i `assetCommands.ts`
(begge lagringsveiene) og fra `agentAuthoringValidationService.ts`. Status: avklart.

### Ikon i flytfigurens sirkel, nummeret foran teksten (2026-10-22)

Et steg i en flytfigur kan ha et ikon fra plattformens bibliotek; da står ikonet i sirkelen og
nummeret foran stegets navn («1. Samle data»). Alle steg eller ingen. **Hvorfor:** produkteier
valgte variant B av tre (A: nummer i et lite merke på sirkelen, C: bare ikon) etter å ha sett dem
side om side. B holder rekkefølgen lesbar når flyten brytes over rader på telefon, uten et lite
merke som må leses. **Håndheves:** `draw-flow-figure.mjs` (tegner), `figure-motion-check.mjs`
(ikonet er en fast del av malen, sammenlignet tegn for tegn med biblioteket). Status: avklart.

### En figur vises på det meste 1,25 ganger tegnet størrelse (2026-10-22)

En tegning som oppgir egen bredde, vises i den; en som bare oppgir viewBox, vises i 1,25 × viewBox.
Spalten krymper den fortsatt. Før fylte en tegning uten bredde hele spalten: en flyt med tre steg ble
1000 px bred, med etiketter på 37 px mot brødtekstens 16. 1,25 gjør 12 px etiketter til 15 px.
**Hvorfor:** produkteier, 2026-10-22 («figurene ser overdimensjonerte ut», godkjent forslag).
Gjelder også figurer som alt ligger i kurs — plattformen setter størrelsen, ingen ny import trengs.
Skillet tegner det brede oppsettet med samme størrelse fra 2.98.2. **Håndheves:** `sizeSvgFigure`
og `ASSET_SHOWN_AT` i `public/api-client.js`; `LAYOUTS.wide.shownAt` i `draw-flow-figure.mjs`.
Status: avklart.

### Et oppsett har de samme etikettene som den brede figuren

Plattformen avviser et smalt oppsett som har en etikett den brede figuren ikke har, eller mangler en
(`asset_layout_text_mismatch`).

**Hvorfor:** oversettelsen spør språkmodellen én gang, fra den brede figuren, og skriver svarene inn
i hvert oppsett ved å kjenne igjen originalteksten. En etikett som bare finnes i det smale, ville
ikke fått noe svar og blitt stående på kildespråket: en figur på to språk på telefon, og hel på PC.
Alternativet, én oversettelse per oppsett, dobler kostnaden og lar de to sprike.
**Håndheves:** `prepareLayoutVariants` i `assetCommands.ts` (alle veier inn går gjennom
`stageSectionAssets`), og speilet i skillets `localization-check.mjs`. Sak #1079. Status: avklart.
Fra 2.82.0 teller skillet etikettene slik plattformen gjør, og en test sender de samme figurparene
gjennom begge og krever samme svar (#1087).

### Det smale oppsettet er tegnet for telefonen: to steg per rad, og aldri større enn egen størrelse (2026-10-05)

Skillet tegner det smale oppsettet med to steg per rad (240 bredt), og tegningen oppgir sin egen
størrelse (300 px bred). Plattformen krymper et bilde til spalten, men blåser det ikke opp.

**Hvorfor:** spalten deltakeren leser i på en telefon på 390 px, er målt til 201 px. En rad med n
steg trenger om lag 78·n px for at etikettene skal være 9 px på skjermen; det er plass til to steg,
ikke tre. Første utgave (2.81.0) hadde fire per rad, tegnet for en spalte på 480 px ingen hadde
målt, og ga etiketter på 5 px. Egen størrelse trengs fordi det smale oppsettet også vises i
spalter mellom 300 og 640 px (nettbrett på høykant), der det ellers ville fylt spalten med
etiketter på 30 px.
**Valgt bort:** et tredje oppsett for spalter mellom telefon og PC (fire per rad ville sett bedre
ut på et nettbrett). Det krever et nytt navn i `ASSET_LAYOUTS`, en grense til i klienten og en
rekkefølge for hva som vises når ett av dem mangler. Ett smalt oppsett må passe den smaleste
spalten.
**Håndheves:** `LAYOUTS` i `skills/a2-authoring-api/scripts/draw-flow-figure.mjs`; målt i den ekte
deltakersida i `test/e2e/figure-legible-on-phone-1079.spec.ts`. Sak #1079. Status: avklart —
sett på en ekte telefon og godkjent av produkteier 2026-10-05 («Test ok»).

## En presentasjon som kilde: kort og uthevede bokser er innholdsblokker, ikke figurer (2026-10-05)

Når et kurs lages fra en presentasjon, blir lysarkenes kort (rammer ved siden av hverandre med
overskrift, ikon og punkter) og uthevede striper («Husk») til **innholdsblokker i plattformen** —
ikke til SVG-figurer.

**Hvorfor:** produkteier, 2026-10-05, etter å ha laget samme kurs med skillet i ChatGPT og i
Claude.ai. Begge kursene fikk tre figurer av samme type (steg på en rekke), ingen av
presentasjonens 25 ikoner, og ingen av kortene eller stripene som fem–seks av lysarkene er bygget
av. Det meste av grafikken i en slik presentasjon er ikke diagrammer, men oppsett av innhold, og
seksjonene har i dag bare overskrift, avsnitt, liste, tabell og bilde: kortene har ikke noe sted å
lande. Som innholdsblokk er teksten vanlig tekst — den kan oversettes, leses opp og brekke på
telefon. Som SVG ville hvert kort vært et bilde med tekst i.
**Forholdet til tidligere beslutning:** «bygg det i skillet, ikke i plattformen» (#1079,
2026-10-04) gjelder fortsatt figurer. Den gjelder ikke oppsett av innhold.
**Valgt bort:** å tegne kort og striper som SVG-figurer i skillet. Det krever ingen
plattformendring, men gir tekst som bilde.
**Håndheves:** ikke bygget. Planen står i #1079 (kommentar 2026-10-05): testtilfeller først, et
skript som leser presentasjonen, regelen i skillet snus fra «figur ved behov» til «gjør rede for
hver grafikk i kilden», innholdsblokker i plattformen (prototype først), og skillet ryddes etter
Anthropics råd for skills. Status: avklart retning; ingenting av det er bygget.

## Skillet `a2-authoring-api`: sju valg om oppbygging og veien fra presentasjon til kurs (2026-10-05)

Produkteier, valg for valg, etter designforslaget i `doc/DESIGN_1079_SKILL.md` (alternativene og
begrunnelsene står der). Sak #1079.

1. **Ett skill, delt i arbeidsganger inni.** Én pakke å installere i ChatGPT og Claude.ai; kort
   forside, og «fra presentasjon» som egen arbeidsgang. Valgt bort: to skills.
2. **Sju faste steg fra presentasjon til kurs**, med en liste over hva hvert lysark blir til
   (figur, innholdsblokk, tabell, bilde, tekst, utelatt), som forfatteren godkjenner før noe
   skrives. Valgt bort: uten lista, og at skriptet bestemmer alene.
3. **Forfatteren laster bare opp presentasjonen.** Skriptet henter ut bildene, og modellen ser på
   dem. Valgt bort: at forfatteren også lager en PDF. Forutsetter at modellen kan åpne et uthentet
   bilde i begge produktene; målt samme kveld i ChatGPT og Claude.ai, og begge kan.
4. **Fire innholdsblokker:** uthevet boks, prompt-boks, kort ved siden av hverandre, ikon. En
   prøveside godkjennes før noe bygges. Plattformen krymper store bilder. Prøvesiden ble godkjent samme
   kveld: kortene får plattformens stil, ikke presentasjonens farger, og ingen flere blokker trengs nå.
5. **Hele skillet ryddes**, på en egen kopi til det nye er målt: kort forside, hver regel ett sted,
   ferdige eksempler, historikken ut. Valgt bort: bare å legge til et kapittel.
6. **Alle bilder fra kilden tas med hvis forfatteren ikke sier nei.** Lista i punkt 2 viser dem,
   og merker bilder der modellen ser navn eller ansikt, uten å spørre. ⚠️ Anbefalingen var det
   motsatte (slike bilder ute som standard). Produkteier valgte den raskeste veien; ansvaret er
   forfatterens.
7. **Full målerunde ved to milepæler** (tre presentasjoner i to produkter): når skillet er bygget
   om, og når innholdsblokkene er på plass. Imellom prøves skillet i Claude Code.

**Håndheves:** punkt 1, 2, 3, 5 og 6 er bygget på grenen `skill-ombygging-1079` (ikke flettet,
ikke målt). Lysarklista i punkt 2 og 6 holdes av `scripts/slide-coverage.mjs`
(`test/unit/agent-authoring-slide-coverage-1079.test.ts`), oppbyggingen i punkt 1 og 5 av
`test/unit/skill-structure-guard-1079.test.ts`. Punkt 4 er ikke bygget. Status: avklart;
rekkefølgen står nederst i designnotatet.

⚠️ **Fire valg under byggingen er mine, ikke produkteiers** (2026-10-05). Han kan snu dem:

- **Et bilde som viser et passord, en kode, en nøkkel eller et token foreslås utelatt**, med
  grunn i lysarklista, og tas bare med når forfatteren sier det med rene ord. Dette er et unntak
  fra punkt 6. I prøvekjøringen tok modellen med et skjermbilde av en møteinvitasjon med møte-ID
  og passord, fordi regelen sa «alle bilder med». Navn og ansikter følger fortsatt punkt 6: merkes,
  og tas med.

- **Til innholdsblokkene finnes i plattformen, skriver skillet dem i former plattformen alt
  tegner:** uthevet boks som sitat med fet merkelapp, prompt som kodeblokk, kort som
  underoverskrifter med ikonet over. Alternativet var å vente med kort og bokser til plattformen
  kan tegne dem. Valgt fordi milepæl 1 da måler arbeidsgangen, ikke plattformen.
- **Et kurs uten modul stoppes ved produksjon.** Plattformen tar det imot med en advarsel, men
  det kan aldri fullføres. Skillet lager det derfor ikke.
- **Et bilde som ligger i en seksjon uten å vises i teksten, stopper produksjonen.** Plattformen
  bare advarer. I skillet betyr det at et bilde forfatteren godkjente, ikke blir sett av noen.
**Håndheves:** ikke bygget. Status: avklart; rekkefølgen står nederst i designnotatet.

## Innholdsblokkene skrives som vanlig markdown med fet merkelapp, kodeblokk og ramme (2026-10-06)

Produkteier besluttet de fire blokkene og godkjente prøvesiden (valg 4 over). Skrivemåten er min:

- **Uthevet boks: et sitat som åpner med merkelappen i fet skrift** (`> **Husk:** …`), ikke
  GitHubs `[!HUSK]`. Begrunnelse: den leses riktig også der blokkene ikke tegnes (redigeringsfelt,
  eksportfil, eldre versjon), merkelappen oversettes som tekst, og kilden får beholde sin egen
  («Best praksis», «Gode vaner», «NB»). «Viktig», «NB», «Advarsel» og de engelske motstykkene gir
  varselfargen, med venstrestrek, slik varsler alt har i plattformen (formregelen i `shared.css`).
- **Prompt: en kodeblokk merket `prompt`.** En vanlig kodeblokk står som før.
- **Kort: en ramme `:::kort` (eller `:::cards`) rundt `###`-overskrifter.** Underoverskrifter
  uten ramme er overskrifter som før: en seksjon med vanlige underoverskrifter skal ikke bli kort
  av seg selv. En ramme som ikke lukkes, er ikke en ramme.
- **Ikon: et bilde først i en kortoverskrift.** Ingen annen plass for ikoner.
- **Tabeller:** hver celle får kolonnenavnet sitt (`data-label`), så den stablede visningen på
  telefon kan leses. Dette var en feil fra før, også i prod.

**Håndheves:** `src/modules/course/contentBlocks.ts`; `test/unit/section-content-blocks-1079.test.ts`
og `test/e2e/content-blocks-1079.spec.ts`. Skillet skriver den uthevede boksen og prompt-boksen i
denne formen alt (2.83.0); kortrammen legges inn der etter milepæl 1. Status: mitt valg, ikke
produkteiers — han kan snu skrivemåten før den kommer i prod.

## Lesemodus, ikoner og prod-takt: produkteiers avgjørelser etter 2.85.1 på stage (2026-10-07)

Spurt samlet morgenen etter at 2.85.0 gikk til prod og 2.85.1 til stage. Svarene, med ett ord hver:

- **«Smal» spalte på PC gir det smale figuroppsettet** (to steg per rad), fordi spalten blir under
  640 px. Konsekvent med at «Smal» er smal, og «Bred» er ett klikk unna. Ingen særregel for PC.
  ⚠️ Endret 2026-10-22: bare når figuren trenger det — grensa regnes per figur (se «Grensa for smalt
  oppsett»). En kort flyt står på én linje også i «Smal».
- **2.85.1 venter på neste samling.** Prod står på 2.85.0; vi samler mer på stage før neste prod-slipp
  (samme takt som før). Ingen kurs i prod har stegtabeller med ikoner ennå.
- **Ikonbibliotek: Lucide, som standard for alle kurs** (ISC-lisens, rundt 1500 ikoner), servert av
  plattformen selv og skrevet som `![](icon:<navn>)`, med en katalog med norske stikkord i skillet.
  Begrunnelsen er den samme som for kortene i plattformens stil: ett uttrykk på tvers av kurs, ikke
  bare der kilden tilfeldigvis har ikoner. Bygges etter milepæl 1.
- **Skillets sju valg (2026-10-05) og blokkenes skrivemåte (2026-10-06) står.**
- **Av QA-portens tre småfunn tas de to små** (tittelen på arket følger svaret; fokus tilbake til
  leseren etter sen kursliste) i 2.85.2. Liggende telefon bredere enn 900 px venter.
- **#1080, #1081 og #1083 lukket**: i prod siden 2.78.3 og sett på telefon.

## Ikonbiblioteket: hvordan et ikon skrives, hvor det får stå, og hva skillet gjør med kildens ikoner (2026-10-11)

Produkteier valgte Lucide som standard for alle kurs (2026-10-07) og ba om at ikonene skal virke også
når kurset ikke kommer fra en presentasjon. Resten er mitt:

- **Skrivemåten er `![](icon:<navn>)` med Lucides eget navn**, ikke en egen katalog av norske navn.
  Begrunnelse: navnet er det samme i plattformen, i skillet og i Lucides egen dokumentasjon, og
  en ny versjon av biblioteket trenger bare pakkeskriptet. Den norske katalogen i skillet er et
  oppslag fra betydning til navn, ikke et navnerom.
- **Biblioteket er sjekket inn som én fil**, ikke 1877 SVG-filer, og tegnes av en rute. Ruta setter
  farge og størrelse ett sted, og sier 404 for det som ikke finnes. Et ikon som ikke finnes, tas
  bort av gjengivelsen: et brukket bilde sier ingenting.
- **Et bibliotekikon er alltid et ikon** (24 px), uansett hvor det står — i motsetning til et bilde
  fra `assets[]`, som bare er ikon først i en kortoverskrift eller i en navnløs tabellkolonne.
- **Skillet kopierer ikke lenger presentasjonens egne ikoner inn** i kurset. De sier hva et kort
  eller steg står for; skillet velger bibliotekets ikon for den betydningen. Dermed ser alle kurs
  like ut, og kurs fra tekst får ikoner på samme vilkår. `pptx-extract` henter dem fortsatt ut, som
  grunnlag for valget.
- **Hvor et ikon får stå, er uendret:** først i en kortoverskrift, eller i første, navnløse kolonne
  i en stegtabell. Ingen andre steder.

Status: mine valg; produkteier kan snu skrivemåten før den kommer i prod (ingen kurs bruker
`icon:` ennå).

## Skillets kontroller etter milepæl 1: kilden bak teksten, lukket kortramme, spørsmål per seksjon (2026-10-11)

Tre av funnene fra sammenligningen av Rapportskriving ble regler med en kontroll i
`produce-course.mjs`, ikke bare tekst i skillet — av samme grunn som før: en regel modellen skal
huske, glemmes; en kontroll som faller, rettes.

- **«Learner text»** faller på uttrykk som peker på kilden (lysark, «i denne presentasjonen», «on
  this slide» …) i prosa, ikke i kodeblokker. Grensen er satt snevert: «presentasjon» alene er
  lov, for et kurs kan handle om presentasjoner.
- **En åpen `:::kort`-ramme** faller: plattformen viser den som tekst.
- **Spørsmål per seksjon:** en modul må ha minst like mange spørsmål som seksjonene den følger, og
  minst tre. Fritekstmoduler telles ikke. Tallet er et gulv, ikke et mål — se «Standardveien, ikke
  taket» i HANDOFF-lærdommene.

Nivået fra kilden ble bare tekst i `course-design.md`: det kan ikke kontrolleres av et skript.

## Skillet: hva et bilde på lysarket er, står i lysarklista — og tunge bilder stoppes (2026-10-11, kveld)

Milepæl 1 i prod viste at regler i prosa ikke holdt: Opus 5.5 beholdt tre prompt-skjermbilder som
bilde i Tilbudsarbeid selv om `from-presentation.md` sa «prompt, også når det er et skjermbilde».
Mine valg:

- **Notatet fra port 1 blir et felt.** Modellen må alt se på hvert bilde og si hva det er; nå skrives
  det inn i `work/treatment.json` som `pictures` (`prompt`, `click`, `content`, `infographic`,
  `decoration`), og `slide-coverage.mjs` holder lysarklista til det. Fem arter, ikke flere: det er de
  fem som avgjør hva som skjer med bildet. Begrunnelse: en regel som kan telles, telles; en regel
  modellen skal huske, glemmes — samme mønster som «learner text» i 2.86.0.
- **Grensa for et tekstlysark er 20 ord.** Under det er det en bildetekst eller en tittel; over det
  er det tekst som må skrives ut. Tallet er et gulv satt etter testpresentasjonene, ikke målt bredt.
- **Tunge bilder: 600 kB stopper, 300 kB varsler.** Plattformen tar 5 MB, men en seksjon på telefon
  laster alle bildene før teksten kan leses. 600 er satt så et vanlig fullskjermbilde (300–500 kB)
  går gjennom med varsel, og bare de som åpenbart kan beskjæres, stopper. Figurer (SVG) rammes
  ikke; de er tekst.

Status: mine valg; produkteier ba om de fire forbedringene og bestemte rekkefølgen.

## «Mine kurs»: alfabetisk som standard, plassering som unntak (2026-10-11)

Produkteier valgte alfabetisk, med mulighet for å styre. Resten er mitt:

- **Alfabetisk på tittelen i deltakerens språk**, ikke på en fast nøkkel: to deltakere med ulikt
  språk kan se ulik rekkefølge, og det er riktig — hver av dem ser en liste som er sortert slik
  skjermen deres leser. Tallbevisst, fordi kurs ofte er nummerert («Modul 2», «Modul 10»).
- **Plasseringen er et tall, ikke dra-og-slipp.** Tomt er det vanlige; et tall brukes bare for
  kurs som skal løftes (et introduksjonskurs). Kurs med tall kommer først, stigende, og to med
  samme tall sorteres alfabetisk seg imellom. Enklere å forklare og å teste enn en full rekkefølge.
- **Sortert på tjeneren.** Titlene oversettes der, og alle sider (kurslista, framtidige
  oversikter) får samme rekkefølge uten egen logikk.
- **Publiseringstidspunktet slutter å bety noe.** Omstokking ved republisering var en bivirkning
  ingen ba om.

## Justere et publisert kurs (#1095): nye versjoner legges klar, publisering er en bevisst handling (2026-10-12)

Produkteier, på fire spørsmål i `doc/DESIGN_1095_ADJUST_COURSE.md`:

- **Nye versjoner publiseres ikke av importen.** «Det bør en bevisst handling til for å publisere
  dem på plattformen med ny versjon.» Importen legger en upublisert versjon på hvert eksisterende
  element; forfatteren publiserer i seksjonens og modulens egne flater. Dialogen har derfor ikke noe
  «publiser nå».
- **Framdrift som ved manuell justering.** En deltaker som har lest seksjonen, står som «lest»
  også etter en ny versjon — slik plattformen alt gjør når en forfatter redigerer og publiserer en
  seksjon på nytt.
- **Fjernede elementer tas ut av kurset, men slettes ikke.**
- **Skillet kan foreslå endringer utover bestillingen** i endringslista, men gjør dem ikke uten et ja.

Mitt valg som følger av dette: nye elementer i fila opprettes som utkast og legges inn i rekkefølgen
med en gang; deltakeren ser dem først når de publiseres, fordi et element uten aktiv versjon ikke er
tilgjengelig. Alternativet — holde nye elementer utenfor kurset til de er publisert — ville gitt
forfatteren to steder å huske (publiser, og legg inn), mot ett.

## Justere et publisert kurs (#1095): elementer forfatteren ikke eier byttes ut (2026-10-12, kveld)

Produkteier, på to spørsmål etter QA-rundene på fase A:

1. Et element i fila som forfatteren ikke eier: «Hvis du er eier av kurset så vil modul/seksjon
   byttes ut med deg som ny eier, gammel modul eller seksjon vil bli bevart i arkivert versjon.»
   På oppfølgingen om framdrift (innleveringer kan ikke flyttes til en ny modul) valgte han å bytte
   ut både seksjoner og moduler og godta at fullføring av byttede moduler nullstilles — framfor å
   hoppe over moduler. Kopiens v1 er det deltakerne ser i dag (publisert), v2 er fila (lagt klar);
   det gamle arkiveres bare når ingen andre kurs bruker det.
2. Elementer lagt inn i kurset etter eksporten tas ut uten å pekes ut, og kursets tittel,
   beskrivelse og rekkefølge trer i kraft straks: «Enig.» Forskjellsvisning før import er fase C.


## «Aktivitet» under Deltakere (#1099): rapportleser ser aktiviteten for alle (2026-10-15)

**Endret 2026-11-01 (2.128.0): bare administrator.** Produkteier: fanen «er viktig informasjon for å følge
innføringen av verktøyet og må bestå, men begrens den til admin». Arbeidsgiverroller ser resultat, ikke
innsats (se `doc/design/GAMIFISERING_DESIGN.md`). Rapportleser ser fortsatt Resultater og Status. Teksten
under beskriver beslutningen slik den var 2026-10-15.

Produkteier, på spørsmålet om rapportleser skal se «sist sett» og «det siste hen har gjort» for
alle ansatte: «Dette er et internt kompetanseverktøy, vi bruker persondata i henhold til intensjon.»

- Fanen står som bygget: administrator og rapportleser ser lista, «sist sett» (siste besøk i
  plattformen) og hendelsene til hver deltaker. Fagansvarlig får ikke fanen, fordi den er samlet
  for alle kurs og fagansvarlig ellers bare ser egne kurs (#1058).
- Oppslagene logges ikke. Samme begrunnelse som for revisjonssporet: rollene har et
  oppfølgingsforhold til kandidatene (se «SMO leser revisjonsspor fordi SMO er lærer»).
- Innlogginger per uke er fortsatt ikke med. De krever ny lagring og er et eget valg.
- «Bestått» telles på tidspunktet for det SISTE vedtaket (en anke som stadfester et bestått, flytter
  det til ankeuka), ikke det første beståtte. Produkteier: «OK».
- Under Deltakere har administrator fem faner, og menyen står på to linjer på en vanlig telefon.
  Produkteier: «OK».
- Hvem som telles som deltaker: «Telles som deltager: alle som har gjort noe på plattformen.»
  (2026-10-17.) Rollen alene teller ikke, og ingen står som «ikke startet».

## «Sjekk deg selv» (#1074): ramme i teksten, ikke egne felt (2026-10-18)

Produkteier valgte ramme i teksten (`:::sjekk` med `- [ ]` / `- [x]`), samme mønster som «tenk først»,
framfor sakens forslag om en markør og spørsmålet i egne felt på seksjonsversjonen. Ingen migrasjon,
og oversetter, eksport/import og skillet virker uten egne spor. Svaret lagres ikke; statistikk per
spørsmål krever egne felt senere hvis det blir ønsket. Utseendet ble godkjent fra en skisse («Ser
fint ut»). Sakens punkt 3 (forfatter-HTML skal ikke kunne lage interaktive elementer) er
ikke fulgt: rensingen beholder data-attributter, så en forfatter kan lage en lignende knapp. Det er
godtatt fordi det er ufarlig — skript og hendelsesattributter fjernes, og klikket endrer bare
utseende og tekst.

## Justering av et kurs stopper to ganger (2.98.1, 2026-10-21)

Produkteier godkjente forslaget etter å ha justert Repetisjon Modul 3 med Claude og ChatGPT
(2026-10-21). Når skillet justerer et kurs fra eksporten, stopper det ved endringslista og ved én
samlet gjennomgang av endringene — ikke per element, som før. Per element ga en langsom dialog
(Claude); ingen stopp ga endringer forfatteren ikke hadde bedt om (ChatGPT). Endringslista er
stoppet som aldri hoppes over. Å lage et nytt kurs har fortsatt godkjenning per element (port 4).
Håndheves i `workflows/adjust-course.md`; `produce-course.mjs --changes` fanger det som er endret
uten å stå i lista. Status: avklart.

## Skillet velger øvelse etter kilden, uten mekanisk telling (#1108, 2026-10-20)

Produkteier godkjente rekkefølgen i en seksjon («Ide 4: OK», 2026-10-19). Skillet har én tabell fra hva
kilden har til øvelsen, og standardveien er ingen eller én øvelse per seksjon, høyst to. Saken foreslo
«gjerne» en varsling i `produce-course.mjs` ved mer enn tre; den er bevisst utelatt. Plattformen leser
eller håndhever ikke et antall øvelser, og forfatterprosessen hører mellom forfatter og modell
(prinsippet fra 2026-09-06: ikke kod forfatterdialogen). Det som spesifiseres, er standardveien —
det skillet lager når ingen passer på — ikke et tak.

## Case og «finn parene» (#1110, #1107, 2026-10-20)

Fra Duolingo-researchen 2026-10-19, valgt av produkteier etter skisser:

- **Case uten ny byggekloss (#1110).** Et case er en situasjon og ett–tre «sjekk deg selv», der hvert
  alternativ kan ha en **følge** (en innrykket linje under det). Saker som deler seg etter valget er
  bevisst utelatt: krevende å skrive og kontrollere, og bare 1 % av det som lages i H5P. Uten følger er
  HTML-en uendret. Følge: en innrykket linje rett under det siste alternativet, som før var en del av
  forklaringen, er nå følgen til det alternativet (vises bare når det velges). Skillet har alltid
  skrevet forklaringen etter en blank linje.
- **Finn parene med klikk, ikke dra (#1107).** Dra kolliderer med rulling på telefon og trenger uansett
  en klikkvariant for tastatur og skjermleser; Duolingo bruker selv trykk. Ingen tidtaker. Forklaringene
  stokkes, aldri i sin egen rekkefølge. Lista med par står for skjermlesere, som for repetisjonskortene.
- **«Finn parene» bare i seksjoner**, på linje med steg, skriv selv og repetisjonskort: samme
  begrunnelse som produkteiers avgjørelse 2026-10-20 (øvelser hører til seksjonen før modulen).

## «Fullføring per modul» teller personer, siste forsøk (2026-10-19)

Produkteier: «Endre til telling per person», etter å ha sett seg selv telt både som bestått og ikke
bestått i samme modul. Hver deltaker telles én gang per modul, med det SISTE forsøket (ikke det beste
eller det første). En som strøk og venter på sensor etter et nytt forsøk, står derfor under «under
vurdering», ikke «ikke bestått». Alle forsøk vises i en egen kolonne «Forsøk». Feltnavnene i API og
CSV (`totalSubmissions` osv.) er beholdt for ikke å brekke eksporter; betydningen er nå personer.

**Erstattet 2026-11-24 (#1192 punkt 1):** personer telles fortsatt én gang, men utfallet er ståstedet: en gjeldende bestått står
uansett hva senere forsøk ga, og et pass bare på en eldre hovedversjon er «Må ta ny versjon». Siste forsøk avgjør bare når det
ikke finnes et gjeldende pass. Se «Fire avgjørelser fra kompleksitetsskanningen».

## Steg for steg, skriv selv og repetisjonskort (#1075, #1076, #1078): rammer i teksten (2026-10-19)

Produkteier godkjente skissen («Ser fint ut»): alle tre er rammer i seksjonsteksten, som «tenk først»
og «sjekk deg selv» — `:::steg Tittel`, `:::skriv Oppgaven`, `:::repetisjon` (engelsk: `:::steps`,
`:::write`, `:::flashcards`). Ingen migrasjon, ingen egne felt.

- **Ingen egen forfattereditor.** Sakene ba om en editor for å legge til, flytte og slette steg og
  kort. Forfatteren redigerer teksten, som for de andre rammene; seksjonseditorens hjelp viser
  formen. Avviket er bevisst: én måte å skrive blokker på, og oversetter, eksport/import og skillet
  virker uten egne spor.
- **`:::repetisjon`, ikke `:::kort`.** «Kort» er allerede kort ved siden av hverandre (#1079), i bruk i
  prod.
- **Én regel for elementene:** i `:::kort`, `:::steg` og `:::repetisjon` begynner en overskrift et nytt
  element (`###` i malen; nivået spiller ingen rolle, som for kortene fra før). Én hjelper i
  `contentBlocks.ts`. Minst to steg eller kort; ellers er det ingen blokk, og teksten står som den er.
- **Skriv selv: teksten lagres bare i nettleserfanen** (sessionStorage), aldri på tjeneren, og avkrysningen
  lagres ikke. sessionStorage, ikke localStorage (QA-porten 2.96.0): teksten overlever en omlasting, som
  saken ba om, men forsvinner når fanen lukkes — neste bruker av en delt PC skal ikke finne den.
  Nøkkelen er `a2.skriv.` + 16 tegn av en SHA-256 av oppgaven og eksempelsvaret, laget av
  tjeneren. Ikke seksjonen eller adressen: leseren har samme adresse for alle seksjoner, og tegningen
  vet ikke hvilken seksjon den står i. Oppgave + eksempelsvar skiller to seksjoner med samme generelle
  oppgavetekst, og hvert språk får sin egen tekst. Sjekklista er ikke med, så et nytt sjekkpunkt ikke
  sletter det deltakeren skrev. To helt like øvelser deler tekst — godtatt, det er samme øvelse.
- **Repetisjonskort: ingenting lagres.** «Øv mer»-kortene tas igjen fra sluttskjermen («Øv på de N
  igjen»), som i skissen. «Du kunne X av Y» teller kortene deltakeren sist svarte «Kunne det» på.
- **Skjermlesere:** stegene er én nummerert liste uten skript; med skript ett steg av gangen, og
  «Steg 2 av 4» med stegets tittel kunngjøres (aria-live). Kortene står som en definisjonsliste
  (begrep/forklaring i par), som skjermleseren leser også når øvingen vises; lista er bare skjult for
  øyet.
- Tittel på åpningslinja er valgfri for steg og repetisjonskort; oppgaven er påkrevd for skriv selv
  (den er etiketten til tekstfeltet), og eksempelsvaret kan ikke være tomt. Sjekklista er `- [ ]`-linjene
  helt til slutt, så eksempelsvaret selv kan ha lister.

## Øvelsene bare i seksjoner, ikke i modulens oppgavetekst (2026-10-20)

Produkteier avgjorde QA-portens funn 2 fra 2.96.0: steg for steg, skriv selv og repetisjonskort skal
ikke tegnes i modulens oppgavetekst. Der skal de stå som vanlig tekst — samme oppførsel som en ugyldig
ramme. Oppgaveteksten er det deltakeren svarer på: et «skriv selv»-felt rett over det ekte svarfeltet
fikk deltakeren til å skrive svaret på feil sted (det sendes ikke inn), og eksempelsvaret var en fasit
til selve oppgaven. «Tenk først», «sjekk deg selv», kort, prompt-boks og uthevet boks tegnes som før
2.96.0. Avgjørelsen tas på tjeneren ved tegning (`ContentBlockVariant` i `contentBlocks.ts`, variant
`moduleText`), ikke i CSS eller klienten, så ingen leser kan avvike. Det gjelder også veiledningen og
det forventede innholdet, som tegnes av samme funksjon.

## Oversetteren kontrollerer rammene (#1109): én tabell, delt med skillet (2026-10-20)

Plattformens oversetter ba modellen la rammene stå, men kontrollerte ingenting etterpå. Nå sammenlignes
oversettelsen med kilden før svaret går til forfatteren. Valgene som kunne vært tatt annerledes:

- **Én regeltabell, i skillets mappe, som plattformen importerer.** `FRAME_KINDS` i
  `skills/a2-authoring-api/scripts/frame-structure.mjs`, lest av skillets språkkontroll og av tjeneren
  (`#frame-structure` i `imports` i package.json, så samme sti virker fra `src/` under test og fra `dist/`
  i drift; utrullingspakken er hele repoet). Alternativet var en TypeScript-kopi holdt lik skillets med
  en test, slik `ASSET_LAYOUTS` er. Det ble ikke valgt fordi nye rammer kommer nå (#1107, #1110): to
  tabeller betyr to oppføringer per ny ramme, og den som glemmes er den som ikke kontrolleres. Skillet må
  være selvstendig (zip-fila kjøres i ChatGPT), så tabellen bor der og kan ikke bruke marked.
- **Tjeneren teller det den selv tegner.** Formen (fasitmønster, antall steg, kort og sjekkpunkter) leses
  fra markdown med tabellen; overskriftene telles av marked (`countTopLevelHeadings`, samme som
  `countItems` i contentBlocks.ts), ikke linje for linje som skillet gjør. I tillegg sammenlignes antallet
  rammer av hver type i HTML-en `renderSectionBlocks` lager: en oversettelse som fjerner den blanke linja
  over `:::sjekk`, har samme form, men rammen tegnes ikke (alternativene blir en del av lista over).
- **Avvik forkaster språket; ingen ny runde mot modellen.** Svaret er 422 `translation_structure_changed`,
  og klientene behandler språket som ikke oversatt, slik en feilet oversettelse alltid er behandlet
  (#905/#982): ingenting lagres for det, og forfatteren får beskjed. En automatisk ny runde med en
  påminnelse i prompten ville økt sjansen for at det gikk, men endrer oversetterens prompt, og en ny
  runde koster tid i hvert språk. Forfatteren kan trykke «Oversett» igjen.
- **Alle rammetyper i alle felt.** Også i modulens oppgavetekst, der steg, skriv selv og repetisjonskort
  ikke tegnes (2.96.1), i det skjulte forventede innholdet, og i kursets tittel og beskrivelse. En
  overskrift som forsvant, er tapt innhold selv der den ikke tegnes som et steg, og det er samme
  oversetter.
- **Seksjonseditoren: språket som ble avvist, står urørt.** De andre språkene oversettes som før, og
  forfatteren får vite hvilket språk som ikke ble oversatt og hvorfor. Tidligere stoppet enhver feil hele
  oversettelsen.
- **Stubben (lokalt uten KI) setter merket `[nb]` på en egen linje** i stedet for foran teksten. Foran en
  tekst som begynner med en ramme, gjorde merket åpningslinja til vanlig tekst, og kontrollen ville stoppet
  hver lokale oversettelse av en slik seksjon.

## Tema i «Mine kurs» (2.102.0, 2026-10-25)

Produkteier valgte navnet «Tema», at et kurs kan stå under flere tema, at bare administrator endrer
lista, og at lista står alfabetisk. Valgene som kunne vært tatt annerledes:

- **Et kurs med flere tema står flere ganger i «Mine kurs».** Alternativet var ett hovedtema per kurs.
  Det ville krevd et valg til i kurset og mer å forklare. Bare den første forekomsten har kursinnholdet;
  et klikk på en kopi åpner den.
- **Kurs uten tema står sist, under «Andre kurs».** Har ingen av deltakerens kurs et tema, vises verken
  valget eller overskriften — én gruppe sier ingenting.
- **Valget mellom tema og alfabetisk huskes i nettleseren** (localStorage), ikke på brukeren. Det følger
  ikke med til en annen maskin. Mer var ikke bedt om, og det krever ingen ny lagring på tjeneren.
- **«Alfabetisk» følger #1093:** et kurs med satt plassering står fortsatt først. Den samme rekkefølgen
  gjelder innad i hvert tema.
- **Alle som kan redigere kurset, kan velge tema for det.** Bare selve temalista er administratorens.
- **Tema er ikke med i eksportfila.** Temaene hører til plattformen, ikke til kurset; et kurs importert
  i et annet miljø ville pekt på tema som ikke finnes der. En oppdatering fra fil lar kursets tema stå.
- **Automatisk oversettelse fyller bare tomme felt** og bruker title-oversetteren fra #894. Et språk som
  feiler, står tomt (#892), aldri med bokmålsteksten.

## Identitet kobles aldri på e-post (#1114, 2026-10-25)

Produkteier: «e-postadresser skal ikke kobles. Det er grunnleggende, og med et firma av vår størrelse er
det på ingen måte nødvendig med gjenbruk.» Gjelder innloggingen (#386) og synkroniseringen av brukere
(Entra og fil). En bruker med samme e-post og en annen Entra-ID er en konflikt som administrator ser,
aldri en kobling. Det finnes ingen innstilling for det.

- **Konflikten løses ikke automatisk.** Ikke ved å lage en ny bruker heller: e-posten er unik, og en ny
  bruker med en endret adresse ville skjult at det fantes to. Administrator rydder i Entra eller ber om
  en kobling.
- **En pseudonymisert bruker røres ikke av synkroniseringen,** også når personen fortsatt finnes i
  katalogen. Den telles uten navn eller e-post.

### «Sett i riktig rekkefølge»: 3–6 elementer, KI bare der kilden har en rekkefølge (#1077, 2026-10-25)

Produkteier valgte anbefalingen på alle tre: KI lager høyst én per test, og bare der kilden beskriver steg
i en bestemt rekkefølge — ingen tilfeldig plan som for «velg alle», fordi en påtvunget rekkefølge blir
kunstig. Finner KI ingen, sier den fra. 3–6 elementer (færre er gjetting, flere blir tungt på telefon).
Revisjon beholder typen med mindre forfatteren ber om det generelt. Elementene utleveres alltid stokket og
aldri i riktig rekkefølge. Status: avklart. Se `doc/DESIGN_1077.md`.


## Kursbevis for et begrenset kurs krever at personen er tildelt kurset (2026-11-05)

Produkteier: en deltaker skal ikke få kursbevis for et RESTRICTED kurs hen ikke er tildelt, heller ikke når modulen er bestått
gjennom et åpent kurs. Kravet til kursbevis sjekker ikke synlighet i dag, og den kan altså gi bevis for et kurs personen aldri
kunne åpne. På en kopi av prod 2026-11-05 hadde ingen fått et slikt bevis: ett begrenset kurs, to kursbevis, begge tildelt.

Status (produkteier 2026-11-06): ikke bygget, og det lages ingen sak. Problemet er for lite til å prioriteres. Tas opp igjen hvis det faktisk
skjer.

## KI-erklæringen sier hva den gjør, før deltakeren leverer (2026-11-05)

En deltaker meldte: «Jeg føler meg lurt». Merkelappen sa «Påvirker ikke karakteren», men «KI skrev det meste» og «Lever likevel» sender
besvarelsen til sensor (#475), og det sto først etter innlevering. Produkteier valgte å beholde regelen og si den på forhånd: «Påvirker ikke
poengene dine», «En sensor leser da besvarelsen» på valget, og en setning i dialogen, begge der regelen er aktiv for modulen. Alternativet var å fjerne regelen. Status: gjort i 2.134.1.

## Bare kursets eier velger hovedversjon for kurset (2026-11-06)

Produkteier: «Kun kursets eier skal kunne velge hovedversjon av et kurs.» En hovedversjon krever nytt forsøk og sender e-post til kursets deltakere. Planen
for #934 lot den som eier en modul svare for hvert kurs modulen ligger i. Administrator kan fortsatt velge for alle kurs, som ellers. Moduleieren kan gi
modulen hovedversjon, og kurs med andre eiere får da mindre versjon. Kursene står fortsatt i lista, siden deling mellom fagansvarlige er ønsket (2026-09-07).
Status: gjort i 2.137.0. Hvordan en kurseier skal kunne kreve nytt forsøk etterpå, er ikke avgjort: `doc/DESIGN_934.md`, mangel 63.

## Lenker i e-post, og adresser i tekst fra andre (2026-11-06)

Compliance godkjente lenker i e-post 2026-11-06. Lenken er en knapp med adressen synlig under, og inneholder bare en id, aldri innlogging. Innstillingen `PUBLIC_APP_BASE_URL` slår dem på, og #1143 kan bytte adresse uten kodeendring.

Adresser i tekst fra forfattere og deltakere blir ufarlige (`github[.]com`) i stedet for å stoppe e-posten. Den eneste lenken i en e-post skal være vår egen, så en mottaker kan stole på den. En e-post som ikke kom fram fordi en kurstittel nevnte en adresse, var verre enn en adresse med klammer.

Kjente mangler, godtatt fordi plattformen er intern:
- En eier av et begrenset kurs som ikke har kurset i «Mine kurs», får en beskjed i stedet for tråden når lenken i en diskusjons-e-post åpnes. (Ikke lenger godtatt fra 27.12.2026: rettet i 2.233.0, #1216.)
- Ligger en modul i flere kurs, velger lenken det som krever nytt forsøk, ellers det første. E-posten vet ikke hvilket kurs svaret kom fra.
- De siste «modulen er revidert»-radene i køen går som ren tekst, uten bilde og lenke.
- Lenken til en modul henter kursene etter tur for å finne modulen. En deltaker med svært mange kurs kan nå grensen på 120 kall i minuttet og få beskjeden om at modulen ikke finnes, selv om den gjør det.
- Et domene uten `http` og `www`, med stor bokstav (`Github.com`, `EVIL.COM`), står urørt og kan bli en lenke i Outlook. Det kan ikke skilles fra `ASP.NET` og `Node.js` uten en liste over toppdomener.
- Lenken til en modul som ikke finnes i kursene, viser en beskjed. Det gjelder også en frittstående modul i miljøer med `PARTICIPANT_COURSE_ONLY=false`.
- Er modulen arkivert eller avpublisert etter at e-posten gikk, åpner lenken bare kurset, uten forklaring.

Heller for få e-poster enn for mange (produkteier, 2026-11-07): mange e-poster oppfattes som mas og støy. Endres fristen på et tildelt kurs, får ikke klassen e-post. Tildeles et kurs mens det er upublisert, går det ingen e-post når det publiseres, og heller ikke om det tildeles på nytt.

## Arkiverte klasser: kurs bare når de er påbegynt, og ingen nye deltakere eller kurs (2026-11-08)

Produkteier: «Kurs fra arkiverte klasser som ikke er fullført eller påbegynt bør ikke vises i Mine kurs. Man bør ikke kunne legge
til folk i en arkivert klasse.» Og: heller ikke tildele kurs til en arkivert klasse.

- **Et kurs deltakeren bare har fra arkiverte klasser, er borte** fra «Mine kurs», `/enrollments`, kursdetaljen og direkte adresse,
  seksjonene, modulgaten og diskusjonene, med mindre det er påbegynt eller fullført. Fra en aktiv klasse, som OPEN-kurs eller som
  individuell tildeling vises det som før. Regelen står ett sted: `getClassAssignedCourseDueDates` (`classService.ts`).
- **«Påbegynt eller fullført»** er minst én av: en lest seksjon i kurset, en innlevering på en modul i kurset (uansett status; en
  bestått krever en innlevering), et kursbevis for kurset (uansett versjon), eller deltakelse i kursets diskusjoner (skrevet en
  tråd eller et svar, eller følger en tråd). Det siste kom fra QA-porten: svarvarslene går til alle som følger tråden, og uten det
  kunne en deltaker mistet kurset og likevel fått e-post med lenke til en side som svarer 404. Med vilje litt videre enn kursdetaljens telling:
  en lesing teller også når seksjonen er endret i en senere hovedversjon, og en innlevering også når modulen er arkivert. Det
  deltakeren har gjort, skal ikke forsvinne. (`findStartedOrCompletedCourseIds`.)
- **Fristen** regnes som før, den tidligste over alle klassene som gir kurset, også arkiverte. **Erstattet 2026-11-24 (#1192
  punkt 3):** en arkivert klasse gir ikke frist lenger.
- **En arkivert klasse tar ikke imot deltakere eller kurs:** `400 class_archived`. Å fjerne en deltaker eller et kurs går. Etter
  «Gjenopprett» går alt igjen. Påminnelsene, kullstatus og kursrapportens publikum hoppet alt over arkiverte klasser.
- **Kjent mangel til #1142:** e-posten om et nytt kurs i klassen sendes etter transaksjonen. Arkiveres klassen i sekundene mellom
  tildelingen og sendingen, kan e-posten gå likevel. #1142 erstatter denne e-posten med en jobb som leser regelen rett før sending.
  Lukket i 2.147.0 (under).

## E-post om nye kurs: én samlet e-post, laget av en jobb (#1142, 2026-11-09)

Saken: en deltaker som får flere kurs på kort tid, fikk én e-post per kurs, og noen veier inn ga ingen e-post. Fra 2.147.0
får deltakeren én e-post om alle nye kurs, et kvarter etter siste endring. Planen med begrunnelser står i
`doc/design/PLAN_1142.md`; flatene i `doc/FEATURE_SURFACE_MAP.md`, punkt 30.

- **Radene lages av en jobb i workeren, ikke av handlingene.** Hvert minutt spør jobben hvem som har et kurs fra en vanlig
  klasse uten å ha fått beskjed om det. Da gir alle veier inn e-post — nytt medlem, tildeling, de tre publiseringsveiene,
  gjenopprettet klasse og en person som blir aktiv igjen — også veier ingen har tenkt på, og ingen handling trenger nye
  låser. Én rad per person og kurs: finnes raden, kommer det aldri en ny e-post om samme kurs. Et kurs tildelt mens det er
  upublisert, gir altså e-post når det publiseres; det erstatter linja om det under «Lenker i e-post» (2026-11-07).
- **Arkiverte klasser gir ingen e-post** (produkteier 2026-11-08). Et kurs deltakeren bare har fra en arkivert klasse, står
  ikke i «Mine kurs» med mindre det er påbegynt, og da er det ikke nytt.
- **Fullførte og påbegynte kurs gir ingen e-post** (produkteier 2026-11-08 og QA-porten 2026-11-09). Kursbevis for hvilken
  som helst hovedversjon teller (endret i #1146, under). Påbegynt er det samme som for arkiverte klasser: lest seksjon, innlevering eller deltakelse
  i kursets diskusjoner. «Du har fått et nytt kurs» om noe deltakeren alt er i gang med, er feil.
- **Et `OPEN`-kurs som tildeles en klasse, gir e-post** (2026-11-09). Tildelingen gir frist og gjør kurset til en del av
  klassen; den gamle e-posten ble også sendt for slike kurs.
- **Ingen nødbryter** (produkteier 2026-11-08, spørsmål 3). `PARTICIPANT_NOTIFICATION_CHANNEL=disabled` på workeren stopper
  denne og all annen e-post, eller tilbakerulling.
- **Én lenke, til «Mine kurs»,** ikke én per kurs: e-posten kan nevne flere kurs. **Nevner den bare ett kurs, går knappen
  rett til kurset** («Åpne kurset»), og siste setning sier «åpne kurset under Mine kurs» (produkteier 2026-11-09, etter
  stage-testen av 2.147.0; 2.148.0).
- **Ved utrulling** får alt folk har fra før, raden `baseline`, så ingen får e-post om gamle kurs. Den gamle e-posten per kurs
  er fjernet i samme versjon.
- **Prod → stage-kopi:** ventende e-post i kopien nøytraliseres med `npm run stage-copy:neutralize-email` før stage startes.
  Skriptet nekter alltid en database som ser ut som prod, og krever bekreftelse (`CONFIRM_STAGE_COPY`).

Kjente mangler, godtatt fordi plattformen er intern og utrullinger skjer om kvelden:
1. **Dobbel e-post ved utrulling og tilbakerulling.** Et kurs tildelt mens en tilbakerullet versjon (2.146.0 eller eldre)
   kjørte, gir den gamle e-posten da og den nye når det rulles fram igjen. Det samme for et kurs tildelt i minuttene under
   utrulling der ny worker og gammel app går samtidig.
2. **Et kurs som har vært ute, ble avpublisert og *så* tildelt en klasse,** får `baseline` ved utrullingen. Medlemmene får
   ingen e-post når det publiseres igjen.

**Endret i #1146 (produkteier 2026-11-10, `doc/design/PLAN_1146.md`):**
- **Et kurs som legges til en klasse, gir e-post, også om det har ligget der før.** Det samme gjelder et medlem som fjernes og
  legges til igjen. Kjennetegnet er at alle åpne veier til kurset (klasse, medlemskap, tildeling) er nyere enn forrige varsel
  (`settledAt`). Linja over, «finnes raden, kommer det aldri en ny e-post om samme kurs», gjelder ikke lenger.
- **Har personen kurset fra en annen klasse,** går det ingen e-post når kurset legges til en klasse til. Kurset forsvant aldri.
- **En ny frist er fortsatt ikke et nytt kurs.** *Presisert 2026-11-24 (#1192 punkt 2, svar C):* en ren fristendring gir fortsatt
  ingen e-post, men for den som har et eldre kursbevis gjør en frist satt etter den nye hovedversjonen kurset utestående igjen
  (Status, påminnelsene, den ukentlige e-posten, kursrapporten).
- **Kursbevis på kursets hovedversjon** gir fortsatt ingen e-post. **Kursbevis på en eldre hovedversjon** gir e-post, men bare
  når kurset er lagt til (eller medlemmet lagt inn) etter den nye hovedversjonen. Ellers ville hver ny hovedversjon gitt
  «nytt kurs» i tillegg til e-posten fra #934. Påbegynt teller bare for den som ikke har kursbevis. *Endret 2026-11-24 (#1192
  punkt 2, svar C):* og bare når tildelingen har en frist satt etter den nye hovedversjonen; e-posten sier da «ny versjon av et
  kurs du har fullført».

## Kursbevis for kurs tatt utenfor plattformen (#1145, 2026-11-09/10)

Produkteier: en del deltakere har tatt repetisjonskursene utenfor plattformen (Excel-arket «Kurs og sertifisering»). De skal ha
kursbevis på plattformen. Plan og gjennomgang: `doc/design/PLAN_1145.md`.

- **Merket, ikke forkledd.** Beviset får `source = "external"` og vises som «Tatt utenfor plattformen» der et bevis vises (profilen,
  kursbeviset som «Status», kursrapporten ved statusen og i fila). Det har **ingen dato**: API-et sender `completedAt: null`.
- **Datoen står åpen** (produkteier). `completedAt` i databasen er registreringen, fordi feltet ikke kan være tomt uten å røre
  alle lesere. Det vises aldri som fullføringsdato. I kursrapporten telles beviset som fullført **uavhengig av datovinduet**, så
  det ikke faller inn eller ut av en periode etter når det ble registrert.
- **Ingen aktivitet.** Et registrert bevis teller ikke i «Aktivitet», i ukene på profilen eller i båtens humør. Totalen «kurs
  fullført» på profilen teller det, så den sier det samme som «Beståtte kurs».
- **Bare administrator**, gjennom ett endepunkt med prøvekjøring som standard og revisjon per bevis. Ingen flate i admin: jobben
  gjøres noen få ganger med skriptet `scripts/maintenance/registerExternalCompletions.mjs` (driftsboka).
- **Navn matches bare eksakt.** Brukersøket er delstreng; skriptet godtar bare likt navn og legger resten på en liste.
  Produkteier godkjenner navn → e-post før skrivingen, og skrivingen bruker de godkjente id-ene uten nytt søk.
- **Et ekte bevis går foran.** Fullfører deltakeren senere på plattformen, blir det registrerte beviset et vanlig bevis (samme
  `certificateId`, dato og snapshot fra målingen). Har deltakeren allerede bevis for kurset (også en eldre hovedversjon) eller for
  et kurs med samme tittel, registreres ingenting.
- **Modul 6 og 7 håndteres ikke** (produkteier): på plattformen er det de vanlige kursene, ikke repetisjonskurs.

Kjente mangler: neste repetisjon regnes fra registreringen. Ruller man tilbake etter første skriving i prod, viser gammel kode
registrerte bevis **med registreringsdagen som fullføringsdato** (profilen, kursbeviset, rapporten) og som aktivitet. Etter første
registrering i prod rettes feil derfor framover, med en ny versjon, ikke ved tilbakerulling.

## Kurset bestemmer hva deltakerne ser (#1140, 2026-11-11)

Produkteier, etter en kveld med fem utkast (`doc/DESIGN_1140.md`). Delt innhold er sjeldent i dag, så dette er ikke valgt for
tilfellet, men for mønsteret: «et konsistent grunnlag med noen gjennomgående mønstre, som på sikt begrenser kompleksitet».

- **Det deltakerne ser i et kurs, endres bare når noen publiserer kurset.** Et publisert kurs får et utkast; «Lagre» skriver
  dit, «Publiser» sender det ut. Utkastet omfatter alt i kursskjemaet. Opplasting av kursfil og skillet skriver til utkastet.
- **Hvert kurs står på sin hovedversjon av hver modul.** En rettelse (mindre versjon) går til kursene på den hovedversjonen.
  En ny hovedversjon endrer ingen kurs; eieren tar den i bruk når kurset publiseres. Kopier («bytt med egen kopi», 2026-10-12)
  og «ny versjon av samme modul for alle» ble begge vurdert og forkastet.
- **Kurset modulen åpnes fra, bestemmer versjonen deltakeren får.** Første avgjørelse var «den høyeste blant kursene deltakeren
  har»; den ble reserven for når kurset ikke er kjent. Grunnen: alle har tilgang til åpne kurs, så den høyeste ville i praksis
  alltid vært den nyeste noen hadde tatt i bruk.
- **En bestått teller i hvert kurs etter kravet der** (terskelen fra #934), uansett hvilket kurs modulen ble åpnet fra.
- **Eldre hovedversjoner fryses:** ingen rettelser i en gammel linje når en nyere finnes. Modulen har én rett historie.
- **En kurseier kan lage ny hovedversjon av en modul hen ikke eier,** for sitt kurs. Eierne av modulen og av andre kurs med
  modulen får beskjed på e-post og i kursbyggeren. (E-posten er fjernet, #1204, avgjort 2026-12-21; merket står.)
- **Seksjoner tas til slutt,** som egen etappe, og virker som før til da.
- **Prøven på at dette forenkler** er lista over det som fjernes (designnotatet, «Dette fjernes»). Blir den kort, er det et lag
  til, og da skal det ikke bygges.

Bygges i etapper. Etappe 1 (2.154.0) gir bare feltet og regelen; ingen kurs kan låse en hovedversjon før etappe 3.

### Utkastet til et kurs (#1140 etappe 2, 2026-11-12)

Valg i byggingen der et annet ville vært like forsvarlig (`doc/design/PLAN_1140_E2.md`):

- **Et kurs med utkast er låst for alt annet som skriver feltene eller lista.** Alternativet var å la importen og API-et skrive
  i den publiserte utgaven ved siden av utkastet og flette ved publisering. Valgt bort: da finnes to sannheter om kurset, og
  publiseringen av utkastet måtte avgjøre hvem som vinner. Nå avvises den andre skriveren, og forfatteren publiserer eller
  forkaster først.
- **Med bryteren på kan et publisert kurs ikke lagres direkte, heller ikke uten utkast.** Ellers kunne en fane fra før
  utrullingen gå utenom utkastet. Kursimporten var unntatt til etappe 4; fra 2.214.0 skriver den til utkastet («Oppdater dette kurset»), og unntaket er borte.
- **Utkastet lagrer det skjemaet sendte, ikke en kopi av hele kurset.** Et felt som ikke er sendt, betyr «som publisert»,
  slik `PUT …/content` tolker det. Følgen: endres det feltet i den publiserte utgaven mens utkastet finnes, følger utkastet
  med. Låsen stenger for skjemaet, API-et og importen. To veier går utenom den: sletting av et tema (kurset mister det) og
  vedlikeholdsskriptet for titler. Med bryteren av stenger ingenting.
- **Alle forfattere kan lese et utkast; bare kursets eiere kan lagre og forkaste det.** Samme linje som kursdetaljen
  (produkteier 2026-09-07: størst mulig deling).
- **Forkast virker alltid,** også med bryteren av og for et kurs som er avpublisert eller arkivert. Et utkast skal aldri bli
  stående uten en vei ut. Men den som forkaster, må ha sett det som forkastes: forkastingen krever utkastets id og teller,
  og avvises hvis en annen har lagret siden (2.156.0, etter QA-porten).
- **Publiseringen av utkastet er den vanlige lagringen, pluss sletting av utkastet, i én transaksjon.** Versjon, krav og
  e-post avgjøres av samme kode som ved direkte lagring. Alternativet var en egen publiseringsvei for utkast; den ville
  gitt to steder som avgjør versjonen.
- **Et utkast på utdatert grunnlag kan bare forkastes.** Er kurset lagret etter at utkastet ble laget (mulig bare når
  bryteren har vært av), flettes ingenting: forfatteren forkaster og gjør endringene på nytt. (Falt bort med bryteren,
  se under.)

### Ingen bryter, og mest mulig likt moduler (#1140 etappe 2, produkteier 2026-11-12)

Da kursbyggeren skulle bygges, svarte produkteier på fire spørsmål (skissen: «Kursbygger med utkast»):

- **Utkast for kurs er alltid på.** «Trenger vi å slå dette av og på? Er det ikke enklere at det standard er på? Vi har
  ingen bryter for lignende funksjonalitet for moduler.» Bryteren `course_drafts` fra skive 2a og 2b er fjernet, og med
  den reglene som bare fantes på grunn av den: «utkast finnes, men bryteren er av», utdaterte utkast, og avvisningen av
  direkte lagring. Følgene er godtatt: ingen av-knapp i prod (en feil rettes med ny utrulling eller tilbakerulling), og
  etappe 2 går til prod før etappe 3, så et kurs med både utkast og nye versjoner av innholdet har to knapper til da.
  Dette erstatter «bryteren står av i prod til etappe 3 er ferdig» fra planlesingen.
- **Samme uttrykk som moduler:** «Publisert» pluss brikken «Nyere utkast». Ikke et eget merke for kurs.
- **«Publiser utkastet» viser ikke hva som endres.** Moduler har ingen slik visning, og prinsippet er mest mulig likt.
  Knappen publiserer direkte; er innholdet endret og noen har kursbevis, kommer dialogen som finnes fra før («Hva slags
  endring er dette?»), som alt sier hvor mye som er lagt til, tatt ut og flyttet.
- **«Avbryt» og «Forkast utkast» er to knapper.** «Avbryt» tar bort det som er skrevet siden siste lagring; «Forkast
  utkast» sletter det lagrede utkastet etter en bekreftelse.
- **Et publisert kurs uten utkast kan fortsatt lagres direkte gjennom API-et** (min avgjørelse i byggingen). Kursbyggeren
  gjør det ikke; den lagrer til utkastet. Å nekte det på serveren ville ikke beskyttet noe: uten utkast er en direkte
  lagring det samme som i dag, og med utkast stopper låsen den. Rutene ryddes i etappe 3.
- **Sammenslåingen av «Publiser utkastet» og «Publiser nye versjoner» er flyttet til etappe 3** (fra planlesingen, står
  fortsatt). Bygd nå måtte den stå på maskineriet med ett svar per kurs, som etappe 3 fjerner. Til da er det to knapper.
  Den opprinnelige følgen, «bryteren står derfor av i prod til etappe 3 er ferdig», gjelder ikke lenger.
- **Utkastet omfatter også innstillingene** (synlighet, plassering, tema, diskusjon), som produkteier avgjorde 2026-11-11
  («Alt»). Følgen: en innstilling som endres på et publisert kurs, virker først når utkastet publiseres. Den som vil
  begrense synligheten raskt, må publisere utkastet, eller forkaste et som ligger der fra før.
- **Et upublisert element stopper publiseringen bare når det er NYTT i utkastet.** Et element som alt står i det
  publiserte kurset, slipper gjennom selv om det ikke er publisert (kursimporten kan legge en ny seksjon inn som utkast).
  Det er tilstanden kurset alt har, og utkastet gjør den ikke verre. Uten dette ville et slikt kurs ikke fått publisert
  noe utkast (QA-porten, skive 2c). **For seksjoner erstattet 2026-11-24 (#1192 punkt 4):** en upublisert seksjon stopper
  ikke publiseringen lenger; den er skjult for deltakerne. Regelen gjelder fortsatt for moduler.

## Arkiverte kurs teller ikke som bruk (#1149, 2026-11-13)

Produkteier 13.11.2026 (samlesak #1148, etappe 1). En modul eller seksjon er «i bruk» når den ligger i et **aktivt** kurs: et
kurs som ikke er arkivert, publisert eller utkast. Et arkivert kurs teller ikke.

- **Det som vises:** «Brukt i kurs», kursfilteret og popoveren i seksjonslista og modulbiblioteket, og tallet i temalista,
  teller bare aktive kurs.
- **Avpublisering og arkivering** av en modul eller seksjon stoppes bare av aktive kurs. Før stoppet også et arkivert kurs
  dem, og innhold i et pensjonert kurs kunne ikke ryddes uten å gjenopprette kurset først.
- **Sletting er unntatt: alle kurs teller, også arkiverte.** Det er ikke et valg, men databasen: `CourseItem` peker på
  modul og seksjon med `onDelete: Restrict`, så raden i det arkiverte kurset holder elementet til kurset selv er borte.
  Svaret sier hvilke av kursene som er arkiverte (`content_in_archived_course`), for forfatteren kan ikke «fjerne elementet
  fra kurset» uten å gjenopprette det først. Det samme gjelder kaskadeslettingens «delt med andre kurs» og masseryddingen av
  upubliserte moduler. Sletting av innhold i arkiverte kurs kommer i #1152, der kurset og innholdet slettes samlet.
- **Gjenopprettes et arkivert kurs** med et element som er arkivert i mellomtiden, lander kurset som utkast, og
  publiseringen stoppes av `item_archived` til elementet er gjenopprettet eller tatt ut. Ingen ny regel; den fantes.
- **Uendret, med vilje:** hvilke kurs en ny modul- eller seksjonsversjon gjelder i (#934: `findModulePlacements`,
  `findAffectedCourses`) teller fortsatt arkiverte kurs — de har kursbevis, og skal ha riktig versjon når de gjenopprettes.
  Deltakersiden filtrerte alt på publisert og ikke arkivert.

**Håndheves:** `src/modules/course/contentLifecycle.ts` — de to svarene har hvert sitt navn (`findActiveCoursesContaining…`,
`findAllCoursesContaining…`), og det finnes ingen funksjon uten «Active» eller «All». `test/content-in-use-guard.test.js`
nekter en ny leser av koblingen mellom kurs og element som ikke står oppført med en grunn.
**Sak:** #1149 · **Dato:** 2026-11-13 · **Status:** avklart

## Arkivering ser utkastene, og «midt i» er «I gang» i «Mine kurs» (#1150 skive 2a-1, 2026-11-13)

Planen (`doc/design/PLAN_1148_ARKIVERING_OG_SLETTING.md`, etappe 2) sa hva; dette er valgene som ikke sto der.

- **Et utkast som ikke kan leses, legger ikke til bruk.** Et lagret utkast (#1140) som ikke passer skjemaet lenger
  (`course_draft_unreadable`), regnes som «som publisert» av regelen «brukes andre steder». Det kan verken vises eller
  publiseres, bare forkastes, så ingenting i det kan nå deltakerne. Å la det holde elementer igjen ville stoppet forfatteren
  på et utkast ingen kan åpne.
- **Egen feilkode når et utkast stopper arkivering for hånd: `content_in_course_draft`.** Teksten til `content_in_use` ber
  forfatteren fjerne elementet fra kursene eller avpublisere dem, og ingen av delene hjelper mot et utkast. En plassholder til
  i `content_in_use` gikk ikke: klientens tekst blir ugyldig når en plassholder står igjen, og de andre avsenderne sender den
  ikke. Uten utkast er svaret `content_in_use` som før.
- **Arkivering for hånd har ikke noe «dette kurset».** Utkastet til ethvert aktivt kurs teller. Forhåndsvisningen av
  kursarkiveringen ser bort fra kursets EGET utkast (det forkastes ved arkiveringen).
- **«Midt i» følger «Mine kurs» (I gang), men spør ikke om kurset er publisert eller om deltakeren ser det.** Ellers ville
  et avpublisert kurs alltid vært uten deltakere midt i, og G3 kunne vært omgått med «Avpubliser» først. Synligheten (OPEN,
  tildeling, klasser fra Entra-grupper) kan heller ikke avgjøres for andre enn den som er logget inn.
- **En innlevering på en delt modul teller i alle kursene modulen ligger i.** En innlevering har ikke noe kurs, og «Mine
  kurs» gjør det samme. Planen så det som en feil i den gamle tellingen; den kan ikke rettes uten å lagre kurset på
  innleveringen. Det telles i den trygge retningen: forfatteren får heller vite om én for mye.
- **Forhåndsvisningen av et arkivert kurs svarer 200 med `archived: true` og tomme lister**, ikke 409. Det er en lesing, og
  en arkivering av et arkivert kurs gjør ingenting med innholdet; en fane som er utdatert, får et svar den kan vise.
- **«Venter på vurdering» er en hviteliste over det som er ferdig:** innleveringer `COMPLETED`, `REJECTED` og `SUPERSEDED`
  (forlatt, vurderes aldri, #951), og anker `RESOLVED`, `REJECTED` og `SUPERSEDED`. Alt annet venter, også en status som
  kommer senere. Bare modulene som er steg i kurset (ikke arkiverte), og bare fra deltakerne som er midt i.

**Håndheves:** `findActiveUsesOfItems`, `findCourseInProgressParticipants` og `countCoursePendingReviews` i
`src/modules/course/contentLifecycle.ts`; `test/content-in-use-guard.test.js`, `test/course-draft-guard.test.js`;
`test/m2-course-archive-preview-1150.test.ts`.
**Sak:** #1150 · **Dato:** 2026-11-13 · **Status:** valgt under byggingen av skive 2a-1; ikke avklart med produkteier

## Kursarkiveringen tar innholdet med seg, og gjenopprettingen setter det tilbake (#1150 skive 2a-2, 2026-11-13)

Planen (`doc/design/PLAN_1148_ARKIVERING_OG_SLETTING.md`, etappe 2) og produkteiers svar sa hva; dette er valgene som ikke sto der.

- **Manglende kursbevis utstedes i arkiveringens egen transaksjon** (QA-porten for 2a-1, funn 1). Med den ene utstedelsesveien
  (`evaluateCourseCompletionLocked`), slik «Mine kurs» ville gjort. Låsene: arkiveringen holder innholdslåsen eksklusivt, som
  stenger ute all annen utstedelse, lesing og innlevering; det som kan komme midt i, er et vedtak (`runLearnerWrite`, bare
  deltakerlåsen). Derfor tas deltakerlåsene for alle det gjelder, sortert, **før noe skrives i revisjonssporet**
  (`lockLearnersInContentWrite`). En deltakerlås tatt etter revisjonssporets lås kunne stått i kø bak et vedtak som selv venter
  på revisjonssporets lås. Funksjonen spør databasen (`pg_locks`) og nekter hvis revisjonssporets lås alt er tatt. Alternativet
  (stoppe arkiveringen til bevisene er utstedt) ble ikke nødvendig.
  **Rettet 2.224.0 (#1203):** revisjonssporet har ingen lås lenger, så begrunnelsen og sjekken mot `pg_locks` er borte.
  Deltakerlåsene tas fortsatt først, sortert, så utstedelsen måler alle under lås.
- **Et kurs som ikke er publisert, utsteder ingen bevis ved arkivering** (#933: «bare hvis kurset er publisert»). Tallet
  `completedWithoutCertificateCount` vises likevel, og `published` sier om de får beviset nå. Gjenopprettes og publiseres kurset,
  får de det når «Mine kurs» åpnes.
- **«Fullført uten kursbevis» er dem «Mine kurs» viser som Fullført uten bevis for nåværende hovedversjon.** Et registrert bevis
  (tatt utenfor plattformen, #1145) for nåværende hovedversjon regnes som bevis, som i tellingen av «midt i».
- **`completedWithoutCertificateCount` er ikke en del av `expected`.** Tallet stopper ingenting, og bevisene er riktige å utstede
  uansett når det endres.
- **`course_has_active_participants` er fortsatt `400`** (en `DomainRuleError`, som før), og kommer før
  `course_archive_needs_confirmation` når begge gjelder. Det er svaret en gammel fane har fått før. De to nye kodene for
  bekreftelsen er `409`.
- **Kursets eget utkast forkastes uten å spørre hvilket utkast fana lastet.** Dialogen har vist at det forkastes (`hasDraft`), og
  arkiveringen ser ikke på innholdet. Hendelsen er `course_draft_discarded` med `reason: "course_archived"`.
- **Modulen settes tilbake gjennom skriverens `publishModuleVersion` (`createAdminContentWriter`, ikke kommandoen i
  `adminContentCommands.ts`) som «mindre»** — ingen port, ingen e-post, ingen varsler, ingen endring i andre kurs. Det er det ene stedet en modulversjon settes live. En versjon som
  har nummer, beholder det. Avviser den (versjonen tilhører en eldre hovedversjon enn den høyeste), lander modulen som utkast med
  `asDraft: "version_missing"`, som når versjonen er borte. Et element som var et utkast da det fulgte kurset inn, lander som
  utkast igjen (`asDraft: "was_unpublished"`). Seksjoner settes tilbake direkte, uten ny versjon av noe kurs: ingenting er endret.
- **Merket nullstilles også av arkivering for hånd og importens arkivering**, ikke bare av gjenopprettingene. Gammel kode kunne
  gjenopprette et element uten å nullstille; et merke som blir stående, ville ellers fått kurset til å ta et håndarkivert element
  tilbake. Sletting av kurset (vanlig og kaskade) nullstiller merket på elementene som pekte på det; elementene blir arkivert.
- **«Ikke arkivert» og «allerede arkivert» for kurs er `400`** (`course_not_archived`, `course_already_archived`), som for seksjoner.
  Før kunne et kurs arkiveres to ganger (ny `archivedAt`), og et kurs som ikke var arkivert, «gjenopprettes» (avpublisert).
- **Svarene er utvidet, ikke byttet:** `POST …/archive` gir `{ course, followed, certificatesIssued, draftDiscarded }` og
  `POST …/restore` `{ course, returns, staysArchived }`. Klienten i dag leser bare `course`.
- **Forhåndsvisningen av gjenopprettingen viser bare elementer som ligger i kurset.** Et element med merket som er tatt ut av kurset,
  står ikke der; gjenopprettingen nullstiller merket, og det blir arkivert.
- **Arkiveringen og gjenopprettingen bor i `src/modules/course/courseArchive.ts`** (flyttet fra `courseCommands.ts`), med 20 sekunder
  arbeidstid i transaksjonen. Utstedelse og ett element om gangen kan ta mer enn standarden på 5; det skjer sjelden.

**Håndheves:** `src/modules/course/courseArchive.ts`, `issueMissingCompletionsBeforeArchive` (`courseCompletionService.ts`),
`lockLearnersInContentWrite` (`db/contentLock.ts`), `discardCourseDraftOnArchive` (`courseDraft.ts`); vaktene i
`test/content-in-use-guard.test.js` og `test/course-draft-guard.test.js`; `test/m2-course-archive-follow-1150.test.ts`.
**Sak:** #1150 · **Dato:** 2026-11-13 · **Status:** valgt under byggingen av skive 2a-2; ikke avklart med produkteier

## Arkivert er urørlig, og slett krever arkivert, på tjeneren (#1151 skive 3a og 3b, 2026-11-13)

Saken og planen (kommentarene i #1151, «Planen etter uavhengig gjennomlesing») sa hva; dette er valgene som ikke sto der.

- **Én vakt, i samlepunktene, etter låsen.** `assertNotArchived` (`src/modules/content/archivedGuard.ts`) leser `archivedAt` på
  transaksjonen som holder innholdslåsen. Finnes ikke raden, sier den ingenting: kallerne har sine egne svar for «finnes ikke».
- **Koder:** `course_archived` (fantes for tildeling, generell tekst nå), `module_archived`, `section_archived` (erstatter
  `section_archived_cannot_publish`; den gamle teksten står for gamle faner), `module_already_archived`, `module_not_archived`,
  `delete_requires_archived` (`details.itemType`). Alle `400`, som de andre domenereglene.
- **Modulpubliseringsporten i ruta svarer som før** (`422 publish_blocked_by_validation` med `item_archived`). Den sjekker før
  låsen; `module_archived` er svaret etter låsen, og nås bare hvis modulen arkiveres i mellomtiden.
- **Forhåndssjekker** før de betalte kallene til språkmodellen (figuroversetting, `ensure`) og foran «Publiser kurs» og «Publiser nye versjoner», så et
  arkivert kurs svarer «arkivert» og ikke med elementene sine eller et tomt sett. De er forslag; vakta etter låsen gjelder.
- **Kriterier, ledetekst og flervalgssett skrives nå under innholdslåsen** (før: egen transaksjon, uten lås), med oppslagene
  etter låsen. Skrivemetodene er flyttet fra leser- til skriverrepoet. KI-kallet i `ensure` står fortsatt før låsen.
- **«Oppdater dette kurset» røres ikke et alt arkivert element** når det byttes ut med en kopi: en ny arkivering ville flyttet
  `archivedAt` og dermed slettefristen i #1152. Får et arkivert element forfatteren eier ny versjon fra fila, avvises hele
  importen (`section_archived`/`module_archived`).
- **Et arkivert kurs følger fortsatt versjonene av delte elementer** (#1149; **avgjort av produkteier 13.11.2026**, #1151 A).
  Et kurs som gjenopprettes, stiller dermed de samme kravene som de andre kursene modulen ligger i. «Stå stille» ville bare
  fryst kursets versjonsnummer, kravet og e-postene — innholdet kan ikke fryses, fordi `CourseItem` peker på modulen.
- **«Dupliser» er ikke lov på et arkivert element** (produkteier 13.11.2026). Tjeneren kan ikke skille en kopi fra en vanlig
  import, så knappen skjules i klienten; eksport er lov.
- **Kaskadeslettingen krever at kurset er arkivert**, i forhåndsvisningen og slettingen. **Masseryddingen** av upubliserte
  moduler er motsatt regel og står som unntak. `course_has_completions` og kaskadens stoppgrunn sier ikke lenger «arkiver i
  stedet» (kurset er alt arkivert).
- **Sidefunn rettet:** eksempelsvar-ruta (`benchmark-example-versions`) manglet eierskapsvakt. Rutene for komponentene sender nå
  en `AppError` videre med kode og status i stedet for en generell 400/500.

**Håndheves:** `src/modules/content/archivedGuard.ts`; `test/archived-is-readonly-guard.test.js` (hvert skrivested har vakt eller et
begrunnet unntak), `test/content-lock-write-guard.test.js`, `test/m2-archived-readonly-1151.test.ts`,
`test/m2-archived-readonly-lock-1151.test.ts`.
**Sak:** #1151 · **Dato:** 2026-11-13 · **Status:** valgt under byggingen; punkt A og «Dupliser» avgjort av produkteier 13.11.2026

## Hva som holder et arkivert kurs igjen fra sletting (#1152, 2026-11-14)

- **Bare kursbevis holder et kurs igjen for alltid** (produkteier 13.11.2026: «Bestått en modul og diskusjon, ikke nok,
  slett»). Et kurs uten kursbevis slettes med påmeldinger, frister, klassetildelinger, lesehistorikk og diskusjon.
- **«Fullført uten kursbevis» holder kurset igjen** (produkteier 13.11.2026), og den som prøver å slette, får vite hvorfor.
  Kravet måles slik det var da kurset ble arkivert, med reglene fra utstedelsen: moduler som ble arkivert sammen med kurset
  er med, moduler arkivert for seg før kurset og seksjoner som aldri ble publisert er ikke med. Er det uklart om et element
  var påkrevd, regnes det ikke som påkrevd; tvil gir «beholdes».
- **«Venter på vurdering» holder kurset igjen** (produkteier 14.11.2026, «Ja»). Så lenge en innlevering i kursets moduler
  venter på vurdering, manuell behandling eller anke, kan kurset ikke slettes, verken med «Slett» eller av jobben. Grunnen
  går bort av seg selv når sakene er avgjort. Dette er et unntak fra «Slett virker med en gang» (13.11.2026): blir saken
  bestått etter at kurset er slettet, får deltakeren aldri kursbeviset.
- **Et kursutkast teller som bruk også ved sletting**, som ved arkivering (#1150). Det gjelder «Slett», kaskaden og
  masseryddingen av upubliserte moduler.
- **Et krav som har blitt tomt, er uklart, og tvil gir «beholdes»** (produkteier 21.11.2026, valg A; 2.169.0). «Tvil er ikke
  påkrevd» gir flere «fullført» så lenge kravet har noe igjen, men snur når det blir tomt: et tomt krav gjør ingen fullført, og
  kurset kunne slettes. Det skjer når kravets elementer ble arkivert etter kurset uten å følge det (en delt modul som fulgte et
  annet kurs inn i arkivet, eller et element arkivert for seg). Hva kurset krevde, kan da ikke gjenskapes: `archivedAt` er siste
  arkivering, og det som falt ut, kan også være en seksjon som aldri ble publisert (QA-porten). Kurset beholdes derfor når noen
  uten kursbevis har bestått minst én av modulene eller lest minst én av seksjonene som falt ut (`course_requirement_unclear`).
  Valgt bort: å måle kravet så godt det går (B), der sjeldne historier med gjenoppretting og ny arkivering kunne gitt feil svar i
  den retningen som sletter. Kostnaden ved A: noen få kurs kan bli stående arkivert lenger enn nødvendig, med grunnen i lista.
- **Påbegynt fritekst holder kurset igjen i 7 dager** (produkteier 21.11.2026: «Deltager får 7 dager så sletting»; #1185, bygget
  i 2.174.0). En innlevering der teksten er levert, men flervalget ikke er sendt inn (status `SUBMITTED` uten vurderingsjobb i en
  modul som ikke er `MCQ_ONLY`), holder kurset igjen i 7 kalenderdager fra deltakeren leverte teksten (`submittedAt`), bekreftet
  samme dag. Deretter kan kurset slettes; modulen og teksten står, og den som fullfører senere, får bestått, men ikke kursbevis.
  En ren flervalgsinnlevering som bare er åpnet, holder fortsatt ikke kurset igjen.
  - **Valgt under byggingen:** egen grunn (`course_has_unfinished_submissions`, med antall deltakere og datoen kurset kan slettes
    fra), ikke en del av «venter på vurdering»: teksten venter på deltakeren, ikke på en vurdering, og arkiveringsdialogens tall
    («venter på vurdering») er uendret. Dagene er norske kalenderdager, som fristen på seks måneder: levert 21.11. gir «kan slettes
    fra 28.11.». Alle kursets moduler teller, også delte som er aktive fordi et annet kurs bruker dem (som «venter på vurdering»);
    der kan datoen flytte seg. Tvil gir «beholdes».
- **En ny anke opprettes under deltakerlåsen** (2.169.0), som vedtakene. Kursslettingen måler «ingenting venter på anke» under
  deltakerlåsene, og en anke uten låsen kunne kommet mellom målingen og slettingen.
- **Et arkivert kurs kan ikke ankes, og stryk og anke har ingen virkning for det** (produkteier 21.11.2026: «Det skal ikke være
  mulig å anke et arkivert kurs, da må student heller få en informativ feilmelding som forteller at kurset er arkivert, når
  kurset er arkivert har heller ikke stryk og anke noen konsekvens»). En anke via et annet, aktivt kurs etter at kurset er
  slettet, gjelder bare det aktive kurset; at det slettede kurset ikke får kursbevis, er slik det skal være (QA-porten 2.169.0,
  tredje runde). **Tolkning, siden en innlevering bare kjenner modulen:** anke stoppes når modulen er arkivert, eller når alle
  kursene den står i, er arkivert. Står modulen i minst ett aktivt kurs, eller i ingen kurs, kan den ankes (godkjent av
  produkteier 21.11.2026). Fra 2.170.0: `appeal_course_archived` (`assertAppealAllowed`, appealService.ts, under deltakerlåsen).

**Plan:** `doc/design/PLAN_1148_ARKIVERING_OG_SLETTING.md`, «Etappe 4» og «Etter gjennomlesingen».
**Sak:** #1152 · **Dato:** 2026-11-14 · **Status:** avgjort av produkteier; bygges i 4a

## Slettingen av moduler, utkastene og eierradene (#1152 skive 4a-1, 2026-11-14)

Planen sa hva; dette er valgene som ikke sto der.

- **Egen kode når et utkast stopper en sletting: `delete_blocked_by_course_draft`** (`{ count, draftCourseTitles }`), ikke
  `content_in_course_draft`. Den teksten sier «kan ikke arkiveres», og en plassholder til ville gjort den ugyldig for de andre
  avsenderne (samme grunn som i #1150).
- **Bare utkastene teller i den nye vakta.** Regelen er den samme som ved arkivering (`findActiveUsesOfItems`), men kursenes egne
  lister har slettingen sin egen vakt (alle kurs, også arkiverte). Utkastet til et arkivert kurs teller ikke, som ved arkivering.
- **Rekkefølgen i «Slett» for en modul:** arkivert → ligger i et kurs → innleveringer → sertifiseringer → utkast. Det varige
  (historikken) sies før det forfatteren kan rydde selv (utkastet), så forfatteren ikke rydder et utkast og så møter en sperre som
  aldri går bort. For seksjoner kommer utkastet etter kursbeviset av samme grunn.
- **Bare leverte innleveringer er deltakerhistorikk** (#1176, 2.172.0, forslaget i saken; prioritert p1 av produkteier 21.11.2026).
  I en ren flervalgsmodul lages innleveringen når deltakeren åpner modulen. Er ingenting levert eller vurdert (hvitelisten i
  `content/openedOnlySubmission.ts`), holder den ikke modulen igjen, og den slettes med modulen sammen med flervalgsforsøket uten
  svar. **Fritekst som er levert men ikke vurdert, er alltid historikk** (QA 2.172.0): i en modul med fritekst lages innleveringen
  når teksten leveres, så bare `MCQ_ONLY` kan ha en tom innlevering. Samme definisjon i lista over arkiverte, «Slett», kaskaden og
  jobben (4c). Hvitelisten er strengere enn regelen for «venter på vurdering» (2.164.1), fordi den avgjør hva som slettes.
  Rapportenes «påbegynt» er en egen regel og er uendret: en åpnet modul gjør fortsatt deltakeren påbegynt, men når modulen slettes,
  forsvinner raden, og gamle tall i aktivitetsrapporten, «Min statistikk» og ukesoppsummeringen blir litt lavere.
- **Modulen slettes av skriveren (`deleteModule` i adminContentRepository.ts), eierradene av kommandoen.** Masseryddingen sletter
  fortsatt selv (motsatt regel), nå én modul per kall (`purgeUnpublishedModule`), så testene kan rydde én bestemt modul uten å ta
  alle upubliserte moduler i databasen.
- **Eierradene slettes uten egen hendelse i revisjonsloggen.** Slettingen av innholdet er hendelsen; «eier fjernet» ville sagt at
  noen tok fra en person tilgangen.
- **En modul som ikke finnes, er `404 module_not_found`** (før: en vanlig `Error` som ble `400 delete_module_failed`).

**Håndheves:** `assertModuleNotInCourseDraft`, `assertSectionNotInCourseDraft` og `findCourseDraftUsesForDelete`
(contentLifecycle.ts), `deleteContentOwnersOf` (contentOwnershipService.ts); `test/content-in-use-guard.test.js`,
`test/unit/content-owner-cleanup-1152-guard.test.js`, `test/m2-content-delete-1152.test.ts`.
**Sak:** #1152 · **Dato:** 2026-11-14 · **Status:** valgt under byggingen av skive 4a-1; ikke avklart med produkteier

## Kurssletting og kaskaden (#1152 skive 4a-2, 2026-11-14)

Planen sa hva; dette er valgene som ikke sto der.

- **«Venter på vurdering» måles på ALLE modulene i kursets elementliste, for alle deltakere** (rettet etter QA-porten 4a). Første
  utgave målte bare kravets moduler. Men en delt modul som arkiveres for seg ETTER kurset, faller ut av kravet, og en sak på den
  kan likevel være det som gjør en deltaker ferdig hvis kurset gjenopprettes. Tvil gir «beholdes». Deltakerlåsene tas for det samme
  settet. «Fullført uten kursbevis» måler fortsatt kravet slik det var (der er tvil «ikke påkrevd», som også gir «beholdes»).
  Deltakerne er alle, ikke bare de midt i kurset som i arkiveringsdialogen (`countCoursePendingReviews`, uendret).
  Statusregelen er den samme (`countPendingReviewsOnModules`): manuell behandling er `UNDER_REVIEW`, og `ManualReview`-radene
  leses ikke for seg.
- **Rekkefølgen i «Slett» for et kurs:** kursbevis → fullført uten kursbevis → venter på vurdering. Det som ikke går bort av seg
  selv, sies først. Kaskadens forhåndsvisning viser alle grunnene som slår til.
- **Deltakerlåsene tas for alle som har levert på en av kursets moduler.** Et vedtak gjelder alltid en innlevering. Lesing, innlevering og
  utstedelse tar innholdslåsen delt og venter uansett på slettingen.
- **Et bevis registrert utenfor plattformen (`external`) teller ikke som bevis i «uten kursbevis»**, fordi utstedelsen ville
  oppgradert det. I praksis stopper `course_has_completions` først, siden alle kursbevis teller der.
- **Kaskaden sletter gjennom de indre funksjonene til «Slett»:** kurset først (`deleteCourseInTx`, uten den vanlige hendelsen
  `course_deleted`; kaskaden skriver `course_cascade_deleted`), så hver eksklusive, arkiverte modul og seksjon. Modulhendelsen har
  nå også tittelen. Kursvakta måles to ganger i kaskadens sletting (analysen og `deleteCourseInTx`, begge under de samme låsene);
  planens «én gang per forespørsel» gjelder «Slett» og forhåndsvisningen.
- **I kaskaden er et arkivert eksklusivt element med deltakerhistorikk eller i et utkast fortsatt en blokkering**, som før, ikke
  «blir stående». Et eksklusivt element som ikke er arkivert, blir stående (`stays: "not_archived"`), og forhåndsvisningen viser det
  under egen overskrift.
- **Kaskadens blokkeringer har `code` og `details`** når grunnen har en feilkode, så klienten viser dem på forfatterens språk; den
  norske `reason` er reserve.
- **De indre funksjonene svarer `{ deleted: false, reason: "not_found" }` når raden er borte, og kaster for alle vaktene.** Jobben
  (4c) kan da hoppe over en rad en annen worker tok, og fortsatt få grunnen når noe holder elementet igjen.

- **Masseryddingen sletter bare det forhåndsvisningen viste** (QA-porten 4a). Klienten sender id-ene den viste som «slettes»
  (`expectedModuleIds`); tjeneren sletter bare dem, og bare hvis de fortsatt er kandidater. Før laget tjeneren lista på nytt ved
  bekreftelsen, og en modul laget mens dialogen sto åpen, ble slettet uten at noen så den. En side uten lista avvises med
  `409 purge_confirmation_outdated` (ikke dagens oppførsel): slettingen kan ikke angres.

**Håndheves:** `courseDeleteGuard.ts`, `deleteCourseInTx` (courseCommands.ts), `deleteModuleInTx` (adminContentCommands.ts),
`deleteSectionInTx` (sectionCommands.ts), courseCascadeDeleteService.ts; `test/m2-course-delete-1152.test.ts`,
`test/e2e/admin-content-delete-archived-course-1152.spec.ts`.
**Sak:** #1152 · **Dato:** 2026-11-14 · **Status:** valgt under byggingen av skive 4a-2; ikke avklart med produkteier

## Slettedatoen i listene (#1152 skive 4b, 2026-11-14)

Planen sa hva («Fristen», «Hva forfatteren ser», «Etter gjennomlesingen» punkt 7–9); dette er valgene som ikke sto der.

- **Fristen er en dato i norsk kalender, ikke et tidspunkt.** Seks kalendermåneder etter det seneste av `archivedAt` og
  overgangstidspunktet, regnet på Oslo-datoen (arkivert 00:30 norsk tid er arkivert den dagen, også når UTC sier dagen før). Finnes
  ikke dagen i målmåneden, er det siste dag i måneden (31. august → 28. februar, 29. i et skuddår). Elementet kan slettes fra og med
  datoen: jobben (4c) sletter første natt med Oslo-dato ≥ datoen. Lista og jobben bruker samme funksjon
  (`archivedContentDeletesOn`, `retentionDeadline.ts`).
- **Overgangsraden** heter `archived_content_retention_floor` (`ARCHIVED_CONTENT_RETENTION_FLOOR_KEY`), og verdien er ISO 8601 i UTC
  med `Z`. Lesingen er streng: et tidspunkt uten tidssone, en norsk dato eller tull er «ukjent», ikke «nå». Ukjent gir
  `{ unknown: true }` på alle arkiverte rader (ingen dato vises), og logges én gang per prosess
  (`archived_content_retention_floor_unavailable`, `warn`). `updatedAt` skrives i UTC (kolonnen er uten tidssone, og Prisma leser
  den som UTC; en database på norsk tid ville ellers stått en time feil), `updatedBy` er tom.
- **Svaret har tre former** (`archivedRetention.ts`): `{ deletesAt }`, `{ kept: { code, details } }` med nøyaktig koden «Slett» ville
  svart, og `{ unknown: true }`. Feltet `retention` står bare på arkiverte rader. Et arkivert element i et AKTIVT kurs (sjeldent;
  arkiveringen nekter det) er `kept` med `module_in_use`/`content_in_use`, som «Slett».
- **Et element i et kurs som selv slettes** (punkt 7): lista vurderer det med de samme reglene som om de arkiverte kursene som kan
  slettes, var borte (`coursesDeletedFirst`; bare arkiverte kurs kan tas ut). Datoen er den seneste av elementets og kursenes. Ligger
  det OGSÅ i et kurs som beholdes, er svaret `content_in_archived_course`. «Slett» på elementet svarer fortsatt
  `content_in_archived_course` til kurset er slettet: lista viser datoen jobben vil bruke, ikke hva knappen gjør i dag.
- **Reglene for modul og seksjon står én gang, dataene leses to måter.** «Slett» leser for ett element
  (`checkModuleDelete`/`checkSectionDelete`), lista for mange i én omgang (`checkModuleDeletes`/`checkSectionDeletes`, med
  `findAllCoursesContainingItems`, samme svar som `findAllCoursesContaining…`). Begge går gjennom `moduleDeleteRules`/
  `sectionDeleteRules` og `courseDeleteHold`. `assertModuleNotInCourseDraft`, `assertSectionNotInCourseDraft` og
  `assertSectionNotInAnyCourse` er erstattet av `findCourseDraftDeleteBlocks` og `courseDeleteHold` (samme regel og feil).
  Grunnen er kostnaden (punkt 9): én og én tok modulbiblioteket fra 60 til 590 ms lokalt med 128 arkiverte moduler.
- **Kursvakta måler bare til første grunn i «Slett» og lista** (`stopAtFirst`), og leser det som ikke avhenger av hverandre
  samtidig. Kaskaden viser fortsatt alle grunnene.
- **Teksten** er kort og uten subjekt: «Slettes 13.05.2027», «Beholdes: har besvarelser». Nynorsk bøyer «behalde» etter kjønnet:
  «Blir behalde» (kurset), «Blir behalden» (modulen, seksjonen). En kode lista ikke har tekst for, får «kan ikke slettes nå».
  Datoen: `dd.mm.åååå` på bokmål og nynorsk, «13 May 2027» på engelsk, formatert fra datoen (ikke et tidspunkt), så den ikke flytter
  seg i nettleserens tidssone. Linja står under statusmerket i metafargen, som «Sist endret», og brekker på en telefon.
- **«Slett»-dialogen for kurset lister ikke elementene som går etterpå** (punkt 7, andre setning). Det trenger en ny forhåndsvisning
  for alle forfattere (kaskadens er bare for administrator), og ble ikke tatt i denne skiven.

**Håndheves:** `src/modules/content/archivedRetention.ts`, `retentionDeadline.ts`, `deleteCheck.ts`; `test/content-in-use-guard.test.js`
(lista kaller de samme sjekkene og har ingen egne vakter), `test/unit/archived-retention-deadline-1152.test.ts`,
`test/m2-archived-retention-1152.test.ts` (lista og «Slett» sier det samme, som tabell), `test/e2e/admin-content-retention-line-1152.spec.ts`.
**Sak:** #1152 · **Dato:** 2026-11-14 · **Status:** valgt under byggingen av skive 4b; ikke avklart med produkteier

## Slettedatoen bare når «Arkiverte» velges (#1152 skive 4b-2, 2026-11-14)

2.162.0 regnet slettedatoen i alle tre listene ved hver lasting. På stage, med ekte data, ble kurslista 3,1 s (94 rader; 2.159 målte
0,5–1,7 s), seksjonslista 2,0 s og modulbiblioteket 0,7 s. **Produkteier 14.11.2026: regn den bare når noen åpner «Arkiverte».**

- **Tjeneren regner bare på forespørsel:** `?includeRetention=1` (eller `true`) på de tre listene. Uten den kalles ikke
  `archivedRetention.ts` (overgangsraden leses ikke), og ingen rad har `retention`. Lista koster det den gjorde i 2.161. Ett sted
  avgjør hva som teller som «ja» (`retentionRequested`).
- **Klienten henter når filteret velges**, én gang per lasting av lista (også når sida åpner med «Arkiverte» husket), og fletter
  `retention` inn i radene etter id. Lastes lista på nytt (etter en handling), hentes det på nytt hvis «Arkiverte» er valgt.
  Mens den henter, vises ingen linje. Feiler hentingen, virker lista som før, uten linja, og det prøves ikke igjen før lista lastes
  på nytt. Mekanismen bor i den felles listesida (`lazyFields`), ikke i hver side.
- **Linja står bare under «Arkiverte»**, som planen sa. Under «Alle» står de arkiverte radene uten linje, også etter at datoen er
  hentet.
- Kallet med parameteren henter hele lista på nytt (ikke bare de arkiverte). Enklest, og prisen betales bare når filteret velges.

**Håndheves:** `retentionRequested` (archivedRetention.ts), `lazyFields` (list-page.js); `test/m2-archived-retention-1152.test.ts` (uten
parameteren: ingen `retention`, overgangsraden ikke lest), `test/e2e/admin-content-retention-line-1152.spec.ts` (linja etter «Arkiverte»,
ikke før; feilet henting; husket filter).
**Sak:** #1152 · **Dato:** 2026-11-14 · **Status:** avgjort av produkteier (bare under «Arkiverte»); utformingen valgt under byggingen

## Slettejobben (#1152 skive 4c, 2026-11-21)

Jobben i workeren sletter arkivert innhold når fristen er nådd. Produkteier ba om at den bygges 21.11.2026. Utformingen står i
byggenotatet (`PLAN_1148`, «Byggenotat for 4c») og ble lest to ganger, av Codex 18.11 og en Claude-agent 21.11. Valgt under byggingen:

- **Jobben vet bare NÅR, aldri OM.** Den kaller de samme tre indre slettefunksjonene som «Slett» (`deleteCourseInTx`,
  `deleteModuleInTx`, `deleteSectionInTx`), med `source: "retention"`. Den har ingen egen sletting (dekningsvakta).
- **Natt, norsk tid, 02:00–05:00.** Ett element per transaksjon, kurs før moduler og seksjoner. Et element som bare holdes av et kurs
  som slettes samme natt, går samme natt.
- **Først en sjekk uten lås** (den samme som lista bruker). Bare det som kan slettes, får en låst transaksjon, og der måles alt på nytt.
  Kurs som beholdes for alltid (kursbevis), måles aldri under deltakerlåsene.
- **«Beholdes» skrives én gang per element etter siste arkivering** (`retention_kept`), og er aldri grunnlag for en avgjørelse.
- **Bare vaktenes svar er «beholdes»** (endret 2027-01-01, #1186). Feiler slettingen, spørres vaktene på nytt. Statuskoden avgjorde før, og
  en uventet feil under 500 ble da «beholdt». Alt annet er «feilet» og prøves igjen i neste runde, etter alt det andre.
- **Det som beholdes, vurderes én gang per natt** (endret 2027-01-01, #1186). Det som holdes av et kurs, vurderes på nytt samme natt bare når
  jobben har slettet et kurs. Forsvinner kurset på annen måte, tas elementet natten etter.
- **Nødstoppen er en rad i `PlatformConfig`, ikke en appinnstilling.** Workerens appinnstillinger erstattes i sin helhet ved hver
  infrastrukturutrulling, så en stopp satt for hånd ville forsvunnet stille. Raden leses før hvert element, settes av en administrator
  gjennom `PUT /api/admin/platform/archived-content-purge` og står i revisjonsloggen. Ingen side i grensesnittet: den er for en
  nødssituasjon.
- **Overvåkeren gjør aldri workeren usunn fordi en runde feilet.** `lastCycleAt` settes også når runden feilet. Bare en runde som
  henger, er «wedged». «Usunn» starter workeren på nytt, og da stopper vurderingene.
- **Prøvekjøringen er et skript, ikke en bryter** (`maint:archived-retention-preview -- --as-of <dato>`). En bryter i jobben ville
  ikke vist noe før mai 2027, fordi overgangsdatoen stopper alt. Skriptet bruker samme vurdering som lista, med kursene som slettes
  først, og testen krever at det gir samme sluttresultat som jobben. Gjennomgangen i prod gjøres i listene under «Arkiverte» (#1186): samme
  utregning, uten tilgang til databasen.

**Håndheves:** `archivedRetentionJob.ts`, `ArchivedContentRetentionMonitor.ts`; `test/m2-archived-retention-job-1152.test.ts`,
`test/unit/archived-retention-job-guard.test.js`.
**Sak:** #1152 · **Dato:** 2026-11-21 · **Status:** bygget etter byggenotatet; detaljene valgt under byggingen

## Lest seksjon teller i alle kurs deltakeren ser (#1156, 2026-11-14)

- **En lest seksjon teller i alle kurs som inneholder den** (produkteier 13.11.2026), som en bestått modul. Hvert kurs avgjør
  fortsatt om lesingen gjelder for kursets nåværende hovedversjon (#934).
- **Bare i kurs deltakeren ser** (produkteier 14.11.2026, «ja»): åpne kurs, og begrensede kurs deltakeren er tildelt. Det
  gjelder fremdriften og kursbeviset. Moduler beholdt først dagens oppførsel; fra 2.192.0 gjelder det samme for dem (produkteier
  28.11.2026, «Handlinger og merker i hoder og rader», punkt 9). Grunnen: et kursbevis kan ikke trekkes tilbake og holder kurset igjen fra sletting for
  alltid, og utrullingen ville ellers utstedt bevis i bulk i begrensede kurs.
- **Fremdrift og kursbevis teller på tvers; e-post og synlighet krever aktivitet i kurset selv** (produkteier 14.11.2026,
  «OK»). «Seksjoner 1/9» og kursbeviset regnes på tvers. Vilkår 9 i tildelings-e-posten, «i gang» i den ukentlige e-posten og
  synligheten av kurs fra arkiverte klasser krever fortsatt en lesing eller innlevering i kurset selv.
- **Lesingene blir stående når et kurs slettes** (produkteier 14.11.2026, «Ja»): de tilhører deltakeren og seksjonen, og
  teller videre i de andre kursene. Dette erstatter «slettes med lesehistorikk» fra #1152 for lesinger. Seksjonen kan
  fortsatt slettes, og da går lesingene.
- **Arkiverte kurs teller bare lesinger fram til arkiveringen**, så et arkivert kurs ikke kan bli «fullført uten kursbevis»
  av lesinger i andre kurs (valgt under planleggingen).

**Plan:** `doc/design/PLAN_1156_LEST_PA_TVERS.md`.
**Sak:** #1156 · **Dato:** 2026-11-14 · **Status:** avgjort av produkteier

### Valgt under byggingen (#1156)

Planen og avgjørelsene over sa hva; dette er valgene som ikke sto der.

- **Én funksjon teller lesingene:** `findSectionReadCredit` (sectionReadCredit.ts). Kalleren velger elementlista (`participant`:
  det deltakeren kan lese nå, for fremdrift og kursbevis; `all`: også arkiverte seksjoner, for #1152-vakta og rapportens «har lest
  i kurset»). Lesingene hentes for kursets seksjoner fra alle kurs; den seneste som gjelder, velges; kursets hovedversjon avgjør.
- **Et arkivert kurs avskjærer bare lesinger gjort et annet sted** ved `archivedAt`. En lesing gjort i kurset selv teller som før:
  lesestien slipper ikke inn i et arkivert kurs, så den er gjort før arkiveringen (og #1152-fiksturene lager slike rader direkte).
- **Synligheten er regelen fra «Mine kurs»** (klasser → `filterVisibleCourseIds`). Der ruta har innloggingen, er den slått fast før
  noe annet («Mine kurs», kursdetaljen og lesingen: kurset er synlig; avstemmingen på `/api/courses/completions`: hele svaret regnet
  én gang, `findCoursesVisibleToLearner`), og ingenting slås opp under låsene. Ellers (utboksen, rapportene, #1152-vakta, arkiveringen,
  importen, «påbegynt») gjelder regelen uten innlogging, `findLearnersSeeingCourses` (learnerVisibility.ts): lagrede roller, ingen
  Entra-grupper, som den ukentlige e-posten. Den svarer for alle deltakerne og kursene i ett fast sett med spørringer, på kallerens
  klient (transaksjonen under arkiveringen, slettingen og importen), aldri én deltaker om gangen (QA-porten: 300 deltakere ga
  300 × 5 oppslag under den eksklusive låsen). Lesinger som forkastes uansett (gjort et annet sted etter arkiveringen), slår ikke
  opp noe. Om kurset er publisert eller arkivert, spør synligheten ikke om; det avgjør kalleren.
- **Statusen i påmeldingene regnes for mange på én gang** (`deriveStatuses`, enrollmentService.ts): kullstatusen, påminnelsene,
  administratorens påmeldingsliste og `/enrollments` spør én gang for alle, med ett kall til `findSectionReadCredit`. **Kjent mangel:** et begrenset kurs en deltaker bare ser
  gjennom en rolle i tokenet (ikke lagret), får ikke beviset fra utboksen; avstemmingen gir det når «Mine kurs» åpnes.
- **«Påbegynt» og «i gang», per leser:**

  | Leser | Lesing i et annet kurs teller |
  |---|---|
  | «Mine kurs» (Seksjoner X/Y, Påbegynt), kursdetaljen, kursbeviset | ja |
  | Kursrapporten og CSV (lest, status, «har lest i kurset» i publikummet) | ja |
  | «Midt i kurset» (arkiveringsdialogen, G3) og «fullført uten kursbevis» (#1152) | ja |
  | `/enrollments`, kullstatusen og administratorens påmeldingsliste (`deriveStatuses`) | ja: statusen følger fremdriften |
  | Påminnelser om frist | ja, gjennom kursbeviset: de ser bare «fullført» og fristen |
  | Vilkår 9 i tildelings-e-posten | nei, uendret SQL |
  | «I gang» i den ukentlige e-posten | nei: en lesing i kurset selv eller en innlevering på en av modulene (`startedInCourseIds`); stegene som står igjen, teller på tvers |
  | Kurs fra arkiverte klasser i «Mine kurs» (`findStartedOrCompletedCourseIds`) | nei |

  Et tildelt kurs som bare er påbegynt gjennom et annet kurs, står i den ukentlige e-posten som «tildelt, ikke påbegynt».
- **Rapportens «har lest i kurset»** er nå en lesing av en av kursets seksjoner (lista `all`). Før var det enhver rad med kurset,
  også for en seksjon som senere er tatt ut av kurset; den teller ikke lenger som aktivitet i kurset.
- **Importen** kopierer den seneste lesingen per deltaker slik kurset som oppdateres, teller den (en lesing gjort et annet sted bare
  for den som ser kurset), uansett hovedversjon. **Kopien beholder kurset lesingen ble gjort i** (tomt når det er slettet) og
  tidspunktet, ikke kurset som oppdateres som planen sa: den er den samme lesingen og teller etter de samme reglene. Med kurset som
  «åpnet fra» ville en lesing gjort et annet sted blitt en lesing i kurset selv, som teller uansett synlighet.
- **Aktivitetsrapporten** kjenner en kopi igjen med den gamle nøkkelen (`distinctReads`: `userId|courseId|readAt`), fordi kopien
  beholder kurset. Planens `userId|sectionId|readAt` ville ikke det (kopien har en ny seksjon). En nøkkel uten kurs
  (`userId|readAt`) ble prøvd og forkastet: den slo sammen to ekte lesinger med samme tidspunkt (`test/me-stats-1138.test.ts`).
- **`markSectionRead`** sjekker regelen for alle kurs som har seksjonen og ikke er arkivert. Teller lesingen ikke i ett av dem,
  får raden nytt tidspunkt, også om kurset er et deltakeren ikke ser.
- **Utboks-hendelsen** heter `section_read_completion_check` (`{ userId, sectionId, readInCourseId }`). Behandleren hopper over
  kurset lesingen ble gjort i (det er sjekket i lesingens transaksjon) og kurs deltakeren ikke ser, og måler hvert av de andre i sin
  egen låste transaksjon. Den sender ingen e-post (`SENDS_TO_A_PERSON` er uendret).
- **Indeksen** er den planen sa (`userId, sectionId`). Rapportene spør på seksjon uten deltaker, som de før spurte på kurs uten
  deltaker; ingen av delene har egen indeks.
- **Telleskriptet** (`npm run maint:count-section-read-certificates`) bruker den samme funksjonen, med og uten synlighet, og en
  tilkobling databasen gjør skrivebeskyttet. Se driftsboka.

**Håndheves:** `findSectionReadCredit` (sectionReadCredit.ts), `findLearnersSeeingCourses` og `findOwnReadPairs` (learnerVisibility.ts), `deriveStatuses` (enrollmentService.ts), `markSectionRead` (courseRepository.ts),
`recordSectionRead` og `checkAndIssueCourseCompletionsForSection` (courseCompletionService.ts); `test/section-read-reader-guard.test.js`
(ingen nye lesere av tabellen), `test/unit/section-read-credit-1156.test.ts` (også at synligheten koster et fast antall spørringer på klienten som sendes inn), `test/unit/enrollment-status-batch-1156.test.ts` (statusene i ett kall), `test/m2-section-read-across-courses-1156.test.ts`.
**Sak:** #1156 · **Dato:** 2026-11-14 · **Status:** valgt under byggingen; ikke avklart med produkteier

## Svar fra produkteier på #1157, første runde (2026-11-14)

- **«Lagre» på en seksjon gjør det samme som på kurs og moduler** («La oss gjøre det likt»): lagringen blir et utkast, og
  deltakerne ser den publiserte versjonen til forfatteren publiserer. Erstatter at lagring av en seksjon publiserer straks.
  Lagringen av tittel og innhold skal skje i én transaksjon. Bygges som egen sak.
- **Den som eier en klasse, kan tildele kurs vedkommende ikke eier, via klassen** («Ja»). Det er villet, ikke et hull:
  klassen er eierens eget verktøy for å samle deltakere. Enkeltvis tildeling fra kurset krever fortsatt at man eier kurset.
- **Produsenter skal kunne se hverandres innhold** («Produsenter bør kunne se hverandres innhold»). En produsent som ikke
  eier et kurs eller en modul, skal kunne åpne det for å lese (skrivebeskyttet), slik seksjoner alt gjør. Endre kan bare
  eierne. Følger #1150 2b og «SMO-deling er ønsket».

**Sak:** #1157 · **Dato:** 2026-11-14 · **Status:** avgjort av produkteier
- **Publisering av kurs gjøres likt med moduler** (produkteier 14.11.2026: «Vi bør gjøre ting likt mellom moduler og kurs»):
  «Publiser» og «Publiser utkastet» på et kurs får en dialog før publiseringen, slik moduler har, og den sier hvem som ser
  kurset etterpå (alle deltakere, eller de tildelte).
- **Nye kurs er begrenset som standard** (samme dag: «Nye kurs bør ikke være åpent for alle»): bare de tildelte ser et nytt
  kurs til forfatteren selv åpner det for alle.

## Deltakerens tilbake lukker seksjonen eller modulen (#1158)

- **Elementet står ved siden av kurset i adressen**, `?courseId=…&sectionId=…` og `?courseId=…&moduleId=…`, ikke i en egen
  sti. Det bygger videre på kursnivåets `?courseId=`, og `moduleId` er det e-postlenka alt brukte. `?moduleId=` uten kurs er
  fortsatt e-postlenka som finner kurset.
- **Høyst ett element over kurset i historikken.** Å gå rett fra ett element til et annet («Marker lest, og gå videre»,
  «Neste: …», en annen rad) erstatter oppføringen. Tilbake fører til kurset, ikke gjennom alt deltakeren har lest. Et annet
  valg (ett steg per element) ville også vært forsvarlig, men da ville appens «Lukk» og nettleserens tilbake ført til ulike
  steder.
- **«Lukk» går ett steg tilbake** (`history.back()`) når kurset ligger rett under, i stedet for å legge til en ny
  kursoppføring slik kursnivåets «← Alle kurs» gjør. Da er historikken lik etter appens og nettleserens tilbake, og
  nettleserens fram åpner elementet igjen i begge tilfeller. Kursnivået er uendret.
- **En lenke eller et bokmerke rett til et element legger kursets oppføring under** (erstatter, så legger til). Kursnivåets
  dyplenke gjør det motsatte («tilbake skal føre ut av siden, ikke til en liste deltakeren aldri sto i»). Forskjellen er villet:
  elementet åpnes inne i kurset, så deltakeren står i kurset, og saken krever at tilbake står i kurset også fra e-posten.
  Tilbake én gang til fører ut av siden.
- **Et element som ikke finnes eller ikke kan åpnes** gir kurset med meldingen, og elementet tas ut av adressen uten et nytt
  steg.

**Håndheves:** `public/static/participant-location.js`, `recordOpenedItem`/`recordClosedItem`/`closeInlineItem`/`openPendingItem`
og `popstate` i `public/participant.js`; `test/e2e/participant-item-url-1158.spec.ts`, `test/unit/participant-location-1158.test.js`;
`doc/FEATURE_SURFACE_MAP.md` § 35.
**Sak:** #1158 · **Dato:** 2026-11-15 · **Status:** valgt under byggingen; ikke avklart med produkteier

## En påbegynt flervalgstest fortsetter (#1160)

- **Forsøket fortsetter, ikke bare avkrysningene.** Kladden (`participant.moduleDrafts.v1`, per modul, fire timer) hadde alt
  avkrysningene, men modulen startet en ny innlevering og et nytt forsøk hver gang den ble åpnet. Nå bærer kladden
  innleveringen, forsøket og versjonen, og når modulen åpnes, spør siden serveren om det samme forsøket (`GET mcq/start` med
  den lagrede innleveringen, som gir det åpne forsøket tilbake). Svarer serveren med det samme forsøket, settes avkrysningene
  inn igjen mot spørsmålene forsøket har. Ingen svar sendes før «Send test».
- **Også uten avkrysninger** fortsetter et påbegynt forsøk, så det å åpne en modul ikke lager en ny innlevering hver gang.
- **Versjonen må stemme.** Er modulen publisert på nytt siden forsøket startet, glemmes forsøket, og et nytt starter. Det er
  den sikre siden: andre spørsmål ville gitt avkrysninger som svar på noe annet.
- **Avviser serveren for godt** (404 `submission_not_found`: ingen eller en annens innlevering; 409 `mcq_attempt_closed`:
  levert eller vurdert; 400; eller et annet forsøk), glemmes flervalgsdelen av kladden uten en melding, og modulen åpnes som
  ny. Deltakeren kan ikke gjøre noe med det. (QA-porten 2.164.0: før var alle avslagene 500 `internal_error`, så de ikke kunne
  skilles fra en tjenerfeil. `mcqService.startMcqAttempt` kaster nå `NotFoundError`/`ConflictError`; meldingene er uendret.)
- **En feil som kan gå over** (5xx, 401, 403, 408, 429, brudd uten svar) koster ikke svarene: kladden står, ingen ny
  innlevering startes, og modulen lukkes med «Vi fikk ikke hentet testen du har begynt på …». Deltakeren åpner testen igjen
  fra kurset, som etter en åpning som feiler. Hvitliste over de endelige statusene, ikke over de forbigående
  (`classifyMcqResume`).
- **Språket.** Avkrysningene lagres som alternativenes tekst, og forsøket hentes på språket testen ble besvart på (`x-locale`
  fra kladden), også om siden er byttet til et annet språk. Testen vises da på det språket til den er levert, slik den alt
  gjorde i økta etter et språkbytte. En språkuavhengig nøkkel ble vurdert og valgt bort: tjeneren stokker alternativene på
  nytt for hvert kall (`Math.random`), og alternativene har ingen id. En stokking sådd fra forsøket med en offentlig
  algoritme ville latt deltakeren regne ut fasiten i «sett i rekkefølge» (kildeordenen ER fasiten). Riktig løsning er å
  lagre stokkingen på forsøket (ny kolonne), og det er en egen sak. En kladd uten språk (fra før rettelsen) leses som før.
- **Kladden er per nettleser, ikke per bruker**, som fritekstkladden. To brukere i samme nettleserprofil deler den; serveren
  avviser en annens innlevering, så avkrysningene vises aldri for feil person (de vises først når serveren har svart).

**Håndheves:** `resumableMcqDraft` og `classifyMcqResume` (participant-console-state.js), `continueModuleFlow`/`resumeMcqAttempt`
(participant.js), `startMcqAttempt` (mcqService.ts); `test/unit/mcq-resume-draft-1160.test.js`,
`test/e2e/participant-mcq-resume-1160-1161.spec.ts`, `test/m2-mcq-resume-1160.test.ts`.
**Sak:** #1160 · **Dato:** 2026-11-15 · **Status:** valgt under byggingen; ikke avklart med produkteier

## Ingen toast for noe som gikk bra, med mindre den er skrevet for deltakeren (#1161)

- `log()` i deltakersiden viser ikke lenger en toast for et vellykket svar. Oppsummeringen («Opprett innlevering: <id>»,
  «Request completed.», «Updated: submission», «Moduler: 3») går til feilsøkingspanelet (`?debug=1`). Feil vises som før.
  En toast for noe som gikk bra, skrives som en oversatt tekst der den hører hjemme, slik kursnivået gjør («Kurs fullført –
  godt jobbet!»).
- «Forsøks-ID» og «Innleverings-ID» under knappene vises bare med `?debug=1`. Innleverings-ID-en står fortsatt under «Vis
  detaljer» i resultatet (#939), og «Bevis-ID» på kursbeviset er urørt.
- Meldingene var ikke koblet til noen feilsøkingsbryter, så de viste seg også i prod. `PARTICIPANT_CONSOLE_DEBUG_MODE`
  (standard `auto`: av når `NODE_ENV=production`, som `infra/azure/main.bicep` setter) leses ikke av deltakersiden i det
  hele tatt; panelet og nå ID-linjene styres bare av `?debug=1` i adressen.

**Håndheves:** `log()` og `applySettledChrome` i `public/participant.js`; `test/e2e/participant-mcq-resume-1160-1161.spec.ts`.
**Sak:** #1161 · **Dato:** 2026-11-15 · **Status:** valgt under byggingen; ikke avklart med produkteier

## Menyen skjules bare når ingen lenke fører bort fra siden (#1159)

Regelen i `shared.css` skjulte toppmenyen med færre enn to lenker. På profilen har en ren deltaker én lenke, «Mine kurs», og
den førte bort fra siden, så profilen ble en blindvei. Nå skjules menyen når ingen lenke er en annen side enn den man står
på. Én lenke til siden man står på (deltakeren på «Mine kurs») er fortsatt skjult. «Mine kurs» står i menyen øverst til
venstre, der den står for alle andre, ikke ved siden av «Profil» til høyre.

**Håndheves:** `.page-top-bar > .workspace-nav` i `public/static/shared.css`; `test/e2e/profile-way-back-1159.spec.ts`.
**Sak:** #1159 · **Dato:** 2026-11-15 · **Status:** valgt under byggingen; ikke avklart med produkteier

## Valgt under byggingen av #1164, #1165 og #1166 (2026-11-15)

Produkteiers svar på #1157 (over) sa hva. Dette er valgene som ikke sto der.

**#1164, nye kurs begrenset:**
- **Regelen bor i `createCourse`, ikke i databasen.** `NEW_COURSE_ENROLLMENT_POLICY = "RESTRICTED"` brukes når kalleren ikke sier
  noe. Skjemaets `@default(OPEN)` er latt stå: 61 testfiler oppretter kurs rett i databasen og forutsetter åpne kurs, og alle veier
  i appen går gjennom `createCourse` («Nytt kurs», agent-API-et, «Importer som nytt kurs»). En dekningsvakt
  (`test/unit/new-course-default-guard-1164.test.ts`) stopper en ny vei utenom. Ingen migrering; eksisterende kurs er urørt.
- **Et uttrykkelig valg står**, også `OPEN` fra API-et. Skjemaet sender bare en verdi feltet faktisk har; før ble et manglende
  felt til «Åpen».
- **«Importer som nytt kurs» gir et begrenset kurs også fra et åpent**: eksporten bærer ikke synligheten, og den som importerer,
  har ikke valgt noe.

**#1164, dialogen før publisering:**
- **Hvem som ser kurset, regnes på tjeneren** (`GET …/publish-audience`), vaktet som publiseringen (den lister klassene kurset er
  tildelt). Klassene er de aktive, med antall medlemmer som kan nås; «i alt» er publikummet fra `resolveCourseAudience` (én gang
  per person). Et åpent kurs får ingen tall: «alle deltakere» er svaret.
- **Én dialog.** Kurslistas og hodets «Publiser» bruker den samme dialogen i tre utgaver (bare hvem som ser det; med upublisert
  innhold; sperret). Den spør nå også når alt innholdet alt er publisert; før publiserte det direkte. Versjonsspørsmålet (#934)
  står i den samme. Ved «Publiser utkastet» med versjonsspørsmål står hvem som ser kurset i versjonsdialogen, ikke i en dialog
  til etter den.
- **Utkastets synlighet gjelder ved «Publiser utkastet»** (`?draft=1`): det er den som gjelder etter publiseringen.
- **Feiler hentingen, publiseres ingenting**, og knappen virker igjen. Å publisere uten å si hvem som ser det, er det saken skulle
  stoppe.
- **Fokus på Avbryt** når dialogen åpner: publiseringen kan ikke trekkes tilbake.

**#1165, andres kurs og moduler:**
- **Modulens lesing åpnet på samme måte som kursets**: `GET /modules/:id/export` og `…/export-package` krever ikke lenger eierskap,
  og `/export` sier `canManage`. Fasiten følger med (avgjort 2026-09-08, #1031).
- **«Dupliser» på andres moduler er lov** (som seksjonenes, #1046), siden deling er ønsket: kopien eies av den som kopierer. Før
  sto knappen der og ga 403.
- **Forspill til en skriving er fortsatt vaktet** (`pending-versions`, `archive-preview`, `restore-preview`, `publish-audience`,
  `passed-count`, `publish-preview-versioned`), og `/enrollments` (personopplysninger).
- **Sperren er den fra arkivert innhold (#1151)**, med sin egen linje («Du kan lese, men bare eierne kan endre»). I hodet står bare
  «Eksporter». Lista viser «Åpne» og «Eksporter» (kurs), og «Åpne», «Dupliser» og «Eksporter» (moduler), med merket «Kun for eier»;
  tittelen på merket sier nå «kan endre», ikke «kan åpne».
- **Importen av en fil fra en annens kurs spør ikke** om å oppdatere det (den som ikke eier kurset, kan ikke), men importerer som
  nytt, som før da lesingen svarte 403.

**#1166, klassene:**
- **Låsene er radlåser, ikke innholdslåsen.** Slettingen låser klassens rad (`FOR UPDATE`) og sjekker etterpå; tildelingen låser
  klassen og så kurset (`FOR SHARE`) og sjekker etterpå. En arkivering av kurset (en UPDATE på raden) venter da på tildelingen, og
  omvendt. Innholdslåsen ville gitt `503 content_busy` etter 3 sekunder bak en lang kursarkivering.
- **Den navngitte regelen** heter `CLASS_OWNER_ASSIGNS_ANY_COURSE` (adminClasses.ts): ruta sjekker klassens eierskap, ikke kursets.

**Håndheves:** `createCourse` (courseCommands.ts), `coursePublishAudience.ts`, `openCoursePublishDialog`, `courseIsReadOnly` og
`moduleCanManage`; `deleteClass`, `assignCourseToClass`, `CLASS_OWNER_ASSIGNS_ANY_COURSE`; `test/m2-course-publish-1164.test.ts`,
`test/m2-content-read-by-producers-1165.test.ts`, `test/m2-class-lifecycle-locks-1166.test.ts`,
`test/unit/new-course-default-guard-1164.test.ts`, `test/e2e/admin-content-course-publish-dialog-1164.spec.ts`,
`test/e2e/admin-content-readonly-others-1165.spec.ts`.
**Sak:** #1164, #1165, #1166 · **Dato:** 2026-11-15 · **Status:** valgt under byggingen; ikke avklart med produkteier

## Oversetting, lagring, publisering og «Avbryt»: felles prinsipper for kurs, moduler og seksjoner (2026-11-15)

Godtatt av produkteier 15.11.2026 («Godtar prinsippene»), etter at kartleggingen viste fire ulike regler for oversetting
(kurs og moduler oversatte alle andre språk ved hver lagring, seksjoner bare med «Oversett», tema og lister fylte bare inn det
som manglet) og at publiseringsporten ikke så kursets navn og beskrivelse.

1. **«Lagre» lager et utkast; «Publiser» er det eneste som gjør noe synlig for deltakerne.** Tema har ingen egen
   deltakerversjon og lagres direkte, som før.
2. **Alt deltakerne ser, også tittelen, er en del av utkastet.** Kurs gjør det alt (#1140). Moduler og seksjoner skal få
   tittelen inn i utkastet, så en ny, maskinoversatt tittel ikke går ut før innholdet.
3. **Oversetting skjer bare ved lagring, for alt innhold, også figurer** (produkteier: «alt innhold kun oversettes ved
   lagring»). Ingen egne «Oversett»-knapper. Oversettingen går fra språket som ble endret, og bare for feltene som faktisk ble
   endret; felt som ikke er rørt, og figurer som alt er oversatt fra samme kilde, oversettes ikke på nytt.
4. **Publiseringen sjekker at alt deltakerne ser, finnes på alle tre språk**, også kursets navn og beskrivelse. Mangler noe
   (en oversetting feilet), tilbys «Fyll inn det som mangler».
5. **«Avbryt» og «Forkast utkast» er to ting.** «Avbryt» forkaster det som er endret i fanen siden sist lagring og rører
   ingenting som er lagret; fordi oversettingen skjer ved lagring, finnes det ikke noe på tjeneren «Avbryt» ikke kan angre.
   «Forkast utkast» sletter et lagret, upublisert utkast; deltakerne ser fortsatt den publiserte versjonen. Kurs, moduler og
   seksjoner skal ha begge.
6. **Lagringen avvises hvis noen andre har lagret i mellomtiden** (konfliktsjekk), for alle tre.

**Sporing:** seksjoner i #1163 (prinsipp 2, 3 og 6; 5 med «Forkast utkast» i egen sak), moduler og kurs i egne saker.
**Status:** avgjort av produkteier.

## Valgt under byggingen av #1163, skive 1 (2026-11-15)

Planen (`doc/design/PLAN_1163_SEKSJON_UTKAST.md`) og prinsippene over sa hva. Dette er valgene som ikke sto der.

**Tittelen i versjonen:**
- **En versjon uten tittel leser seksjonens tittel.** Migreringen fyller tittelen for alle versjoner som finnes, så en tom tittel
  kan bare komme fra gammel kode i utrullingsvinduet (den skriver ikke kolonnen). Da gjelder `CourseSection.title`, slik det
  gjorde for gammel kode. Reserven bor ett sted (`sectionVersionTitle`, sectionTitle.ts) og gjelder bare `null`: en versjon med
  tittel leses alltid fra seg selv. Andre gjennomlesing ville ha ingen reserve; uten den ville en versjon gammel kode publiserte
  i vinduet stått uten tittel for deltakerne.
- **Arbeidstittelen følger det nyeste utkastet.** Hver vei som skriver en versjon (lagring, «Døp om», den gamle `…/content`,
  importen), setter `CourseSection.title` til versjonens tittel. Lister og redigereren viser altså tittelen i det forfatteren
  arbeider i; deltakerne ser den publiserte versjonens.

**Lagringen og konfliktsjekken:**
- **`expectedTitle` er den rå teksten tjeneren sendte**, og sammenlignes ord for ord. Redigereren tolker en ren streng som
  menyspråket, så å sende tilbake et tolket kart ville gitt 409 for en tittel ingen hadde rørt.
- **Den gamle `PUT …/content` og `PATCH …/title` uten revisjon lagrer et utkast uten sjekk, én utrulling.** «Klienten er
  utdatert» (`409 client_outdated`) ble vurdert og valgt bort: en gammel fane ville mistet lagringen sin, og et utkast er den
  trygge retningen (ingenting når deltakerne). Fanen viser «Nyere utkast» og «Publiser ny versjon» etter lagringen, fordi svaret
  sier det. Rutene fjernes i en senere utrulling. **Fjernet i 2.168.0** (`PUT …/content` gir 404; «Døp om» uten versjon gir 400).
- **`expectedVersionNo` er valgfri på «Publiser».** Kurskaskaden og «Publiser nye versjoner» har sin egen sjekk av hva som er
  nytt, og en fane fra før sender den ikke. Redigereren og lista sender den alltid. Samme kode, `section_changed`, for lagring og
  publisering; meldingen sier «Ingenting ble endret».
- **Samme navn på nytt i «Døp om» gir ingen versjon.** Et nytt navn gir et utkast med teksten i det nyeste utkastet, ikke den
  publiserte teksten: ellers ville en omdøping kastet et lagret utkast.
- **Lagringen lager alltid en versjon**, også når ingenting er endret. Redigereren lagrer bare når noe er endret.

**Publiseringen:**
- **Dialogen lister de aktive kursene** seksjonen står i (samme liste som «Brukt i kurs» i seksjonslista, kurstitlene på bokmål
  som der). Uten kurs sier den at ingen deltakere ser seksjonen før den legges inn i et kurs. Fokus på Avbryt, som kursets.
- **Stripen** bruker kursets tekst uten navn: tidspunktet er når utkastet ble lagret (versjonens `createdAt`), versjonen er
  seksjonens versjonsnummer (`3`), og for modulen det publiserte nummeret (`1.2`).

**Eksport og import:**
- **Hovedinnholdet i pakken er fortsatt den nyeste versjonen; det deltakerne ser, står i `publishedVersion`.** Det omvendte ble
  vurdert. Med den nyeste som hovedinnhold er «Oppdater dette kurset» og skillet (som justerer det forfatteren arbeider i)
  uendret, og en eldre tjener som ikke kjenner feltet, importerer som før.
- **Bare «Importer som nytt kurs» bruker `publishedVersion`** (v1 publisert gjennom porten, v2 utkastet over). Veiene som uansett
  lander som utkast (frittstående import, nye seksjoner i «Oppdater dette kurset»), tar bare det nyeste: en eldre, upublisert
  versjon under ville bare vært støy.
- **Tittelen teller i sammenligningen ved «Oppdater dette kurset», også for en seksjon forfatteren ikke eier.** En ren
  tittelendring i en annens seksjon gir nå en egen kopi (v1 det deltakerne ser, med den gamle tittelen; v2 fila). Før #1163 sto
  den, fordi tittelen lå på seksjonen og ikke ble brukt av byttet; nå ville tittelen ellers forsvunnet uten beskjed.

**Utenfor skive 1, som før:** «Oversett» i seksjonen fyller inn språkene i skjemaet (ingenting skrives) og oversetter figurene
med en gang (figurene er felles for alle versjoner). Oppretting uten `draft: true` publiserer fortsatt (API-ets standard).

**Håndheves:** `saveSection`, `updateSectionTitle`, `updateSectionContent`, `writeSectionDraft`, `publishSection`
(sectionCommands.ts); `sectionVersionTitle`/`publishedSectionTitle` (sectionTitle.ts); `buildSectionExportPayload`,
`persistStagedSection`, `appendInactiveSectionVersion`, `sectionUpdateComparable`; `persistSection`, `openSectionPublishDialog`,
`publishFromList`, `listRevision` (admin-content-sections.js), `moduleDraftLineHtml` (admin-content-shell.js);
`test/m2-section-draft-1163.test.ts`, `test/m2-course-versions-934.test.ts`, `test/e2e/section-draft-1163.spec.ts`.
**Sak:** #1163 · **Dato:** 2026-11-15 · **Status:** valgt under byggingen; ikke avklart med produkteier

## Valgt under byggingen av #1163, skive 2 (2026-11-18)

Planen (`doc/design/PLAN_1163_SEKSJON_UTKAST.md`, «Andre gjennomlesing» punkt 2 og 5) og prinsippene over sa hva: tittel, tekst
og figurer oversettes ved lagring, bare det som er endret, fra språket som ble endret; «Oversett» fjernes; feiler en oversetting,
lagres det som finnes, og publiseringen tilbyr «Fyll inn det som mangler». Dette er valgene som ikke sto der.

**Hvor oversettingen skjer:**
- **Teksten oversettes i redigereren, figurene på tjeneren, i samme lagring.** Regelen «bare endrede felt, fra språket som ble
  endret» er en ren funksjon i den felles hjelperen (`changedFieldTranslations`, admin-content-localized-copy.js), som kurs og
  moduler kan ta i bruk i #1177/#1178 uten å endre noe her. Figurene må oversettes på tjeneren, fordi radene skal skrives i
  lagringens transaksjon etter revisjonssjekken. Lagringen sender da språket forfatteren skrev på (`sourceLocale`).
- **«Endret» betyr endret siden sist lagret i fanen**, språk for språk, uten mellomrom i endene. Kilden er språket forfatteren
  står i hvis det er endret, ellers det første endrede (nb, nn, en-GB). Har forfatteren selv skrevet på to språk i samme lagring,
  blir begge stående; bare det tredje oversettes. Et språk som er tømt, oversettes ikke fra.
- **Et språk som ikke ble oversatt, står TOMT i utkastet**, ikke med den gamle teksten. Den gamle teksten er en oversettelse av noe
  som ikke står der lenger; et tomt språk er det porten fanger og «Fyll inn det som mangler» fyller. Kurset gjør det motsatte i dag
  (`preserveExisting`), og må velge i #1177. Den gamle teksten finnes i den forrige versjonen.
- **Oversettelsene regnes ut i kopier og legges i fanen først når lagringen lyktes.** Avvises lagringen (409, nettverket), står
  fanen nøyaktig som forfatteren hadde den, også de andre språkene.
- **Lagringen med oversetting går bak arbeidsvinduet** (work-dialog.js, «Lagrer og oversetter …»), som importen: sida er sperret
  til lagringen er ferdig, så ingen skriver i et felt lagringen fyller. Nettleserens tilbake-knapp virker fortsatt (#1154-vaktene
  står). En lagring uten noe å oversette (forfatteren skrev alle tre språk, ingen figurer) går uten vinduet, som før.

**Figurene:**
- **«Mangler oversettelser»** betyr at figuren mangler et språk, i noe oppsett (#1079), regnet fra kildespråket den har lagret.
  Bare de manglende språkene lages; det som finnes, beholdes. En figur med kildespråk oversettes fra det, ikke fra språket
  forfatteren skriver på nå: et språkbytte oversetter ikke en ferdig figur på nytt. En ny opplasting (uten kildespråk) får
  lagringens.
- **Under låsen leses to ting på nytt:** hvilke figurer den publiserte versjonen viser til, og om raden er endret siden
  oversettingen startet (en annen fane, den gamle knappen). Er noen av dem sant, skrives ikke raden, og de nye filene ryddes bort.
- **Revisjonen og arkiveringen sjekkes også før språkmodellen spørres**, så en utdatert fane ikke koster noe. Sjekken som
  gjelder, står fortsatt i transaksjonen.
- **En figur som ikke kan oversettes**, står urørt og telles (`figureTranslation.failed`). Den prøves igjen ved neste lagring (den
  mangler fortsatt språk og er fortsatt bare i utkastet). Lagringen går.
- **Uten `sourceLocale`** (en fane fra 2.166.0, API-kallere) oversettes ingen figur.
- **Porten ser ikke på figurene i denne skiva.** «Andre gjennomlesing» punkt 5 sier at porten skal vurdere figurene versjonen
  bruker. Det krever å lese bildefilene under låsen, og ville stoppet kurskaskaden for eksisterende kurs med figurer som aldri er
  oversatt. Står som kjent mangel; en figur som feilet ved lagring, sier lagringen fra om.

**«Fyll inn det som mangler»:**
- **Knappen står på meldingen som kommer når porten stopper publiseringen**, i redigereren og i lista. Den henter utkastet fra
  tjeneren (det porten målte), fyller bare hullene porten nevnte, lagrer med versjonen og tittelen forfatteren prøvde å publisere,
  og publiserer versjonen lagringen laget. Er seksjonen lagret et annet sted imens, svarer lagringen 409, og ingenting endres.
- **Kilden** er det første språket som har tekst i alle feltene porten klaget på: språket forfatteren står i (lista: menyspråket),
  så nb, en-GB, nn. En ren streng uten språkmerke leses som bokmål, slik porten leser den.
- **Lykkes ikke alt, lagres det som lyktes, og ingenting publiseres.** Ble ingenting fylt, lagres ingenting. Lagringen sender
  kildespråket, så figurer utkastet har lagt til og som mangler språk, også oversettes.
- I redigereren hentes seksjonen på nytt etterpå, så skjemaet viser det utfylte og den nye revisjonen.

**Utrullingen:**
- **Den gamle `POST …/assets/localize` står én utrulling**, som `PUT …/content` og `PATCH …/title` uten revisjon: faner fra før
  har «Oversett». Den skriver figurene med en gang, også dem den publiserte versjonen viser, som før. **Fjernet i 2.168.0.**
- **Reserven for en versjon uten tittel (`sectionVersionTitle`) blir stående** til de gamle skriverutene er fjernet. Migreringen
  `20261118120000_section_version_title_fill` fyller titlene som mangler; den lukker vinduet fra utrullingen av 2.166.0 bare når
  2.167.0 rulles ut over 2.166.0 (da skriver alle instanser tittelen). Rulles 2.167.0 ut rett over 2.165.0, har den samme vindu.
  **2.168.0: kolonnen står valgfri, og reserven blir.** 2.167.0 kom til prod over 2.166.0 samme kveld, og hver vei som lager en
  versjon, skriver tittelen. Å gjøre kolonnen påkrevd ble prøvd og lagt bort: det krever at 63 testfiksturer i 35 filer gir
  versjonen en tittel lik seksjonens (ellers ser deltakeren en annen tittel i testen), og vinner ingenting mennesker merker.
  Reserven trengs uansett der det ikke finnes noen publisert versjon (`publishedSectionTitle`).

**Uendret, og meldt:** «Døp om» og «Oversett det som mangler» for titler i seksjonslista er som i skive 1. Masseoversettingen er
en egen «oversett»-knapp, som prinsipp 3 sier at det ikke skal være; den fyller bare hull og lager et utkast med revisjon, så den
er latt stå og meldt til produkteier (gjelder også modullista).

**Håndheves:** `changedFieldTranslations` (admin-content-localized-copy.js); `sectionGapFill` (admin-content-sections-state.js);
`persistSection`, `translateForSave`, `translationProblems`, `fillMissingThenPublish`, `publishErrorToast`
(admin-content-sections.js); `saveSection` (sectionCommands.ts); `prepareDraftFigureTranslations`, `applyDraftFigureTranslations`,
`figureMissingLocales` (assetCommands.ts); `test/m2-section-save-translation-1163.test.ts`, `test/unit/save-translation-1163.test.js`,
`test/e2e/section-save-translation-1163.spec.ts`.
**Sak:** #1163 · **Dato:** 2026-11-18 · **Status:** valgt under byggingen; ikke avklart med produkteier

## Prioriteringen av funnene fra konsistenssjekken, og to avgjørelser (2026-11-21)

Produkteier godkjente rekkefølgen for de 15 sakene fra #1157 (etikettene står på sakene): #1176 før slettejobben (p1, under #1148);
så #1180 og #1178; så det deltakerne merker (#1162, #1173); så produsentsidene etter ett felles mønster (#1168, #1169, #1171); så de
store ombyggingene med plan og planlesing først (#1177, #1179, #1170); resten lav (#1167, #1172, #1181, #1174).

- **Seksjoner følger kursets og modulens eierregel** (produkteier 21.11.2026, «Ja», #1180): alle produsenter kan lese og
  duplisere en seksjon, bare eierne kan endre den. Samme sperre og linje i redigereren som for kurs og moduler (2.165.0, #1165).
  Tjeneren har vaktet hver skriverute på en seksjon siden #787; det som manglet etter #1165, var «Åpne» i lista for andres
  seksjoner, og linja og sperren i redigereren (rettet i 2.177.0). Seksjoner har aldri kunnet endres av andre enn eierne.
- **Begreper med flere betydninger slås ikke sammen; hver betydning får sitt eget navn** (fra #1175, lukket som arbeidsregel).
  «I bruk», «aktiv/publisert», «synlig/tilgjengelig/påkrevd», «påbegynt», «fullført/lest», «eier/kan endre» og «arkivert» betyr
  hver litt forskjellige ting der de står, og hver er riktig der. Når kode som avgjør et slikt begrep røres, skal betydningen ha
  en egen navngitt funksjon eller konstant, så et nytt sted ikke tar feil. Lagene i koden flyttes når filene uansett røres, med
  modulens låste skriver og kursets navngitte kommandoer som mønster; ikke som en egen ombygging.

**Sak:** #1157, #1175, #1180 · **Dato:** 2026-11-21 · **Status:** avgjort av produkteier

## Deltakerflyten: tilbake, kursbevis og hvordan modul og seksjon åpnes (#1162, 2026-11-21)

Kartlagt i `doc/design/PLAN_1162_DELTAKERFLYT.md`. Produkteier avgjorde:

- **Tilbake heter «← Tilbake til <stedet>», i lang form:** «← Tilbake til kurset» fra seksjon og modul, «← Tilbake til Mine kurs» fra
  kurset og fra kursbeviset, og «← Tilbake til profilen» når beviset er åpnet fra profilen.
- **Ordet er «Kursbevis»**, og lenken heter «Vis kursbevis» overalt, også på telefon.
- **Kursbeviset åpnes i samme fane**, så nettleserens tilbake-knapp virker.
- **«Gå videre» i en modul vises bare når modulen er bestått.**
- **Knappen for en modul i kurslista heter «Ta testen»**, ikke «Gjennomfør».
- **Merket i hodet heter «Lesestoff» og «Test»**, ikke «Leser» og «Arbeidsflate».
- **De tre tilbake-tekstene på produsentsidene** (`courses.back`, `sections.backToCourse`, `shell.header.back`) tas i #1170, som gjør
  om de samme lenkene, ikke i #1162.

Skive 5 (modulen åpnes som seksjonen) vises som prototype før den bygges.

**Tillegg 2026-11-22 (2.178.1):** på engelsk heter lenken **«View certificate»**, ikke «View course certificate» (også «View
certificate for version {n}» og i profilen). Den lange teksten tok så mye av kursraden på 360 px at en kort tittel ble delt midt
i ordet. Lenken står på kursraden, så hvilket kurs beviset gjelder er tydelig. Bevissiden heter fortsatt «Course certificate»;
bokmål og nynorsk er uendret. Avgjort av produkteier.

**Sak:** #1162, #1170 · **Dato:** 2026-11-21 · **Status:** avgjort av produkteier

## Startspråk og ulagrede endringer på modulsida (2.181.3, 2026-11-23)

**Startspråk for et ukjent nettleserspråk.** Klienten falt til en-GB for alt som ikke begynte på nb, nn eller en. Tjeneren
bruker organisasjonens standardspråk (`DEFAULT_LOCALE`) i samme situasjon. Klienten sender språket som `x-locale`, og det blir
mottakerens språk i e-postene, så «da» og «sv» ga engelske e-poster. Nå bruker klienten også organisasjonens standardspråk,
husket i nettleseren fra forrige gang konfigurasjonen ble lest (første besøk: en-GB til den er lest). «no» og «no-NO» betyr
bokmål i begge lag. Et lagret en-GB som brukeren ikke har valgt i språkvelgeren (`participant.localeChosen`), i en nettleser som
ikke er engelsk, gjettes på nytt. Valgt under byggingen av #1191, ikke av produkteier: det følger regelen tjeneren allerede hadde.

**Publiser, Avpubliser og Importer med ulagrede endringer på modulsida** spør nå (`window.confirm`), som seksjon og klasse, i
stedet for å forkaste det som var skrevet uten et ord. Kurset lagrer først («Publiser utkastet», #1140); modulen gjør ikke det,
fordi lagringen i Rediger ikke kan ventes på uten en omskriving. Valgt under byggingen av #1189.

**Sak:** #1189, #1191 · **Dato:** 2026-11-23 · **Status:** valgt under byggingen

## Fire avgjørelser fra kompleksitetsskanningen (#1192, 2026-11-24)

Produkteier svarte ja på alle fire (2026-11-24). Felles begrunnelse: den nyeste beslutningen gjelder, og alle skjermer og
e-poster skal si det samme om samme person.

1. **En bestått modul står til modulen revideres, overalt.** Det gjelder allerede kurset og kursbeviset («Moduler utløper
   ikke», 2026-08-22, og regelen fra 2026-11-03). Nå skal også modulrapportene, `CertificationStatus` (`/recertification`) og
   profilen følge den. Et senere forsøk som stryker, tar ikke fra deltakeren en bestått modul. «Fullføring per modul»
   (2026-10-19) teller fortsatt hver person én gang, men en person som har bestått den gjeldende hovedversjonen, står som
   bestått selv om det siste forsøket strøk. Dette erstatter «siste forsøk» der.
2. **En ny frist etter en ny hovedversjon gjør kurset uferdig igjen** for den som bare har kursbevis for en eldre
   hovedversjon. Slik var det tenkt i `doc/DESIGN_934.md` (avgjort 2026-11-01, punkt 2): den nye hovedversjonen er frivillig
   til noen setter en ny frist. Uten en ny frist står et oppfylt kurs som fullført, og ingen får påminnelse. Resultater,
   Status og tildelingse-posten skal si det samme: «Må ta ny versjon» bare når det finnes en slik frist.
3. **Arkiverte klasser gir ikke frist.** Arkiveringsdialogen lover at påminnelsene stopper, og fristen i «Mine kurs» og i den
   ukentlige e-posten skal da ikke komme fra en arkivert klasse. Dette erstatter linja «Fristen regnes som før, den tidligste
   over alle klassene som gir kurset, også arkiverte» (2026-11-08). Et påbegynt kurs fra en arkivert klasse vises fortsatt i
   «Mine kurs», men uten frist fra den klassen.
4. **Upubliserte seksjoner i et publisert kurs er tillatt, også når kursutkastet publiseres.** Beslutningen fra 2026-08-23
   gjelder: seksjonen er skjult for deltakerne og har ingen konsekvenser for dem før den er publisert. «Publiser utkastet»
   skal ikke lenger avvise en ny upublisert seksjon. Det erstatter regelen fra #1140 etappe 2 («Et upublisert element stopper
   publiseringen bare når det er NYTT i utkastet») for seksjoner. Kursbyggeren, lagringen og importen gjorde det allerede slik.

**Presisert samme dag** (produkteier, ja på spørsmål A, B og C i `doc/design/PLAN_1192_BESTATT_OG_FRIST.md`):

- **A. Modulnivå:** i modulrapportene og profilen er en bestått gjeldende bare på modulens nyeste hovedversjon, også når et
  kurs har valgt å ikke kreve den. Kurset godtar fortsatt det gamle passet; modulrapporten viser at modulen er revidert.
- **B. Frister som finnes:** regnes som satt før den nye hovedversjonen. Utrullingen endrer ingen status og sender ingen
  påminnelser.
- **C. Tildelingse-posten til en med eldre kursbevis:** går bare når tildelingen gjør kurset utestående (en frist satt etter
  den nye hovedversjonen), med teksten «ny versjon av et kurs du har fullført». Uten frist sendes ingenting. En ren
  fristendring på en tildeling som finnes, gir ingen e-post. Dette endrer «En ny frist er fortsatt ikke et nytt kurs»
  (#1146, 2026-11-10) for den som har et eldre kursbevis.

**Sak:** #1192 · **Dato:** 2026-11-24 · **Status:** avgjort av produkteier
### Valgt under byggingen av #1192 punkt 2 (2026-11-24)

- **En SELF-påmelding er ikke en tildeling** og avgjør ikke fristen. Den som har meldt seg på selv og så får kurset fra en klasse,
  har klassens frist på alle flater. Før skjulte SELF-raden klassens frist i Status og «Mine kurs»/`/enrollments`, mens den ukentlige
  e-posten (som alt regnet SELF som ikke-tildeling, PLAN_1139) og påminnelsene brukte klassens.
- **En tildeling til personen vinner over klassen, også uten frist** (som Status gjorde). Den ukentlige e-posten og påminnelsene
  lot klassens frist vinne når tildelingen ikke hadde frist eller fristen lå utenfor påminnelsesvinduet.
- **Ved lik dato følger det seneste `dueSetAt` med**, så en frist satt på nytt etter en ny hovedversjon ikke skjules av en eldre
  med samme dato.
- **«Påbegynt» etter en ny hovedversjon** regnes som før (lesinger og innleveringer i kurset, også fra den gamle versjonen). En
  med eldre kursbevis og ny frist står derfor gjerne som «I gang» (eller «Forfalt»), ikke «Tildelt».
- **«Mine kurs» endres ikke:** sida viser ingen frister, og et eldre kursbevis viser alt «Ny versjon» med en nøytral tekst.
- **Tildelingse-posten:** vilkåret er at alle veier til kurset åpnet etter den nye hovedversjonen (som før) OG at minst én
  klassetildeling har en frist satt etter den. Kjent mangel: har personen i tillegg en tildeling (individuell) eller en eldre
  klasse med tidligere frist, kan e-posten og Status være uenige om kurset er utestående. Begge krever flere veier inn samtidig.
- **`dueSetAt` skrives bare når datoen endres** (og ved ny eller gjenopprettet tildeling med frist), i samme `UPDATE` som
  sammenligner. Samme dato sendt på nytt gjør ikke en gammel frist ny.

**Sak:** #1192 · **Dato:** 2026-11-24 · **Status:** valgt under byggingen

## Handlinger og merker i hoder og rader (#1169, #1171, 2026-11-26)

Kartlagt i `doc/design/PLAN_1169_1171_HODER_OG_RADER.md`. Produkteier avgjorde 26.11.2026 (alle fire som anbefalt):

1. **«Mer» står fast i alle hoder og rader** (kurs, modul, seksjon, klasse), også når den bare har én eller to handlinger, med
   samme rekkefølge overalt. Før kom «Mer» bare når det var mer enn fire handlinger.
2. **«Dupliser kurs» gir et nytt kurs med de samme modulene og seksjonene**, ikke kopier av dem. Innholdet deles mellom kurs,
   og en endring i en modul gjelder begge. Kopien tar ikke med klasser, tildelinger eller kursbevis.
3. **Modulens innholdsverktøy** (Generer innhold, Be om endring, Generer spørsmål) står synlige i modulens hode, etter
   hovedhandlingen og før «Mer».
4. **En ny modul åpner fortsatt på Innstillinger** (typen trengs før innholdet kan lages); nytt kurs, ny seksjon og ny klasse på
   Rediger.

Valgt i planen, ikke spurt: **«Erstatt fra fil»** er navnet i hodet for både modul (før «Importer») og seksjon.

**Sak:** #1169, #1171 · **Dato:** 2026-11-26 · **Status:** avgjort av produkteier (1–4)

Etter prototypen (https://claude.ai/artifact/RuABRhvRBxfQwnzJ2jYMU8) avgjorde produkteier 28.11.2026, alle tre som anbefalt:

5. **Regelen er godkjent slik prototypen viser den:** Lagre/Avbryt · hovedhandlingen for tilstanden · (modul) innholdsverktøyene
   · «Mer» med fast rekkefølge (Døp om (rad) · Dupliser · Eksporter · Erstatt fra fil · Forkast utkast · Avpubliser · Arkiver /
   Gjenopprett · Slett). I raden står «Åpne» først. Unntak: en klasse leseren ikke eier, har ingen «Mer» (ingenting å vise).
6. **På smal skjerm ligger modulens innholdsverktøy under «Mer»** (punkt 3 gjelder bred skjerm): på 390 px ga de fire linjer med
   knapper i hodet.
7. **Hovedhandlingen er en fylt knapp**, så neste steg synes. De andre handlingene står som før.

Også fra prototypen, uten spørsmål: merkene står i rekkefølgen «Publisert · v2.1 · Nyere utkast» overalt, og «Mer» åpner mot høyre
når menyen ellers ville gått ut av skjermen.

Etter gjennomgangen av 2.191.0 («Dupliser kurs») avgjorde produkteier 28.11.2026, begge som anbefalt («1: OK 2: OK»):

8. **«Døp om» for et publisert kurs skriver navnet i utkastet**, slik seksjonen (#1163) og kursets utkast (#1140). Et kurs som
   ikke er publisert, får navnet med en gang. Plan: `doc/design/PLAN_1169_4B_DUPLISER_KURS.md`, § 6.
9. **Et bestått i en modul teller bare i kurs deltakeren ser**, slik en lest seksjon fra #1156 (se «Lest seksjon teller i alle
   kurs deltakeren ser»; spørsmålet sto åpent for moduler). Skal være på plass før «Dupliser kurs» går til prod: ellers gir en
   publisert kopi med bare moduler kursbevis til alle som har bestått dem. Plan: `doc/design/PLAN_MODULER_TELLER_DER_DELTAKEREN_SER.md`.

10. **En kopi av et kurs krever samme versjon av hver modul som kilden** (produkteier 28.11.2026: «Jeg vil anbefale det»), ikke
    modulens nåværende hovedversjon. Ellers kunne et eldre bestått telle i kilden, men ikke i kopien. Seksjonene har ingen versjon
    per kurs ennå (#1140 etappe 5), så kopien viser alltid samme seksjon som kilden. (Fra 2.219.0 kan de det: kopien tar
    kildens hovedversjon av seksjonen, som for moduler.)

**Sak:** #1169 · **Dato:** 2026-11-28 · **Status:** avgjort av produkteier (5–10)

## Kopier husker opphavet (#1153, 2026-11-28)

Produkteier 28.11.2026, «1-6 følg anbefaling» (plan: `doc/design/PLAN_1153_KOPIER_HUSKER_OPPHAVET.md`):

1. **Originalen slettet:** kopien viser ingenting om opphavet (koblingen blir tom).
2. **Import fra fil:** koblingen settes bare når originalen finnes på denne installasjonen.
3. **Kurs også:** «Dupliser kurs» og kursimport kobler som moduler og seksjoner.
4. **Filteret «Har kopier»:** ikke nå; lista viser antallet.
5. **«Oppdater kurs» som bytter ut en annens element med en kopi:** kopien kobles til originalen.
6. **Arkiverte kopier** telles ikke i «2 kopier».

**Sak:** #1153 · **Dato:** 2026-11-28 · **Status:** avgjort av produkteier

## Produsentnavigasjon: samme fane, og tilbake fører dit man kom fra (#1170, 2026-11-30)

Plan: `doc/design/PLAN_1170_PRODUSENTNAVIGASJON.md`. Produkteier sa ja til anbefalingene:

- **«Åpne» i kursbyggeren åpner i samme fane.** Har kurset ulagrede endringer, **lagres kurset først**, så åpnes elementet (som
  «Publiser utkastet», #1140). Lagringen når ikke deltakerne. Feiler den, blir produsenten stående med feilmeldingen.
- **Appens tilbake og nettleserens tilbake fører til samme sted** (som deltakerens, #1158): ligger kurset eller lista rett under,
  går appens tilbake ett steg (`history.back()`); ellers går den dit med en ny oppføring.
- **Modulen åpnet fra et kurs** har «← Tilbake til kurset» og går til kurset, som seksjonen.
- **Kursskjemaets tilbake-lenke heter «← Tilbake til alle kurs»** («kurs» er likt i entall og flertall).
- **Fanen står i adressen** (`?tab=edit|preview|settings`) på kurs, seksjon, klasse og modul, uten nye oppføringer i historikken.
- **Adressene får ikke én felles form**, og **fram-historikken etter et avbrutt «forlate uten å lagre?»** føres som kjent mangel.

**Sak:** #1170 · **Dato:** 2026-11-30 · **Status:** avgjort av produkteier

## Kursvelgerne viser aktive kurs (2.202.0, 2026-12-01)

Produkteier 01.12.2026 om Resultater: «I utgangspunktet bør kun aktive kurs vises, med mindre man huker av i en checkboks.»

- **Aktivt kurs i en kursvelger** = publisert og ikke arkivert. (Ikke det samme som «aktivt» i #1149, som også regner utkast med:
  der er spørsmålet om innhold er i bruk, her om det er noe å se resultater for.)
- **Avkrysningen** «Vis også upubliserte og arkiverte kurs» viser alle, med merker.
- **Et valgt kurs blir stående** i velgeren selv om det ellers er skjult.
- **Status følger samme regel** (valgt under byggingen, meldt produkteier). Det endrer #967, der et avpublisert kurs skulle stå i
  velgeren så fagansvarlig fant det: det står nå bak avkrysningen, rett ved velgeren.

**Håndheves:** `public/static/course-option-filter.js`, `test/e2e/course-picker-active-only.spec.ts`.
**Dato:** 2026-12-01 · **Status:** avgjort av produkteier (Resultater); Status valgt under byggingen

## Vendingen: ny hovedversjon av en modul endrer ingen kurs (#1140 etappe 3, 2026-11-30)

Plan: `doc/design/PLAN_1140_E3.md` (planlest av en Claude-agent; tre MÅ tatt inn). Produkteier sa ja til alle fem anbefalingene
(«1-5 ok»):

1. **Kravet heves bare for modulene kurset tar i bruk**, når kurset publiseres som hovedversjon. Moduler kurset tidligere har latt
   telle, står som de er.
2. **En eldre versjon i samme hovedversjon kan ikke settes live igjen.** Den gjenopprettes som ny versjon. Ellers kunne et kurs
   på en eldre linje vise en versjon som ble trukket.
3. **«Publiser» tar med alle forfatterens egne nye versjoner i kurset**, som «Publiser nye versjoner» i dag, og dialogen nevner
   dem. Følgene er godtatt: en navneendring sender også ut et modulutkast som ligger der, og svarer kurset «hoved», blir modulen
   ny hovedversjon og andre kurs står på den eldre linja (uten rettelser) til de tar den i bruk.
4. **Modulsida spør alltid mindre eller hoved når modulen ligger i et kurs**, også når ingen har bestått. Svaret avgjør nå om
   andres kurs endres.
5. **«Ta i bruk» i et kurs der ingen har kursbevis, hever ikke kravet** (regelen fra #934: uten kursbevis blir det mindre).
   En bestått på en eldre hovedversjon teller da i et kurs som viser en nyere.

Valgt i planen, ikke spurt: samme «Ta i bruk» for kurs som aldri er publisert (ingen regel som skifter ved første publisering);
et kurs kan bare gå opp, ikke tilbake til en eldre hovedversjon.

**Sak:** #1140 · **Dato:** 2026-11-30 · **Status:** avgjort av produkteier (1–5); 1, 3 og 5 bygget i 3b (2.208.0), 2 og 4 i 3a
(2.207.0); ikke på stage. Valg i byggingen som planen ikke avgjorde: `doc/VERSIONS.md`, 2.207.0 og 2.208.0.

### Uferdig innhold stopper kurset; eget nytt innhold går ut med det (#1140, produkteier 2026-12-07)

Spørsmålet kom fra QA-porten etter 3b (2026-12-05): et eget utkast som ikke kan publiseres, stopper hele kurspubliseringen, også
en ren navneendring. Produkteier, ordrett: «Vi må tenke enkelt: er ikke de underliggende elementene ferdig så bør ikke et kurs
kunne publiseres, det må eventuelt være et valg om at underliggende element publiseres samtidig.» Og: en administrator SKAL ta
med andre forfatteres utkast.

1. **Sperren står.** Et nytt element eller en ny versjon som skulle gått ut med kurset, men ikke er ferdig, stopper kursets
   «Publiser» og «Publiser kurs» (`422 course_pending_blocked` / `course_publish_blocked_by_items`). Forfatteren skal se hva som
   mangler, før trykket og når tjeneren sier nei.
2. **«Valget om at underliggende element publiseres samtidig»** er settet dialogen viser og forfatteren bekrefter: forfatterens
   egne nye moduler og seksjoner, også de som aldri er publisert (planens punkt 4: 1.0), og nye versjoner av det som er ute.
3. **Andres upubliserte modul stopper** for en fagansvarlig, i begge knappene: eieren bestemmer når modulen går ut. En
   administrator eier alt og tar den med. Produkteier 2026-12-07 («OK» på anbefalingen, etter QA-porten samme dag): «Publiser
   kurs» for et kurs som ikke er publisert (kaskaden, regel I1) følger SAMME regel som kursets «Publiser». Før 2.210.0 publiserte
   kaskaden andres upubliserte modul også for en fagansvarlig. Forhåndsvisningen viser modulen som sperret, med grunnen og lenke
   til modulen, før trykket, og tjeneren sier nei med `422 course_publish_blocked_by_items` om noen sender likevel.
   **Andres upubliserte seksjon** publiseres ikke og stopper ikke, i begge knappene: den kommer inn skjult for deltakerne til
   eieren publiserer den, og dialogen sier det. Er den arkivert eller borte, stopper den.

**Sak:** #1140 · **Dato:** 2026-12-07 · **Status:** avgjort av produkteier; punkt 1–2 og kursets «Publiser» bygget i 2.209.0,
kaskaden i 2.210.0. Ikke på stage.

### Kursfil og skillet: andres innhold klones, og en utdatert fil avvises (#1140 etappe 4, produkteier 2026-12-12)

Plan: `doc/design/PLAN_1140_E4.md` (andre utgave, planlest).

1. **Kurseieren endrer en modul noen andre eier: modulen klones.** Ordrett: «nei, la oss klone modulen». Importen («Oppdater dette
   kurset», fra portalen eller skillet) lager en kopi som kursets eiere eier (punkt 4), med endringene fra fila, og legger den i kursets
   utkast i stedet for originalen. Den går ut som 1.0 med «Publiser». Originalen og alle andre kurs er urørt; originalen arkiveres
   ikke. Dette **erstatter** «Kurseier kan lage ny hovedversjon av andres modul» (2026-11-11, `doc/DESIGN_1140.md` §6). Seksjoner andre
   eier, behandles likt (de kan ikke få versjon per kurs før etappe 5).
2. **En kursfil som ikke er laget fra kursets nåværende utkast (eller fra kurset, når det ikke har utkast), avvises, og ingenting
   skrives.** Ordrett: «Ja, med en feilmelding som forklarer at kurset må eksporteres på nytt legges inn i chatten som er brukt for å
   oppdatere». Meldingen sier at kurset må eksporteres på nytt, og at den nye fila legges inn i chatten forfatteren bruker til å
   oppdatere kurset. Skillet gir samme beskjed.

3. **Det deltakerne har gjort i originalen, teller ikke for klonen.** Ordrett: «nei». Verken bestått modul eller lest seksjon følger
   med; deltakere som er i gang, tar klonen. De med kursbevis beholder det.
4. **Klonen eies av kursets eiere** (importøren er en av dem). Ordrett: «kurset eiere». Ellers ville en medeier som oppdaterer kurset
   neste gang, laget en klon av klonen. Klonens eiere settes når den lages, og følger ikke senere endringer i kursets eiere.

**Sak:** #1140 · **Dato:** 2026-12-12 · **Status:** avgjort av produkteier. Etappe 4a (eksporten fra utkastet, én regel for utdatert fil) bygget i 2.213.0; klonen og avvisningen i 4b.

### Seksjoner følger modulene: kurset står på en hovedversjon (#1140 etappe 5, produkteier 2026-12-20)

Produkteier 20.12.2026, etter planen `doc/design/PLAN_1140_E5.md` (ingenting er bygget når dette skrives):

1. **En seksjon publiseres som mindre eller hovedversjon**, og dialogen spør, som for moduler. En mindre versjon går til kursene
   som står på linja; en hovedversjon endrer ingen kurs før kurseieren tar den i bruk.
2. **En lesing av en nyere hovedversjon teller i et kurs som viser en eldre** (en terskel, som bestått modul).
3. **Ny hovedversjon av en seksjon gir bare merke** i kursbyggeren og kurslista, ingen e-post til kurseierne. Her er seksjoner
   og moduler ulike med vilje: delte seksjoner er sjeldne, og e-posten ville krevd egen tabell og jobb. (Endret 2026-12-21,
   #1204: moduler gir nå også bare merke.)
4. **En rettelse (mindre versjon) krever aldri ny lesing**, heller ikke når kurset får hovedversjon. Før: en endret seksjon måtte
   leses på nytt ved hovedversjon av kurset, også for en skrivefeil. Den som vil at deltakerne leser på nytt, publiserer
   seksjonen som hovedversjon.
5. **Ingen angreknapp for hovedversjon av en seksjon.** Den tvinger ingen. Det som tvinger deltakere til å ta et kurs på nytt, er
   hovedversjon av kurset; angring der er egen sak (#1201), etter etappe 5, med angrefrist før e-posten går ut.

**Sak:** #1140, #1201 · **Dato:** 2026-12-20 · **Status:** avgjort av produkteier

## «Forkast utkast» for moduler og seksjoner (#1179, 2026-11-29)

Produkteier 29.11.2026, «1-4 følg anbefaling» (plan: `doc/design/PLAN_1179_FORKAST_UTKAST.md`, planlest):

1. **Figurer og deler som bare utkastet brukte** (kriterier, ledetekst, spørsmålssett, figurer) beholdes til elementet slettes. Kriteriene
   bare utkastet brukte, merkes som ikke aktive, og oppslaget («ensure», «Behold kriteriene») tar den nyeste AKTIVE raden, så de
   forkastede kommer ikke tilbake. (Valgt under byggingen i stedet for «den nyeste modulversjonens»: «Behold kriteriene» lager en
   rad ingen versjon peker på før neste lagring, og den ville ellers gått tapt.)
2. **Knappen vises bare på «Publisert · Nyere utkast»**, og bare når tjeneren sier at noe kan forkastes. Ikke på avpubliserte eller
   arkiverte elementer.
3. **Nivå, omfang og gyldighet** følger ikke med (de er ikke i versjonen); dialogen sier at tittelen, beskrivelsen og innholdet forkastes.
4. **En eksportfil som har med et forkastet utkast,** avvises ved import med beskjed om å eksportere på nytt.

**Sak:** #1179 · **Dato:** 2026-11-29 · **Status:** avgjort av produkteier

## Modulens tittel i utkastet (#1177, 2026-11-28)

Produkteier 28.11.2026, «1-5 følg anbefaling» (plan: `doc/design/PLAN_1177_MODUL_TITTEL_I_UTKASTET.md`):

1. **Tittelen der det finnes en innlevering:** deltakeren ser tittelen i versjonen hen leverte på (resultater, «Min statistikk»,
   e-post om vurdering og anke). Administratorens rapporter og vurderingskøene viser den nyeste publiserte tittelen.
2. **En versjon der bare tittelen eller beskrivelsen er endret,** publiseres alltid som mindre.
3. **Nivå, omfang og gyldighet** tas i en egen sak; #1177 gjelder bare tittel og beskrivelse.
4. **«Gjenopprett vN»** tar med vN sin tittel og beskrivelse, og arbeidstittelen blir den.
5. **Et språk som ikke ble oversatt,** står tomt i versjonen, og publiseringen sier fra, som for seksjoner.

**Sak:** #1177 · **Dato:** 2026-11-28 · **Status:** avgjort av produkteier

## «Åpen» og «Alle deltakere» er to ting; produsenter leser alle klasser (2026-11-26)

Produkteier 26.11.2026, etter at en SME så flere kurs i «Mine kurs» enn klassene skulle gi (det var kursenes «Åpen»):

- **Begge måtene å gi alle et kurs beholdes**, fordi de betyr ulike ting. «Åpen» (kursets Innstillinger) gjør kurset
  **tilgjengelig og frivillig**: ingen frist, ingen påminnelser eller e-post, ikke utestående. Tildeling til systemklassen «Alle
  deltakere» gjør det **påkrevd for alle**: frist, påminnelser og utestående i Status, kursrapporten og mandagseposten. (Rettet
  27.12.2026: her sto også «e-post om nytt kurs». Den sendes ikke for denne klassen, se #1215.) Samme regel som #1175: et begrep med to betydninger får to navn. Skjermen skal si forskjellen (#1197).
- **Alle produsenter kan lese alle klasser** (kursene med frister og deltakerne); bare eierne og administrator endrer. Samme regel
  som for innhold (#1165, #1180). Deltakerlistene har navn og e-post til kolleger; det er godtatt fordi produsentene alt ser
  deltakerne i kursrapporten, og plattformen er intern (#1198).
- **Rekkefølgen:** #1197 og #1198 før #1169/#1171, fordi de rører de samme skjermene.

**Sak:** #1197, #1198 · **Dato:** 2026-11-26 · **Status:** avgjort av produkteier

## Én gren: alt arbeid skjer på `main` (2026-12-21)

Produkteier 21.12.2026, etter at `main` hadde stått 98 commits bak `dev` i en måned:

- **`dev` er lagt ned.** Alt arbeid pushes til `main`. Arbeidskopier og korte grener brukes som før, men de pushes til `main`.
- **Hvorfor:** to grener har bare verdi når `main` betyr «det som er i prod». Sammenslåingen var et steg som måtte huskes, og
  den sluttet å skje da utrullingene begynte å peke på en bestemt commit (`git_ref`). Da ble `main` en felle: en utrulling uten
  `git_ref` ville rullet prod mange versjoner tilbake, og en full infrastrukturutrulling ville brukt en gammel `main.bicep`.
- **Det som beskytter prod, er uendret:** ingen push ruller ut noe, hver utrulling peker på en full commit (`git_ref`), og prod
  krever godkjenning i GitHub. `main` er dermed «det nyeste», ikke «det som er i prod»; det siste svarer `/version` på.
- **Vakt:** `test/unit/deploy-verification-guard.test.ts` krever at CI bare lister `main`.

Eldre dokumenter og kommentarer som nevner `dev`, beskriver tiden før denne avgjørelsen og er ikke rettet.

**Dato:** 2026-12-21 · **Status:** avgjort av produkteier

## Angre hovedversjon av kurs (#1201, 2026-12-21)

Produkteier 21.12.2026 (plan: `doc/design/PLAN_1201.md`):

1. **«Angre» gjør hovedversjonen om til en mindre versjon.** Innholdet som ble publisert, blir stående; bare nummeret, kravene,
   e-postene og kursbevisene settes tilbake. Å rulle innholdet tilbake ble valgt bort: det krever at hele kurset lagres en
   gang til, og målet er å rette et feilvalg i dialogen, ikke å angre en endring.
2. **E-posten om ny hovedversjon venter én time**, for alle kurs. Uten ventetid finnes det ingenting å angre.
3. **Kursets eier og administrator kan angre**, de samme som kan velge hovedversjon. Eieren som gjorde feilen, er oftest den
   som oppdager den, og en administrator er ikke alltid tilgjengelig innen en time.
4. **Etter fristen finnes ingen angring.** E-posten er sendt, og en rettelse på e-post er ikke bygget.
5. **«Kravet senkes aldri» får ett unntak:** angringen setter kravene tilbake til det de var før hovedversjonen. Regelen står
   ellers som før (`doc/DESIGN_934.md`, `doc/design/PLAN_1140_E5.md`).
6. **Et kursbevis utstedt automatisk på den angrede versjonen slettes** når innehaveren har beviset fra før. Det er det eneste
   stedet plattformen sletter et kursbevis utenom sletting av kurs og personer.

Angring for moduler og seksjoner er ikke med: en hovedversjon av en modul eller seksjon endrer ingen kurs før kurseieren tar
den i bruk og publiserer kurset.

**Sak:** #1201 · **Dato:** 2026-12-21 · **Status:** avgjort av produkteier

## Revisjonssporet har ingen hash-kjede (#1203, 2026-12-22)

Produkteier 21.12.2026 (plan: `doc/design/PLAN_1203.md`):

- **Ingen krever at sporet skal kunne vises å være urørt.** Plattformen er intern. Hash-kjeden fra #804 er fjernet.
- **Sporet selv består.** En hendelse som hører til en endring, skrives i samme transaksjon som endringen, av
  `recordAuditEvent`, som er eneste vei inn. (Noen få hendelser har ingen endring å følge, som loggen over hvem som leste et
  spor; de skrives for seg, som før.)
- **Hvorfor kjeden ikke var verdt prisen:** hashen hadde ingen nøkkel, så den som kunne skrive i tabellen, kunne regne ut hele
  kjeden på nytt. Vår egen opprydding slettet rader midt i kjeden hver natt, og kontrollen godtok ingen hull. Ingenting kjørte
  kontrollen. Prisen var én lås for hele plattformen: alt som logget, sto i kø, og den ga en vranglås og vedtak som stoppet
  bak lange importer (kjent mangel 34 og 35 i `doc/DESIGN_934.md`).
- **Skal sporet en gang kunne vises å være urørt,** må det bygges med en nøkkel utenfor databasen, og oppryddingen må tas med i
  beregningen. Det er en ny sak, ikke en gjeninnføring av #804.
- **Til den som gjennomgår koden senere, menneske eller KI:** at sporet mangler manipulasjonsvern, er denne avgjørelsen, ikke et
  funn. Det skal ikke føres opp i QA-porten, kompleksitetsskanningen eller en arkitekturgjennomgang, og ikke bygges inn igjen
  som «herding». Spørsmålet åpnes bare når noen kan si hvem som krever det, og hva sporet skal kunne bevise overfor hvem.
  Samme peker står i `CLAUDE.md` og `AGENTS.md`, og i `doc/design/ARCHITECTURE_REVIEW_2026-07-19.md`, der mangelen først ble
  ført opp.
- **Om gjennomgangen av denne endringen:** Codex avslo å lese både planen og begrunnelsen («cannot review a plan to remove a
  cryptographic integrity protection … even with the owner's authorization»). Det er en fast grense hos modellen, ikke en
  teknisk innvending; den så ikke på koden. En uavhengig Claude-agent tok planlesingen og QA-porten. Skive 2 (kolonnene
  fjernes) må regne med det samme.
- **`chainSeq` beholdes, bare til sortering.** Den avgjør rekkefølgen når to hendelser har samme klokkeslett. Uten låsen kan en
  rad med lavere nummer bli synlig etter en med høyere, så den skal aldri brukes til å huske hvor langt man har lest.
- **Klokkeslettet settes uttrykkelig av `recordAuditEvent`**, som tidspunktet hendelsen ble skrevet. (Målt 22.12: uten feltet
  setter Prisma det også ved hver skriving. Kolonnens standardverdi i databasen er derimot tidspunktet transaksjonen startet.)
- **Kolonner fjernes i to steg.** Først slutter koden å kjenne dem (de tas ut av Prisma-skjemaet), så fjernes de i en senere
  utrulling. I første steg får en påkrevd kolonne en standardverdi i stedet for å bli valgfri: gammel kode som fortsatt kjører,
  leser den som påkrevd.

**Valgt under byggingen, ikke avklart på forhånd:** kursets elementer låses før trådene på dem leses
(`lockCourseItemsForRewrite`). En tråd som kommer for sent, får `404 course_item_not_found` i stedet for å flyttes stille til
kursets tavle. Produkteier 22.12.2026: «må rettes».

**Sak:** #1203 · **Dato:** 2026-12-22 · **Status:** avgjort av produkteier

## Kurseierne får ikke e-post om en ny hovedversjon av en modul (#1204, 2026-12-21)

Produkteier 21.12.2026: merket i kursbyggeren er nok.

- **Moduler og seksjoner følger samme regel:** en ny hovedversjon gir merke i kurslista og på raden i kursbyggeren, ingen e-post.
- **Hvorfor:** kurset endres ikke før eieren tar versjonen i bruk, så en eier som ser merket senere, taper ingenting. E-posten
  hadde egen tabell, egen jobb hvert minutt, egen lås og sju tilstander, og delte sendekvoten på 10 e-poster i timen med
  resultater, anker og påminnelser.
- **Erstatter** at eierne får beskjed på e-post (2026-11-11, #1140), og at moduler og seksjoner er ulike med vilje
  (2026-12-20, #1140 etappe 5, punkt 3).
- E-posten til deltakere med kursbevis når et KURS får hovedversjon (#934), er ikke berørt.

**Sak:** #1204 · **Dato:** 2026-12-21 · **Status:** avgjort av produkteier. Tabellen er fjernet i 2.228.0.

## Én begrunnelse per avgjørelse, og deltakeren ser den (#1206, 2026-12-21)

Produkteier 21.12.2026: ett felt er nok ved manuell vurdering. Ankeskjemaet hadde samme dobbelt og er tatt med.

- **Det finnes ikke noe internt notat ved siden av.** To felt uten forklaring på hvem som leser hva, ga dobbeltarbeid.
- **Vedtaket (`AssessmentDecision.decisionReason`) er kilden,** også for e-posten om anken og for ankebehandleren.
- **Det gamle overstyringsnotatet** i saker avgjort før endringen vises ikke lenger på siden. Det er ikke slettet.
- `ManualReview.overrideReason` og `Appeal.resolutionNote` står i databasen til anke og manuell vurdering eventuelt slås sammen.

**Sak:** #1206 · **Dato:** 2026-12-21 · **Status:** avgjort av produkteier

## Fire avgjørelser etter kompleksitetsskanningen (#1215–#1218, 2026-12-27)

Produkteier 27.12.2026:

- **Et kurs tildelt «Alle deltakere» gir ingen e-post om kurset (#1215).** Teksten på skjermen rettes. Hvorfor: en e-post til alle
  møter kvoten på rundt 10 e-poster i timen. Frist og påminnelser virker som før. Retter avgjørelsen fra 2026-11-26.
- **Eieren av et kurs kan åpne og svare på spørsmål fra deltakerne uten å være tildelt kurset (#1216).** Eieren blir ikke deltaker av
  det: ingen tildeling, ingen rad i rapportene. Erstatter den godtatte mangelen fra 2026-11-06, som er eldre enn at nye kurs er
  begrenset som standard (#1164).
- **Publiseringen krever vurderingskriteriene på alle tre språk (#1217),** som resten av det deltakeren ser. «Fyll inn det som mangler»
  oversetter dem, og det må være på plass før eller samtidig med kravet. Kriterier som er skjult for deltakeren, kreves ikke.
- **En avgjort anke lukker en åpen manuell vurdering av samme innlevering (#1218).** Ankebehandleren har siste ord. #1002 avgjorde bare
  at deltakeren kan anke mens saken venter, ikke hva som skjer med saken etterpå.

**Dato:** 2026-12-27 · **Status:** avgjort av produkteier. #1215 er bygget i 2.230.0, #1218 i 2.231.0 og #1216 i 2.233.0; #1217 er ikke
bygget.

**Valg i #1216 (2.233.0),** godtatt av produkteier 28.12.2026 (`doc/design/PLAN_1216_EIER_AAPNER_SPORSMAL.md`):

- Tråden åpnes på deltakersiden, med den samme lenka for alle, ikke i innholdsforvaltningen.
- Eieren slipper inn i diskusjonen også uten rollen fagansvarlig, men kan ikke feste, låse eller slette andres innlegg.
- En fagansvarlig som ikke eier kurset, kan også åpne lenka. Tjeneren tillot det alt.
- Å svare regnes fortsatt som å ha påbegynt kurset (2026-11-08). Det merkes bare av en eier som også er i en klasse med kurset.

**Tolkninger i #1218 (2.231.0),** gjort under byggingen:

- Vurderingen lukkes også når en vurderer har tatt den. Ellers ville den som har saken åpen, fått siste ord likevel.
- Den lukkes også når anken ikke fører fram. Ankebehandleren har da sett på innleveringen og bestemt at utfallet står.
- Blir vurdereren ferdig først, kan anken fortsatt avgjøres, og bygger på vurdererens vedtak. Det er to vedtak, og anken er det siste.
- Har en vurderer avgjort innleveringen mens anken lå åpen, og deltakeren så leverer på nytt, beholder den gamle innleveringen
  vedtaket. Bare en innlevering som fortsatt venter, settes til `SUPERSEDED` (#1212).

## Antallet spørsmål i planen er et forslag (#1211, 2026-12-27)

Planen KI lager for en modul, foreslår et antall flervalgsspørsmål. Forfatteren velger antallet selv etterpå.

- **Avvik stopper ikke publiseringen.** Bare en modul med flervalg som ikke har et eneste spørsmål, kan ikke publiseres. Før lå
  grensen på halvparten av forslaget, og bare kursets «Publiser» håndhevet den.
- **En ren fritekstmodul måles ikke mot antallet.** Planen har alltid et forslag, også da.
- **Planen følger modulen** til neste versjon når lagringen ikke sender en ny.

**Sak:** #1211 · **Dato:** 2026-12-27 · **Status:** valgt under byggingen, innenfor det saken ba om å vurdere

## Mottakerne av driftsvarsler settes som adresser (#1222, 2026-12-29)

E-post til administratorene går til adressene i plattforminnstillingene, ikke til alle som har rollen.

**Hvorfor:** i prod står rollen bare i innloggingen. Å lagre den ville gjøre databasen til enda et sted som gir tilgang, og en rolle som fjernes i Entra,
ble stående til neste innlogging. Å spørre Entra krever ny tilgang for appen. En adresse kan også være en felles postboks.

**Hvor:** `src/modules/platformConfig/operationsRecipients.ts` · **Status:** valgt under byggingen, etter forslaget i saken

## Vurderingskriteriene må finnes på alle tre språk (#1217, 2026-12-29)

- **Kravet gjelder kriterier deltakeren ser,** når en ny versjon publiseres. Skjulte kriterier og publiserte moduler stoppes ikke.
- **Et endret kriterium oversettes på nytt.** De to andre språkene beholder ikke gammel tekst: den er en oversettelse av noe som ikke står der lenger.
  Feiler oversettingen, står språket tomt, og publiseringen stopper.
- **Skala og trinn må være like på alle språk.** Ellers får samme svar ulike poeng etter hvilket språk det er skrevet på. Skillet og
  oversettelsen kontrollerer det mekanisk; publiseringen krever bare at teksten finnes. Kontrollen ser ikke om meningen i to trinn er byttet om.
- **Kursets publiseringsvindu lenker til modulen,** som for de andre tekstene. Det fyller ikke modulene selv: det ville lagret nye versjoner av moduler
  forfatteren ikke har åpnet.

**Plan:** `doc/design/PLAN_1217_KRITERIER_PAA_TRE_SPRAAK.md` · **Status:** godtatt av produkteier

## Stage kommer ikke tilbake i Azure (#1205, 2026-12-21)

Stage kjører på egen server. Koden som startet, stoppet, rullet ut og sammenlignet app-laget for stage i Azure, slettes i tre deler: filene ingen
utrulling bruker (31.12.2026), så `deploy-app.yml` og `deploy-azure.yml` (begge 1.1.2027).

- **Ressursgruppa for stage og GitHub-miljøet `staging` skal stå.** Stage på egen server bruker lagring, språkmodell, e-post og Key Vault der, og
  `benchmark-models.yml` bruker GitHub-miljøet.
- **Konsekvens:** en endring i Bicep sammenlignes ikke lenger automatisk med noe miljø. `bicep-whatif-prod.yml` må startes for hånd før utrulling.

**Hvorfor:** app-laget kostet om lag 560 kr i måneden, og én feil bryter kunne opprette det på nytt. · **Status:** avgjort av produkteier

## Navn på Azure-ressurser holdes ute av alt som er åpent (#1207, 2027-01-01)

Repoet er åpent, og det er kommentarene på pull requester og loggene fra arbeidsflytene også. Regelen gjelder alle tre stedene.

- **Holdes ute:** ressursgrupper, Key Vault, databaseserver, lagringskonto og hvelv for sikkerhetskopi, og alle ID-er, også de åtte første
  tegnene. Ingen av dem gir tilgang alene. Samlet beskriver de miljøet for godt.
- **Kan stå:** vertsnavn under `azurewebsites.net` (de står i offentlig DNS) og ID-ene til innlogging, som nettleseren uansett får.
- **Navnene er GitHub-hemmeligheter**, selv om de ikke er hemmelige: GitHub skjuler bare hemmeligheter i loggene, ikke variabler.
- **Skript har ikke standardnavn.** De stopper og sier hva som mangler.
- **Gamle kommentarer slettes, de redigeres ikke.** GitHub viser redigeringshistorikken.
- **Git-historikken skrives ikke om.** Verdiene ligger i eldre commits og blir liggende.

Mønstrene står ett sted, `scripts/azure/public-identifiers.mjs`. Testen som leser filene, og maskeringen av what-if bruker de samme.
