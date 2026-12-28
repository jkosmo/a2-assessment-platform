# Plan for #1216: eieren åpner spørsmål fra deltakerne uten å være tildelt kurset

Status: godtatt av produkteier 28.12.2026 og bygget i 2.233.0.

## Anbefaling

Tråden åpnes på **deltakersiden**, med den samme lenka som i dag. Har mottakeren ikke kurset i «Mine kurs», viser siden bare
diskusjonen: kursets navn, tråden og svarfeltet. Selve kurset vises ikke, og ingen tildeling lages.

## Slik virker det i dag

- E-posten om et nytt spørsmål går til kursets eiere, eller til administratorene når ingen eier kan nås. E-posten om et nytt
  svar går til alle som følger tråden. Begge har samme lenke: `/participant?courseId=…&threadId=…`.
- Siden leter etter kurset i «Mine kurs». Står det ikke der, viser den bare «Kurset finnes ikke, eller du har ikke tilgang».
- Tjeneren er mindre streng enn siden: fagansvarlige og administratorer får lese og svare i diskusjonen i alle publiserte kurs
  (`loadAccessibleCourse` i `discussionService.ts`). Det er altså siden som stopper dem.
- **Ett hull på tjeneren:** eierpanelet lar en legge til en eier som ikke er fagansvarlig, og en eier kan miste rollen. Den
  eieren får e-posten, men tjeneren svarer 404 når kurset er begrenset.

## De to løsningene

| | A. Deltakersiden (anbefalt) | B. Fane i innholdsforvaltningen |
|---|---|---|
| Lenka | Den samme for alle. E-poster som alt er sendt, virker også | Må velges for hver mottaker, også i svar-e-posten |
| Eier uten rollen fagansvarlig | Kommer inn | Kommer ikke inn på siden i det hele tatt |
| Nytt å bygge | En visning rundt diskusjonspanelet som finnes | Ny fane i kursskjemaet, tekster på tre språk, samspill med ulagrede endringer |
| Finne spørsmål uten e-post | Nei | Ja |

B har én reell fordel, den siste raden. Den kan også dekkes senere med en lenke fra kursskjemaet til visningen i A.

## Hva som bygges

1. **Siden** (`public/participant.js`, `resolveCourseLink`): har adressen både kurs og tråd, og kurset ikke står i «Mine kurs»,
   spør siden tjeneren om tråden.
   - Svarer tjeneren med tråden, vises diskusjonen alene, med kursets navn og «Tilbake til Mine kurs».
   - Svarer den 404, vises beskjeden som i dag. Andre feil vises som feil, ikke som manglende tilgang.
   - Tråden blir stående i adressen, så en oppfriskning åpner den igjen.
2. **Tjeneren** (`loadAccessibleCourse`): kursets eiere slipper inn i diskusjonen, også uten rollen fagansvarlig. De kan lese og
   svare. Å feste, låse og slette andres innlegg krever fortsatt fagansvarlig eller administrator.
3. **Tjeneren**: svaret med tråden får kursets navn, som visningen trenger.

Ingen migrering, ingen ny innstilling og ingen endring i e-postene.

## Blir eieren regnet som deltaker?

Nei. Rapportene, Status, fristene og «Mine kurs» bruker ikke diskusjonene til å avgjøre hvem som er deltaker.

Ett unntak finnes, og det gjelder bare en eier som **også** er i en klasse med kurset. Å skrive eller følge en tråd regnes som
«påbegynt» (`doc/DECISIONS.md`, 08.11.2026). Det gir to følger:

- Tildeles kurset til eierens klasse etter at eieren har svart, får eieren ikke e-posten om nytt kurs. Kurset står i «Mine kurs».
- Arkiveres klassen, blir kurset stående i eierens «Mine kurs».

Begge gjelder alt fagansvarlige som deltar i diskusjoner i dag. Forslag: før dem som kjente mangler.

## Hvem ser hva etterpå

| Person | Uten tildeling, begrenset kurs |
|---|---|
| Eier | Åpner tråden og svarer |
| Administrator | Åpner tråden og svarer, også når e-posten kom fordi eieren mangler |
| Fagansvarlig som ikke eier kurset | Åpner tråden og svarer. Tjeneren tillater det alt i dag, og siden følger den |
| Deltaker | 404 og beskjeden, som i dag |

Er kurset avpublisert eller arkivert, får alle beskjeden. Er diskusjon slått av etter at spørsmålet kom, kan tråden leses, men
ikke besvares.

## Tester

- **Integrasjon:** en eier uten rolle og uten tildeling leser og svarer, og finnes etterpå ikke i kursrapporten, Status eller
  «Mine kurs». Eieren får 403 på å låse tråden. Kontroll: en deltaker uten tildeling får 404, og det samme får en eier av et
  annet kurs som ikke er fagansvarlig.
- **Nettleser:** lenka åpner tråden og svaret sendes; 404 gir beskjeden; en annen feil gir feilmelding; oppfriskning og tilbake;
  390 px bredde. Kontroll: har deltakeren kurset, åpnes kurset med tråden som før.
- **Stage:** lenka åpnes med testkontoen mot et begrenset kurs den ikke er tildelt.

## Dokumentasjon

`API_REFERENCE`, `route-map`, `DISCUSSIONS_GUIDE` (som i dag sier at spørsmål varsler «kursets SMO-er»), `FEATURE_SURFACE_MAP` og
linja om den godtatte mangelen i `DECISIONS`.

## Ikke med

- En oversikt over ubesvarte spørsmål, eller en vei til diskusjonen fra kursskjemaet.
- Endring av hvem som får e-post.
