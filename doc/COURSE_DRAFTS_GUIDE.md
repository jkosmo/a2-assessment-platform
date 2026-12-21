# Utkast for kurs — veiledning for forfattere

Gjelder fra 2.157.0 (#1140). For deg som redigerer kurs i innholdsforvaltningen. Fra 2.208.0 heter knappen **«Publiser»**
(før: «Publiser utkastet»), og den tar også med nye versjoner av innholdet ditt i kurset.

## Det viktigste

Når du lagrer et kurs som er publisert, lagrer du et **utkast**. Deltakerne ser ingenting av det før du trykker
**«Publiser»**. Slik virker moduler også.

Et kurs som ikke er publisert, lagres som før: det du lagrer, er kurset.

## Slik ser det ut

- Kurset står som **«Publisert»** med brikken **«Nyere utkast»**, i kurslista og øverst i kursbyggeren.
- Under merket står hvem som lagret utkastet og når, og hvilken versjon deltakerne ser.
- Skjemaet viser utkastet, ikke det deltakerne ser.

## To ting som er lette å overse

- **Innstillingene er også med i utkastet.** Synlighet, plassering i «Mine kurs», tema og diskusjon endres for deltakerne
  først når utkastet er publisert. Vil du for eksempel begrense synligheten raskt, lagrer du og trykker «Publiser».
- **«Eksporter» gir det publiserte kurset, ikke utkastet.** Skal du justere kurset i en fil, publiserer du utkastet først
  og eksporterer etterpå. Ellers bygger fila på den forrige utgaven.

## Knappene

| Knapp | Hva den gjør |
|---|---|
| **Lagre** | Lagrer det du har skrevet, til utkastet. Ingenting endres for deltakerne. |
| **Avbryt** | Tar bort det du har skrevet siden sist du lagret. Utkastet står. |
| **Publiser** | Sender utkastet ut til deltakerne, sammen med nye versjoner av ditt eget innhold i kurset. Har du ulagrede endringer, lagres de først. Knappen står der når kurset har et utkast eller nye versjoner. |
| **Forkast utkast** | Sletter hele utkastet, etter at du har bekreftet. Kurset deltakerne ser, endres ikke. |

Har du lagt til, tatt ut eller flyttet innhold, tatt i bruk en ny hovedversjon av en modul, eller går det ut nye versjoner,
og noen har kursbevis, spør «Publiser» om det er en mindre versjon eller en hovedversjon. Det er ett spørsmål for alt som går
ut, og kurset får ett nytt versjonsnummer. Ellers publiseres det med en gang.

## Navn og beskrivelse på tre språk

Fra 2.182.0 (#1178) oversettes kursets navn og beskrivelse slik seksjonene gjør det:

- Bare det du har endret siden sist du lagret, oversettes, fra språket du endret det på, til de andre språkene.
- Har du bare endret navnet, oversettes bare navnet. Lagrer du uten å endre tekst, for eksempel bare rekkefølgen, oversettes
  ingenting. En rettelse du har gjort for hånd i et annet språk, blir stående.
- Har du selv skrevet på to språk i samme lagring, står begge, og det tredje oversettes fra språket du står i.
- Kommer ikke en oversettelse, står det språket tomt, og lagringen sier fra. Den gamle teksten blir ikke stående: den var en
  oversettelse av noe som ikke står der lenger. Unntaket er navnet på bokmål, som må finnes for å lagre; der står det forrige.
- Det finnes ingen egen «Oversett»-knapp. Se over de andre språkene etter lagring.

**Ved publisering** (fra 2.183.0): kurset publiseres ikke før navnet finnes på bokmål, nynorsk og engelsk. Det samme gjelder
beskrivelsen hvis den har tekst; en tom beskrivelse er i orden. Det gjelder både «Publiser» på et kurs som ikke er ute, og
«Publiser» på et publisert kurs. Mangler noe,
sier meldingen hva, og har knappen **«Fyll inn det som mangler»**. Den oversetter bare det som mangler, fra bokmål, lagrer og
publiserer på nytt. Tekst du har skrevet på et språk, blir stående. Har noen andre lagret kurset i mellomtiden, publiseres
ingenting; last siden på nytt.

En kursfil som importeres som nytt kurs og var publisert, blir importert upublisert hvis navnet mangler et språk. Publiser det
etterpå, så får du tilbud om å fylle inn.

## Når noe stopper deg

- **«Noen andre har endret utkastet …»** To forfattere har hatt kurset åpent samtidig, og den andre lagret, publiserte eller
  forkastet først. Ingenting av ditt er lagret. Kopier det du skrev, last siden på nytt og gjør endringen igjen.
- **En rad i innholdslista er merket rødt.** Modulen eller seksjonen er arkivert eller slettet, eller det er en ny modul som
  ikke er publisert og som eies av andre. Ta den ut av utkastet, eller be eieren publisere den. Utkastet kan ikke publiseres
  før det er gjort.
- **En rad sier «Ikke ferdig til å publiseres».** Det er en ny modul eller seksjon som skulle gått ut med kurset, men som ikke
  er ferdig (for eksempel mangler den en oversettelse). Er ikke innholdet ferdig, kan ikke kurset publiseres (produkteier
  2026-12-07). Åpne den og rett det som mangler, eller ta den ut av utkastet. Trykker du «Publiser», sier dialogen hva som
  mangler, og den har en lenke til modulen.
- **En rad sier «Ikke publisert ennå. Publiseres sammen med kurset.»** Det er din egen nye modul eller seksjon. Den publiseres
  (som 1.0) når du publiserer kurset, og står i lista i dialogen (fra 2.209.0).
- **En seksjon er merket «Ikke publisert ennå. Deltakerne ser den ikke …».** Det er en seksjon andre eier. Den stopper ikke
  publiseringen. Seksjonen kommer inn i kurset, men deltakerne ser den ikke før eieren publiserer den (fra 2.181.5).
- **«Publiser kurs» i kurslista sier «Kan ikke publisere ennå» om en modul som «eies av andre».** Kurset er ikke publisert,
  og en ny modul en kollega eier, er ikke publisert heller. Eieren bestemmer når modulen går ut. Be eieren publisere den, eller
  ta den ut av kurset. Det er samme regel som for «Publiser» i kursbyggeren (produkteier 2026-12-07, fra 2.210.0). En
  administrator kan publisere den sammen med kurset. En seksjon en kollega eier, stopper ikke: dialogen sier at den ikke
  publiseres med kurset, og at deltakerne ikke ser den før eieren publiserer den.
- **Du laster opp en kursfil («Oppdater dette kurset»).** Fra 2.214.0 legges alt fra fila i kursets utkast: navn, beskrivelse,
  rekkefølge, nye elementer og det som er tatt ut. Deltakerne ser ingenting av det før du trykker «Publiser». Har kurset alt et
  utkast, går fila inn i det samme utkastet.
- **KI-agenten sender fila selv (fra 2.216.0).** Har du gitt agenten et tilgangstoken (Profil → «Agent-tilgang»), sender den
  fila når endringene er ferdige, og gir deg lenken til kurset. Resultatet er det samme som når du laster opp: alt ligger i
  kursets utkast til du trykker «Publiser». Da skal du ikke laste opp fila i tillegg; den ville blitt avvist som utdatert.
  Uten token gir agenten deg fila som før. Se `doc/AGENT_ACCESS_GUIDE.md`.
- **«Kurset er endret etter at fila ble eksportert …».** Fila må være eksportert fra kurset slik det står nå (fra utkastet, når
  kurset har et). Har du eller andre lagret, publisert eller forkastet etter eksporten, avvises fila, og ingenting er endret.
  Eksporter kurset på nytt, og legg den nye fila inn i chatten du bruker til å oppdatere kurset.
- **Fila endrer en modul eller seksjon en kollega eier.** Kollegaens innhold røres ikke. Kurset får en egen kopi med endringene,
  som du og kursets andre eiere eier. Kopien blir en del av kurset når du publiserer, og meldingen etter importen nevner den ved
  navn. Det deltakerne har gjort i originalen (bestått modul, lest seksjon), teller ikke for kopien; de som har kursbevis,
  beholder det.
- **Kurset er avpublisert, og det ligger et utkast igjen.** Publiser kurset igjen for å fortsette på utkastet, eller forkast
  utkastet. Til da kan kurset ikke lagres.
- **Du arkiverer kurset.** Fra 2.159.0 forkastes utkastet når kurset arkiveres, og dialogen for «Arkiver» sier det før du
  bekrefter. Et arkivert kurs kan ikke endres før det er gjenopprettet, og det kommer tilbake som utkast uten det gamle
  utkastet (se `doc/roles/admin-content.md`, «Arkivere og gjenopprette et kurs»).

## Nye versjoner av moduler og seksjoner

Fra 2.208.0 er det ett steg. Har du laget nye versjoner av seksjoner eller moduler i kurset (for eksempel med en kursfil),
går de ut når du trykker **«Publiser»** i kurset, sammen med utkastet. Dialogen lister dem. Nye versjoner av innhold som andre
eier, går ikke ut herfra; dialogen sier hvor mange det er. Knappen «Publiser nye versjoner» finnes ikke lenger.

- Har du tatt en modul ut av kurset i utkastet, går ikke den nye versjonen av modulen ut.
- Får kurset en hovedversjon, blir en ny modulversjon også en hovedversjon. Er bare tittelen eller beskrivelsen endret, blir
  både modulen og kurset en mindre versjon.
- Lister dialogen noe annet enn det som ligger der når du trykker, publiseres ingenting. Se over og trykk «Publiser» igjen.
- Er noe av det som skulle gått ut, ikke ferdig, publiseres ingenting. Dialogen viser hva som mangler, før du trykker og
  hvis noe ble uferdig etter at du åpnet den (fra 2.209.0).
- Dialogen sier hvor mange **andre kurs** som får det som går ut som mindre versjon. En mindre versjon av en seksjon eller en
  modul er levende i kursene som står på samme hovedversjon av den. Svarer du **hovedversjon**, blir de nye versjonene
  hovedversjoner, og da endres ingen andre kurs av dem (seksjoner fra 2.219.0).
- Dialogen nevner også nye versjoner som står igjen fordi kurset bruker en eldre hovedversjon av modulen (se under).

## Ny hovedversjon av en modul: «Ta i bruk»

Publiserer noen en ny hovedversjon av en modul fra modulsida, blir kurset stående på den versjonen det har. Deltakerne merker
ingenting. Raden for modulen i kursbyggeren sier da **«Ny hovedversjon tilgjengelig (v2)»** med knappen **«Ta i bruk»**.

- «Ta i bruk» er en vanlig endring i skjemaet. På et publisert kurs lagres den i utkastet og går ut med «Publiser». På et kurs
  som ikke er publisert, lagres den rett i kurset.
- Raden sier «Bytter til v2 når kurset publiseres». **«Avbryt»** på raden angrer.
- Svarer du **hovedversjon** når du publiserer, må deltakerne som har bestått den gamle versjonen, ta modulen på nytt for å
  få kursbevis. Det gjelder bare modulene du har tatt i bruk. Svarer du **mindre**, teller de gamle beståtte, og nye deltakere
  får den nye versjonen. Har ingen kursbevis, blir det alltid mindre.
- Et kurs kan ikke gå tilbake til en eldre hovedversjon.
- Ligger det en ny versjon av en modul som kurset står på en eldre hovedversjon av, går den ikke ut med kurset før du har tatt
  den nyeste hovedversjonen i bruk.

**Slik får du vite det** (fra 2.210.0, #1140 etappe 3c):

- Kurslista merker kurset **«Ny hovedversjon»**. Holder du over merket, står det hvor mange moduler det gjelder, og hva du
  skal gjøre: åpne kurset og trykk «Ta i bruk» på raden. Merket står bare på kurs du forvalter og som ikke er arkivert. På et
  publisert kurs forsvinner det først når utkastet med «Ta i bruk» er publisert; så lenge endringen bare ligger i utkastet,
  bruker kurset fortsatt den gamle versjonen, og merket står.
- Hver eier av kurset får én e-post per kurs. Får flere moduler i kurset en ny hovedversjon før e-posten går, nevner den
  samme e-posten alle. Den som publiserte modulen, får ingen. Et kurs som tar den nye versjonen i bruk i samme publisering,
  får heller ingen. E-posten har en lenke til kurset.
- E-postene sendes med minst 20 minutters mellomrom, så de ikke bruker opp sendekvoten for andre e-poster. En modul i ti kurs
  gir ti e-poster, én hvert 20. minutt, altså over omtrent tre timer. Hver modul sjekkes rett før e-posten går: har kurset
  tatt versjonen i bruk, eller er modulen fjernet fra kurset, er den ikke med. Er en enda nyere hovedversjon kommet, nevner
  e-posten bare den nyeste. Er kurset arkivert, eller er du ikke lenger eier, sendes e-posten ikke.
- Når du publiserer en hovedversjon fra modulsida, sier dialogen hvor mange kurs som får beskjed. Det er de samme kursene
  som får e-post.

## Ny hovedversjon av en seksjon (fra 2.219.0)

Seksjoner virker nå som moduler. Når du publiserer en seksjon som har vært publisert før, spør dialogen:

- **Mindre versjon (en rettelse):** deltakerne ser den nye teksten med en gang, i kursene som står på seksjonens nyeste
  hovedversjon. Ingen må lese seksjonen på nytt.
- **Hovedversjon:** ingen kurs endres. Hvert kurs med seksjonen får raden «Ny hovedversjon tilgjengelig (v2)» med **«Ta i bruk»**,
  og kurslista merker kurset «Ny hovedversjon». Kurseierne får ikke e-post om seksjoner.

«Ta i bruk» virker som for moduler: endringen ligger i utkastet til du trykker «Publiser» i kurset. Svarer du **hovedversjon**
på kurset, må deltakerne lese den nye versjonen av seksjonen for å få kursbevis. Svarer du **mindre**, teller de gamle
lesingene, og nye deltakere får den nye teksten.

**Endret fra før:** en rettelse av en seksjon krever ikke lenger ny lesing når kurset får hovedversjon. Vil du at deltakerne
skal lese seksjonen på nytt, publiserer du den som hovedversjon og tar den i bruk i kurset.

Ligger det et utkast av en seksjon i et kurs som står på en eldre hovedversjon av den, går utkastet ikke ut med kurset før
du har tatt den nyeste hovedversjonen i bruk. Publiserer du et kurs som hovedversjon med et eget seksjonsutkast i, blir
seksjonen en hovedversjon, og ingen andre kurs endres av den.

## Angre en hovedversjon av kurset (fra 2.222.0)

Publiserer du et kurs som hovedversjon, gjelder ikke kursbevisene lenger, og innehaverne får e-post om å ta kurset på nytt.
Skjedde det ved en feil, kan du angre i én time.

- **E-posten venter én time.** Dialogen sier det når du velger hovedversjon.
- **Kursets hode viser fristen:** «Hovedversjon 3.0 ble publisert … E-posten til 42 deltakere sendes … Fram til da kan du
  angre.» Knappen **«Angre hovedversjon»** står ved siden av. Bare kursets eiere og administrator ser den.
- **Hva som skjer når du angrer:** kurset blir en mindre versjon (3.0 blir for eksempel 2.5). Det du publiserte, blir stående.
  Kursbevisene fra før gjelder igjen, og ingen får e-posten.
- **Hva deltakerne ser i timen:** kursbeviset vises som utdatert med en gang, som før. Det blir gyldig igjen når du angrer.
- **Etter timen** er e-posten sendt, og hovedversjonen kan ikke angres. Knappen er borte.
- Vil du likevel at endringen skal være en hovedversjon, publiserer du på nytt og velger hovedversjon. Den får samme nummer.

## For administratorer og utviklere

API og regler: `doc/API_REFERENCE.md` (rutene `…/draft`), `doc/FEATURE_SURFACE_MAP.md` §32, `doc/design/PLAN_1140_E2.md` og
`doc/design/PLAN_1140_E3.md` (punkt 3 og 4).
