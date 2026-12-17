# Agent-tilgang: la ChatGPT/Claude bygge kursutkast for deg

Gjelder fagansvarlige (SUBJECT_MATTER_OWNER) og administratorer. Teknisk referanse:
`doc/API_REFERENCE.md` (Agent authoring) og `doc/design/AGENT_AUTHORING_647.md`.

## Hva er dette?

Du kan gi en KI-agent (ChatGPT, Claude) et **kortlivet tilgangstoken** slik at den kan
opprette kurs, moduler og læringsseksjoner **som utkast** direkte i plattformen — fra en
samtale du har med den. Agenten kan aldri publisere eller slette noe: tokenet er
begrenset til å lage utkast, og alt den lager må du selv gjennomgå og publisere i admin-UI.

**Fra 2.215.0** kan agenten også sende en kursfil for å **oppdatere et kurs du eier** («juster
kurset»). Skillet gjør det selv fra utgave 2.216.0 når du har gitt det et token; uten token, eller
med en eldre utgave, gir agenten deg fila, og du laster den opp i portalen som før. I et publisert kurs havner alt i **kursets utkast**: deltakerne ser ingenting
før du selv trykker «Publiser» i kurset. Moduler og seksjoner du eier, får en ny, upublisert
versjon; det andre eier, blir en kopi i utkastet, og originalen røres ikke. Vil du ikke ha
endringene, trykker du «Forkast utkast». I et kurs som ikke er publisert, skrives endringene rett i
kurset, som når du selv laster opp fila. (En administrator kan oppdatere alle kurs, også med et token, som ellers.) Agenten kan fortsatt ikke hente kurset selv: du
eksporterer det og legger fila i chatten.

## Slik gjør du det

1. Åpne **Profil** → seksjonen **«Agent-tilgang»** (synlig kun for fagansvarlige/administratorer).
2. Gi tokenet en merkelapp (f.eks. «GDPR-kurs med ChatGPT») og velg gyldighet (15–60 min).
3. Klikk **«Lag token»** → tokenet (`aat_…`) vises **én gang**. Klikk **Kopiér**.
4. Lim det inn i agent-samtalen, f.eks.:
   > Her er tilgang: `aat_…`. Lag et kurs mot https://<din-installasjon> basert på denne
   > samtalen, med to læringsseksjoner og tre fritekstmoduler på bokmål.
5. Agenten validerer, oppretter utkastene og gir deg lenker rett inn i admin-UI.
6. Gjennomgå innholdet og publiser manuelt — modul for modul, deretter kurset.

## Sikkerhet — det du trenger å vite

- **Tokenet dør av seg selv** innen tiden du valgte (maks 1 time). Ny økt = nytt token.
- **Vises aldri igjen**: mistet det? Lag et nytt. Lekket det? Klikk **«Trekk tilbake»** i
  tabellen — det virker umiddelbart.
- **Alt spores**: alt agenten lager logges på deg (du er avsender), med et kjørings-spor
  (`agentRunId`) administratorer kan slå opp. Når agenten oppdaterer et kurs, føres også hvilket
  token som ble brukt (`agentTokenId`).
- Tokenet virker **kun i denne installasjonen** og kun for utkast og for å legge endringer i
  utkastet til kurs du eier — det gir ikke tilgang til deltakerdata, publisering, sletting eller
  administrasjon.
- Ikke del tokenet med andre personer — hver bruker lager sitt eget (det er ett klikk).

## Vanlige spørsmål

**Agenten sier 401/utløpt midt i jobben?** Lag et nytt token og lim det inn — agenten
fortsetter der den slapp (det som allerede er opprettet, er trygt lagret som utkast).

**Agenten sier at pakken har feil / ikke er gyldig?** Før noe opprettes, kjører agenten en
validering. Er det feil, får den en liste med **hva** som er galt og **hvor** (f.eks. «en
flervalgs-modul mangler spørsmål» eller «et kurs peker til en modul som ikke finnes»).
Agenten skal rette dette selv og prøve igjen — du trenger ikke tolke feilmeldingene, men be
den gjerne forklare hva den endret. Ingenting opprettes så lenge valideringen feiler.

**Hva skjer hvis noe feiler etter at deler er opprettet (delvis suksess)?** Agenten stopper
ved steget som feilet og forteller deg **hva som ble opprettet** (med lenker), **hva som
feilet**, og **hva som gjenstår**. Den sletter aldri noe automatisk. De ferdige utkastene
ligger trygt i biblioteket (usynlige for deltakere) — du kan beholde dem, be agenten fortsette,
eller arkivere+slette dem i admin-UI.

**Hvor blir det av utkastene hvis noe feiler underveis?** De ligger i biblioteket som
vanlige utkast (usynlige for deltakere). Behold, fullfør eller arkiver+slett dem i admin-UI.
