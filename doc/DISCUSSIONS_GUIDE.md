# Diskusjon / Q&A — brukerguide (#495)

Hvordan deltakere og innholdsprodusenter (SMO/admin) bruker diskusjonsfunksjonen.
Teknisk referanse: `doc/API_REFERENCE.md` (seksjonen «Discussions / Q&A»). Design: `doc/DISCUSSIONS_DESIGN.md`.

## For deltakere

Diskusjon finnes **ett sted** i kursspilleren: et «Diskusjon»-panel nederst i kurset, sammenklappet
til du åpner det. Der hører alle spørsmål om kurset hjemme — også de som handler om én bestemt
seksjon.

> **Endret i 2.20.0 (#923).** Tidligere fantes egne diskusjons­tråder per seksjon (og per modul).
> Tre steder å skrive delte en samtale som uansett er liten, i tre halvdøde tråder. Nå er det ett
> sted, og det er ment å gjøre samtalen mer levende, ikke mindre. Tråder som allerede ble skrevet på
> seksjons- eller modulnivå er ikke slettet — de vises bare ikke lenger i deltakerflaten.

### Stille spørsmål eller starte en diskusjon
1. Klikk **«Spør / diskuter»**.
2. Velg type: **Spørsmål** (kan markeres som løst med ett akseptert svar) eller **Diskusjon**.
3. Skriv tittel og melding, og **Publiser**. Du blir automatisk abonnent på tråden.

Meldinger støtter enkel formatering (fet, kursiv, lister, lenker, kode). Du skriver på ditt eget
språk — innleggene oversettes ikke.

### Svare og følge
- Åpne en tråd og skriv i svar­feltet. Når du svarer, blir du abonnent og varsles ved nye svar.
- **Abonner / Avslutt abonnement** styrer om du får varsel for tråden.
- Har du skrevet i kursets diskusjoner, eller følger du en tråd der, regnes kurset som påbegynt. Fikk du kurset gjennom en klasse
  som senere arkiveres, står kurset derfor fortsatt i «Mine kurs», og varslene lenker til en side du kan åpne.

### Spørsmål og «marker som svar»
- Et spørsmål viser **Åpen** eller **Løst**.
- Stilte du spørsmålet (eller er du SMO/admin), kan du **markere som svar** på det svaret som løste
  det. Tråden settes da til **Løst**.

### Redigere og slette egne innlegg
Du kan redigere og slette dine egne innlegg. Slettede innlegg vises som «Slettet innlegg» (selve
raden beholdes for trådens sammenheng).

## For innholdsprodusenter (SMO / admin)

### Skru diskusjon av/på
I **kurs-editoren**: avkrysningsboksen «Diskusjon på dette kurset». Skrus den av, er diskusjon
skjult for kurset. Diskusjon er **på som standard** for nye kurs, og lagres sammen med kurset.

Avkrysningen **per element** i sekvens­listen er borte fra og med 2.20.0 (#923): den styrte en flate
deltakeren ikke lenger har. Verdien som allerede var lagret per element ligger urørt i databasen og
skrives tilbake uendret når du lagrer sekvensen.

### Moderering
Som SMO/admin ser du modererings­knapper inne i hver tråd:
- **Fest / Løsne** — festede tråder vises øverst.
- **Lås / Lås opp** — en låst tråd kan ikke få nye svar.
- **Slett** — soft-delete av hvilket som helst innlegg (raden beholdes, vises som «Slettet
  innlegg»).
- **Marker som svar** — du kan akseptere svar på spørsmål.

### Varsler
- Nytt **spørsmål** varsler kursets eiere, når «Send e-post til kursets eiere …» er på i kurset. Har kurset ingen eier som kan nås, går
  e-posten til adressene under «Driftsvarsler» i plattforminnstillingene (2.234.0).
- Nytt **svar** varsler trådens abonnenter (de som har postet i tråden).

Varsling er bevisst minimal i denne versjonen; finkornet preferanse-/sammendrags­styring kommer
senere (#497). E-posten har en lenke som åpner kurset og tråden. Du må være logget inn for å se dem.

**Du trenger ikke være tildelt kurset for å svare (#1216, 2.233.0).** Er du eier av kurset, eller fagansvarlig eller administrator, og har
det ikke i «Mine kurs», åpner lenka bare diskusjonen, med kursets navn over. Du blir ikke deltaker av å svare: du får ingen tildeling og
ingen frist, og står ikke i rapportene eller Status.

## Personvern og sikkerhet
- Brukergenerert innhold rendres med en streng sanitering (ingen `iframe`/rå-HTML/bilder) — strengere
  enn lærings­seksjoner.
- Anonymiserte brukere vises som «Slettet bruker».
- Skriving krever tilgang til det publiserte kurset, eller at du eier det; moderering krever SMO/admin.
