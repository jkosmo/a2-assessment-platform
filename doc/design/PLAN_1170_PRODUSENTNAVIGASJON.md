# Produsentnavigasjon (#1170) — plan

Kartlagt i koden 29.11.2026 (2.200.1, agent; linjetall under er fra da). Mønsteret er deltakerens (#1158, doc/DECISIONS.md
«Deltakerens tilbake lukker seksjonen eller modulen»): appens tilbake og nettleserens tilbake fører til samme sted.

## Kort fortalt

Produsenten går fra liste eller kurs til et element **i samme fane**, og begge tilbake-knappene tar hen dit hen kom fra. Fanen
(Rediger, Forhåndsvisning, Innstillinger) står i adressen på alle fire sidene, som på modulen i dag. Bare klientkode; ingen
tjener- eller databaseendring.

## Det som er i dag

| | Kurs | Seksjon | Klasse | Modul |
|---|---|---|---|---|
| Adresse | `/admin-content/courses/<id>` (flere sider) | `/admin-content/sections?id=` (én side, egen ruter) | `/deltakere/klasser?id=` (én side, egen ruter) | `/admin-content/module/<id>/conversation` (flere sider) |
| Fanen i adressen | nei | nei | nei | ja, `?tab=` med `replaceState` (shell.js:4354-4367) |
| Tilbake i hodet | lenke til kurslista (`backHref`) | `onBack`: `returnTo` eller lista (sections.js:955) | `onBack`: lista (classes.js:398) | lenke til modullista, også når den er åpnet fra et kurs (shell.js:3916) |
| `popstate` | — | ja (sections.js:1655) | ja (classes.js:802) | — |

Feilene saken handler om:

1. **Ny fane fra kursbyggeren** (courses.js:3004, `target="_blank"`). «← Tilbake til kurset» åpner kurset en gang til (to faner med
   samme kurs; lagres den gamle, kommer «Noen andre har endret utkastet»), og nettleserens tilbake gjør ingenting.
2. **`returnTo` forsvinner ved første lagring** av en ny seksjon (sections.js:1481) og en ny modul (shell.js:2676). Etterpå går
   tilbake til lista, ikke til kurset.
3. **Modulen åpnet fra et kurs** viser «← Tilbake til moduler» og går til modullista.
4. **Fanen huskes bare på modulen.** Kurs, seksjon og klasse havner på Rediger etter en oppfriskning.
5. **Avbrutt «forlate uten å lagre?» etter nettleserens tilbake** (sections.js:1660, classes.js:806) legger inn en ny oppføring med
   `pushState`. Fram-historikken forsvinner.
6. **Nytt kurs:** lagringen går til kurset med `location.href` (courses.js:3639), så `/courses/new` blir liggende i historikken;
   tilbake fra kurset åpner et tomt «nytt kurs».
7. **To kontroller av `returnTo`:** `safeReturnTo` (sections-state.js:44, streng) og `opphavFraUrl` (shell.js:354, svakere: bare
   prefiks, `//` og `/`).
8. **Tilbake-tekstene** (#1162 sendte dem hit): «← Tilbake til kurs» går til kurslista, ikke til ett kurs.

## Slik blir det

### A. Fra kurset til et element og tilbake (feil 1, 2, 3, 7)

- «Åpne» i kursbyggeren åpner **i samme fane** (`target="_blank"` fjernes). Lenken bærer `returnTo` som i dag.
- **Én funksjon for opphavet**, `public/static/return-to.js`: `safeReturnTo` flyttes hit fra sections-state.js; seksjon og modul
  bruker den (modulens svakere kontroll fjernes).
- **Kurset rett under:** elementsida merker oppføringen sin (`history.state.a2OverCourse = <returnTo>`) når den lastes med
  `returnTo` og `document.referrer` er det samme kurset (samme nettsted, `strict-origin-when-cross-origin` sender hele adressen).
  Merket overlever en oppfriskning. «← Tilbake til kurset» gjør da `history.back()` (som deltakerens «Lukk»); uten merket
  (bokmerke, lenke fra et annet sted, en ny oppføring inne i seksjonssida) går den til kurset med `location.href`, som i dag.
- **Første lagring beholder adressen:** seksjonen (`replaceState` med `returnTo` og `history.state` som de er) og modulen (stien
  byttes fra `new` til id; `?returnTo` og `?tab` står).
- **Modulen åpnet fra et kurs:** hodet viser «← Tilbake til kurset» og går til kurset, som seksjonen. Uten `returnTo` som i dag.

### B. Fanen i adressen (feil 4)

`form-page.js` eier det, for alle fire: `?tab=` skrives med `replaceState` (aldri `pushState`: tilbake betyr forrige side, ikke
forrige fane), og første fane står uten parameter. Verdiene er modulens: `edit`, `preview`, `settings`; kurs, seksjon og klasse
oversetter fra sine interne navn (`rediger`, `forhandsvisning`, `innstillinger`) i form-page, ikke i hver side. Ugyldig verdi gir
første fane. Seksjon og klasse nullstiller fanen ved navigering til et annet element (`resetTab`), og adressen de bygger har ingen
`tab`; første lagring av en klasse beholder fanen. Modulen beholder sin egen kode i denne saken (shell.js har ikke form-pagens
faner).

### C. Avbrutt spørsmål uten ny oppføring (feil 5)

Én hjelper for seksjon og klasse (`public/static/history-guard.js`): hver `pushState` får et løpenummer i `history.state`. Avbryter
produsenten spørsmålet etter `popstate`, går hjelperen tilbake dit hen var med `history.go(fra − til)` og ignorerer den ene
`popstate` som følger. Ingen ny oppføring; fram-historikken står. Uten løpenummer (en oppføring fra før utrullingen) gjør den som i
dag.

### D. Nytt kurs (feil 6)

`location.replace` i stedet for `location.href` etter første lagring: tilbake fra det nye kurset går til kurslista.

### E. Tekstene (feil 8)

| Nøkkel | I dag | Forslag (nb / nn / en-GB) |
|---|---|---|
| `courses.back` | ← Tilbake til kurs | ← Tilbake til alle kurs / ← Tilbake til alle kurs / ← Back to all courses |
| `courses.backToCourses` (ikke funnet) | Tilbake til kurs | Tilbake til alle kurs / Tilbake til alle kurs / Back to all courses |
| `shell.header.back` med `returnTo` | ← Tilbake til moduler | ← Tilbake til kurset (ny bruk av `sections.backToCourse`-teksten, egen nøkkel i shell) |

«Kurs» er likt i entall og flertall; «alle kurs» sier at det er lista. De andre («moduler», «seksjoner», «klasser») er entydige og
står.

### Ikke i denne saken

- **Én form på adressene** (`/courses/<id>`, `/module/<id>/conversation`, `/sections?id=`, `/deltakere/klasser?id=`). Krever nye
  tjenerruter, omdirigeringer og alle lenkebyggerne; gevinsten er pynt så lenge hver adresse virker og tilbake er riktig. Anbefales
  lagt bort.
- **Modulens faner over i form-page.** Egen opprydding.

## Veier inn

- **Til et element fra kurset:** «Åpne» i kursbyggeren (courses.js:3004) er den eneste (agenten: ingen andre `_blank` eller
  `window.open` i produsentkoden).
- **Til et element ellers:** listene (samme fane i dag), modulbiblioteket, e-postlenker og bokmerker (uten `returnTo`, uendret),
  modulens feilveier (shell.js:2728, 5140: bruker allerede `returnTo`).
- **Hvem bygger adresser med `tab`:** modulen selv, og tester (`?tab=settings`). Grep etter `tab=` i `public/` før skive B.
- **Hvem leser `returnTo`:** seksjonssida (`goTo`, tekst, tilbake) og modulsida (feilveiene, og nå hodet).

## Samtidighet og utrulling

- Bare statiske filer. En åpen gammel fane fortsetter med gammel kode til den lastes på nytt (åpner i ny fane); ingen tjener å
  være uenig med.
- Det som forsvinner: to faner med samme kursutkast fra «Åpne». Konfliktsjekken mot det (`409`) står som før.

## Skiver (én pakke, 2.201.0)

1. **A + D + E**: samme fane (med lagring først, punkt 1 under), kurset og lista rett under, `returnTo` gjennom første lagring,
   modulens hode, nytt kurs, tekstene, `pageshow` på kurset.
2. **B**: fanen i adressen i form-page, også for modulen.
3. ~~**C**: hjelperen for avbrutt spørsmål~~ — lagt bort etter planlesingen (punkt 7 under).

Hver med e2e: kurs → seksjon → nettleserens tilbake og appens tilbake (samme sted, ingen ny fane); seksjon og modul åpnet fra kurs
viser «Tilbake til kurset» også etter første lagring; oppfriskning på Innstillinger for kurs, seksjon og klasse; avbrutt spørsmål
beholder fram-historikken (`history.length` og `goForward`). Den eksisterende `admin-content-course-links-library-filter.spec.ts`
som krever `target="_blank"`, snus.

## Til produkteier

1. **Teksten «← Tilbake til alle kurs»** for kursskjemaets tilbake-lenke (anbefalt), i stedet for «← Tilbake til kurs».
2. **Modulen åpnet fra et kurs** får «← Tilbake til kurset» og går til kurset, som seksjonen (anbefalt).
3. **Adressene får ikke én felles form** i denne saken (anbefalt lagt bort).
4. **«Åpne» med ulagrede endringer i kurset** lagrer kurset først, så åpner (anbefalt; se «Etter planlesingen» 1).
5. **Skive C legges bort** (anbefalt; se «Etter planlesingen» 7).

## Etter planlesingen (Claude-agent, 29.11.2026)

Linjetallene i planen stemte. Endringer:

1. **«Åpne» med ulagrede endringer i kurset.** I samme fane fanger skjemaets vakt lenka (form-page.js:256-262), og OK kaster det
   ulagrede; enhver flytting, ny eller fjernet rad gjør kurset ulagret (courses.js:2968). Den nye fanen beskyttet mot det.
   **Anbefalt: «Åpne» lagrer kurset først**, så åpner, som «Publiser utkastet» gjør (#1140). Lagringen når aldri deltakerne: et
   publisert kurs lagres til utkastet, et upublisert vises ikke. Feiler lagringen (et nytt kurs uten navn), blir produsenten stående
   med feilmeldingen. Et kurs som aldri er lagret, får sin id av lagringen, og lenka får `returnTo` etterpå.
2. **Modulen bruker form-pagens faner** (shell.js:3925-3930); planen tok feil. Skive B flytter modulens `syncTabToUrl` inn i
   form-page, så én kode skriver fanen for alle fire.
3. **`shownUrl` må følge fanen** (sections.js:1658, classes.js:804): ellers regnes «Hopp til hovedinnhold» etter et fanebytte som
   navigering. Fanebyttet oppdaterer `shownUrl`.
4. **`resetTab` leser adressen** (sections.js:1648, classes.js:818): en oppføring med `?tab=settings` viser Innstillinger, ikke
   Rediger. Navigering til et annet element bygger adresse uten `tab`, så det nullstilles der.
5. **Merket «kurset rett under» settes bare når `history.length > 1`** og stien i `document.referrer` er kursets (uten søk). En
   ny fane (Ctrl-klikk på «Åpne») har ingen historikk, og knappen går da til kurset med `location.href`.
6. **Kurset fra nettleserens hurtigbuffer:** etter `history.back()` kan kurset vises slik det var før elementet ble endret
   (merknader, «nye versjoner»). Kurssida laster dataene på nytt ved `pageshow` med `persisted` når ingenting er ulagret.
7. **Skive C (løpenummer i historikken) legges bort.** Den måtte flette inn i elleve skrivinger av `history.state`, stemple første
   oppføring, tåle oppføringer fra «Hopp til hovedinnhold» (uten tilstand) og en oppfriskning — for å redde fram-historikken etter
   et avbrutt spørsmål. Føres som kjent mangel.
8. **Skrivinger av `history.state` fletter** (`{ ...history.state, … }`) der merket kan stå: seksjonens `goTo` og første lagring,
   modulens første lagring og `?publish`-ryddingen, kursets `?publishPending`/`?publishDraft`-rydding.
9. **Tilbake til lista i seksjon og klasse** legger til en oppføring i dag (`goTo("list")`, `goToList`), så nettleserens tilbake
   åpner elementet igjen. Med lista rett under (merket på oppføringen når elementet åpnes fra lista) gjør appens tilbake
   `history.back()`, som deltakerens «Lukk»; ellers som i dag.
10. **En vei inn til**: lenka til en blokkert modul i kursets publiseringsdialog (courses.js:615) får `returnTo`.
11. **«Dupliser»** fra en seksjon åpnet fra et kurs tar ikke med `returnTo` (kopien står ikke i kurset).
12. **Kommentarer og tester som forutsetter ny fane** rettes: courses-state.js:58, sections.js:957,
    `test/unit/admin-content-courses-state.test.js:132`, `admin-content-course-links-library-filter.spec.ts`.
13. «`returnTo` forsvinner ved første lagring» er nesten ikke til å nå (ingen vei til `module/new` med `returnTo`); rettes likevel
    med flettingen i punkt 8, uten egen test for modulen.
