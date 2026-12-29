# Plan for #1217: vurderingskriteriene på alle tre språk

Status: godtatt av produkteier 29.12.2026, med lenken til modulen fra kursets publiseringsvindu. Steg 1 er bygget i 2.235.0, steg 2 i 2.236.0.

## Anbefaling

To utrullinger, i denne rekkefølgen:

1. **Først en feilretting.** Kriterier fra skillet blir slettet når forfatteren lagrer den praktiske vekten i Innstillinger.
   Oversettingen i steg 2 lagrer slike kriterier i en form som har samme feil, så denne må være borte først.
2. **Så kravet og oversettingen samlet.** Kriteriene oversettes ved lagring og av «Fyll inn det som mangler», og publiseringen krever
   dem på alle tre språk.

## Feilen som må rettes først

Et kriterium kan være lagret på tre måter: som ren tekst (`"0–4: 0 = …; 2 = …; 4 = …"`, slik skillet leverer det), som en tekst per
språk, eller som et objekt med tittel, beskrivelse og poeng (slik plattformen lager det). Vurderingen og deltakersiden leser alle tre.
Kriterieeditoren i Innstillinger leser bare objektet.

«Foreslå nye kriterier» har samme feil: godtar forfatteren bare noen av forslagene, mister de andre kriteriene teksten sin.

Kjørt mot koden 29.12.2026, for et kriterium lagret som ren tekst:

| | Beskrivelse | Skala |
|---|---|---|
| Lagret | «0–4: 0 = mangler; 2 = delvis; 4 = full» | 0–4 |
| Det editoren viser | tom | 0–5 |
| Lagret etter at **bare den praktiske vekten** er endret | tom | 0–5 |

Følgen: KI-vurdereren får bare navnet på kriteriet, og deltakeren ser ikke trinnene. Forfatteren får ingen beskjed. Det gjelder
moduler laget med skillet, når forfatteren endrer vekten eller ett av kriteriene i Innstillinger og publiserer.

**Omfang,** talt i kopien av prod-databasen fra 26.12.2026: 19 aktive fritekstmoduler, og 17 av dem har kriteriene som ren tekst. Ingen
modulversjon hadde mistet beskrivelsene da. Ingen av de 19 har de synlige kriteriene på alle tre språk, så alle møter kravet i steg 2
neste gang de publiseres.

Rettes slik: editoren og forhåndsvisningen leser alle tre formene, med skalaen fra teksten. Endres bare vekten, sendes kriteriene slik
de er lagret. Ett kriterium endret i editoren, eller ett godtatt forslag, skriver ikke om de andre.

## Slik virker språkene i dag

- Porten (`modulePublishGate.ts`) er felles for publisering fra modulen, fra kurset og ved import. Den ser ikke kriteriene.
- Genererte kriterier lagres på ett språk. Genereres de på tjeneren (`ensureRubricVersion`), lagres de uten å si hvilket, og leses
  da som bokmål selv om de er engelske.
- Endres et kriterium som finnes på tre språk, står de to andre igjen med gammel tekst.
- Vurderingen og deltakersiden leser alt et kriterium på innleveringens språk. Der trengs ingen endring.

## Hva som bygges i steg 2

1. **Oversetteren:** `POST /generate/rubric/localize` tar tittel og beskrivelse for kriteriene, fra ett språk til ett annet.
   Poeng, vekt, id og synlighet sendes ikke, så de kan ikke endres.
2. **Kontroll av oversettelsen:** trinnene leses fra teksten («0 = …; 2 = …»). Har oversettelsen ikke de samme trinnene og den samme
   skalaen som kilden, eller mangler et trinn teksten sin, forkastes den, og språket regnes som ikke oversatt. Regelen er mekanisk og bruker `describedSteps` og
   `stepTexts`, som vurderingen alt bruker. Den fanger ikke en oversettelse som bytter om på meningen i to trinn.
3. **«Fyll inn det som mangler»** oversetter også kriteriene. Språk som har tekst, røres ikke. Også skjulte kriterier oversettes, fordi
   vurderingen leser dem på innleveringens språk.
4. **Ved lagring:** nye og endrede kriterier oversettes med en gang, som oppgaveteksten (#1177). Feiler oversettingen, blir de to andre
   språkene tomme, ikke stående med gammel tekst. Da stopper porten, og «Fyll inn det som mangler» løser det.
5. **Språkmerke:** tjeneren lagrer genererte kriterier med språket de er skrevet på.
6. **Porten:** krever synlige kriterier med tekst på alle tre språk. Den melder ett punkt, «Vurderingskriteriene mangler på nn, en-GB», ikke
   ett per kriterium. Feltet er påkrevd i portens inndata, så ingen av de tre veiene kan utelate det.
   Kriteriene leses fra rubrikken versjonen som publiseres, peker på; kursets vei henter den ikke i dag.
7. **Skillet:** skriver kriteriene på tre språk, og kontrollen krever samme trinn i hvert språk. Ny zip må lastes opp av produkteier
   **etter** at plattformen er i prod.

Ingen migrering og ingen ny innstilling.

## Hva kreves ikke

- Kriterier som er skjult for deltakeren.
- Standardkriteriene, som bare har en vekt og ingen tekst.
- Moduler som alt er publisert. Kravet gjelder neste gang en ny versjon publiseres.

## Følger å vite om

- **Import:** en pakke fra dagens skill kan importeres. Den kommer inn som utkast, som før. En eksport av et **publisert** kurs med
  kriterier på ett språk kommer også inn upublisert, til hullene er fylt. Slik er det alt for andre tekster som mangler.
- **Fra kurset:** publiseringsdialogen sier at modulen mangler kriteriene på nn og en-GB, med lenke til modulen, der «Fyll inn det som
  mangler» ligger. Slik virker det for de andre tekstene. Har kurset ti moduler med hull, må forfatteren innom ti moduler.
- **Mindre eller hovedversjon:** en ren oversetting endrer ikke valget. Mindre versjon er forhåndsvalgt, som i dag.
- **Kostnad:** to korte kall til språkmodellen når kriterier lages eller endres. Lagringen tar noen sekunder lenger.

## Tester

- **Steg 1:** nettlesertest som endrer bare vekten på en modul med kriterier som ren tekst, og krever at det lagrede er likt. Det samme for
  en tekst per språk, og for ett godtatt forslag av flere. Kontroll: et objekt lagres som før.
- **Enhet:** porten for hver lagringsform, skjulte kriterier, bare vekt, og ren tekst. Kontroll: alle tre språk slipper gjennom.
- **Enhet:** en oversettelse som mister et trinn eller endrer skalaen, forkastes.
- **Integrasjon:** modul og kurs stopper på samme modul. Pakken fra dagens skill importeres. KI-vurdereren får samme id-er, skala og trinn
  før og etter oversettingen.
- **Nettleser:** stopp, «Fyll inn det som mangler», publisert. Endret kriterium: de to andre språkene er nye. Feilet oversetting: de er
  tomme, og det sies fra.
- **Stage:** en modul fra skillet, fylt og publisert med ekte språkmodell, og kriteriene lest på engelsk som deltaker.

## Dokumentasjon

`API_REFERENCE`, `FEATURE_SURFACE_MAP` (kriterienes tre lagringsformer og hvem som leser dem), forfatterveiledningen, `DECISIONS`, og
skillets `localization.md` og `package-schema.md`.

## Spørsmål til produkteier

**Skal «Fyll inn det som mangler» også ligge i kursets publiseringsdialog?** Saken sier «også fra kursets Publiser». Forslaget er lenken
til modulen, som for de andre tekstene. En knapp som fyller alle modulene i kurset på én gang, er en egen og større endring: den lagrer
nye versjoner av moduler forfatteren ikke har åpnet. Nye kurs trenger den sjelden, fordi kriteriene oversettes ved lagring og skillet
leverer dem på tre språk.
