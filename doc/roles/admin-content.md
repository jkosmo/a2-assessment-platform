# Innholdsadministrator (`SUBJECT_MATTER_OWNER`)

Innholdsadministratorer oppretter, publiserer og vedlikeholder vurderingsmoduler og kurs.

## Hva innholdsadministratorer har tilgang til

- `/admin-content` — modul- og kursadministrasjon
- `/results` — rapporter og fullføringsstatistikk
- `/calibration` — kalibreringssarbeidsflate (konfigureres per miljø)
- `/profile` — egen profil

API:
- `GET/POST /api/admin/content/modules` — liste og opprett moduler
- `PUT/DELETE /api/admin/content/modules/:id` — rediger og slett moduler
- `POST /api/admin/content/modules/:id/publish` — publiser modulversjon
- `POST /api/admin/modules/:id/archive` — arkiver modul
- `GET/POST /api/admin/content/courses` — liste og opprett kurs (et nytt kurs er begrenset, #1164)
- `PUT /api/admin/content/courses/:id` — rediger kurs
- `POST /api/admin/content/courses/:id/publish` — publiser kurs
- `POST /api/admin/content/courses/:id/archive` — arkiver kurs
- `GET /api/reports/*` — alle rapporter

## Sentrale arbeidsflyter

### Handlingene i hodet (fra 2.188.0, #1169)

Når et kurs, en modul, en seksjon eller en klasse er åpnet, står handlingene øverst til høyre i samme rekkefølge overalt:

1. **Lagre** og **Avbryt**.
2. **Hovedhandlingen** for tilstanden, som en fylt knapp: **Publiser** (aldri publisert), **Publiser utkastet** (publisert, med
   endringer som ikke er publisert ennå) eller **Gjenopprett** (arkivert). Et publisert element uten utkast har ingen. For et
   publisert kurs heter knappen **Publiser** fra 2.208.0, og den står også når kurset har nye versjoner av innholdet ditt.
3. For en modul: **Generer innhold**, **Be om endring** og **Generer spørsmål**. På telefon ligger de under «Mer».
4. **Mer**, med resten i fast rekkefølge: Eksporter · Erstatt fra fil · Forkast utkast · Avpubliser · Arkiver · Slett (det som
   gjelder). Fra 2.190.0 har modulens hode også Dupliser og Arkiver, og seksjonens hode Dupliser. En kopi åpnes med en gang.

I listene (fra 2.189.0) står det samme i hver rad: **Åpne**, hovedhandlingen (Publiser, Publiser utkastet eller Gjenopprett) og
**Mer** med Døp om · Dupliser · Eksporter · Avpubliser · Arkiver · Slett. «Slett» står også i seksjonslista for en arkivert
seksjon. «Publiser» og «Publiser utkastet» i modullista og kurslista åpner elementet og starter publiseringen der, med de samme
spørsmålene som i hodet (fra 2.190.0).

### 1. Opprette ny modul fra bunnen

1. Gå til `/admin-content` → fanen **Moduler**
2. Klikk **Opprett modul**
3. Fyll inn metadata:
   - **Tittel** — navn på modulen (støtter en-GB, nb, nn)
   - **Beskrivelse** — hva modulen dekker
   - **Innleveringstype** — tekst, fil, MCQ, eller kombinasjon
   - **Sertifiseringsnivå** — valgfritt fritekstfelt (f.eks. «Grunnleggende»)
4. Legg til **rubrikk** — punktene AI-en vurderer, med beskrivelse og maksimumpoeng per punkt
5. Legg til **MCQ-spørsmål** (om aktuelt) — spørsmål med svaralternativer og riktig svar
6. Lagre som kladd
7. Forhåndsvis og verifiser innholdet
8. Publiser modulen (se neste arbeidsflyt)

**Merk:** En modul lagres som kladd og er ikke synlig for deltakere før den publiseres.

### 2. Publisere og avpublisere en modulversjon

**Publisere:**
1. Finn modulen i listen under fanen **Moduler**
2. Klikk **Publiser** på den aktuelle versjonen
3. Modulen får status «Publisert» og er nå synlig for deltakere

**Mindre versjon eller hovedversjon (2.207.0).** Er modulen publisert før og ligger i et kurs, eller har noen bestått den,
spør dialogen om dette er en mindre versjon eller en hovedversjon, og sier hva valget betyr for kursene:

- **Mindre versjon** (rettelser og forbedringer) går til kursene som viser samme hovedversjon av modulen. Hvert av dem får en
  ny mindre versjon. Et kurs som fortsatt viser en eldre hovedversjon, endres ikke.
- **Hovedversjon** (nytt innhold deltakerne må ta) endrer ingen kurs. Kursene viser den versjonen de har, til eieren av
  kurset tar den nye i bruk. Kurslista og raden for modulen i kursbyggeren viser at den nye versjonen finnes, og knappen
  «Ta i bruk» står på raden. Kurseierne får ingen e-post.

En eldre versjon i samme hovedversjon kan ikke settes live igjen når en nyere er publisert. Gjenopprett den som en ny versjon,
og publiser den.

**Avpublisere:**
1. Finn publisert modul
2. Klikk **Avpubliser**
3. Bekreft i dialogboksen
4. Modulen fjernes fra deltakernes oversikt, men eksisterende besvarelser påvirkes ikke

**Merk:** Avpublisering blokkerer ikke pågående besvarelser som allerede er levert.

#### Vurderingskriteriene finnes på alle tre språk (fra 2.236.0, #1217)

Deltakeren ser kriteriene på sitt eget språk, og KI-vurderingen leser dem på det språket besvarelsen er skrevet på. Derfor:

- **Når du lagrer** et nytt eller endret kriterium, oversettes det til de to andre språkene. Det du ikke har endret, røres ikke.
- **Når du publiserer**, må kriteriene deltakeren ser, ha tekst på alle tre språk. Mangler noe, stopper publiseringen og sier «Vurderingskriteriene
  — mangler nn, en-GB». Trykk **Fyll inn det som mangler**: det oversetter, lagrer og publiserer.
- **Fra kurset** får du samme beskjed i publiseringsvinduet, med lenke til modulen.
- **Skalaen og trinnene endres aldri av en oversettelse.** Stemmer de ikke med originalen, forkastes oversettelsen, språket står tomt, og du får
  beskjed.
- Moduler som alt er publisert, står som de er. Kravet gjelder neste gang du publiserer en ny versjon.

Les gjerne gjennom oversettelsene. Kontrollen ser at trinnene er de samme, ikke at ordene treffer.

### 3. Arkivere en modul og gjenopprette fra arkivbiblioteket

**Arkivere (fra 2.178.0, #1168):**
1. Finn modulen i lista og klikk **Arkiver** (i raden eller under «Mer»).
2. Dialogen sjekker først om et kurs holder modulen igjen:
   - **Står den i et aktivt kurs, eller i et lagret utkast av et kurs,** viser dialogen kursene med lenker og bare «Lukk».
     Ta modulen ut av kursene (eller utkastene) først.
   - **Ellers** sier dialogen hva som skjer: modulen forsvinner fra de aktive og kan ikke legges inn i kurs, deltakerne
     beholder besvarelsene og resultatene, og en publisert modul avpubliseres. Klikk **Arkiver modulen** for å arkivere.
3. Modulen står under filteret **Arkiverte**.

**Gjenopprette:**
1. Velg **Arkiverte** i modullista (eller åpne den arkiverte modulen).
2. Klikk **Gjenopprett**. Det kommer ikke noe spørsmål.
3. Meldingen sier at modulen er gjenopprettet **som utkast**: publiser den på nytt for å gjøre den tilgjengelig.

**Slette:** bare en arkivert modul. **Slett** åpner en dialog («Slett «…»»), og modulen slettes først når du klikker
**Slett modulen**. Kan den ikke slettes (besvarelser, kursbevis, et kurs eller et kursutkast holder den igjen), sier meldingen
hvorfor.

#### Arkivere, gjenopprette og slette en seksjon (fra 2.179.0, #1168)

Seksjonene virker som modulene over. **Arkiver** (i seksjonslista eller i hodet når seksjonen er åpen) sjekker først om et
kurs holder seksjonen igjen. Står den i et aktivt kurs eller i et lagret kursutkast, viser dialogen kursene med lenker og bare
«Lukk». Ellers sier den hva som skjer, og seksjonen arkiveres når du klikker **Arkiver seksjonen** (en publisert seksjon
avpubliseres også). **Gjenopprett** spør ikke, og sier at seksjonen kom tilbake som utkast. **Slett** finnes bare på en
arkivert seksjon, i hodet når den er åpen, og åpner en dialog; seksjonen slettes først når du klikker **Slett seksjonen**.

#### Hva du ser på en arkivert modul eller seksjon

Et arkivert element kan åpnes og leses, men ikke endres (som et arkivert kurs). Linja under statusmerket sier «Modulen er
arkivert og kan ikke endres. Gjenopprett den for å endre den.» (eller «Seksjonen …»). Lagre og Avbryt er borte, og feltene er
sperret i alle fanene — også innstillingene, kriteriene, vurderingsinstruksen og innsendingsskjemaet, som står utfoldet så de
kan leses.

Du kan:
- **Eksportere** elementet.
- **Gjenopprette** det: i handlingsraden når elementet er åpnet, eller i lista. Etterpå kan det endres igjen.
- **Slette** det for godt (bare et arkivert element kan slettes).
- Endre **eierne** (under Innstillinger).

**Slettes eller beholdes (fra 2.162.0).** Under «Arkiverte» i listene for kurs, moduler og seksjoner står det under merket
enten «Slettes 13.05.2027» eller «Beholdes: <grunn>». Arkivert innhold som ingen deltaker har brukt, slettes av seg selv
seks måneder etter at det ble arkivert (jobben gjør det om natten fra 2.175.0; ingenting slettes før 14.05.2027). Grunnene til å beholde
er de samme som «Slett» ville gitt: har kursbevis, en deltaker har fullført kravet uten kursbevis, det er uklart hva kurset krevde og noen har bestått eller lest noe av det (fra 2.169.0), besvarelser venter på
vurdering, en deltaker har levert tekst uten å fullføre modulen (i sju dager fra leveringen, med datoen; fra 2.174.0), har besvarelser, inngår i et kursbevis, ligger i et kurs som beholdes, eller står i utkastet til et kurs. Vil du
ikke vente, kan du trykke «Slett» selv.

Det som ikke tilbys før elementet er gjenopprettet: generering og «Be om endring», oversetting, «Erstatt fra fil», «Last opp
bilde», publisering og avpublisering, å hente fram en eldre versjon, og i listene «Døp om» og **«Dupliser»**. «Oversett det
som mangler» i listene hopper over arkiverte elementer, og tallet på knappen teller dem ikke.

Et arkivert kurs følger fortsatt nye versjoner av moduler og seksjoner det deler med andre kurs.

**Kursimport mot et arkivert kurs:** er kurset fila ble eksportert fra, arkivert, kan det ikke oppdateres. Dialogen sier det,
og tilbyr bare «Importer som nytt kurs». Vil du oppdatere kurset, gjenoppretter du det først. Endrer fila en modul eller
seksjon som er arkivert, avvises oppdateringen på samme måte.

**«Slett kurs og ubrukt innhold»** (administratorer) står bare på et arkivert kurs.

**Lesingene blir stående når et kurs slettes (#1156).** En lest seksjon tilhører deltakeren og seksjonen, ikke kurset den ble lest
i, og teller i alle kurs som har seksjonen. Slettes kurset, teller lesingene videre i de andre kursene. Aktiviteten viser dem uten
kursnavn.

### 4. Importere og eksportere modul-JSON

Det finnes **to** steder, med bevisst ulik betydning:

| Hvor | Import gjør |
|------|-------------|
| **Modullista** | Oppretter en **ny modul** fra pakken |
| **Inne i en modul → Rediger** | Legger pakken som en **ny upublisert versjon på modulen du står i** |

Velg etter hva du er ute etter: en kopi ved siden av, eller nytt innhold i modulen du allerede har.

**Eksportere fra modullista:**
1. Finn modulen i listen
2. Klikk **Eksporter JSON** (last ned)
3. Filen inneholder den **publiserte** versjonen — det deltakerne faktisk får

**Eksportere fra Rediger (inne i modulen):**
1. Velg **Eksporter modulpakke** i handlingsmenyen
2. Filen inneholder **versjonen du ser på** — også når den er et upublisert utkast

**Importere inn i modulen du står i:**
1. Velg **Importer pakke i denne modulen** i handlingsmenyen på Rediger
2. Velg JSON-filen
3. Innholdet legges som en ny upublisert versjon. Modulens egen tittel og beskrivelse endres
   **ikke** — modulen beholder identiteten sin
4. Gå gjennom innholdet og publiser når det er klart. Angrer du, gjenoppretter du en tidligere
   versjon fra **Innstillinger → Lagrede versjoner**

**Importere som ny modul:**
1. Klikk **Importer JSON** i toppen av modullisten
2. Velg JSON-filen
3. Modulen opprettes som utkast — gjennomgå og publiser når klar

> Import publiserer aldri av seg selv, uansett om pakken kom fra en publisert modul. Publisering er
> alltid en egen, uttrykkelig handling — og den må gjennom oversettelseskontrollen.

### 5. Opprette og administrere kurs

1. Gå til `/admin-content` → fanen **Kurs**
2. Klikk **Opprett kurs**
3. Fyll inn tittel og valgfri beskrivelse (støtter en-GB, nb, nn)
4. Legg til moduler i ønsket rekkefølge ved å velge fra nedtrekkslisten
5. Juster rekkefølgen med pil opp/ned
6. Lagre
7. Klikk **Publiser** når kurset er klart for deltakere

#### Hvem ser et nytt kurs (#1164)

Et nytt kurs er **begrenset**: bare de som er tildelt kurset (via en klasse eller enkeltvis) ser det. Det gjelder også et kurs
du importerer som nytt, og kurs som lages med skillen. Kurs som fantes fra før, er ikke endret: mange av dem er åpne.

**Frivillig eller påkrevd for alle (#1197, 2.185.0).** Det er to måter å gi alle deltakere et kurs, og de betyr ulike ting:

| | **Åpent for alle (frivillig)** — Innstillinger → «Hvem ser kurset» | **Tildelt klassen «Alle deltakere»** — Klasser |
|---|---|---|
| Hvem ser kurset | Alle deltakere | Alle deltakere |
| Betyr | Tilgjengelig; deltakeren tar det når hen vil | Påkrevd for alle |
| Frist og påminnelser | Nei | Ja, når du setter en frist |
| Egen e-post om kurset | Nei | Nei (den går bare til medlemmer av vanlige klasser) |
| Står som uferdig i Status, kursrapporten og mandagseposten | Nei | Ja |

Skal alle *kunne* ta kurset, velger du «Åpent for alle». Skal alle *ta* det, tildeler du det klassen «Alle deltakere». Skjermen
sier det samme under feltet, i klassen «Alle deltakere» og i publiseringsdialogen.

#### Publisere et kurs (#1164)

**Publiser** spør før noe skjer, både på et kurs som aldri er publisert og på et publisert kurs med utkast eller nye
versjoner. Dialogen sier **hvem som ser kurset etterpå**:

- **Alle deltakere** når kurset er åpent. Det står i «Mine kurs» hos alle så snart det er publisert, og har deltakerne sett
  det, kan det ikke trekkes tilbake.
- **De tildelte** når kurset er begrenset: klassene med antall deltakere, hvor mange som er tildelt enkeltvis, og tallet i alt
  (en person i flere klasser telles én gang). Er ingen tildelt, sier dialogen at ingen ser kurset ennå.

Har kurset innhold som ikke er publisert, står det i den samme dialogen, og publiseres sammen med kurset. Har noen kursbevis,
og innholdet er endret, spør den samme dialogen om det er en mindre eller en hovedversjon. **Avbryt** eller Esc publiserer
ingenting. På et publisert kurs gjelder synligheten slik den står i utkastet.

Fra 2.208.0 (#1140 etappe 3b) tar **Publiser** på et publisert kurs med seg nye versjoner av seksjoner og moduler du eier i
kurset, i samme publisering og med ett svar om versjonen. Knappen «Publiser nye versjoner» finnes ikke lenger. Har en modul fått
en ny hovedversjon, står **«Ta i bruk»** på modulens rad i kursbyggeren; den går ut med neste **Publiser**. Se
`doc/COURSE_DRAFTS_GUIDE.md`.

#### Avpublisere et kurs (fra 2.180.0, #1168)

**Avpubliser** spør i den samme dialogen, og sier **hvem som mister tilgangen**: alle deltakere når kurset er åpent, eller de
tildelte (klassene, de enkeltvis tildelte og tallet i alt) når det er begrenset. Kurset blir skjult for deltakerne til du
publiserer det igjen. **Avbryt** eller Esc avpubliserer ingenting.

**Slette et kurs:** slettedialogen sier at modulene og seksjonene blir stående i biblioteket som de er. Bare kurset slettes.

#### Andres kurs, moduler og seksjoner (#1165, seksjoner fra 2.177.0, #1180)

Du kan åpne kurs, moduler og seksjoner andre produsenter eier, for å lese dem. Under statusmerket står «Du kan lese, men bare
eierne kan endre». Feltene er sperret, Lagre og Avbryt er borte, og i handlingsraden står bare **Eksporter**. Eierne ser du under
**Innstillinger**. I listene står **Åpne** og **Eksporter** på andres kurs, og **Åpne**, **Dupliser** og **Eksporter** på andres
moduler og seksjoner, med merket «Kun for eier». En kopi du lager med **Dupliser**, eier du selv. Vil du endre noe i en annens
kurs, modul eller seksjon, ber du en av eierne legge deg til som eier.

#### Endre en seksjon: lagre er et utkast (fra 2.166.0, #1163)

**Lagre** på en seksjon lagrer et utkast, akkurat som på kurs og moduler. **Deltakerne ser ikke endringen før du publiserer
den**, verken teksten eller tittelen. Før 2.166.0 gikk en lagret seksjon ut til deltakerne med en gang; det gjør den ikke lenger.

- Etter lagring står «Lagret som utkast. Deltakerne ser ikke endringen før den er publisert.» Under statusmerket står
  «Utkast lagret … Deltakerne ser versjon X til utkastet er publisert.», og merket «Nyere utkast».
- **Publiser ny versjon** (i seksjonen eller i lista) viser først hvilke kurs som får den nye teksten og tittelen. Ingenting
  skjer før du trykker **Publiser**. Kursene seksjonen står i, får da en ny mindre versjon, slik de fikk ved lagring før.
- **Døp om** og **Oversett det som mangler** i seksjonslista lager også et utkast. Det nye navnet ses av deltakerne når du
  publiserer seksjonen.
- En **ny seksjon** lagres som utkast. Publiser den når den er klar.
- Har noen andre lagret seksjonen etter at du åpnet den, lagres ingenting, og du får beskjed. Kopier det du skrev, last siden
  på nytt og gjør endringen igjen.

Modulen viser den samme linja under merket når du har et nyere utkast åpent: «Deltakerne ser versjon X til utkastet er
publisert.»

#### Seksjonen oversettes når du lagrer (fra 2.167.0, #1163)

Seksjonen har **ingen «Oversett»-knapp** lenger. Du skriver på ett språk og trykker **Lagre**; da oversettes det du har endret
til de andre språkene, og alt lagres i samme utkast. Mens det pågår, står «Lagrer og oversetter …», og siden er sperret.

- **Bare det du har endret, oversettes**, og fra språket du endret det på. Har du bare rettet teksten, oversettes ikke tittelen
  (og omvendt). Har du selv skrevet på to språk, blir begge stående; bare det tredje oversettes.
- **Figurer (SVG-tegninger med tekst)** som du har satt inn i utkastet, oversettes i samme lagring. En figur som alt er oversatt,
  oversettes ikke på nytt, heller ikke når du skriver på et annet språk. En figur deltakerne alt ser i den publiserte versjonen,
  endres ikke ved lagring.
- **Feiler en oversetting**, lagres det som finnes, og meldingen sier hvilket språk som mangler. Det språket står da tomt i
  utkastet (ikke med den gamle oversettelsen). Når du publiserer, stopper kontrollen og tilbyr **Fyll inn det som mangler**:
  den oversetter det som mangler, lagrer utkastet og publiserer. Du kan også skrive det som mangler selv og lagre.
- **Avbryt** forkaster det du har endret siden sist lagring. Ingenting er sendt eller oversatt før du lagrer, så Avbryt rører
  ikke noe som er lagret.
- Har noen andre lagret seksjonen etter at du åpnet den, lagres ingenting (heller ikke oversettelsene), og teksten din står i
  skjemaet som du hadde den.

**Fyll inn det som mangler** finnes både i seksjonen og i seksjonslista, på meldingen som kommer når publiseringen stopper. Den
gjelder også eldre utkast og utkast som agent-API-et har laget. Lykkes ikke alt, lagres det som lyktes, og ingenting publiseres.

#### Arkivere og gjenopprette et kurs (2.159.0)

**Arkiver** (i kurslista, eller i handlingsraden når kurset er åpnet) viser først hva som skjer, og ingenting skjer før du
bekrefter:

- **Følger med inn i arkivet:** modulene og seksjonene som bare brukes i dette kurset. De arkiveres sammen med kurset, også
  de du ikke eier selv (de er merket «Eies av en annen forfatter»).
- **Blir stående:** det som brukes i et annet aktivt kurs, eller i et lagret utkast til et (merket «lagret utkast»). Det
  røres ikke.
- **Deltakere midt i kurset:** hvor mange. De beholder lesinger, besvarelser og beståtte moduler, men kurset forsvinner fra
  «Mine kurs». Ingen får e-post.
- **Besvarelser som venter på vurdering:** de vurderes ferdig etterpå. Den som fullfører kurset mens det er arkivert, får
  kursbeviset først når kurset gjenopprettes og publiseres. Fullfører noen kurset da, kan kurset ikke slettes.
- **Fullført uten kursbevis:** får beviset nå, når kurset er publisert. Et upublisert kurs gir ikke kursbevis.
- **Utkastet:** har kurset et lagret utkast, forkastes det.

Har noe endret seg mens dialogen sto åpen (en modul er lagt inn i et annet kurs, eller flere er kommet i gang), arkiveres
ingenting: dialogen viser det som gjelder nå, og du bekrefter på nytt.

Et arkivert kurs kan åpnes og leses, men ikke endres: feltene og innholdslista er sperret, og linja under statusmerket sier
at kurset må gjenopprettes først. Eierne kan fortsatt endres.

**Gjenopprett** viser hva som kommer tilbake. Modulene og seksjonene som fulgte kurset inn, blir publisert igjen med samme
versjon som før. Var et element et utkast, eller finnes versjonen ikke lenger, kommer det tilbake som utkast og må
publiseres før kurset. Elementer som ble arkivert for seg, arkivert før 2.159.0, eller arkivert sammen med et annet kurs,
blir stående arkivert: gjenopprett dem hver for seg. Kurset selv kommer alltid tilbake som utkast. Publiser det når du er
klar. Meldingen etterpå sier hva som faktisk kom tilbake.

### 5c. Dupliser et kurs (fra 2.191.0, #1169)

«Mer» → **Dupliser** i kurslista eller i kursets hode lager et nytt kurs med **de samme** modulene og seksjonene, ikke kopier av
dem. Du blir eier av kopien, også når kurset er en annens. Kopien er ikke publisert, er «Bare for de som er tildelt», og heter det
samme med « (kopi)» etter. Klasser, tildelinger, kursbevis og et utkast som ikke er publisert, blir ikke med. Et arkivert kurs kan
ikke dupliseres.

Fordi innholdet deles, gjelder dette:
- En endring i en modul eller seksjon gjelder begge kursene.
- Når kopien er publisert og en deltaker ser den, teller det hen har bestått og lest, også i kopien — hen kan få kursbevis for
  kopien med en gang. «Ser» betyr at kopien er åpen, eller at hen er tildelt den (fra 2.192.0 også for moduler). Kopien er
  begrenset fra start; gjør du den åpen, gjelder det alle som har bestått modulene.
- Så lenge kopien finnes, også som upublisert, er modulene og seksjonene «i bruk» i den. Da kan de ikke avpubliseres eller
  arkiveres, heller ikke av eieren av modulen.
- Gi kopien et nytt navn før du publiserer den: delingslenka får navnet ved første publisering og endres ikke etterpå.

### 5d. Døp om et kurs i lista (fra 2.192.0, #1169)

«Mer» → **Døp om** i kurslista endrer navnet i raden, på språket lista viser: Enter lagrer, Escape avbryter. Som for moduler og
seksjoner endres bare det språket; «Oversett» tar de andre.
- **Et kurs som ikke er publisert,** får det nye navnet med en gang.
- **Et publisert kurs** får navnet i utkastet. Deltakerne ser det gamle navnet til du publiserer utkastet (kursets hode,
  «Publiser»). Har kurset et utkast fra før, er det bare navnet i det som endres. Raden viser det publiserte navnet til da;
  merket «Nyere utkast» sier at noe venter.
- Har noen andre endret navnet siden du åpnet lista, lagres ingenting, og lista lastes på nytt.

### 5e. Kopier husker opphavet (fra 2.195.0, #1153)

En kopi viser hva den er kopi av: «Kopi av «…»» under navnet i lista og i hodet, med lenke til originalen. Originalen viser hvor mange
kopier den har («2 kopier») og, i hodet, «Kopiert til: «…»». Det gjelder kurs, moduler og seksjoner.
- **Koblingen kommer** når du bruker «Dupliser», når du importerer en fil som er eksportert herfra som et nytt element, og når
  «Oppdater kurs» bytter ut en annens modul eller seksjon med en kopi du eier.
- **Den kommer ikke** for «Erstatt fra fil», for innhold en agent lager, for en fil fra en annen installasjon, og for kopier laget før
  2.195.0.
- Er originalen arkivert, står «(arkivert)» etter navnet. Er den slettet, vises ingenting.
- Arkiverte kopier telles ikke i «2 kopier».
- «Dupliser kurs» krever samme versjon av hver modul som kurset du kopierte.

### 5a. Andres klasser (fra 2.186.0, #1198)

Du kan åpne og lese alle klasser, også dem andre eier, og systemklassen «Alle deltakere»: kursene med frister og deltakerne
(navn og e-post). En klasse du ikke eier, står med «Åpne» og «Kun for eier» i lista, og åpnes skrivebeskyttet: du kan ikke
endre navnet, legge til eller fjerne deltakere eller kurs, endre fristen eller arkivere. Det kan bare eierne og en
administrator. Vil du bli eier, ber du en av eierne (Innstillinger → Eiere).

«Alle deltakere» har ingen deltakerliste: alle med deltakerrollen er med automatisk, og klassen sier det der lista ellers står
(fra 2.186.1).

### 5b. Arkivere, gjenopprette og slette en klasse, og slette et tema (fra 2.181.0, #1168)

**Arkiver** på en klasse åpner en dialog som sier hva som skjer: klassen forsvinner fra de aktive, kurs medlemmene bare har fått
gjennom klassen og ikke har begynt på, forsvinner fra «Mine kurs», påbegynte og fullførte kurs blir stående, og påminnelsene
stopper. **Gjenopprett** spør ikke, og sier hvilken klasse som kom tilbake. **Slett** (bare en arkivert klasse) åpner en dialog
med rød knapp; medlemslista og kurstildelingene forsvinner, deltakernes egen fremdrift beholdes.

**Slett** på et tema (administratorer) teller kursene på nytt når dialogen åpnes: alle kurs som mister temaet, også arkiverte.
Er noen av dem arkivert, sier dialogen det: et arkivert kurs som gjenopprettes, kommer tilbake uten temaet.

### 6. Klasser: hva medlemmene får på e-post

Når du gir en klasse et kurs, eller legger noen til i en klasse som har kurs, får medlemmene en e-post om de nye kursene.

**Hva de får:** én e-post med alle kursene de har fått, hvilken klasse de kommer fra, og fristen hvis du har satt en.
E-posten har én knapp, **Åpne Mine kurs**. Der finner de kursene. Gjelder e-posten bare ett kurs, heter knappen
**Åpne kurset** og går rett til det.

**Når:** om lag et kvarter etter den siste endringen du gjør. Legger du til fem kurs etter hverandre, får medlemmene én
e-post med alle fem, ikke fem e-poster. Du har altså et kvarter på deg til å rette opp: et kurs du fjerner fra klassen
før e-posten går, kommer ikke med.

**Tildeler du et kurs før det er publisert,** får medlemmene e-posten når du publiserer det.

**Ingen e-post om:**
- kurs medlemmet allerede har begynt på eller fullført;
- kurs medlemmet har fått e-post om før, eller hadde fra en klasse før denne e-posten kom (2.147.0);
- kurs i en arkivert klasse, eller i «Alle deltakere»;
- endret frist.

## Vanlige spørsmål

**Deler to kurs en seksjon. Må deltakeren lese den i begge? (#1156)**
Nei. En lest seksjon teller i alle kurs som har den, som en bestått modul, men bare i kurs deltakeren ser (åpne kurs, og begrensede
kurs hen er tildelt). Fremdriften i «Mine kurs», kursrapporten og kursbeviset regner med lesingen, og blir et kurs fullført av den,
utstedes kursbeviset like etter (workeren gjør det), eller senest når deltakeren åpner «Mine kurs» eller kursbevisene. Har kurset ditt tatt i bruk en ny hovedversjon der seksjonen er endret, må den leses på nytt i
ditt kurs. E-postene regner ikke slik: «du har fått et nytt kurs» og «i gang» i den ukentlige e-posten krever at deltakeren har gjort
noe i kurset selv. Rapporten for kurset tar med dem som har lest kursets seksjoner i et annet kurs.

**Kan jeg redigere en publisert modul?**
Ja, redigeringer lagres som ny kladd. Den publiserte versjonen forblir aktiv til du publiserer kladden.

**Kan jeg redigere en publisert seksjon? (2.166.0)**
Ja, på samme måte: lagringen er et utkast, og deltakerne leser den publiserte versjonen (tekst og tittel) til du publiserer.

**Hva skjer med eksisterende besvarelser om jeg avpubliserer en modul?**
Allerede leverte besvarelser ferdigbehandles. Ingen nye besvarelser kan leveres på en avpublisert modul.

**Kan jeg slette en modul som har besvarelser?**
Nei. Moduler med besvarelser kan bare arkiveres, ikke slettes. En arkivert modul uten besvarelser kan slettes, også når den
har lagrede versjoner (fra 2.161.0). Fra 2.172.0 teller en ren flervalgsmodul som deltakere bare har åpnet, uten å svare, som
uten besvarelser: den kan slettes, og de tomme radene går med. Fritekst som er levert, teller alltid som en besvarelse, også før
den er vurdert.

**Kan jeg avpublisere, arkivere eller slette en modul eller seksjon som ligger i et kurs?**
Det kommer an på kurset:

- Ligger den i et **aktivt** kurs (publisert eller utkast), kan den verken avpubliseres, arkiveres eller slettes. Meldingen
  sier hvilke kurs det gjelder. Ta den ut av kursene først.
- Ligger den bare i **arkiverte** kurs, kan den avpubliseres og arkiveres. Arkiverte kurs teller ikke som bruk, og vises
  heller ikke i kolonnen «Brukt i kurs» eller i kursfilteret.
- **Slette** kan du ikke så lenge den ligger i et kurs, heller ikke et arkivert: det arkiverte kurset beholder innholdet sitt.
  Meldingen sier hvilke av kursene som er arkiverte. Slett kurset først (et arkivert kurs kan slettes når ingenting holder det igjen; lista sier hva som gjør det); da er
  elementet fritt og kan slettes etterpå. Lista viser datoen: et element som bare ligger i et kurs som skal slettes, får
  kursets dato.

Gjenoppretter du et arkivert kurs der en modul eller seksjon er arkivert for seg (ikke sammen med kurset), står kurset som
utkast. Det kan ikke publiseres før elementet er gjenopprettet eller tatt ut av kurset. Dialogen for «Gjenopprett» viser
hvilke elementer det gjelder (se «Arkivere og gjenopprette et kurs» over).

### «Forkast utkast» for moduler og seksjoner (#1179, 2.200.0)

Har du lagret et utkast av en publisert modul eller seksjon og vil tilbake til det som er publisert, velg «Forkast utkast» under «Mer»
(i lista eller i redigereren). Utkastet slettes: tittelen, beskrivelsen og innholdet blir det publiserte igjen. Deltakerne merker
ingenting; de ser den publiserte versjonen hele tiden. Knappen vises bare når det finnes et utkast over den publiserte versjonen. En
modul eller seksjon som aldri er publisert, har ingenting å falle tilbake til: bruk «Gjenopprett» (moduler), arkiver eller slett.
Kriterier, ledetekst, spørsmålssett og figurer utkastet brukte, ligger igjen til elementet slettes, men tas ikke tilbake ved neste
lagring. Nivå, omfang og gyldighet er ikke en del av utkastet og endres ikke. Har noen lagret i en annen fane, sier siden fra, og
ingenting forkastes. En kursfil som ble eksportert mens utkastet fantes, avvises ved «Oppdater kurs»: eksporter på nytt.
