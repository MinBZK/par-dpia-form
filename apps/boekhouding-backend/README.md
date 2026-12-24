# Invulhulpen backend

Fastify + Drizzle (Postgres) API voor de collaboratie-features (projecten, assessments,
comments, sync). Authenticatie via Keycloak (OIDC, JWT-bearer).

## Ontwikkelen

```bash
pnpm --filter boekhouding-backend dev            # tsx watch
pnpm --filter boekhouding-backend test           # vitest (vereist Postgres, zie onder)
pnpm --filter boekhouding-backend test:coverage  # 100%-gate
npx tsc --noEmit                                 # type-check (vanuit deze map)
```

Tests draaien tegen een echte Postgres. Zet `TEST_DATABASE_URL`, of laat de default
(`postgresql://parassessment:parassessment@localhost:5432/parassessment_test`) staan.

## Omgevingsvariabelen

| Variabele | Default | Beschrijving |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Luisteradres |
| `DATABASE_SERVER_FULL` | localhost-dev-URL | Postgres-connectiestring (bevat wachtwoord - niet loggen) |
| `OIDC_URL` / `OIDC_INTERNAL_URL` | `http://localhost:8080` | Publieke resp. in-cluster Keycloak-URL (JWKS gebruikt de interne) |
| `OIDC_REALM` | `invulhulpen` | Keycloak-realm |
| `OIDC_PUBLIC_CLIENT_ID` | `boekhouding-frontend` | Verwachte `azp`-claim |
| `CORS_ORIGIN` / `PUBLIC_HOST` | `http://localhost:5174` | Toegestane origin(s), comma-gescheiden lijst mogelijk |
| `TRUST_PROXY` | `uniquelocal` | Welke directe peer een proxy is (voor `req.ip` / rate-limit): benoemd bereik of CIDR, `0` om uit te zetten |
| `EXPOSE_API_DOCS` | `false` | Swagger UI + `/api/openapi.json` |
| `DB_POOL_MAX` | `9` | Postgres-poolgrootte **per pod**. Geclampt op `[1, 20]` (de per-user cap) |
| `DB_CONNECT_TIMEOUT` | `10` | Seconden voordat een nieuwe DB-verbinding faalt |
| `DB_IDLE_TIMEOUT` | `30` | Seconden voordat een idle DB-verbinding wordt gesloten |
| `DB_STATEMENT_TIMEOUT` | `15` | Max queryduur (seconden) voordat Postgres afbreekt |
| `DB_IDLE_IN_TX_TIMEOUT` | `15` | Max idle-in-transaction (seconden) voordat de sessie wordt afgebroken |
| `RATE_LIMIT_MAX` | `100` | Verzoeken per minuut per IP, per pod - alleen voor verkeer zonder geldig token |
| `RATE_LIMIT_USER_MAX` | `1000` | Verzoeken per minuut per ingelogde gebruiker, per pod |
| `SHUTDOWN_DELAY` | `5` | Seconden wachten na SIGTERM voordat de server sluit (zie onder) |
| `LIVE_ENABLED` | `false` | Zet de websocket-proef op `/api/v1/live` aan. Alleen de letterlijke waarde `true` telt (zie onder) |
| `LIVE_AUTH_TIMEOUT` | `10` | Seconden waarbinnen een nieuwe live-verbinding moet inloggen. Geclampt op `[1, 60]` |
| `LIVE_HEARTBEAT_INTERVAL` | `25` | Seconden tussen twee hartslagen als de client er zelf geen kiest. Geclampt op `[1, 300]`. Ongeveer het tempo waarin de echte module straks zelf een bericht stuurt. Wat de ingress tussen twee berichten verdraagt, is wat de proef meet |
| `LIVE_MAX_MESSAGE_BYTES` | `16384` | Grootste bericht dat een client mag sturen. Geclampt op `[1, 1048576]` |
| `LIVE_MAX_CONNECTIONS` | `100` | Open live-verbindingen **per pod**, ingelogd of niet. Geclampt op `[1, 10000]` |
| `VERSION_IDLE_MINUTES` | `15` | Minuten zonder opslag waarna een versie sluit. Geclampt op `[1, 1440]` (zie onder) |
| `VERSION_MAX_MINUTES` | `60` | Minuten na het openen waarna een versie sluit, ook als er nog gewerkt wordt. Nooit lager dan `VERSION_IDLE_MINUTES`, hoogstens `1440` |

Ongeldige/ontbrekende waarden vallen veilig terug op de default.

## Revisieteller en versienummer

Een assessment heeft twee nummers die op elkaar lijken. Het ene merkt op dat twee mensen
tegelijk opslaan, het andere is het nummer dat je in de versiegeschiedenis ziet. Haal je
ze door elkaar, dan verwijst de geschiedenis naar versies die niet bestaan.

| | Revisieteller | Versienummer |
|---|---|---|
| Waarvoor | merken dat iemand anders intussen heeft opgeslagen | een versie aanwijzen in de versiegeschiedenis |
| Loopt op | bij elke opslag die iets wijzigt of een nieuwe versie afdwingt | alleen als er een versie bijkomt |
| Database | `assessment_instances.current_version` | `assessment_versions.version` |
| API | `currentVersion`, `expectedVersion` (in de PUT-body) en `version` in het antwoord van `/sync` | `latestVersion` (assessment en `/sync`), en `version` en `previousVersion` in de versielijst |

`current_version` klinkt als een versienummer, maar is het niet. De naam is van vroeger.

### Tegelijk opslaan

Zonder controle zou de laatste die opslaat het werk van de ander overschrijven. Daarom
stuurt de client bij het opslaan de `currentVersion` mee die hij het laatst kreeg, als
`expectedVersion`. De server slaat alleen op als de teller nog op die stand staat. Is
dat niet zo, dan was iemand anders eerder. De client krijgt dan een 409 met de actuele
`currentVersion`.

### Een nummer voor een nieuwe versie

Een versie krijgt haar nummer bij het aanmaken: het hoogste nummer van dat assessment
plus één. Daarna verandert het niet meer, ook niet als latere opslagen in dezelfde versie
terechtkomen.

De server bepaalt het nummer in de transactie van de opslag, nadat de revisieteller is
opgehoogd. Die stap houdt het assessment vast tot de opslag klaar is, dus twee mensen
die tegelijk opslaan krijgen nooit hetzelfde nummer.

Bij het aanmaken van een assessment ontstaat meteen versie 1. Heeft een assessment toch
geen versies, dan is `latestVersion` `null` en krijgt de eerste opslag nummer 2.

### Gaten in oudere geschiedenissen

Vroeger nam een versie de stand van de revisieteller over. Oudere assessments hebben
daardoor nummers als 1, 41, 42, 67. Die blijven zo, want iemand kan ernaar verwezen
hebben. De volgende versie krijgt daar nummer 68.

Reken daarom nooit met `versie - 1`. De versielijst geeft bij elke versie de vorige
bestaande mee als `previousVersion`. Bij de oudste is dat `null`.

### Wat de server onthoudt

`GET /versions/:version?includeState=true` bouwt de antwoorden van een versie opnieuw op.
De server bewaart het resultaat alleen als er een nieuwere versie boven staat. De
nieuwste kan nog groeien en wordt daarom elke keer opnieuw opgebouwd.

## Een versie is een werksessie

De editor slaat voortdurend op terwijl iemand typt. Kreeg elke opslag een eigen versie,
dan was de versiegeschiedenis niet te lezen. Daarom bundelt een versie alles wat in één
**werksessie** is opgeslagen, ook als meerdere leden tegelijk werken.

### Wanneer een versie sluit

Zolang de nieuwste versie open is, komt elke opslag daarin terecht. Ze sluit zodra een
van deze dingen gebeurt:

- Er is een kwartier niets opgeslagen (standaard, instelbaar met `VERSION_IDLE_MINUTES`).
- Ze is een uur open, ook als er nog gewerkt wordt (standaard, instelbaar met
  `VERSION_MAX_MINUTES`).
- Iemand geeft haar een beschrijving.
- Iemand herstelt een versie of een antwoord. Dat is ook een opslag met een beschrijving.
- Een eigenaar vraagt bij het opslaan om een nieuwe versie (`newVersion: true`).
- Iemand exporteert de vragenlijst ([de sluit-aanroep](#de-sluit-aanroep)).

De volgende opslag opent dan een nieuwe versie. Versie 1 is de beginversie. Daar komt
nooit een latere opslag in terecht.

Zie [Afsluiten en de hash van een versie](#afsluiten-en-de-hash-van-een-versie) voor wat
de server dan vastlegt.

De regel staat in `joinsRunningVersion` in `src/utils/versionSession.ts`. PostgreSQL meet
de tijd en niet de pod, zodat een pod met een afwijkende klok geen verschil maakt.

### Wie aan een versie werkte

De versielijst noemt iedereen die aan een versie werkte (`authorNames`), met voorop degene
die haar opende. Bij elke wijziging staat ook wie haar maakte (`editedByName`, in
`GET /versions/:version/edits`). De server zoekt de namen op bij het opvragen en kopieert
ze niet naar de geschiedenis.

Wijzigen twee leden na elkaar hetzelfde antwoord binnen één versie, dan toont het scherm
alleen het antwoord van vóór die versie en het laatste antwoord. De tussenstap staat nog
in `assessment_edits`, maar is niet te zien en niet terug te zetten.

### Doortypen is één wijziging

Wie een alinea typt, slaat onderweg vaak op. Een regel in `assessment_edits` per opslag zou
de geschiedenis vullen met halve zinnen. Daarom is doortypen in één veld samen één regel:

- `old_value` is wat er stond voordat het typen begon.
- `new_value` is de laatste waarde. Alleen deze verandert bij de volgende opslag.
- `edited_at` is het moment waarop het typen begon.

De waarden daartussen worden niet bewaard. Wat er stond voordat het typen begon, blijft
altijd bewaard.

Alleen een antwoord leegmaken krijgt altijd een eigen regel, met in `old_value` wat er bij de
vorige opslag stond. Dat is het duidelijkste moment waarop iemand net getypte tekst
kwijtraakt. Haalt iemand die tekst in stappen weg, met opslagen ertussen, dan bewaart de
geschiedenis alleen het laatste stukje van vlak voor het leegmaken.

Een volgende wijziging krijgt een eigen regel zodra een van deze dingen is gebeurd:

- Iemand anders heeft hetzelfde veld gewijzigd.
- Iemand heeft een rij toegevoegd, verwijderd of verplaatst, in welke groep dan ook.
- Er is opgeslagen met een andere versie van de vragenlijst.
- Er is een nieuwe versie begonnen, zoals bij elk herstel.

Dat is nodig omdat de server een versie opbouwt door de wijzigingen op volgorde na te spelen.
De laatste waarde komt dan op het moment waarop het typen begon. Er mag dus niets tussen
liggen dat bepaalt waar het antwoord hoort, of dat het blijft staan.

De code staat in `writeEdits` in `src/utils/writeEdits.ts`. Regels van vóór deze release
blijven zoals ze zijn. Een geschiedenis met beide soorten geeft dezelfde inhoud.

### Wie het laatst wijzigde

Een open tabblad vraagt regelmatig of er iets is opgeslagen (`/sync`). Het antwoord zegt
ook of je dat zelf was (`lastModifiedBySelf`). De server houdt daarvoor bij wie het laatst
opsloeg, in `assessment_instances.last_modified_by`. Die kolom zelf gaat nooit naar de
client.

De kolom is leeg bij een assessment dat sinds de invoering niet meer is opgeslagen. Dan
telt degene die de nieuwste versie opende.

Tijdens een uitrol vult een pod van de vorige release de kolom niet. `lastModifiedBySelf`
kan dan even niet kloppen. Dat kost hoogstens een keer extra ophalen, want de editor haalt
de antwoorden altijd op zodra de revisieteller hoger is dan wat het tabblad kent.

## Afsluiten en de hash van een versie

Wie een vragenlijst exporteert, wil later kunnen aanwijzen welke versie dat was. Daarvoor
moet een versie vaststaan. De server legt daarom bij een afgesloten versie drie dingen vast:

- **`closedAt`**: wanneer ze is afgesloten. Er komt daarna geen opslag meer in.
- **`contentHash`**: een **hash** van de inhoud. Dat is een korte vingerafdruk. Dezelfde
  antwoorden geven dezelfde hash, en één gewijzigd antwoord geeft een andere.
- **`contentUrn`**: de URN van de vragenlijst waaronder de hash is berekend. Is de
  vragenlijst later vernieuwd, dan blijft de hash van een oude versie zo te controleren.
  Dit veld is alleen voor intern gebruik, de API geeft het niet terug. Zie
  [De URN van een assessment](#de-urn-van-een-assessment).

Alle drie worden per versie één keer geschreven en nooit overschreven. Versies van vóór deze
release hebben ze niet.

### Wanneer het afsluiten wordt vastgelegd

- Bij het aanmaken van een assessment, voor versie 1.
- Bij een opslag die een nieuwe versie opent, voor de versie daarvóór.
- Als iemand de nieuwste versie een beschrijving geeft.
- Bij de sluit-aanroep, die hieronder staat.

De tijdsgrenzen worden alleen bij een opslag nagekeken. Een versie die al een uur stil ligt,
heeft dus nog geen `closedAt`. Die komt er bij de volgende opslag.

Is het afsluiten vastgelegd, dan opent een beschrijving weghalen de versie niet opnieuw.

Het vastleggen gebeurt in `recordClosing` in `src/utils/versionClosing.ts`, en voor versie 1
in `src/routes/projects.ts`.

### Welke versie nog loopt

De versielijst geeft bij elke versie `running`: komt een opslag van dit moment daar nog in
terecht? Alleen de nieuwste versie kan lopen. `running` kan `false` zijn terwijl `closedAt`
nog leeg is. De versie is dan over een tijdsgrens heen of heeft een beschrijving, maar het
afsluiten is nog niet vastgelegd.

### Wat er in de hash zit

- de vragenlijst en haar versie (`metadata.urn`, zoals `urn:nl:dpia:3.0`)
- elk antwoord, met de naam die de geschiedenis eraan geeft (`2.1.1[0]`)
- de afgeronde onderdelen
- lege rijen, behalve de eerste van een groep, want die staat er vanzelf
- bij welke rij een rij binnen een andere rij hoort, als dat is vastgelegd

Namen, tijdstippen en meegenomen pre-scan-antwoorden tellen niet mee. Een leeg antwoord telt
als geen antwoord.

Typ je een antwoord terug, dan krijgt de nieuwe versie dus de hash van de eerdere. Voor een
herstelde versie geldt dat ook, zolang de vragenlijst intussen niet is vernieuwd en de
geschiedenis de versie volledig kan herbouwen.

De hash is een SHA-256 over de canonieke JSON (RFC 8785). Alleen de server berekent hem, in
`versionHash` in `src/utils/versionHash.ts`. Antwoorden in het formaat van vroeger pakt
`unwrapLegacyState` eerst uit, zodat ze dezelfde hash krijgen.

### De sluit-aanroep

`POST /api/v1/assessments/:assessmentId/versions/_close` is gemaakt voor een export. De
client stuurt de antwoorden mee die hij gaat wegschrijven (`{ "state": ... }`). De server
vergelijkt ze met wat er is opgeslagen, zodat een export nooit het nummer krijgt van een
versie met andere antwoorden. De aanroep bewaart niets van de meegestuurde antwoorden en
maakt nooit een versie aan.

`stateMatches` in het antwoord zegt hoe die vergelijking uitviel:

- **`true`**: ze zijn gelijk. De server sluit de lopende versie en noemt haar nummer en hash.
- **`false`**: ze verschillen. De server sluit niets en noemt geen versie: `version`,
  `contentHash` en `closedAt` zijn `null`.
- **`null`**: de client stuurde geen antwoorden mee. De server doet dan hetzelfde als bij
  `true`. De editor doet dit vlak na een eigen opslag. Is `currentVersion` in het antwoord
  dan de stand die hij zelf opsloeg, dan heeft het tabblad de opgeslagen inhoud.

Verder staan in het antwoord de revisieteller (`currentVersion`) en de `urn` van de opgeslagen
inhoud. Daaraan ziet een client of de vragenlijst intussen is vernieuwd.

`version` kan ook `null` zijn bij `true`. Dan zijn de antwoorden gelijk, maar bevat geen
versie ze. Dat gebeurt als er nog geen versies zijn, of als een pod van de vorige release in
een afgesloten versie schreef (zie [Tijdens een uitrol](#tijdens-een-uitrol)).

Elk lid dat de vragenlijst mag lezen, mag deze aanroep doen, want elk lid mag exporteren
(`MAY_CLOSE_VERSION` in `src/routes/assessments.ts`). Er geldt een eigen limiet van 20
verzoeken per minuut per gebruiker, los van `RATE_LIMIT_USER_MAX`, en de grens voor de
grootte van een opslag (`STATE_BODY_LIMIT`).

De OpenAPI-specificatie noemt de body verplicht, omdat `@fastify/swagger` elke body met een
schema zo beschrijft. De route neemt een verzoek zonder body aan.

### De versie in een export

Een export noemt het nummer en de hash van de versie waaruit hij komt. Op het voorblad van
een PDF staat alleen het nummer, de hash zit in de ingesloten gegevens. In een JSON-export
staan ze in `metadata.version` en `metadata.versionHash`. Een import neemt ze niet over. Is
er geen versie te noemen, dan gaat de export door zonder.

De hash hoort bij de versie en niet bij het bestand. Een export bevat alleen de antwoorden
die in het formulier zichtbaar zijn, in zijn eigen opmaak. Uit een bestand is de hash dus
niet na te rekenen.

### De URN van een assessment

De **URN** zegt bij welke vragenlijst de antwoorden horen. Een nieuw assessment krijgt hem
meteen (`ASSESSMENT_TYPE_URNS` in `src/utils/normalizeCreateState.ts`). Een test bewaakt dat
die gelijk blijft aan de bronnen in `sources/`.

Een opslag met de URN van een ander soort vragenlijst, zoals een IAMA bij een DPIA, krijgt een
400. Een nieuwere versie van dezelfde vragenlijst mag wel. Staat zo'n verkeerde URN al in de
opgeslagen inhoud, bijvoorbeeld door een geïmporteerd bestand, dan mag hij blijven.

Oudere assessments kunnen nog inhoud zonder URN hebben, tot de eerste opslag. Die eerste
opslag vult hem aan en telt niet als wijziging. Een versie die daarvóór is afgesloten, houdt
haar hash zonder URN. Daarom bewaart elke versie zelf onder welke URN haar hash is berekend
(`content_urn`).

### Een herbouwde versie controleren

De server bouwt een oude versie op uit de wijzigingsregels. Met de hash is na te gaan of daar
dezelfde inhoud uit komt:

- `GET /versions/:version?includeState=true` geeft naast de inhoud `stateMatchesHash`.
- `GET /versions/:version?checkState=true` geeft alleen die uitkomst.

Bij een versie zonder hash is de uitkomst `null`. Een verschil komt voor bij geschiedenis van
vóór deze release, waarin een wijzigingsregel kan ontbreken. Met de opgeslagen antwoorden is
dan niets mis, maar het herstellen van die versie kan op een antwoord afwijken. In het log
staat dan `Rebuilt version does not match its content hash`, op niveau `info`. De
versiegeschiedenis doet deze controle als iemand de details van een versie opent, en meldt een
verschil daar.

### Tijdens een uitrol

Een pod van de vorige release kent `closed_at` niet. Zolang zo'n pod nog draait, kan dit
gebeuren:

- **Hij schrijft in een afgesloten versie.** De hash hoort dan niet meer bij de inhoud. De
  sluit-aanroep noemt die versie daarom niet. De volgende opslag door een nieuwe pod opent
  een nieuwe versie, en vanaf daar klopt het weer.
- **Hij opent een versie zonder de vorige af te sluiten.** Die vorige houdt `closedAt` en
  `contentHash` leeg.
- **Hij verhoogt het nummer van de lopende versie** (tot en met release 2026.12.18). De
  hash hoort dan bij het nieuwe nummer. Een nummer dat al in een export staat, kan
  daardoor verdwijnen.

Er gaat geen opslag verloren en nummers blijven uniek.

## Wijzigingsregels en herbouwen

Bij elke opslag vergelijkt de server de nieuwe antwoorden met de vorige. Voor elk verschil
schrijft hij een **wijzigingsregel** in de tabel `assessment_edits`. Uit die regels bestaat
de versiegeschiedenis. Een oude versie wordt **herbouwd** door de regels vanaf het begin
opnieuw af te spelen (`src/utils/rebuildState.ts`).

### Opslaan zonder wijziging

Een tabblad stuurt altijd de hele vragenlijst mee, ook als er geen antwoord is veranderd.
Dat gebeurt bijvoorbeeld als iemand iets typt en het meteen weer weghaalt. Heeft een collega
intussen iets opgeslagen, dan zou zo'n verouderde vragenlijst dat werk overschrijven, zonder
spoor in de geschiedenis.

Daarom controleert de server ook bij een opslag zonder wijziging of het tabblad bij is. Elk
assessment heeft een teller die bij elke opslag met een wijziging één omhoog gaat
(`current_version`). Het tabblad stuurt mee welke stand het kent (`expectedVersion`):

- **De standen zijn gelijk:** de server bewaart de inhoud. De teller blijft staan en er komt
  geen wijzigingsregel, want er is geen antwoord veranderd.
- **De standen verschillen:** de server weigert de opslag met een 409 (conflict). Het tabblad
  haalt dan eerst de nieuwe antwoorden op, voegt ze samen met die van zichzelf en slaat
  opnieuw op.

Zonder wijzigingsregel mag de inhoud niet veranderen. Dat controleert de server met de
[hash](#afsluiten-en-de-hash-van-een-versie) van de oude en de nieuwe inhoud:

- **Alleen de URN of lege rijen verschillen**, bijvoorbeeld na een vernieuwde vragenlijst. De
  opslag gaat door, de teller gaat omhoog en in het log staat `Save changes the content
  without an edit to record`.
- **Een antwoord verschilt.** De server weigert de opslag met een 500, want anders zou het
  antwoord veranderen zonder spoor in de geschiedenis. Er is geen invoer bekend waarbij dat
  gebeurt. Het tabblad houdt de wijziging vast en probeert het opnieuw.

### Een antwoord dat twee keer in de gegevens staat

Het antwoord op vraag 2.1.1 in de eerste rij hoort in die rij te staan. Het kan daarnaast los
in de gegevens staan, onder de sleutel `2.1.1[0]`, of in een rij van een tweede groep. Zijn de
twee kopieën verschillend, dan moet overal dezelfde tellen. Anders toont de editor iets
anders dan de geschiedenis.

Deze kopie telt:

1. Een antwoord in een rij gaat vóór een los antwoord.
2. Staat het in rijen van twee groepen, dan telt de groep met de langste sleutel. Bij gelijke
   lengte is dat de laatste op alfabet.

Bij opslaan en aanmaken bewaart de server alleen die kopie. Hij weigert de opslag niet, want
een tabblad van vóór deze release kan zelf zo'n dubbel antwoord sturen: als iemand eerst een
hele versie herstelt en daarna één antwoord. In het log komt een regel met `held an answer more than
once`, met het aantal weggelaten kopieën en de plek van de eerste twintig. Het antwoord zelf
staat er niet in.

De server leest dit met `answersById` en de editor met `flattenGroupedAnswers` in
assessment-core. `test/answersByIdConformance.test.ts` bewaakt dat ze hetzelfde lezen.

### Wat een wijzigingsregel krijgt

- **Een rij die erbij komt of weggaat** krijgt één regel, met alle antwoorden van die rij.
- **De eerste rij van een groep** staat er vanzelf al, dus het toevoegen ervan is geen
  wijziging. Elk antwoord in die rij krijgt wel een eigen regel.
- **Een rij die bij een andere bovenliggende rij komt**, zoals een betrokken partij bij een
  andere gegevensverwerking, krijgt een eigen regel (`instance_moved`). De versiegeschiedenis
  toont die niet, want er is geen antwoord veranderd.
- **Een antwoord dat van plek wisselt**, bijvoorbeeld van een rij naar een losse sleutel,
  krijgt een eigen regel naast die van de rij.
- **Een vraag die een groep met rijen is geworden**, of andersom: het antwoord dat daardoor
  verdwijnt of verschijnt, krijgt een eigen regel. Zo raakt het niet ongemerkt kwijt.
- **Dezelfde waarde met de velden in een andere volgorde** krijgt geen regel. De database
  geeft velden in een eigen volgorde terug, dus dat is geen wijziging. In een lijst telt de
  volgorde wel.
- **Rijen met hetzelfde nummer** gelden als één rij, waarin een later antwoord een eerder
  vervangt. Ze kunnen nog in oudere gegevens staan. Een nieuwe opslag ermee krijgt een 400.
  Daarom voegt de versiegeschiedenis ze samen voordat ze iets herstelt.

### Een versie herbouwen

De regels van één opslag worden altijd in deze volgorde afgespeeld:

1. de rijen die weggingen
2. de rijen die erbij kwamen
3. de losse antwoorden

Zo haalt een rij die weggaat geen antwoord weg dat in dezelfde opslag een nieuwe plek kreeg.

Verder geldt:

- Het afspelen begint met één kopie van elk antwoord, gekozen zoals hierboven. Een kopie die
  niet telde, kan daardoor later niet alsnog het antwoord worden.
- Onder de sleutel van een antwoord uit een rij (`2.1.1[1]`) kan ook een lijst met rijen
  staan. Maakt een regel die sleutel leeg, dan verdwijnt het antwoord en blijven de rijen
  staan.
- Oudere geschiedenis kan een antwoord in één opslag twee keer noemen: met een waarde in een
  nieuwe rij, en als losse sleutel die leeg werd. De waarde blijft dan staan. Regels horen bij
  dezelfde opslag als hun versie en hun tijdstip gelijk zijn.

### Controle bij het opslaan

Kloppen de wijzigingsregels niet, dan merk je dat anders pas als iemand een oude versie
herstelt. Daarom speelt de server ze bij het opslaan meteen na en vergelijkt hij de hash van
de uitkomst met die van de nieuwe inhoud. De opslag gaat altijd door. De uitkomst staat alleen
in het log, zonder inhoud:

- `Save has edits that do not rebuild its content` (`warn`): er komt iets anders uit. Een
  herstel van die versie kan afwijken.
- `Save could not be checked against its edits` (`warn`): het naspelen liep stuk op de inhoud
  van vóór de opslag.
- `Save is too large to check against its edits` (`info`): de controle is overgeslagen. De
  grenzen zijn `REPLAY_CHECK_MAX_BYTES` en `REPLAY_CHECK_MAX_STEPS` in
  `src/routes/assessments.ts`.

### Hoe lang een sleutel mag zijn

De server weigert sleutels die geen enkele vragenlijst gebruikt. Een opslag met zo'n sleutel
krijgt een 400:

- Een antwoordsleutel (`2.1.1[0]`) en het id van een afgerond onderdeel hebben hooguit 32
  delen, gescheiden door punten, en 256 tekens. De vragenlijsten komen niet verder dan 5
  delen en 30 tekens.
- De URN heeft hooguit 256 tekens.
- Een rijnummer heeft hooguit 9 cijfers en geen voorloopnullen: `2.1.1[1]` en niet
  `2.1.1[01]`. In een wijzigingsregel is het rijnummer een getal. Twee schrijfwijzen zouden
  daar hetzelfde veld zijn.

De grenzen staan in `schemas/assessment-output.v2.schema.json`. De editor houdt dezelfde aan,
met `isValidAnswerKey` en `isValidTaskId` in assessment-core.

### Grenzen aan het herbouwen

Tijdens het herbouwen houdt de server één databaseverbinding bezet. Andere gebruikers moeten
intussen gewoon kunnen lezen en opslaan. Daarom heeft een herbouw grenzen. Ze staan in
`rebuildLimits` in `src/utils/rebuildState.ts`:

| Grens | Waarde | `limit` in het log |
|---|---|---|
| Wijzigingsregels | 400.000 | `edits` |
| Veld-id's en waarden samen | 2.000 MiB | `bytes` |
| Stappen bij het afspelen (een rij, een antwoord of een regel) | 2.000.000 | `steps` |
| Tijd | 45 seconden | `time` |

Gaat een versie over een grens, dan geeft `GET /versions/:version` met `includeState=true` of
`checkState=true` een 422, en nooit een halve inhoud. Bij `time` zegt de melding dat een latere
poging kan slagen. In het log staat `Version has too long a history to rebuild` (`warn`). De
versielijst en de versie zonder inhoud blijven werken. De versiegeschiedenis toont de melding
van de server en zegt dat je nog wel een los antwoord kunt herstellen.

De regels komen in porties binnen. Een portie eindigt bij 500 regels of 16 MiB. Regels van
één opslag waarvan de volgorde niet uitmaakt, blijven bij elkaar.

Een query mag nooit langer lopen dan de tijd die de herbouw nog heeft. Breekt de database een
query af omdat haar tijd om is (`DB_STATEMENT_TIMEOUT`), dan geldt dat ook als `time`.

### Om de beurt herbouwen

Een pod gebruikt hooguit een kwart van zijn databaseverbindingen om te herbouwen, en minstens
één. Bij `DB_POOL_MAX=9` zijn dat er 2. De rest blijft vrij voor lezen en opslaan. Een
volgende herbouw wacht op zijn **beurt** (`src/utils/rebuildTurns.ts`):

- Eén gebruiker heeft één beurt tegelijk en hooguit 4 wachtende verzoeken. Een verzoek
  daarboven krijgt een 429.
- Komt een beurt vrij, dan gaat die naar de gebruiker die het langst zonder beurt wacht.
- Duurt het wachten langer dan 10 seconden, dan volgt een 503. De versie is dan wel te
  herbouwen, alleen nu niet.

De 429 en de 503 noemen in `Retry-After` na hoeveel seconden een nieuwe poging zin heeft. Een
versie die de pod al onthoudt, heeft geen beurt nodig.

Verbreekt de client de verbinding, dan vervalt zijn wachtende verzoek. Een herbouw die al
loopt, stopt zodra de lopende query klaar is. Antwoordt de database niet meer, dan komt de
beurt 5 seconden na de tijdsgrens terug.

## Schalen en de connectie-limiet

De gedeelde RIG-Postgres (`rig-db`) staat op `max_connections: 200` met
`reserved_connections: 10`, en - bindend voor ons - **elke DB-user is gecapt op 20
connecties** (`CONNECTION LIMIT 20`, ingesteld na een incident waarbij één project
alle slots opslokte en Keycloak brak).

De user is **per deployment** (rolnaam `<project>_<cluster>_<deployment>`), dus
acceptatie, productie en elke preview hebben elk hun eigen budget van 20 en zitten
elkaar niet in de weg. Binnen één deployment is die 20 wél het **totale budget over
alle pods en replica's samen**.

Let op: een **rolling deploy** draait kort twee pods naast elkaar (de oude + de
surge-pod), die allebei onder dezelfde DB-user connecties houden. Het budget is dus:

```
pods × DB_POOL_MAX  ≤  20
```

Standaard: 1 replica + 1 surge = **2 pods** × `DB_POOL_MAX=9` = **18**, een krappe
marge onder 20. (Bij `Recreate`-strategie of `maxSurge=0` is er geen overlap en mag de
pool hoger; bij méér replica's navenant lager.) Het aantal pods staat in de ZAD
Operations Manager, buiten deze repo - deze rekensom is dus handwerk bij elke
schaalwijziging. Wil je echt naar veel gelijktijdige gebruikers schalen, dan is een
**connection pooler (PgBouncer)** de juiste route (al voorzien als rig-cluster-*future*)
i.p.v. een grotere pool per pod.

Een versie herbouwen houdt een connectie vast. Daarvoor gebruikt een pod hooguit een kwart van
zijn pool, zie [Om de beurt herbouwen](#om-de-beurt-herbouwen).

De in-memory rate-limit is per pod: bij meerdere replica's is de effectieve limiet een
veelvoud van `RATE_LIMIT_MAX` respectievelijk `RATE_LIMIT_USER_MAX`.

## Live-verbinding (proef)

Met `LIVE_ENABLED=true` luistert de backend op `/api/v1/live` naar websockets. Het is
een proef voor het live samenwerken: alleen inloggen en een hartslag, er gaat geen
inhoud over de lijn. Staat de vlag uit, dan hangt er niets aan de server en is het pad
een gewone 404. De module staat in `src/live/liveServer.ts`.

Alleen een verzoek met `Upgrade: websocket` komt bij de module. Elk ander
upgrade-verzoek, zoals HTTP/2 zonder TLS (`h2c`), blijft een gewoon verzoek voor
Fastify, net als met de vlag uit.

**Voor de upgrade** controleert de server in deze volgorde het pad (exact
`/api/v1/live`, anders 404), de `Origin`-header tegen dezelfde lijst als CORS (ontbreekt
hij of is hij vreemd, dan 403), of de server aan het afsluiten is (503) en of de pod nog
plek heeft (`LIVE_MAX_CONNECTIONS`, anders 503). Een weigering is een gewoon
HTTP-antwoord met `application/problem+json`, in dezelfde vorm als de REST-fouten.

Daarna kijkt de websocket-bibliotheek (`ws`) naar de handshake zelf. Een andere methode
dan GET geeft 405, een ontbrekende of ongeldige `Sec-WebSocket-Key` of
`Sec-WebSocket-Version` geeft 400. Die antwoorden komen van de bibliotheek: Engels,
`text/html` en zonder `API-Version`-header.

Let op: een upgrade-verzoek komt niet langs de hooks van Fastify. Helmet, CORS en de
rate limit zien het dus niet, en daarom doet de module deze controles zelf. Per IP is
er geen limiet, alleen het maximum per pod.

**Inloggen** gaat via het eerste bericht, nooit via de URL, zodat het token niet in
toegangslogs belandt. De client stuurt binnen `LIVE_AUTH_TIMEOUT` seconden één
tekstbericht:

```json
{ "type": "auth", "token": "<access token>", "heartbeat": 25 }
```

`heartbeat` is optioneel en mag `0`, `15`, `20`, `25`, `30` of `60` zijn (seconden). Zonder keuze
geldt `LIVE_HEARTBEAT_INTERVAL`. Het token gaat door dezelfde controle als bij de
REST-API: handtekening (RS256), issuer, `typ`, `azp` en `exp`. Klopt het, dan
antwoordt de server met `{ "type": "ready", "heartbeat": 25 }`.

Daar blijft het bij: de proef zoekt geen account op, maakt er geen aan en doet geen
enkele databasequery. Verbinden kan dus iedereen met een geldig token voor deze realm
en client, ook wie nog nooit in de app heeft ingelogd en ook wie de REST-API met 403
of 409 weigert. Dat kan omdat er over de lijn niets gaat. De echte module zoekt het
account en de rol wel op.

Kan de server de sleutels van Keycloak (de JWKS) niet ophalen, dan valt er geen token
te controleren en sluit hij met `4401` en "Ongeldig token". De REST-API geeft in dat
geval een 401 met dezelfde tekst.

**Hartslag.** Daarna stuurt de server elke `heartbeat` seconden een websocket-ping. Een
client die de vorige ping niet heeft beantwoord, wordt bij de volgende verbroken. Met
`0` stuurt de server niets: zo meet je hoe lang een stille verbinding open blijft.

**Sluitcodes** die de server zelf geeft:

| Code | Wanneer |
|---|---|
| `4401` | Het inlogbericht klopt niet van vorm of het token is geweigerd. De reden is dezelfde tekst als de REST-fout, nooit iets uit het token |
| `4408` | Er kwam binnen `LIVE_AUTH_TIMEOUT` geen inlogbericht |
| `1008` | Een tweede bericht, na het inloggen of terwijl het token nog wordt gecontroleerd. De proef verwacht er maar één |
| `1009` | Een bericht groter dan `LIVE_MAX_MESSAGE_BYTES` |
| `1002`, `1007` | Van de websocket-bibliotheek zelf: een frame dat niet aan het protocol voldoet, of tekst die geen geldige UTF-8 is |
| `1012` | De server sluit af (rollout of herstart) |
| `1000` | De verbinding bestaat twee uur, met de reden `Maximale duur bereikt`. De proef controleert het token na het inloggen niet opnieuw, dus dit is de bovengrens. De statuspagina herkent deze sluiting aan de reden |

Een geweigerde `Origin`, een geweigerde login en een volle pod geven elk één regel op
`warn`, zonder token en zonder inhoud van berichten. Bij een geweigerde `Origin` is dat
`Live: upgrade refused, origin not allowed`, met in `origin` wat de browser stuurde en in
`allowed` de lijst die de server hanteert. De statuspagina noemt die regel letterlijk.

Bij `1002`, `1007` en `1009` staat er een regel op `warn` met de fout van de
bibliotheek: `Live: websocket error`.

Elke verbinding die eindigt geeft één regel op `info`, `Live: connection closed`:

| Veld | Betekenis |
|---|---|
| `code` | De sluitcode zoals de server die ontving. `1006` betekent dat er geen sluitbericht binnenkwam |
| `closedBy` | `server`: de server begon de sluiting of kapte de verbinding af. `client`: het sluitbericht kwam van de client. `dropped`: de verbinding viel weg zonder sluitbericht, dus de client verdween of iets ertussen (het netwerk, de ingress) verbrak hem |
| `durationMs` | Hoe lang de verbinding open was, vanaf de upgrade |
| `heartbeat` | De hartslag in seconden waarmee is ingelogd. Ontbreekt als er niet is ingelogd |

Er staat niets in dat zegt wiens verbinding het was. `server` met code `1006` betekent
dat de server zelf afkapte: een ping of een sluitbericht bleef onbeantwoord, of er ging
een `Live: websocket error` aan vooraf. Leg deze regel naast het logboek van de
statuspagina. Samen laten ze zien aan welke kant een verbinding wegviel.

De toegestane origins zijn `CORS_ORIGIN`, als die leeg is `PUBLIC_HOST`, en anders
`http://localhost:5174`. Wie de app via een ander adres opent dan daar staat, merkt dat
alleen aan de live-verbinding: de REST-routes vraagt de pagina op via haar eigen host
(de ingress, of lokaal de proxy van Vite), en zo'n verzoek van dezelfde herkomst heeft
CORS niet nodig. Zie `docs/deployment.md`, "De herkomst van de pagina".

**Afsluiten.** Vanaf `beginShutdown()` (SIGTERM) weigert de server nieuwe upgrades met
503. Bij `app.close()` krijgt elke open verbinding sluitcode `1012`. Een client die dat
binnen twee seconden niet beantwoordt, wordt verbroken, zodat het afsluiten nooit op een
stille client blijft wachten.

**Wat de proef nog niet begrenst.** Er is geen maximum per persoon en geen kleiner
maximum voor verbindingen die nog niet zijn ingelogd. Eén account kan dus alle plekken
van een pod (`LIVE_MAX_CONNECTIONS`) twee uur bezet houden, en wie niet inlogt houdt ze
vol met ongeveer negen nieuwe verbindingen per seconde. Een client die na een geweigerde
login blijft sturen, wordt pas na de twee seconden bedenktijd afgekapt. Beide horen bij
de volgende stap. Tot die tijd hoort de vlag alleen op een preview aan te staan.

## Rate limit: per gebruiker, anders per IP

De sleutel bepaalt zowel de emmer als het budget. Verifieert het bearer-token
(handtekening, issuer, `azp`, `exp`), dan telt het verzoek in een emmer van die ene
gebruiker, met `RATE_LIMIT_USER_MAX` als budget. Lukt dat niet - health-probes, docs,
een verlopen of ongeldig token - dan valt het terug op een emmer per IP-adres met
`RATE_LIMIT_MAX`.

Dat verifiëren gebeurt in de `keyGenerator`, dus op `onRequest`, ruim voordat
`requireAuth` als `preParsing` draait. Die volgorde is geen detail: een `sub` die
ongeverifieerd uit het token wordt gelezen laat een aanvaller willekeurig veel emmers
claimen, waarmee de bescherming juist verdwijnt. Het geverifieerde resultaat wordt per
request gecachet, zodat `requireAuth` de handtekening niet nog eens controleert.

Waarom dit uitmaakt: `TRUST_PROXY` maakt `req.ip` het echte client-IP uit
`X-Forwarded-For`, dus collega's achter één kantoor-NAT deelden voorheen één emmer.
Een open assessment-tabblad pollt elke 10 seconden en doet daarbij twee requests
(sync + comments), dus **12 requests per minuut per tabblad**; bij de oude default van
300 per IP was de emmer leeg rond 25 gelijktijdige gebruikers op één adres. Nu heeft
elke ingelogde gebruiker zijn eigen budget, ongeacht met hoeveel collega's hij het
adres deelt.

Over de hoogte van beide getallen:

- **Per gebruiker (1000)** staat bewust ruim boven elk legitiem patroon. Pollen is
  12/min per tabblad, maar opslaan gaat via een debounce van 500 ms, dus doorwerken in
  een lang tekstveld levert bursts op; drie tabbladen plus typen piekt rond 150-200.
  De reden voor de marge is dat een 429 in de frontend stil faalt: het pollen slikt
  hem (`stores/collaboration.ts`) en de autosave logt alleen naar de console
  (`ApiPersistence.ts`). Zolang dat zo is, is een limiet die een echte gebruiker raakt
  vrijwel niet te herleiden. Wordt die terugkoppeling zichtbaar, dan kan dit getal
  omlaag - het is een env-variabele, dus zonder deploy.
- **Per IP (100)** is krap gehouden, want er hoort weinig legitiem verkeer in: alleen
  health-probes (~6/min), `security.txt`, de docs (uit in productie) en verzoeken met
  een ongeldig of verlopen token. Inlogpogingen komen hier niet langs - die gaan naar
  Keycloak, dat zijn eigen brute-force-detectie heeft. Eén symptoom om te herkennen:
  bij een Keycloak-storing kan een heel kantoor achter één NAT deze emmer leegtrekken
  met verlopen tokens, en dan zie je 429's waar 401's horen.

**Routes met een eigen limiet.** Waar één verzoek veel werk kan vragen, heeft een route
een krapper budget dan `RATE_LIMIT_USER_MAX`. De teller is per gebruiker en per pod en
staat los van de algemene limiet. Het verzoek boven de limiet krijgt een 429, in dezelfde
vorm als bij de algemene limiet.

- `POST /versions/_close`: 20 per minuut, zie [De sluit-aanroep](#de-sluit-aanroep).
- `GET /versions/:version`: 60 per minuut, ook zonder `includeState` of `checkState`. De
  versiegeschiedenis doet één verzoek per versie waarvan iemand de details opent, en één per
  herstel.

## Graceful shutdown in Kubernetes

De kubelet stuurt SIGTERM op hetzelfde moment dat de endpoint-controller de pod uit de
service haalt, en die twee planten zich onafhankelijk voort. Direct sluiten zou dus
requests weigeren die de ingress nog hierheen stuurt (502's bij elke deploy). De
volgorde is daarom: `/api/health` gaat meteen op **503** → `SHUTDOWN_DELAY` seconden
wachten → lopende requests afronden (`app.close()`) → DB-pool vrijgeven. Dat geheel moet
binnen `terminationGracePeriodSeconds` passen (default 30s). De Containerfile gebruikt
`exec node`, zodat node PID 1 is en SIGTERM ook echt ontvangt.
