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

Er zijn drie projecten in `vitest.config.ts`. `backend` draait alle tests. `documents`
draait de tests over opslaan nog eens met `DOCUMENTS_ENABLED=true`, en `document-leads` met
ook `DOCUMENT_LEADS=true`. Die twee controleren na elke test dat elk document gelijk is aan
wat er voor zijn assessment is opgeslagen. Een nieuw testbestand over opslaan zet je in de
lijst `SAVES`. Een test die met opzet een document laat achterlopen, staat bij naam in
`test/documentsSetup.ts`. Eén project draaien: `vitest run --project backend`. De hele
suite met documenten aan draait met `DOCUMENTS_ENABLED=true pnpm test`.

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
| `VERSION_IDLE_MINUTES` | `15` | Minuten zonder opslag waarna een versie sluit. Geclampt op `[1, 1440]` (zie onder) |
| `VERSION_MAX_MINUTES` | `60` | Minuten na het openen waarna een versie sluit, ook als er nog gewerkt wordt. Nooit lager dan `VERSION_IDLE_MINUTES`, hoogstens `1440` |
| `DOCUMENTS_ENABLED` | `false` | Schrijf bij elke opslag ook het document van het assessment (zie [Het document van een assessment](#het-document-van-een-assessment)). Alleen `true` zet het aan |
| `DOCUMENT_LEADS` | `false` | Sla op wat dat document bevat, en laat browsers het ophalen (zie [Het document leidend](#het-document-leidend)). Werkt alleen samen met `DOCUMENTS_ENABLED`. Alleen `true` zet het aan |
| `LIVE_ENABLED` | `false` | Zet de live-verbinding op `/api/v1/live` aan. Alleen de letterlijke waarde `true` telt (zie onder) |
| `LIVE_AUTH_TIMEOUT` | `10` | Seconden waarbinnen een nieuwe live-verbinding moet zijn ingelogd. Geclampt op `[1, 60]` |
| `LIVE_PING_INTERVAL` | `25` | Seconden tussen twee websocket-pings. Wie er een onbeantwoord laat, wordt bij de volgende verbroken. Geclampt op `[1, 30]` |
| `LIVE_HEARTBEAT_INTERVAL` | `20` | Seconden tussen twee `heartbeat`-signalen aan elke ingelogde verbinding. Geclampt op `[1, 25]` |
| `LIVE_MAX_MESSAGE_BYTES` | `65536` | Grootste bericht dat een client mag sturen. Geclampt op `[1, 1048576]` |
| `LIVE_MAX_MESSAGES_PER_MINUTE` | `600` | Berichten per minuut per verbinding, pings en pongs meegeteld en getypte tekst niet. Geclampt op `[1, 100000]` |
| `LIVE_MAX_WRITES_PER_MINUTE` | `1800` | Berichten met getypte tekst per minuut per verbinding. Geclampt op `[1, 100000]` |
| `LIVE_MAX_CONNECTIONS` | `500` | Open live-verbindingen **per pod**, ingelogd of niet. Geclampt op `[1, 10000]` |
| `LIVE_MAX_CONNECTIONS_PER_USER` | `10` | Ingelogde live-verbindingen per persoon, per pod. Geclampt op `[1, 1000]` |
| `LIVE_MAX_CONNECTIONS_PER_DOCUMENT` | `50` | Ingelogde live-verbindingen per assessment, per pod. Geclampt op `[1, 10000]` |
| `LIVE_MAX_UNAUTHENTICATED_PER_IP` | `50` | Live-verbindingen van één adres die tegelijk nog niet zijn ingelogd. Geclampt op `[1, 10000]` |
| `LIVE_MAX_CONNECTS_PER_IP` | `600` | Nieuwe live-verbindingen per minuut vanaf één adres. Geclampt op `[1, 100000]` |
| `LIVE_MAX_LOGINS_PER_USER` | `60` | Keren per minuut dat één account op een live-verbinding inlogt of een nieuw token aanbiedt. Geclampt op `[1, 10000]` |

Ongeldige/ontbrekende waarden vallen veilig terug op de default.

## Revisieteller en versienummer

Een assessment heeft twee tellers. Ze lijken op elkaar en betekenen iets anders.

| | Revisieteller | Versienummer |
|---|---|---|
| Database | `assessment_instances.current_version` | `assessment_versions.version` |
| API | `currentVersion`, `expectedVersion` (PUT-body), `version` in het `/sync`-antwoord | `latestVersion` (assessment en `/sync`), `version` en `previousVersion` in de versielijst |
| Loopt op | bij elke opslag die de inhoud wijzigt of een nieuwe versie afdwingt | alleen als er een versie bijkomt |
| Waarvoor | optimistic locking en het signaal dat er iets veranderd is | wat iemand in de versiegeschiedenis ziet en aanhaalt |

**Revisieteller.** De client stuurt bij opslaan de `currentVersion` die hij het laatst
kreeg terug als `expectedVersion`. Opslaan is een conditionele
`UPDATE ... WHERE current_version = expectedVersion`. Raakt die geen rij, dan heeft
iemand anders intussen opgeslagen en volgt een 409 met de actuele `currentVersion`. De
naam is historisch: het is geen versienummer, en hij loopt ver voor op het aantal
versies.

**Versienummer.** Een versie krijgt haar nummer één keer, bij het aanmaken: het hoogste
bestaande nummer van dat assessment plus één. Daarna verandert het niet meer, ook niet
als latere opslagen in dezelfde versie terechtkomen. Het nummer
wordt binnen de opslag-transactie bepaald, ná de conditionele UPDATE. Die houdt de
rij-lock op het assessment vast, dus twee gelijktijdige opslagen delen nooit hetzelfde
nummer uit. `latestVersion` is `null` zolang een assessment geen versie heeft.

**Gaten in oudere geschiedenissen.** Vroeger nam een versie de stand van de
revisieteller over en schoof een lopende versie bij elke opslag mee omhoog. Oudere
assessments hebben daardoor gaten in hun nummering, bijvoorbeeld 1, 41, 42, 67. Die
nummers blijven zoals ze zijn, want iemand kan ernaar verwezen hebben. De eerstvolgende
versie krijgt daar 68. Reken dus nooit met `versie - 1`: de voorganger van een versie is
de vorige bestaande rij. De versielijst geeft die mee als `previousVersion` (`null` bij
de oudste).

Twee randgevallen:

- Nummer 1 is de beginversie die bij het aanmaken van een assessment ontstaat. Een
  assessment zonder versierijen begint bij de eerste opslag daarom met nummer 2.
- `GET /versions/:version?includeState=true` cachet de opgebouwde state alleen voor een
  versie waar een nieuwere boven staat (`version < latestVersion`). De nieuwste versie
  kan nog groeien en wordt elke keer opnieuw opgebouwd.

## Een versie is een werksessie

Een versie bundelt de opslagen van één werksessie, ook als meerdere leden tegelijk
werken. Een opslag komt in de nieuwste versie terecht zolang die open is. Een versie
sluit zodra een van deze dingen gebeurt:

- Er is `VERSION_IDLE_MINUTES` (standaard 15) lang niets in opgeslagen.
- Ze staat `VERSION_MAX_MINUTES` (standaard 60) open, ook als er nog gewerkt wordt.
- Ze krijgt een beschrijving, bij het opslaan of later via `PATCH`.
- Iemand herstelt een versie of een antwoord. Dat is een opslag met een beschrijving.
- Een eigenaar slaat op met `newVersion: true`.
- Iemand exporteert de inhoud zoals die is opgeslagen. De export roept daarvoor
  `POST /versions/_close` aan.

De eerstvolgende opslag opent dan een nieuwe versie. In versie 1, de beginversie, komt
nooit een latere opslag terecht.

Wanneer het afsluiten wordt vastgelegd en wat er dan vastligt, staat in
[Afsluiten en de hash van een versie](#afsluiten-en-de-hash-van-een-versie).

De regel staat in één functie, `joinsRunningVersion` in `src/utils/versionSession.ts`.
PostgreSQL meet de stilte en de leeftijd zelf, met `now()` tegen `updated_at` en
`created_at` van de versie, en schrijft die tijdstempels ook zelf. De klok van de pod
speelt daardoor geen rol.

**Welke versie loopt.** De versielijst geeft elke versie `running`: `true` bij de versie
waar een gewone opslag van dit moment nog in terecht zou komen. De lijst vraagt dat aan
`joinsRunningVersion` en meet de tijd met dezelfde SQL als het opslaan (`sessionColumns`
in hetzelfde bestand). Alleen de nieuwste versie kan lopen. `running` is `false` bij een
afgesloten versie, bij versie 1, bij een versie met een beschrijving en bij een versie
die voorbij de stilte- of de leeftijdsgrens is. Zo'n versie kan dus `closedAt: null`
hebben en toch niet lopen: bij een herstel bijvoorbeeld wordt het afsluiten pas
vastgelegd bij de volgende opslag of de volgende export. `running` is een momentopname.
Tussen het ophalen van de lijst en de volgende opslag kan een grens verstrijken.

**Wie eraan werkte.** De auteurs van een versie zijn degene die haar opende en iedereen
die er een wijziging in begon (`assessment_edits.edited_by`) of in die van een ander
verderging (`assessment_edit_authors`). De versielijst geeft hun namen als `authorNames`,
met de opener vooraan en de rest in de volgorde waarin ze erbij kwamen.
`GET /versions/:version/edits` geeft per wijziging `authors`: het id en de naam van
iedereen die eraan schreef, ook in die volgorde. `editedBy` en `editedByName` zijn degene
die haar begon. De namen komen bij het opvragen uit `users.display_name` en worden niet
naar de geschiedenis gekopieerd.

Schrijven twee leden binnen dezelfde versie na elkaar in hetzelfde veld, dan toont het
overzicht alleen de waarde van vóór de versie en de laatste waarde. Hebben ze elk een
eigen regel, dan staat de tussenstap nog in `assessment_edits`. In het scherm is die niet
te zien en niet terug te zetten.

**Eén regel per bewerking.** Typt iemand door in één veld, dan is dat één regel in
`assessment_edits`, hoe vaak de editor tussendoor ook opslaat. `old_value` is de waarde
van vóór het typen, `new_value` de laatste waarde en `edited_at` het moment waarop het
typen begon. Elke volgende opslag vervangt alleen `new_value`. De regels van één opslag
hebben dezelfde tijd, en die ligt altijd na de tijden die al in de versie staan. Na elk van
deze momenten krijgt de volgende wijziging een eigen regel:

- Een ander wijzigt hetzelfde veld, tenzij ze samen typen (zie hieronder).
- Er komt een rij bij, of er gaat er een weg of verhuist er een, in welke groep en door
  wie dan ook. De eerste rij van een groep heeft geen eigen regel en telt niet mee, net
  als een vraag die van een antwoord in rijen verandert of andersom.
- Er komt een opslag met de URN van een andere versie van de vragenlijst.
- Er begint een nieuwe versie. Een herstel opent er altijd een.

Maakt iemand een antwoord leeg, dan is dat altijd een eigen regel, met in `old_value` wat
er stond. Een antwoord met alleen spaties of regeleinden telt hier als leeg. Een tekst die
in dezelfde versie is getypt en weggehaald, blijft zo in de geschiedenis. Wat niet bewaard
blijft, zijn de waarden tussen het begin en het eind van één bewerking.

**Samen typen is één regel.** Wijzigt een ander een antwoord op een open vraag binnen 60
seconden na de laatste wijziging, dan gaat die verder in dezelfde regel.
`assessment_edit_authors` krijgt dan een rij met wie erbij kwam en wanneer. `edited_by`,
`edited_at` en `old_value` blijven die van het begin. Dit geldt:

- alleen voor open tekst. Welke vragen dat zijn, staat in `src/documents/textTasks.ts`.
  Bij elk ander antwoord en bij een voltooide sectie houdt ieder een eigen regel.
- niet voor een regel die begon met het leegmaken van een antwoord. Die houdt één auteur,
  ook als die persoon er daarna in doortypt. Zo blijft te zien wie het leegmaakte.

Een regel van meerdere mensen eindigt na 60 seconden zonder wijziging, voor iedereen. Wie
daarna verder typt, krijgt een eigen regel. Zolang elke wijziging binnen een minuut op de
vorige volgt, van wie die ook is, noemt de regel iedereen die erin schreef. Een collega die
één komma zette, staat dus ook bij wat een ander daarna aan één stuk door typt. Een regel
van één persoon kent de grens van 60 seconden niet.

Uit een regel van meerdere mensen kan maar een klein stuk tekst verdwijnen zonder dat het
in de geschiedenis staat: hooguit 50 tekens, en nooit meer dan de helft van de tekst van
vóór de wijziging. Gaat een wijziging daar overheen, dan krijgt die een eigen regel, met in
`old_value` de tekst van ervoor en in `edited_by` wie hem deed. Een ander kan daar weer in
verder. Maakt een collega van "Nee" dus "Ja", dan is dat een eigen regel. Een paar woorden
uit een langere tekst kunnen wel verdwijnen. Zo wordt er geteld:

- `removed_since_joined` houdt de stand bij over alle opslagen. Ook wie een alinea teken
  voor teken weghaalt, komt dus over de grens.
- De telling begint bij de eerste wijziging van wie erbij komt, en die telt mee. Wat
  iemand daarvoor uit een regel van alleen zichzelf haalde, telt niet.
- Wat blijft staan, telt alleen als dat in dezelfde volgorde is. Tekst verplaatsen is dus
  ook weghalen.
- `removedCharacters` in `src/utils/removedCharacters.ts` telt soms te veel en nooit te
  weinig. Het telt bijvoorbeeld ook wat tussen twee wijzigingen in dezelfde opslag blijft
  staan, als dat minder dan 12 tekens is of vaker in de tekst voorkomt. Dat kost hooguit
  een regel extra.

`continued_at` is de laatste wijziging in een regel waarin een ander verder kan, en is
leeg bij elke andere regel. PostgreSQL schrijft dat tijdstip terwijl het assessment
vergrendeld is, en meet de 60 seconden er ook zelf tegen.

Het naspelen zet de laatste waarde op het moment waarop de bewerking begon. Daarom mag er
niets tussen liggen dat bepaalt waar een antwoord terechtkomt of dat het blijft staan. De
grens bij een rij geldt voor het hele assessment en niet per groep: dat kost af en toe een
regel meer, en er hoeft niet te worden uitgezocht welke groepen elkaar raken.
`writeEdits` in `src/utils/writeEdits.ts` past dit toe, terwijl de opslag het assessment
vergrendeld houdt.

Bestaande regels voegt de server niet samen. Tijdens een uitrol schrijft een pod van een
eerdere release zijn eigen regels, zonder `continued_at`. In zo'n regel gaat een ander niet
verder. Een geschiedenis waarin beide soorten door elkaar staan, bouwt dezelfde inhoud op,
met dezelfde hash en dezelfde namen.

Komt de uitrol van een release die al één regel per bewerking schrijft, maar nog niet een
van meerdere mensen, dan geldt er iets extra's. Zo'n pod gaat verder in elke regel die zijn
gebruiker begon, ook als er inmiddels een collega in schreef, en telt niet wat er
verdwijnt. Tijdens die uitrol kan een tekst van een collega dus uit de geschiedenis
wegblijven. Een nog eerdere release schrijft een regel per opslag en heeft dit niet.

**Wie het laatst wijzigde.** `assessment_instances.last_modified_by` wordt gezet in
dezelfde `UPDATE` die de revisieteller ophoogt. `/sync` leidt daar `lastModifiedBySelf`
uit af. De kolom zelf komt in geen enkel antwoord voor. Ze is leeg bij een assessment
dat sinds de invoering niet meer is opgeslagen. Dan geldt degene die de nieuwste versie
opende.

Tijdens een uitrol schrijft een pod van de vorige release de kolom niet, waardoor
`lastModifiedBySelf` even kan achterlopen. Dat kost hoogstens een overbodige ophaalactie.
De editor haalt de stand altijd op zodra de revisieteller hoger is dan wat het tabblad
heeft, wat `lastModifiedBySelf` ook zegt.

## Afsluiten en de hash van een versie

Een afgesloten versie heeft drie kolommen in `assessment_versions`: `closed_at`,
`content_hash` en `content_urn`, de URN waaronder de hash is berekend. Die laatste is leeg
als de inhoud geen URN noemde. De API geeft de eerste twee als `closedAt` en
`contentHash`, in de versielijst en bij één versie. `content_urn` is er voor de controle
van een herbouwde versie. De versielijst en `GET /versions/:version` geven hem niet. Het
antwoord van `PATCH /versions/:version` is de hele rij, dus met `contentUrn`. De drie
worden samen geschreven, en per versie één keer. Voor versie 1 doet het aanmaken van het
assessment dat zelf, in `src/routes/projects.ts`: die versie is vanaf het begin
afgesloten, met de hash van de inhoud waarmee het assessment begint. Voor elke latere
versie doet `recordClosing` in `src/utils/versionClosing.ts` het, altijd onder de rij-lock
op het assessment. De hash hoort dus bij de inhoud die op dat moment is opgeslagen.

Het afsluiten wordt op vier momenten vastgelegd:

- Bij het aanmaken van een assessment, voor versie 1.
- Bij een opslag die een nieuwe versie opent, voor de versie daarvóór. De hash komt uit
  de inhoud zoals die er stond voordat deze opslag haar verving.
- Bij `POST /api/v1/assessments/:assessmentId/versions/_close`, voor de nieuwste versie.
- Bij `PATCH /versions/:version` met een beschrijving, als dat de nieuwste versie is.

De tijdsgrenzen worden alleen bij een opslag getoetst, nooit bij het lezen. Een versie
die al een uur stil ligt, heeft dus nog geen `closedAt`. Dat komt bij de eerstvolgende
opslag, export of beschrijving.

**Een assessment zonder inhoud begint met een URN.** Wie een assessment aanmaakt zonder
inhoud mee te sturen, zoals de projectpagina doet, krijgt een begintoestand met de URN
van het type: `ASSESSMENT_TYPE_URNS` in `src/utils/normalizeCreateState.ts`. Een test
bewaakt dat die URN's gelijk blijven aan `urn` en `version` in `sources/<type>.yaml`. De
hash van versie 1 dekt die URN dus, net als de hash van elke latere versie.

Vóór deze release begon zo'n assessment met een leeg object. Opgeslagen inhoud zonder URN
bestaat daardoor nog, tot de eerste opslag: de editor stuurt de URN altijd mee. Voor die
inhoud geldt:

- De eerste opslag die alleen de URN brengt, is geen wijziging van de inhoud. Hij maakt
  geen versie en hoogt de revisieteller niet op.
- De sluit-aanroep vergelijkt de meegestuurde inhoud dan zonder URN: dezelfde antwoorden
  zijn dezelfde inhoud. De hash in het antwoord is die van de opgeslagen inhoud, dus
  berekend zonder URN, en `urn` is `null`.
- Een versie die is afgesloten voordat een opslag de URN bracht, blijft de versie die de
  inhoud bevat. De sluit-aanroep noemt haar, met haar hash en met `urn: null`.
- Die versie heeft `content_urn` leeg: de controle van een herbouwde versie hasht haar
  inhoud zonder URN.

**Een URN van een ander soort assessment.** Een opslag waarvan `metadata.urn` bij een
ander soort assessment hoort dan het assessment zelf, zoals `urn:nl:iama:2.0` bij een
DPIA, krijgt een 400 met `Deze gegevens horen bij een ander soort assessment.` en een
logregel `Assessment state rejected: URN of another type of assessment`. Een andere
versie van dezelfde vragenlijst mag wel: dat is een vernieuwd formulier. Noemt de
opgeslagen inhoud die URN al, dan mag een opslag haar houden. Een assessment kan zo'n URN
hebben gekregen bij het aanmaken uit een geïmporteerd bestand, waar deze regel niet
geldt, en een herstel stuurt de opgeslagen URN terug.

**Afsluiten is definitief.** In een versie met `closed_at` komt geen opslag meer
terecht, ook niet binnen de tijdsgrenzen. De hash wordt nooit overschreven. Een lege
beschrijving via `PATCH` wist de beschrijving en verandert niets aan een vastgelegde
afsluiting. Kreeg een versie haar beschrijving bij het opslaan (een herstel bijvoorbeeld)
en is haar afsluiting nog niet vastgelegd, dan kan een opslag na het wissen van die
beschrijving binnen de tijdsgrenzen nog in die versie terechtkomen.

**Wat de hash dekt.** De hash is de SHA-256, in kleine letters hex, over de canonieke
JSON (RFC 8785) van de inhoud van de versie:

- de URN van de definitie (`metadata.urn`)
- de waarde van elk antwoord, benoemd zoals de geschiedenis een veld benoemt
  (`2.1.1[0]` voor een antwoord in de eerste rij van een groep)
- de afgeronde onderdelen, gesorteerd
- rijen zonder antwoorden, behalve de eerste rij van een groep

Tijdstempels, namen, `metadata.createdAt`, `metadata.createdBy` en de meegenomen
pre-scan-antwoorden (`_prescanAnswers`) tellen niet mee. Een lege waarde telt als geen
antwoord. Twee versies met dezelfde inhoud hebben daardoor dezelfde hash: wie een
antwoord terugtypt, krijgt een nieuw versienummer met de hash van de eerdere versie. Voor
het herstellen van een versie geldt dat onder twee voorwaarden. De vragenlijst is
intussen niet vernieuwd, want een herstel houdt de huidige `metadata.urn` en die telt mee
in de hash. En de geschiedenis bouwt de herstelde versie volledig op (zie "Een herbouwde
versie controleren" hieronder). Anders krijgt de nieuwe versie een andere hash dan de
versie die is hersteld.

De berekening staat in één functie, `versionHash` in `src/utils/versionHash.ts`. De
browser rekent nooit een hash uit. Een opgeslagen stand van vóór het huidige formaat, met
de antwoorden onder `answers.dpia` of `answers.prescan`, wordt eerst uitgepakt door
`unwrapLegacyState` in `src/utils/legacyState.ts`. Het herbouwen van een versie gebruikt
dezelfde functie, zodat zo'n stand dezelfde hash heeft als dezelfde antwoorden in het
huidige formaat.

De hash zegt iets over de versie, niet over een geëxporteerd bestand. Een export bevat
alleen de antwoorden die in het formulier zichtbaar zijn, in zijn eigen opmaak. Uit een
bestand is de hash dus niet na te rekenen.

**De sluit-aanroep.** `POST /api/v1/assessments/:assessmentId/versions/_close` antwoordt
met `version`, `contentHash`, `closedAt`, `urn`, `currentVersion` en `stateMatches`. De
aanroep legt het afsluiten van de lopende versie vast als dat nog niet was gebeurd en
noemt de versie die de inhoud bevat zoals die nu is opgeslagen. `urn` is de URN waarmee
de hash is berekend. `currentVersion` is de revisieteller op dat moment. Er ontstaat
nooit een versie, en herhalen geeft hetzelfde antwoord.

Een export kan in de body de inhoud van het tabblad meesturen, zoals het tabblad die zou
opslaan: `{ "state": ... }`. De server leest die zoals een opslag dat doet (onbekende
sleutels vallen weg, daarna de schemacontrole, met een 400 als die faalt) en berekent er
met `versionHash` de hash van. `stateMatches` zegt of die hash gelijk is aan de hash van
de opgeslagen inhoud. Zo bepaalt de server of het tabblad de inhoud van een versie heeft.
Omdat de hash vergelijkt, maken tijdstempels en een lege eerste rij geen verschil. Van de
body wordt niets opgeslagen.

Na een eigen opslag gaat er geen inhoud mee. Het tabblad kent dan de revisie van wat het
zelf stuurde. Is `currentVersion` in het antwoord die revisie, dan is de opgeslagen inhoud
die van het tabblad.

- Zonder body, of zonder `state` erin, is `stateMatches` `null` en doet de aanroep wat
  hierboven staat.
- Is `stateMatches` `true`, dan doet de aanroep hetzelfde.
- Is `stateMatches` `false`, dan sluit de aanroep niets af en noemt hij geen versie:
  `version`, `contentHash` en `closedAt` zijn `null`. De lopende versie blijft lopen en
  de volgende opslag komt er gewoon in terecht. `urn` is dan de URN van de opgeslagen
  inhoud, waaraan een client kan zien of het formulier intussen is vernieuwd. Is `urn`
  `null`, dan noemt de opgeslagen inhoud geen URN. Dat is geen vernieuwd formulier.

De hash van de meegestuurde inhoud wordt berekend vóórdat de rij van het assessment wordt
vergrendeld. De lock wordt dus niet vastgehouden voor dat werk. Het werk zelf loopt wel
op de ene thread van de pod: zolang een pod een grote body inleest, controleert en hasht,
wachten alle andere verzoeken aan die pod.

Voor de aanroep geldt daarom een eigen limiet van 20 verzoeken per minuut per gebruiker.
Een export heeft er hooguit drie nodig. Het 21e verzoek krijgt een 429, in dezelfde vorm
als bij de algemene limiet. De teller staat los van `RATE_LIMIT_USER_MAX`.

`version`, `contentHash`, `closedAt` en `urn` zijn ook `null` als geen versie de
opgeslagen inhoud bevat. Dat is zo bij een assessment zonder versies, en als de nieuwste
versie al was afgesloten terwijl de opgeslagen inhoud een andere hash heeft. Dat laatste
kan alleen door een opslag van een pod van de vorige release (zie hieronder) en geeft een
logregel `Stored state does not match the hash of its closed version`. De export gaat dan
door zonder versienummer. `stateMatches` zegt ook dan of de meegestuurde inhoud de
opgeslagen inhoud is: `true` met `version: null` betekent dat de inhoud klopt, maar dat
geen versie die bevat.

Elk lid dat mag lezen, mag de aanroep doen, want elk lid mag exporteren. Een lezer legt
daarmee het afsluiten van een versie vast. Voor de body geldt de grens van een opslag
(`STATE_BODY_LIMIT`). De rol staat op één plek: `MAY_CLOSE_VERSION` in
`src/routes/assessments.ts`.

De OpenAPI-specificatie noemt de body verplicht, omdat `@fastify/swagger` elke body met
een schema zo beschrijft. De route neemt een verzoek zonder body aan.

## Wijzigingsregels en herbouwen

**Opslaan zonder wijziging.** Een opslag zonder inhoudelijke wijziging hoogt de
revisieteller niet op. Dat pad geldt alleen als er geen wijzigingsregels zijn én de hash
van de oude en de nieuwe inhoud gelijk is. Ook deze opslag toetst `expectedVersion` en
geeft een 409 als iemand intussen heeft opgeslagen. Verschilt de hash terwijl er geen
wijzigingsregel is, dan zijn er twee gevallen. Verschillen alleen de rijen die als leeg
tellen, of krijgt een inhoud zonder URN er een, dan loopt de opslag het gewone pad: de
revisieteller gaat omhoog onder de lock en er komt een logregel `Save changes the content
without an edit to record`, zonder inhoud. Verschilt een antwoord of een afgeronde
sectie, dan heeft de vergelijking een wijziging gemist. Die opslag krijgt een 500
(`application/problem+json`) en er wordt niets opgeslagen, want anders zou een antwoord
veranderen zonder spoor in de versiegeschiedenis. In het log staat dan op `error`-niveau
de regel `Save changes an answer without an edit to record: nothing is stored`, met het
id van het assessment en zonder inhoud. Er is geen invoer bekend waarbij dat gebeurt. Het
tabblad behandelt de 500 als elke mislukte opslag: het houdt de wijziging vast en
probeert het opnieuw.

**Een nieuwe versie van de vragenlijst.** Een vragenlijst verandert soms: er komt een
vraag bij of er vervalt er een. Het versienummer staat achteraan in de URN, zoals `3.0`
in `urn:nl:dpia:3.0`. Een assessment dat met een eerdere versie begon, gaat bij de
eerstvolgende opgeslagen wijziging over naar de versie die de invulhulp dan gebruikt.
Openen alleen verandert niets.

De overgang staat als eigen regel in de geschiedenis, met `questionnaire_renewed` als
soort en de oude en nieuwe URN als waarden. `edited_by` is dan leeg, want geen gebruiker
koos ervoor. De antwoorden zelf veranderen er niet door. Een antwoord op een vraag die is
vervallen, blijft bewaard onder zijn eigen nummer.

De server bepaalt naar welke versie een assessment gaat, ook als een tabblad een andere
noemt. Een tabblad van vóór de vernieuwing brengt het assessment dus niet terug. Noemt
een tabblad een versie die deze server niet kent, dan worden de antwoorden gewoon
opgeslagen, onder de versie van de server. Staat er al een latere versie opgeslagen,
bijvoorbeeld na het terugdraaien van een release, dan blijft die staan. De versies staan
in `ASSESSMENT_TYPE_URNS` in `src/utils/normalizeCreateState.ts` en horen gelijk te zijn
aan die in `sources/`.

Een export uit zo'n ouder tabblad noemt geen versienummer. In dat bestand staat nog de
oude versie van de vragenlijst, en de hash hoort bij de nieuwe. Een melding vraagt dan om
de pagina opnieuw te laden.

Rol deze regels uit vóór de eerste vragenlijst die een nieuw versienummer krijgt. Een
server van daarvoor neemt een oudere URN gewoon over en bouwt het document dan opnieuw
op.

Krijgt een vraag in een nieuwe versie een ander nummer, dan verhuist haar antwoord niet
mee. Dat doet de invulhulp nergens. Wie zo'n verhuizing bouwt, moet in het document de
tekst zelf meenemen, anders gaat verloren wie haar typte.

Een groep met twee rijen met hetzelfde `_index` wordt geweigerd met een 400. Zulke rijen
kunnen alleen uit een geïmporteerd of met de hand gemaakt bestand komen. De editor leest
ze als één rij, waarin een later antwoord een eerder vervangt, en slaat ze zo ook op. De
versiegeschiedenis voegt ze bij het herstellen van een versie of een antwoord op dezelfde
manier samen, zodat een herstel op oude gegevens niet op die 400 stukloopt.

**Een antwoord dat twee keer in de gegevens staat.** Een antwoord uit een rij kan op meer
dan één plek staan: in zijn rij en onder een losse sleutel (`2.1.1[0]`), of in de rijen
van twee groepen. De server leest dan de rij vóór de losse sleutel, en van twee groepen
de groep met de langste sleutel (bij gelijke lengte de laatste op alfabet). Bij opslaan
en aanmaken bewaart hij alleen die ene kopie en schrijft hij een logregel
`Assessment state held an answer more than once` (bij aanmaken
`Initial assessment state held an answer more than once`), met het aantal weggelaten
kopieën (`repeated`) en de plek van de eerste twintig (`places`), zonder het antwoord. Er
komt geen 400, want een tabblad van vóór deze release stuurt zo'n dubbel antwoord als
iemand één antwoord herstelt nadat een hele versie is hersteld. De wijzigingsregels en de
hash lezen de gegevens via dezelfde functie, `answersById` in `src/utils/answersById.ts`.
De editor leest op dezelfde manier (`flattenGroupedAnswers` in assessment-core).
`test/answersByIdConformance.test.ts` bewaakt dat die twee gelijk blijven.

**De wijzigingsregels van een opslag naspelen.** Een rij die erbij komt of weggaat, krijgt
één wijzigingsregel met de antwoorden van die rij. Het herbouwen van een versie speelt de
regels van één opslag in een vaste volgorde af: eerst de rijen die weggingen, dan de
rijen die erbij kwamen, dan de losse antwoorden. Wisselt een antwoord bij een opslag van
plek, van een rij naar een losse sleutel of naar een andere groep, dan krijgt het daarom
een eigen wijzigingsregel naast die van de rij.

Staat onder een sleutel eerst een gewoon antwoord en daarna een lijst met rijen, of
andersom, dan krijgt het antwoord dat verdwijnt of verschijnt een eigen wijzigingsregel
naast de regels van de rijen. Dat komt voor als een vraag een herhaalbare groep is
geworden nadat hij was beantwoord. Rijen met hetzelfde nummer leest de vergelijking als
één rij, waarin een later antwoord een eerder vervangt.

De vergelijking van twee waarden let niet op de volgorde van hun velden: de database geeft
de velden van een waarde in een eigen volgorde terug. De volgorde in een lijst telt wel.

Het naspelen begint met één kopie van elk antwoord: de kopie die `answersById` aanwijst.
Een rij of een groep kan verdwijnen zonder wijzigingsregel voor een antwoord dat erin
stond. Dat antwoord verhuist dan naar een losse sleutel, en een kopie die niet telde, mag
daarna niet het antwoord worden.

Onder de sleutel van een antwoord uit een rij (`2.1.1[1]`) kan ook een lijst met rijen
staan. Die rijen zijn dan een eigen groep. Een wijzigingsregel die de sleutel leegmaakt,
haalt het antwoord weg en laat de rijen staan.

Dat de eerste rij van een groep erbij komt, staat niet in de geschiedenis. Bij een
herhaalbare vraag zonder subvragen (zoals `1.actiepunten.tekst` in de IAMA) is het
antwoord zelf de rij. Zijn er meer rijen en is er een antwoord met nummer 0, dan zet het
naspelen ook de eerste rij in de lijst.

Geschiedenis van vóór deze release kan één antwoord in één opslag twee keer noemen: in de
rij die erbij kwam, en als losse sleutel die leeg werd. Het naspelen herkent de regels
van één opslag aan hun versie en hun tijdstip. Binnen één opslag haalt een sleutel die
leeg werd geen antwoord weg dat dezelfde opslag een waarde gaf.

Bij elke opslag met wijzigingsregels speelt de server die regels na op de inhoud van
vóór de opslag en vergelijkt hij de hash van de uitkomst met de hash van wat hij opslaat.
Het gaat om de wijzigingen van deze ene opslag, voordat ze in een lopende bewerking opgaan.
De opslag gaat altijd door. De uitkomst staat alleen in het log, zonder inhoud:

- `Save has edits that do not rebuild its content` (`warn`): de wijzigingsregels bouwen
  niet de opgeslagen inhoud op. Een herstel van die versie kan dan afwijken.
- `Save is too large to check against its edits` (`info`, met `edits` en `bytes`): de
  controle is overgeslagen. Dat gebeurt boven een body van 4 MB en boven 10.000 stappen,
  waarbij een stap ongeveer één rij, één antwoord of één wijzigingsregel is. Een gewoon
  assessment vraagt er rond de 1.250.
- `Save could not be checked against its edits` (`warn`, met de naam van de fout): het
  naspelen liep stuk op de inhoud van vóór de opslag.

De grenzen staan in `src/routes/assessments.ts` (`REPLAY_CHECK_MAX_BYTES` en
`REPLAY_CHECK_MAX_STEPS`). Binnen die grenzen kost de controle hooguit enkele tientallen
milliseconden.

**Hoe diep en hoe lang een id mag zijn.** Een sleutel in `answers`, ook die van een
antwoord in een rij, heeft hooguit 32 delen (gescheiden door punten) en 256 tekens. Voor
een id in `metadata.completedTasks` geldt hetzelfde, en `metadata.urn` heeft hooguit 256
tekens. Een opslag met een langer id krijgt een 400. De vragenlijsten komen niet verder
dan 5 delen en 30 tekens, en hun urn's blijven onder de 20 tekens. De grenzen staan in
`schemas/assessment-output.v2.schema.json`, en de editor houdt dezelfde aan
(`isValidAnswerKey` en `isValidTaskId` in assessment-core). De urn komt bij elke
wijzigingsregel van een opslag terug in `field_id`, vandaar de grens op haar lengte.

Het rijnummer tussen de haken van een sleutel heeft één schrijfwijze: zonder
voorloopnullen en met hooguit 9 cijfers, dus `2.1.1[1]` en niet `2.1.1[01]`. De `_index`
van een rij is hooguit 999999999. In `field_id` is het rijnummer een getal
(`task_index=1`). Twee schrijfwijzen van één nummer zouden daar hetzelfde veld zijn, en
dan is uit de wijzigingsregels niet meer op te maken welk antwoord is gewijzigd.

**Een herbouwde versie controleren.** `GET /versions/:version?includeState=true` bouwt
de inhoud van een versie op uit de wijzigingsregels. Het antwoord bevat
`stateMatchesHash`: of de hash van die herbouwde inhoud gelijk is aan `contentHash`.
Met `checkState=true` komt alleen die uitkomst mee, zonder de inhoud. De waarde is
`null` bij een versie zonder hash. De opgeslagen hash blijft staan, ook bij een verschil.
Een verschil komt voor bij geschiedenis van vóór deze release: een eerste antwoord in een
nieuwe rij van een groep kwam toen niet in de wijzigingsregels, en een tabblad met een
verouderde stand kon zonder wijzigingsregel opslaan. De versiegeschiedenis meldt het in
de details van die versie.

De wijzigingsregels bewaren de URN van de inhoud niet. De versie bewaart haar daarom zelf,
naast de hash: `content_urn` is de URN waaronder de hash is berekend, en is leeg als de
inhoud geen URN noemde. De controle hasht de herbouwde inhoud één keer, onder die URN, en
vergelijkt de uitkomst met `contentHash`. Krijgt het assessment later een andere URN, ook
met een opslag die verder niets wijzigt, dan verandert dat de uitkomst voor deze versie
niet.

Een verschil geeft ook een logregel `Rebuilt version does not match its content hash`,
met `assessmentId` en `version` en zonder inhoud. De regel staat op niveau `info`: bij
bestaande assessments is een verschil voorlopig gewoon, en de regel komt elke keer dat
iemand de details van zo'n versie opent. Hij betekent dat de wijzigingsregels van die
versie niet de inhoud opbouwen waarover de hash is berekend. Met de opgeslagen antwoorden
is dan niets mis. Het gevolg is dat een herstel van die versie op een enkel antwoord kan
afwijken van wat er toen stond.

**Een geschiedenis die te groot is om op te bouwen.** Het herbouwen van een versie leest
de wijzigingsregels in volgorde door een cursor, in porties, en houdt geen regel vast. Een
portie eindigt bij 500 regels of 16 MiB. Regels van één opslag die de volgorde van het
naspelen vrijlaat, blijven wel bij elkaar, dus een portie kan zo groot zijn als één
opslag. In het geheugen staan zo de inhoud van de versie en één portie. Van een
wijzigingsregel wordt de oude waarde alleen gelezen als er een rij mee is weggehaald. Het
naspelen leest haar verder nergens.

Het herbouwen heeft vier grenzen, in `rebuildLimits` in `src/utils/rebuildState.ts`. De
tijden hieronder zijn gemeten op één ontwikkelmachine. Een andere database doet er korter
of langer over.

- `edits`: 400.000 wijzigingsregels.
- `bytes`: 2.000 MiB aan veld-id's en waarden in die regels, veertig keer de grens van één
  opslag (`STATE_BODY_LIMIT`). Geteld wordt de tekst zoals de pod die binnenkrijgt, niet
  de ruimte die ze op schijf inneemt. De grens volgt uit tijd en niet uit geheugen: een
  herbouw op deze grens duurde 11 seconden, en 15 seconden terwijl de machine ook ander
  werk deed.
- `steps`: 2.000.000 stappen bij het naspelen. Een wijziging van een antwoord kost
  ongeveer vijf stappen. Zoveel stappen naspelen duurde anderhalve seconde.
- `ms`: 45 seconden voor de hele herbouw. Met de regels, de bytes en de stappen alle drie
  op hun grens duurde een herbouw 14 seconden, en 26 seconden terwijl de machine ook
  ander werk deed. De grens laat dus anderhalf tot drie keer die tijd.

De eerste twee toetst de database vóórdat er een waarde naar de pod gaat: eerst een
telling van de regels, dan één meting die de porties indeelt. Die meting kostte op de
grens 4 seconden voor een geschiedenis van grote waarden en 7 tot 9 seconden voor een van
kleine. De stappen worden geteld tijdens het naspelen. De tijd wordt getoetst vóór de
telling, vóór de meting en vóór elke portie. Gaat een herbouw over de stappen of de tijd,
dan leest hij de rest van de geschiedenis niet meer.

Een query krijgt van de pool de tijd van `DB_STATEMENT_TIMEOUT` (15 seconden). Is er van
de 45 seconden minder over, dan zet de herbouw die resterende tijd voor zijn eigen
transactie, zodat geen query over de grens heen loopt. Breekt de database een query af
omdat haar tijd om is, dan telt dat als de tijdsgrens. Op een tragere database is dat de
grens die het eerst meegeeft: de meting van een geschiedenis rond de grens van de bytes
duurt daar langer dan 15 seconden, en de versie krijgt de 422 dan met `limit: time` in
plaats van `bytes`.

Antwoordt de connectie helemaal niet meer, dan breekt ook de database niets af. De beurt
van de herbouw komt dan 5 seconden na de tijdsgrens terug (`graceMs`) en de aanroeper
krijgt de 422. De transactie die achterblijft, leest niet verder: ze stopt bij haar
eerstvolgende blik op de klok, of met haar connectie.

Gaat een versie over een grens, dan antwoordt `GET /versions/:version` met
`includeState=true` of `checkState=true` met een 422 (`application/problem+json`) en komt
er een logregel `Version has too long a history to rebuild` (`warn`, met `assessmentId`,
`version` en `limit`: `edits`, `bytes`, `steps` of `time`). Het `detail` zegt bij `time`
dat het opbouwen te lang duurde en dat een latere poging kan slagen, en bij de andere
grenzen dat de geschiedenis te groot is. Er komt dus nooit een halve inhoud terug. De
versie zonder inhoud en de versielijst blijven werken, en een eerdere versie met een
kleinere geschiedenis ook. De versiegeschiedenis toont bij het herstellen van een versie
het `detail` van de server: bij deze 422, en bij de 429 en de 503 van de beurten. Bij de
422 wijst ze erbij op het herstellen van een los antwoord.

Hoeveel versies een pod tegelijk opbouwt, staat bij
[Schalen en de connectie-limiet](#schalen-en-de-connectie-limiet).

**Tijdens een uitrol.** Een pod van de vorige release kent `closed_at` niet. Zolang zo'n
pod naast de nieuwe draait, kan dit gebeuren:

- De oude pod schrijft een opslag in een versie waarvan het afsluiten al is vastgelegd.
  De hash blijft staan, maar hoort dan niet meer bij de inhoud. De sluit-aanroep geeft
  voor die versie geen nummer, en `stateMatchesHash` is `false`. De eerstvolgende opslag
  door een nieuwe pod opent een nieuwe versie, en daarna kloppen nummer en hash weer.
- De oude pod opent een versie zonder de vorige af te sluiten. Die vorige versie houdt
  `closedAt` en `contentHash` leeg, net als de versies van vóór deze release.
- De release tot en met 2026.12.18 verhoogt bij een opslag ook het nummer van de lopende
  versie. De hash blijft bij de rij, dus bij het nieuwe nummer. Stond die versie al in een
  export, als "Versie N" met haar hash, dan bestaat versie N daarna niet meer. De hash uit
  dat bestand staat dan voorgoed bij een ander nummer, met andere inhoud.

Er gaat geen opslag verloren en nummers blijven uniek. Het venster is de duur van de
uitrol.

## Het document van een assessment

Voor tegelijk werken in één invulhulp krijgt een assessment naast zijn JSON
(`cached_state`) een Yjs-document. `cached_state` blijft leidend, tenzij
[het document dat is](#het-document-leidend). Het document is er een afgeleide van:
dezelfde antwoorden, rijen en voltooide secties, in de indeling van
[`packages/assessment-sync`](../../packages/assessment-sync/README.md). Namen en
tijdstempels staan er niet in, behalve wat een meegenomen pre-scan-antwoord zelf draagt.
Een browser kan erin werken waar het [leidend is](#het-document-in-de-browser). De
frontend doet dat nog niet.

**Aan- en uitzetten.** Met `DOCUMENTS_ENABLED=true` schrijft elke opslag van antwoorden ook
het document, in dezelfde transactie. Ook een opslag die geen antwoord wijzigt: het
document draagt ook de meegenomen pre-scan-antwoorden. Een opslag kost dan hooguit twee
queries meer en geeft hetzelfde antwoord. Hernoemen, een versie sluiten of beschrijven en
het aanmaken van een assessment raken het document niet.

Uitzetten kan op elk moment. De documenten blijven dan staan zoals ze waren. Zet je het
weer aan, dan haalt elk document bij de eerstvolgende opslag van zijn assessment in wat er
veranderde. Hetzelfde geldt als een pod mét en een pod zonder documenten naast elkaar
draaien.

Blijft het uit, maak de documenten dan leeg. Er staat nog in wat iemand na het uitzetten
weghaalde, uit een antwoord of uit een meegenomen pre-scan-antwoord. Verwijder daarvoor
geen rijen, maar gebruik deze query:

```sql
UPDATE assessment_documents
SET state = '\x0000', generation = generation + 1, lineage = gen_random_uuid(),
    seq = seq + 1, revision = 0, updated_at = now()
WHERE state <> '\x0000';
DELETE FROM assessment_document_clients;
```

`\x0000` is een document zonder inhoud. De eerstvolgende opslag met documenten aan vult het
weer, onder de nieuwe generatie.

Er is één rij per assessment, in `assessment_documents`. Ze verdwijnt met het assessment.

| Kolom | Betekenis |
|---|---|
| `state` | Het hele document (`Y.encodeStateAsUpdate`). Elke schrijfactie vervangt het |
| `revision` | De revisieteller waar deze inhoud bij hoort. Wijkt ze af van `current_version`, dan loopt het document achter. Is ze gelijk, dan bewijst dat niet dat het bij is: niet elke opslag verhoogt `current_version` |
| `generation` | Begint op 1. Gaat één omhoog bij elke herbouw, en als het document leeg wordt gemaakt: met de query hierboven, of omdat geen document de state aankan. Gaat nooit omlaag |
| `lineage` | Een willekeurig id voor de reeks bytes. Het document krijgt een nieuw id bij het ontstaan, bij elke herbouw en als het leeg wordt gemaakt. Een kopie met een ander id kan niet verder op deze bytes. Anders dan een generatie komt een `lineage` nooit bij twee documenten voor |
| `seq` | Begint op 0 en gaat één omhoog bij elke wijziging van `state` |
| `layout` | De versie van de indeling (`LAYOUT_VERSION`) waarmee het document gemaakt is |

Migratie 0007 voegt `lineage` en `seq` toe en herschrijft daarvoor de hele tabel. Rol haar
uit terwijl documenten uit staan of er nog weinig zijn.

**Schrijven.** Alleen `src/documents/documentService.ts` schrijft een document. De
aanroeper van `writeDocument` houdt de rij-lock op het assessment vast en geeft de state mee
die hij opslaat. Bestaat er nog geen document, dan ontstaat het daar. Bestaande
assessments worden dus niet vooraf omgezet. Anders komt alleen het verschil in het
bestaande document. Liep dat achter, dan haalt het zo alles in één keer in.

**Een antwoord uit een eerste rij.** Een state kan dat buiten de rij hebben. Een nagespeelde
versie heeft het onder een losse sleutel (`16.1.1[0]`), en het formulier zoekt het in het
document in de rij (`16.1[0]/16.1.1`). Bij elke state die in een document gaat, zet
`inFirstRows` het daarom in de rij. Dat geldt ook na een herstel, voor wie het formulier dan
open heeft en voor een document waarin het nog los staat. De versie zelf, haar hash en de
geschiedenis veranderen er niet van. Leidt het document, dan krijgt `cached_state` het
antwoord bij de eerstvolgende opslag ook in de rij. Staat het op meer plekken, dan blijft het
antwoord dat `answersById` aanwijst. Een antwoord blijft waar het staat als zijn rij een
hoger nummer dan 0 heeft, of als de verwerking waar de rij bij hoort er niet meer is.

**Herbouwen.** Kan het opgeslagen document de state niet aan, dan maakt de server een
nieuw document uit de state en verhoogt hij `generation`. Dat gebeurt als de state voor
een andere vragenlijst is, als de indeling een nieuwe versie heeft, en als de bytes
onvolledig, niet volgens de indeling of niet binnen vijf seconden te lezen zijn
(`MAX_DOCUMENT_MS`).

Na een herbouw staat alle tekst op naam van de server. Wie wat typte, is dan niet meer
uit het document te halen. Een nieuwe versie van dezelfde vragenlijst geeft daarom geen
herbouw: het document wisselt alleen van URN en elk teken houdt zijn schrijver.

Het gebeurt ook als het document te veel onthoudt van wat er niet meer is. Yjs bewaart de
sleutel van elke rij en elk antwoord dat is weggehaald, en van een open antwoord ook de
naam van zijn tekst. Boven de 4000 (`MAX_REMOVED`) volgt een herbouw. Een nieuw document
heeft er geen, dus een herbouw volgt nooit op de state waar het document net voor gemaakt
is, hoe klein of groot die ook is. Met gewoon bewerken kom je daar niet aan. Eén keer
nagespeeld: na 1000 sessies van samen 14.709 bewerkingen in een DPIA van 235 kB, waarin
316 rijen bijkwamen en 290 verdwenen, waren het er 1304. Alle 312 rijen van die DPIA
weghalen geeft er 1416.

Een leidend document wordt bij een opslag niet herbouwd om wat het onthoudt. Dat gebeurt
als [een browser het opent](#het-document-in-de-browser), met eigen grenzen. De query
hierboven, die documenten leegmaakt, maakt het ook weer klein: de eerstvolgende opslag vult
het met alleen wat er nog is.

**Een client-id.** De server schrijft altijd onder `generation` als client-id van Yjs. Met
één client-id voor alle opslagen blijft het document klein. Een nieuw id per herbouw
voorkomt dat twee generaties tekens met hetzelfde id hebben. Daarom schrijft de server
tot en met generatie 65535: hogere id's zijn voor browsers. Is die op, dan krijgt het
assessment geen document meer.

**Verwijder nooit met de hand een rij zolang het assessment bestaat**, ook niet door de
tabel te legen of opnieuw te maken. Het volgende document begint dan weer bij generatie 1
en geeft id's uit die al van andere tekst waren. Een browser met een oudere kopie voegt de
twee zonder foutmelding samen.

Een teruggezette back-up van de database doet hetzelfde. Elk document staat dan op een
eerder punt van zijn generatie, en een document dat er toen nog niet was begint opnieuw.
Geef daarom na het terugzetten elk document een nieuwe `lineage`, voordat er weer verkeer
op de database komt:

```sql
UPDATE assessment_documents SET lineage = gen_random_uuid();
```

Een browser met een kopie van vóór het terugzetten krijgt dan een weigering en opent het
document opnieuw.

**Een opslag mislukt nooit op het document.** Kan ook een nieuw document de state niet
aan, dan slaat de server de state op zonder document. Dat gebeurt ook bij meer dan 2000
open antwoorden. Een document dat er al was maakt hij leeg, zodat er niet in blijft staan
wat de opslag weghaalde. De eerstvolgende state die past, komt er weer in. Alleen een fout
van de database houdt de opslag tegen, zoals bij elke andere query van de transactie.

**Kijken of het klopt.** Deze query telt de documenten van een andere revisie dan hun
assessment:

```sql
SELECT count(*)
FROM assessment_documents d
JOIN assessment_instances i ON i.id = d.assessment_instance_id
WHERE d.revision <> i.current_version;
```

Staat `DOCUMENTS_ENABLED` op alle pods aan, dan kan een document alleen achterlopen bij een
assessment dat sindsdien niet is opgeslagen, of waarvan de log zegt dat het niet geschreven
is.

Nul betekent niet dat elk document gelijk is aan zijn `cached_state`. Een pod zonder
documenten kan iets opslaan dat de revisie niet verhoogt: een ander pre-scan-antwoord, een
leeg antwoord of een lege eerste rij. Dat ziet deze query niet, en het komt ook niet in de
log. De eerstvolgende opslag met documenten aan haalt het in.

**Regel voor code die een document leest.** Wie een document opent, vergelijkt het met
`cached_state` uit dezelfde query. Ook bij een gelijke `revision`, want die bewijst niet dat
het document bij is. Verschillen ze, dan schrijft hij eerst `cached_state` in het document,
onder de rij-lock op het assessment. `openDocument` doet dat.

In de log staan deze regels, altijd met `assessmentId` en nooit met inhoud:

| Regel | Niveau | Betekenis |
|---|---|---|
| `Document: was behind the stored state` | `info` | Het document liep `behind` revisies achter: er is opgeslagen zonder document, of het was leeggemaakt. Nu is het weer bij, tenzij er `Document: not written` op volgt. Bij een leidend document kan `behind` ook 0 zijn: de revisie klopte en de inhoud niet |
| `Document: rebuilt` | `warn` | Herbouwd, met `reason` en de nieuwe `generation`. Bij `layout` hoort dat zo, na een release met een nieuwe indeling. `outgrown` kan voorkomen als er heel veel rijen zijn bijgekomen en weer weggehaald, en bij een document waar lang in gewerkt is. `urn` (een andere vragenlijst), `undecodable`, `pending` en `malformed` horen niet voor te komen |
| `Document: not written` | `warn` | Opgeslagen of geopend zonder document, met de naam van de fout in `error`. Een document dat er al was, is nu leeg. Hoort niet voor te komen |
| `Document: edits outside the reported changes` | `warn` | De versiegeschiedenis kreeg `count` wijzigingen in velden die in het document niet veranderden. Hoort niet voor te komen: straks bepaalt het document welke velden de server vergelijkt |
| `Document: update refused` | `warn` | Een wijziging uit een browser is geweigerd, met `reason` en bij `update-refused` en `too-large` in `check` welke controle dat was. `ahead` en `too-large` kunnen voorkomen. Bij `too-large` staat er `state` of `document`, zie [een assessment dat te groot is](#een-assessment-dat-te-groot-is). `update-refused` hoort niet voor te komen: de invulhulp stuurt dan iets wat de server niet verwacht |

**Welke antwoorden open tekst zijn**, staat in `src/documents/textTasks.ts`, want de
backend leest de vragenlijsten niet. Een test houdt de lijst gelijk aan `sources/`. Voeg
je daar een `open_text`-vraag toe, dan faalt die test tot de lijst klopt.

**Kosten.** Eén keer gemeten met een los script op een DPIA waarin elke vraag is
ingevuld. Elke opslag is een paar getypte of gewiste tekens of een kort antwoord, en na
hoogstens twintig opslagen gaat het verder in een ander veld. De tijd is het laden,
bijwerken en weer coderen van het document. De database en afbeeldingen tellen niet mee:
een afbeelding staat met haar volle grootte ook in het document.

| | Opslagen | JSON | Document | Mediaan | 95% onder |
|---|---|---|---|---|---|
| Korte antwoorden | 0 | 19 kB | 14 kB | | |
| | 1.000 | 23 kB | 23 kB | 0,7 ms | 0,9 ms |
| | 10.000 | 57 kB | 114 kB | 3,3 ms | 4,9 ms |
| Lange antwoorden, 4 rijen per groep | 0 | 104 kB | 93 kB | | |
| | 1.000 | 107 kB | 103 kB | 1,7 ms | 2,1 ms |
| | 10.000 | 136 kB | 191 kB | 4,7 ms | 6,4 ms |
| Lange antwoorden, 12 rijen per groep | 0 | 235 kB | 208 kB | | |
| | 1.000 | 238 kB | 218 kB | 4,4 ms | 4,9 ms |
| | 3.000 | 243 kB | 236 kB | 4,6 ms | 5,2 ms |

Boven op de inhoud blijft er 5 tot 7 bytes per opslag achter. Alleen een herbouw ruimt die
op, en deze bytes zijn daar geen aanleiding voor. `test/documents/documentCodec.test.ts`
bewaakt de groei per opslag.

Is het document leidend, dan kost dit werk iets meer dan twee keer zoveel. Eén keer gemeten
op een state van 75 kB, met een paar getypte tekens per opslag: 1,5 ms tegen 0,6 ms.

### Het document leidend

Met `DOCUMENT_LEADS=true` loopt elke schrijfactie op de antwoorden door het document. Onder
de rij-lock op het assessment legt de server eerst `cached_state` over het document en dan
de state uit het verzoek. Wat het document dan bevat, wordt de nieuwe `cached_state`, in
dezelfde transactie als het document zelf. De versiegeschiedenis en de hash komen uit het
verschil tussen die twee.

| Schrijfactie | Met een leidend document |
|---|---|
| Opslaan, ook zonder gewijzigd antwoord | Door het document (`saveThroughDocument`) |
| Een versie herstellen, of een nieuwe versie met `newVersion` | Hetzelfde: het is een gewone opslag van een hele state |
| Een wijziging uit een browser die [in het document werkt](#het-document-in-de-browser) | Gaat rechtstreeks in het document (`storeUpdates`). `cached_state` volgt daaruit |
| Een assessment aanmaken: leeg, uit een import of uit een pre-scan | Het document ontstaat meteen, in één transactie met het assessment en versie 1 (`createThroughDocument`) |
| Hernoemen, een versie sluiten of beschrijven | Raakt de antwoorden en het document niet |
| De seed-scripts | Schrijven alleen `cached_state`. De eerstvolgende opslag haalt het document bij |

Bij een gewone opslag houdt elk antwoord de tijd en de naam die de browser meestuurde. De vorm van `cached_state`
ligt wel vast: rijen op nummer, voltooide secties op volgorde en elk één keer, en geen lege
lijsten of groepen zonder rijen. Voor de hash maakt dat niets uit. Een browser ziet er geen
verschil in, want die leest een lege lijst en geen lijst als hetzelfde.

Wie de vlag omzet, merkt twee verschillen:

- Een opslag die alleen een lege lijst toevoegt of weghaalt, geeft geen revisie, geen
  wijziging in de geschiedenis en geen versie. Zonder de vlag wel.
- Staat er een half teken in een tekst (één helft van een surrogaatpaar), dan komt daar het
  vervangteken U+FFFD te staan en slaagt de opslag. Zonder de vlag wordt die geweigerd.

Kan geen document de state aan, bijvoorbeeld door meer dan 2000 open antwoorden, dan slaat
de server de state op zoals ze kwam en maakt hij het document leeg.

**Volgorde.** Zet `DOCUMENT_LEADS` aan als `DOCUMENTS_ENABLED` op alle pods aan staat. Zonder
`DOCUMENTS_ENABLED` doet de vlag niets. Uitzetten gaat andersom: eerst `DOCUMENT_LEADS`, dan
eventueel `DOCUMENTS_ENABLED`. Het kan allemaal op elk moment en er hoeft niets te worden
omgezet, want `cached_state` is na elke schrijfactie volledig.

**Oudere pods ernaast.** Tijdens een uitrol of het omzetten van de vlag schrijven oude en
nieuwe pods door elkaar. Er gaat geen opslag verloren:

- Een pod zonder documenten schrijft alleen `cached_state`. Het document loopt dan achter
  tot de eerstvolgende opslag via een pod met documenten.
- Een pod met documenten zonder deze vlag schrijft ze allebei, vanuit de state van het
  verzoek. Die kan een document nog wel herbouwen om wat het onthoudt.
- Een pod van een release zonder de kolommen `lineage` en `seq` laat die staan, ook als hij
  een document herbouwt. De `generation` verhoogt hij dan wel. Een browser krijgt die twee
  als één kenmerk en ziet dus ook deze herbouw.

### Het document in de browser

Met een leidend document kan een browser in het document zelf werken. Daar zijn deze
aanroepen voor. Leidt het document niet, dan bestaan ze niet en geven ze een 404.

| Aanroep onder `/api/v1/assessments/{id}` | Rol | Doet |
|---|---|---|
| `GET .../document` | kijker | Geeft het hele document. Maakt het eerst als het er nog niet is, en haalt het bij als het achterloopt. Alleen daarvoor neemt het de rij-lock. De antwoorden, de revisie en de versies veranderen daar niet van. Hooguit 60 verzoeken per minuut per gebruiker |
| `POST .../document/_sync` | kijker | Geeft wat de browser nog niet heeft, of een 204 als hij het laatste al heeft. Neemt geen lock en bouwt niets |
| `POST .../document/_sync` met `update` | bewerker | Slaat op wat de browser in het document schreef, en geeft wat hij nog niet heeft |
| `POST .../document/rows` | bewerker | Voegt een rij toe, en geeft haar nummer en wat de browser nog niet heeft |
| `POST .../document/_fill` | bewerker | Vult een vraag in die nog nooit een antwoord had, en geeft wat de browser nog niet heeft |

Voor `_sync` geldt een limiet van 3000 verzoeken per minuut per gebruiker. Verzoeken die
iets schrijven, tellen daarnaast samen in een eigen limiet van 300 per minuut per gebruiker.

Bytes gaan als base64 in JSON. Een antwoord heeft er meer velden naast, en de server
comprimeert JSON wel en losse bytes niet. Eén keer gemeten op een document van 172 kB: 105 kB
over de lijn, tegen 172 kB als losse bytes.

Een browser stuurt in `_sync` mee waar hij is:

| Veld | Betekenis |
|---|---|
| `lineage` | Met welk begin van het document hij verder werkt: de kolommen `lineage` en `generation` samen. Voor de browser is het een vaste tekst zonder betekenis |
| `layout` | De `LAYOUT_VERSION` die hij kent |
| `seq` | Tot waar hij bij is. Zegt alleen of er iets veranderde |
| `vector` | Wat hij van het document heeft (`Y.encodeStateVector`). Daaruit volgt wat hem ontbreekt |

Met `update` erbij, een update van Yjs met wijzigingen onder één client-id, is het een
schrijfactie. Zo'n wijziging kan ook over de live-verbinding, zie
[Getypte tekst](#getypte-tekst). Het antwoord op een verzoek heeft dan ook:

| Veld | Betekenis |
|---|---|
| `nextAfterMs` | Na zoveel milliseconden mag de volgende wijziging komen, geteld vanaf het begin van deze |
| `dropped` | De adressen van antwoorden die er door deze wijziging niet meer zijn, ook die van anderen. Hun rij is er niet meer, of er staat nu een rij op hun plek. `update` haalt ze bij de browser weg |
| `unavailable` | Alleen aanwezig als `true`: de wijziging is opgeslagen, en vanaf nu is er voor dit assessment geen document meer. Verder met de gewone opslag |

Bij `rows` stuurt de browser mee waar hij is, zoals hierboven, en welke rij het moet worden:

| Veld | Betekenis |
|---|---|
| `requestId` | Een UUID die de browser zelf kiest. Een herhaling met dezelfde geeft dezelfde rij |
| `group` | De groep, zoals `2.1`. Een rij van een groep die de rijen van een andere volgt, komt vanzelf |
| `parent` | Het nummer van de rij waar de nieuwe in komt. Alleen bij een groep binnen een andere groep, en daar verplicht |

Het antwoord is dat van een schrijfactie, met `index`: het nummer van de rij. `index`
ontbreekt als de rij er niet is, omdat een ander `parent` weghaalde of, bij een
herhaling, de rij zelf.

Bij `_fill` stuurt hij naast zijn plek `address` mee, de plek van het antwoord in het
document zoals `4` of `2.1[3]/2.1.1`, en `value`, een tekst. Het antwoord heeft `filled`: of
`value` er nu staat. Dat is ook `true` als een andere tab al hetzelfde invulde. Het is
`false` als er een ander antwoord is, als iemand het antwoord leegmaakte, of als de rij er
niet meer is. Een leeggemaakt antwoord blijft leeg.

`revision` in een antwoord is de `currentVersion` van het assessment bij die inhoud.

Een weigering is `application/problem+json` met de oorzaak in `reason`:

| Status en `reason` | Wat de browser doet |
|---|---|
| 409 `lineage` | Het document is opnieuw opgebouwd, het staat op een eerder punt dan de browser, of de opgeslagen bytes zijn onleesbaar. Opnieuw openen en het eigen werk dat nog niet is opgeslagen er weer in zetten |
| 409 `reload` | De browser kent een andere indeling dan de server. De pagina opnieuw laden |
| 409 `document-unavailable` | Voor dit assessment is er geen document. Verder met de gewone opslag |
| 409 `ahead` | De browser bouwt voort op werk dat nog niet is opgeslagen, van een ander of van hemzelf. Dat zegt niets over de wijziging. Hetzelfde zo opnieuw sturen. Blijft het tien seconden zo, dan opnieuw openen en het eigen werk er weer in zetten |
| 403 `forbidden` | De rol bewerker verviel terwijl de wijziging op haar beurt wachtte. Wie die rol al eerder niet had, krijgt een 403 zonder `reason` |
| 409 `client-id` | Het nummer waaronder de browser schrijft is van een ander, of van iemand die er niet meer is. Opnieuw openen, met een nieuw nummer, en het eigen werk er weer in zetten |
| 422 `update-refused` | Het document neemt deze wijziging niet op, en een herhaling verandert dat niet. Opnieuw openen en het eigen werk er per vraag weer in zetten |
| 422 `too-large` | Het assessment wordt hiermee te groot. `detail` zegt dat voor de gebruiker. Opnieuw openen en alleen het eigen werk terugzetten dat erin past |
| 413 | Het verzoek is groter dan 4 MiB. De wijziging in kleinere delen sturen |
| 429 | Te veel verzoeken. Opnieuw na de seconden in `Retry-After` |

Van een geweigerde wijziging is niets opgeslagen. Een verzoek waarvan het antwoord
wegbleef mag de browser gewoon herhalen: wat er al staat, telt niet nog eens.

**Een wijziging opslaan.** `storeUpdates` in `src/documents/documentUpdates.ts` neemt een
rij wijzigingen aan, elk met haar auteur, en zet ze in die volgorde in het document. Dat
gebeurt in één transactie onder de rij-lock, met `cached_state` en de versiegeschiedenis.
De route geeft er één, de live-verbinding alles wat er wacht. Per wijziging komt terug of ze
is opgeslagen en zo niet waarom. Een geweigerde wijziging laat niets achter, en wat erop
voortbouwt krijgt `ahead`. Moet het document daarvoor opnieuw worden opgebouwd, dan krijgt
ook de rest van die auteur `ahead`, zodat anderen daar één keer op wachten en niet vaker.
De rol van elke auteur leest de server onder de lock nog eens: wie intussen geen bewerker
meer is, krijgt `forbidden`. Opeenvolgende wijzigingen van dezelfde auteur zijn voor de
versiegeschiedenis één wijziging. De naam en de tijd komen van de server. Een wijziging die
niets aan de inhoud verandert, staat daarna wel in het document en verhoogt de revisie niet.
Wie het document open heeft, hoort ook daarvan: het signaal `changed` draagt `seq`, zie
[Signalen van de server](#signalen-van-de-server).

**Wat een browser mag schrijven.** Alleen antwoorden op vragen van deze vragenlijst, in de
soort die bij de vraag hoort, met een waarde die ook in een opslag geldig is. Een tekst met
U+0000 of met een half teken (één helft van een surrogaatpaar) hoort daar niet bij, want de
database kan die niet bewaren. Verder voltooide secties en rijen. Een rij mag hij zelf
toevoegen als ze de eerste van haar groep is, of bij een rij hoort die er al is. Voor elke
andere is er `rows`. Staat er in een wijziging toch zo'n rij, dan gaat ze er met haar
antwoorden weer uit als haar nummer bekend is, uit het document of omdat de server het
uitgaf: een collega kan de rij intussen hebben weggehaald. Is er nooit een rij met dat
nummer geweest, dan wordt de hele wijziging geweigerd. De vragenlijst, de indeling en de
pre-scan-antwoorden wijzigt alleen de server.
`src/documents/questions.ts` zegt welke vragen en groepen er zijn. De backend leest de
vraagdefinities niet, dus een test houdt die lijst gelijk aan `sources/`.

**Wat de server er zelf aan doet**, in dezelfde transactie:

- Een rij die weggaat, neemt de rijen mee die erin staan en de rijen die haar volgen. De
  pagina die haar weghaalde, hoeft die niet te kennen.
- Een antwoord in een rij die het formulier toont, blijft staan. Ontbreekt die rij in het
  document, dan zet de server haar erbij. Dat komt voor bij de eerste rij van een groep, en
  na een herstel.
- Een rij in een verwerking kan het nummer van een andere verwerking hebben: rij 1 van
  `6.1.1` kan in verwerking 0 staan. Is ze weg, dan gaat ook weg wat iemand er nog in typt.
  Anders kwam dat in verwerking 1, waar het formulier een eerste rij met dat nummer toont.
  Die rij is er pas als een browser haar toevoegt.
- Een antwoord staat op één plek. Schrijft iemand het, dan gaan andere plekken met hetzelfde
  antwoord weg. Zo gaan document, `cached_state`, geschiedenis en hash over hetzelfde
  antwoord.
- Onder een tekst met inhoud staat geen andere waarde. Een wijziging die er een neerzet,
  wordt geweigerd. Stond ze er al, dan gaat ze weg zodra iemand in de tekst schrijft. Anders
  kwam ze terug op naam van wie de tekst later leegmaakt.
- Staat er een los antwoord onder de naam van een groep, dan maakt het plaats zodra iemand
  een rij in die groep zet. Een state kan niet beide bevatten. De geschiedenis houdt het.

Wat al niet klopte en door deze wijziging niet geraakt wordt, blijft zoals het is.

**Het nummer van een nieuwe rij.** Dat geeft de server (`addRow`), want twee mensen die
tegelijk een rij toevoegen zouden zelf hetzelfde nummer kiezen. Het is één meer dan het
hoogste dat een rij in dit document heeft of had, of dat de server uitgaf, met één telling
voor alle groepen in het assessment. Is het hoogste 999.999, dan wordt het het laagste
nummer dat zo nog nooit voorkwam. De tabel `assessment_document_rows` bewaart per verzoek
het nummer, en niet wie erom vroeg. Bouwt de server het document opnieuw op of maakt hij het
leeg, dan zet hij er het hoogste nummer van het oude bij, ook als dat een andere indeling
had. De regels verdwijnen met het assessment.

Een nummer kan dus alleen terugkomen als de server het niet uitgaf en ook niet meer kent:

- De rij verdween voordat er een document was.
- Het oude document was niet te lezen, of iemand maakte het met de query hierboven leeg.
- Het was niet het hoogste van een document dat opnieuw is opgebouwd, en het hoogste is
  999.999.

De eerste rij van een groep heeft altijd hetzelfde nummer: 0, of in een groep binnen een
andere groep dat van de rij eromheen. Een groep zonder rijen toont die rij, ook als ze
eerder is weggehaald. Komt er een rij bij, dan blijft ze staan. Nummers die de
server niet uitgaf, kunnen dubbel zijn: dan heeft of had een rij in een andere verwerking
datzelfde nummer. Haalt een collega een van die twee rijen weg of zet die haar terug, dan
kan wat iemand op dat moment typt in de andere rij komen.

**Hoe groot het mag zijn.** De waarden zijn gemeten aan een DPIA met 60 verwerkingen:

| Grens | Waarde | Gemeten |
|---|---|---|
| Onderdelen in één wijziging (`MAX_PARTS`): stukken tekst, waarden en stukken die weggaan | 25.000 | 9.670 als alles in één keer wordt ingevuld |
| Nieuwe rijen in één wijziging (`MAX_NEW_ROWS`) | 5.000 | 1.031 rijen in de hele DPIA. Een nieuwe verwerking geeft er 17 |
| Tekens in één antwoord, en in één stuk tekst dat weg is (`MAX_TEXT_LENGTH`) | 2.000.000 | Een pagina A4 heeft er ongeveer 3.000 |
| Tijd om één wijziging in het document te zetten (`MAX_UPDATE_MS`) | 1 seconde | |
| Het hele document, en ook de state als JSON (`MAX_TOTAL_BYTES`) | 49 MiB | Dat past met 1 MiB over in een gewone opslag, die 50 MiB mag zijn (`STATE_BODY_LIMIT`) |
| Een document dat daar al boven zit (`MAX_DOCUMENT_BYTES`) | 53 MiB | |

De eerste vier gelden per wijziging en geven `update-refused`. Daar hoort nog bij dat de
teller van Yjs voor één pagina tot 2^31 gaat, met één per teken. De laatste twee gelden voor
het geheel en geven `too-large`.

#### Een assessment dat te groot is

Een gewone opslag kan net boven de 49 MiB uitkomen, en een document ook als er veel in
veranderd is. De twee tellen elk voor zich:

- De state mag dan niet groter worden.
- Het document mag per wijziging nog 1 KiB groter worden, tot 53 MiB. Wat weggaat, laat er
  zijn plek in achter.
- Een wijziging die alleen iets weghaalt, mag het document ook boven de 53 MiB nog 1 KiB
  groter maken, met daarbij wat de state er kleiner van wordt.

Staat er in de log `too-large` met `check` `state`, dan helpt alleen iets weghalen, meestal
een afbeelding. Bij `document` past de state wel, en neemt het document te veel plaats in
met wat er al uit weg is. Maak het dan leeg. Dit is de query van hierboven voor één
assessment:

```sql
UPDATE assessment_documents
SET state = '\x0000', generation = generation + 1, lineage = gen_random_uuid(),
    seq = seq + 1, revision = 0, updated_at = now()
WHERE assessment_instance_id = '...' AND state <> '\x0000';
DELETE FROM assessment_document_clients WHERE assessment_instance_id = '...';
```

Het document begint daarna opnieuw vanuit `cached_state`. De antwoorden en de versies blijven
zoals ze zijn. Wie het open heeft, krijgt `lineage` en opent het opnieuw, met het eigen werk
dat nog niet was opgeslagen.

Bij het openen bouwt de server een document opnieuw op dat meer dan een van deze grenzen
bevat. Browsers die het al open hadden, krijgen daarna `lineage` en gaan in het nieuwe
verder. Zolang niemand het opent, kan een browser erin blijven schrijven tot het dubbele.
Daarboven krijgt hij `lineage`, en bouwt hij het document op door het te openen.

| Grens | Waarde | Telt |
|---|---|---|
| `MAX_CLIENT_IDS` | 10.000 | De client-id's in het document. Elke keer dat iemand een pagina opent en er iets in schrijft, komt er een bij |
| `MAX_PIECES` | 100.000 | De stukjes waaruit het document bestaat, naast die van de inhoud zelf. Een document dat net gemaakt is, heeft er geen |

**Wie onder welk nummer schrijft.** Een pagina die het document opent, krijgt van Yjs een
willekeurig nummer: haar client-id. Elk teken in het document draagt het nummer van de
pagina waarin het is getypt. De tabel `assessment_document_clients` zegt bij welke gebruiker
een nummer hoort, vanaf de eerste wijziging. Van dan af schrijft niemand anders onder dat
nummer. Er staat niets in over de browser of het apparaat. Eén gebruiker kan per dag in één
assessment 1000 nieuwe nummers gebruiken (`MAX_NEW_CLIENTS_PER_DAY`). De regels blijven
zolang het document bestaat: ze verdwijnen met het assessment, en als het document opnieuw
wordt opgebouwd of leeg wordt gemaakt. Ze verdwijnen ook met de gebruiker, maar die is
alleen te verwijderen zolang hij niet in een versiegeschiedenis staat. Nummers tot en met
65.535 zijn van de server.

Elk projectlid haalt het hele document op, ook wie alleen meeleest. Daaruit en uit de
versiegeschiedenis samen is af te leiden wie wat typte.

Een pod zonder documenten kan iets opslaan terwijl er browsers in het document werken. Dat
komt bij hen aan na de eerstvolgende opslag of het eerstvolgende openen via een pod met een
leidend document.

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

**Een versie opbouwen houdt een connectie vast.** Het herbouwen van een versie
(`GET /versions/:version` met `includeState=true` of `checkState=true`) leest de
geschiedenis in één transactie en houdt die connectie vast tot het klaar is, hooguit
45 seconden. Een pod bouwt daarom hooguit een kwart van zijn pool tegelijk op, en altijd
minstens één versie: 2 bij `DB_POOL_MAX=9`. Draaien er twee pods van deze release naast
elkaar, dan zijn dat samen hooguit 4 van de 18 connecties, zodat opslaan en lezen de rest
houden. De beurten gelden per pod van deze release: een pod van de vorige release telt er
niet in mee. Het getal staat in `rebuildTurns` in `src/utils/rebuildTurns.ts` en volgt
`DB_POOL_MAX`.

Een herbouw boven dat aantal wacht op zijn beurt. Komt de beurt niet binnen 10 seconden,
dan krijgt de aanroeper een 503 (`application/problem+json`) met `Retry-After: 10`. Dat
is bewust geen 422: de versie is wel op te bouwen, alleen nu niet. Een versie die de pod
al in zijn cache heeft, neemt geen beurt. De versielijst en een versie zonder inhoud ook
niet.

De beurten worden per gebruiker verdeeld, zodat één gebruiker met een grote geschiedenis
een ander niet buiten houdt:

- Eén gebruiker heeft hooguit één beurt tegelijk, ook als er een beurt vrij is.
- De beurt die terugkomt, gaat naar de wachtende gebruiker die het langst zonder beurt is,
  en van die gebruiker naar het verzoek dat het langst wacht. Geteld wordt vanaf het
  moment dat zijn laatste beurt terugkwam terwijl hij wachtte, en anders vanaf het moment
  dat hij ging wachten. Van een gebruiker zonder wachtend verzoek onthoudt de pod niets:
  komt hij later terug, dan sluit hij achteraan.
- Eén gebruiker kan hooguit 4 verzoeken laten wachten. Het volgende wacht niet op een
  beurt: het krijgt een 429 (`application/problem+json`) met `Retry-After: 10`, na de
  toegangscontrole en het lezen van de versie.

Wat overblijft: twee accounts samen kunnen bij `DB_POOL_MAX=9` beide beurten bezet
houden. Een derde gebruiker wacht dan tot een van die twee klaar is, en krijgt na
10 seconden de 503.

Verbreekt een client de verbinding, dan geeft zijn wachtende verzoek zijn plek meteen op.
Een herbouw die al loopt, maakt eerst de query af waar de database mee bezig is, en stopt
dan vóór hij verder leest. Pas daarna is de beurt terug: dat duurt hooguit zo lang als één
query mag duren. Is de client al weg voordat zijn verzoek om een beurt vraagt, dan krijgt
het er geen.

Een connectie die niets meer antwoordt, blijft bezet tot de driver of het
besturingssysteem haar opgeeft, ook nadat de beurt is teruggekomen. Dat geldt voor elke
query van de pod. Het herbouwen kan zo per 50 seconden niet meer connecties kwijtraken
dan er beurten zijn.

De in-memory rate-limit is per pod: bij meerdere replica's is de effectieve limiet een
veelvoud van `RATE_LIMIT_MAX` respectievelijk `RATE_LIMIT_USER_MAX`.

## Live-verbinding

Met `LIVE_ENABLED=true` luistert de backend op `/api/v1/live` naar websockets. Daarachter
draait Hocuspocus 4.11.0, ingebouwd in de backend zelf en achter onze eigen `ws`-server.
Over de lijn gaat wie er in een assessment aanwezig is en waar (aanwezigheid), plus een
paar signalen van de server. Staat ook `DOCUMENT_LEADS` aan, dan gaat er ook over wat mensen
typen, zie [Getypte tekst](#getypte-tekst). Zonder die schakelaar loopt opslaan alleen via
REST. Het document dat Hocuspocus zelf bijhoudt, blijft altijd leeg: elke verbinding is
daarvoor alleen-lezen, welke rol je ook hebt. Staat `LIVE_ENABLED` uit, dan hangt er niets
aan de server en is het pad een gewone 404. De REST-routes melden hun wijzigingen dan aan
een variant die niets doet (`liveDisabled`).

De code staat in `src/live/`:

- `liveServer.ts`: de verbinding, het inloggen, de grenzen en het afsluiten.
- `presence.ts`: de regels voor aanwezigheid, zonder Hocuspocus erin.
- `road.ts`: getypte tekst, van het bericht tot het antwoord.
- `writeQueue.ts`: wat er wacht, wanneer het wordt opgeslagen en wanneer niet meer.
- `byAuthor.ts`: de volgorde waarin wat er wacht wordt opgeslagen.
- `limits.ts` en `failureKind.ts`: de tellers, en wat er van een fout in de log mag.

Alleen een verzoek met `Upgrade: websocket` komt bij de module. Elk ander
upgrade-verzoek, zoals HTTP/2 zonder TLS (`h2c`), blijft een gewoon verzoek voor
Fastify, net als met de vlag uit.

### Voor de upgrade

De server controleert in deze volgorde:

| Controle | Antwoord als het niet klopt |
|---|---|
| Het pad is exact `/api/v1/live`, zonder querystring | 404 |
| De `Origin`-header staat in dezelfde lijst als CORS | 403 |
| De server is niet aan het afsluiten | 503 |
| Dit adres opende deze minuut niet meer dan `LIVE_MAX_CONNECTS_PER_IP` verbindingen | 429 |
| De pod heeft nog plek (`LIVE_MAX_CONNECTIONS`) | 503 |
| Dit adres heeft niet al `LIVE_MAX_UNAUTHENTICATED_PER_IP` verbindingen open die nog niet zijn ingelogd | 429 |

Een weigering is een gewoon HTTP-antwoord met `application/problem+json`, in dezelfde
vorm als de REST-fouten. Het adres is hetzelfde als `req.ip` bij een REST-verzoek: het
volgt `TRUST_PROXY`, via dezelfde bibliotheek die Fastify gebruikt
(`@fastify/proxy-addr`).

Daarna kijkt de websocket-bibliotheek (`ws`) naar de handshake zelf. Een andere methode
dan GET geeft 405, een ontbrekende of ongeldige `Sec-WebSocket-Key` of
`Sec-WebSocket-Version` geeft 400. Die antwoorden komen van de bibliotheek: Engels,
`text/html` en zonder `API-Version`-header.

Let op: een upgrade-verzoek komt niet langs de hooks van Fastify. Helmet, CORS en de
rate limit zien het dus niet. De controles en grenzen hierboven en hieronder zijn de
enige die een live-verbinding tegenkomt.

De toegestane origins zijn `CORS_ORIGIN`, als die leeg is `PUBLIC_HOST`, en anders
`http://localhost:5174`. Wie de app via een ander adres opent dan daar staat, merkt dat
alleen aan de live-verbinding: de REST-routes vraagt de pagina op via haar eigen host
(de ingress, of lokaal de proxy van Vite), en zo'n verzoek van dezelfde herkomst heeft
CORS niet nodig. Zie `docs/deployment.md`, "De herkomst van de pagina".

### Inloggen

De client is `@hocuspocus/provider` 4.11.0. Die stuurt het access token in zijn eerste
bericht, nooit in de URL, zodat het niet in toegangslogs belandt. De naam van het
document is het id van het assessment (de UUID uit de REST-paden, in kleine letters).
Een socket hoort bij één document: het eerste dat hij noemt.

De server doet bij het inloggen het volgende, in deze volgorde:

1. Het token gaat door dezelfde controle als bij de REST-API (`verifyAccessToken`):
   handtekening (RS256), issuer, `typ`, `azp` en `exp`.
2. Hij zoekt het account bij de `sub` van het token op. Hij maakt er geen aan en
   koppelt geen uitnodiging: dat doet het eerste REST-verzoek, en een tabblad heeft het
   assessment altijd eerst via REST geladen.
3. Hij bepaalt de rol van dat account in het project van het assessment, met dezelfde
   functie als de REST-routes (`findAssessmentAccess` in
   `middleware/assessmentAccess.ts`). REST en de live-verbinding kunnen het dus niet
   oneens zijn over wie een assessment mag zien. Elke rol volstaat.

Een geweigerde login bereikt de browser als de gebeurtenis `authenticationFailed` van
de provider, met een van drie vaste redenen:

| Reden | Wanneer |
|---|---|
| `unauthenticated` | Geen geldig token. Ook als de server de sleutels van Keycloak (de JWKS) niet kan ophalen: een storing bij de aanmeldvoorziening ziet er dus zo uit |
| `forbidden` | Geen account, geen rol in het project, of het assessment bestaat niet (één reden voor alle drie, net als bij REST). Ook: de naam is geen assessment-id, of de socket noemt een tweede document |
| `too-many-connections` | De persoon heeft al `LIVE_MAX_CONNECTIONS_PER_USER` verbindingen, het assessment al `LIVE_MAX_CONNECTIONS_PER_DOCUMENT`, of het account logde deze minuut vaker in dan `LIVE_MAX_LOGINS_PER_USER` |

Na een weigering blijft de socket open, zodat de client het opnieuw kan proberen. Na
de derde weigering sluit de server hem met code `1008`. De inlogtermijn
(`LIVE_AUTH_TIMEOUT`) loopt gewoon door: wie dan nog niet is ingelogd, krijgt `4408`.

Na een geslaagde login krijgt de client `authenticated` met scope `readonly` en het
signaal `session`.

### Signalen van de server

JSON-tekst in een stateless-bericht van Hocuspocus, één object met een `type`:

- `{"type":"session","userId":"<intern gebruikers-id>","role":"owner|editor|commenter|viewer"}`:
  direct na het inloggen, en opnieuw als de rol van die persoon verandert. Neemt de server
  getypte tekst aan, dan staat er ook `"road":{"maxBytes":<n>}` in.
- `{"type":"heartbeat"}`: elke `LIVE_HEARTBEAT_INTERVAL` seconden naar elke ingelogde
  verbinding. De provider verbindt zelf opnieuw na 30 seconden zonder bericht, en een
  websocket-ping laat een browser niet aan de pagina zien.
- `{"type":"changed","revision":<n>}`: na een opslag die het assessment naar revisie
  `<n>` bracht (`currentVersion`). Een versie of één veld herstellen en een sectie
  afronden zijn ook zo'n opslag. Leidt het document, dan staat er `"seq":<n>` bij: zo ver
  is het document nu. Het signaal gaat dan ook uit als het document veranderde en de
  revisie gelijk bleef. Met `"relayed":true` erbij heeft dit tabblad alles wat er is
  opgeslagen al via de live-verbinding gekregen.
- `{"type":"changed"}`: na een wijziging in de opmerkingen. Dat is een opmerking of
  een antwoord plaatsen, bewerken, oplossen, heropenen of verwijderen.

`changed` zegt alleen dat er iets op te halen is. Er staat geen inhoud in en niet wie
het deed: het tabblad haalt de wijziging zelf op via REST, met zijn eigen rechten. De
server stuurt het signaal nadat de wijziging in de database staat, nooit vanuit een
transactie, naar elke verbinding op dat assessment in deze pod. Ook de tabbladen van
wie de wijziging deed krijgen het. De server weet niet uit welk tabblad een verzoek
kwam, en een tweede tabblad van dezelfde persoon moet ook bijwerken. Het signaal kan
eerder bij het tabblad zijn dan het antwoord op het REST-verzoek.

**Wat een tabblad ermee doet** hangt af van hoe het opslaat. Met de gewone opslag telt
alleen de revisie: kent het tabblad die al, dan is er niets te doen. Werkt het in het
document, dan haalt het de wijziging op bij een hogere revisie, en ook bij een hogere
`seq` dan het zelf heeft. Zonder dat tweede schrijft het verder op een oud document, en dan
kan een antwoord het afleggen tegen iets wat het nooit zag. `seq` loopt door als het
document opnieuw wordt opgebouwd. Ophalen slaat niets op en geeft dus geen nieuw signaal.

Er gaat geen signaal uit bij een opslag die geen nieuwe revisie geeft en het document
niet verandert (dezelfde antwoorden, of alleen de naam), bij een beschrijving bij een
versie en bij een verzoek dat wordt geweigerd en waarbij het document gelijk blijft. Lukt
het versturen niet, dan slaagt het verzoek toch en staat er `Live: signal failed` in de
log. Het tabblad vindt de wijziging dan bij zijn volgende poll.

Van clients neemt de server één soort stateless-bericht aan: `write`, zie hieronder. Elk
ander negeert hij, en zonder `road` in `session` elk.

### Getypte tekst

Met `LIVE_ENABLED` en `DOCUMENT_LEADS` allebei aan kan een tabblad wat iemand typt als
bericht sturen, in plaats van als verzoek aan `document/_sync`. Collega's op dezelfde pod
krijgen het meteen, en de server slaat het kort daarna op. Een verzoek blijft altijd mogelijk
en doet hetzelfde. Een tabblad gebruikt het voor een wijziging die groter is dan `maxBytes`,
zonder verbinding, en voor wat na vijf seconden nog geen antwoord heeft.

Het tabblad stuurt, als JSON-tekst in een stateless-bericht:

```json
{ "type": "write", "n": 7, "lineage": "<zoals de server hem gaf>", "layout": 1, "update": "<base64>" }
```

`n` is een getal dat het tabblad zelf kiest en in het antwoord terugkrijgt. `lineage`,
`layout` en `update` zijn die van `_sync`. De server stuurt, elk als eigen bericht:

| Bericht | Aan wie | Betekenis |
|---|---|---|
| `{"type":"update","lineage":"...","update":"<base64>"}` | Elk ander tabblad op het assessment, met elke rol | Dit typte een ander. Het is nog niet opgeslagen |
| `{"type":"stored","n":7}` | De afzender | Het staat in de database. Met `dropped` als de server antwoorden weghaalde, zoals bij `_sync` |
| `{"type":"refused","n":7,"reason":"..."}` | De afzender | Er is niets van opgeslagen. `reason` is een van de woorden uit [Het document in de browser](#het-document-in-de-browser) |
| `{"type":"again"}` | Elk ander tabblad op het assessment | Er staat misschien iets in dit tabblad dat niet wordt opgeslagen. Het document opnieuw openen en het eigen werk dat nog niet is opgeslagen er weer in zetten. Niet na `ahead`, zie hieronder |

**De antwoorden komen in de volgorde van de berichten.** Een tabblad mag een antwoord op bericht
7 dus lezen als: ook alles daarvoor heeft zijn uitkomst. Is een later bericht eerder klaar, of
wordt het meteen geweigerd, dan wacht dat antwoord tot het eerdere er is. Krijgt een bericht
geen antwoord, dan krijgt op die verbinding ook niets daarna er een.

Na het opslaan krijgt elk tabblad `changed` met de revisie en `seq`, ook als de antwoorden
gelijk bleven en alleen het document veranderde. Zonder `relayed` haalt een tabblad dat in
het document werkt op wat het mist. Dat is zo bij de eerste opslag nadat het tabblad
verbinding maakte, als het pas binnenkwam nadat de tekst was doorgegeven, als de server zelf
iets wijzigde of weghaalde, en als er sinds de vorige keer iets anders is opgeslagen, door een
verzoek of door een andere pod. Ook na elke andere opslag staat `relayed` er niet bij.

**Wat de server vooraf controleert.** De rol van de verbinding, de vorm en de grootte van het
bericht, en of het client-id niet van een ander is. Wat daar niet doorheen komt, gaat naar
niemand door. Alle andere controles vragen het opgeslagen document en komen bij het opslaan.

**Opslaan.** Elk assessment heeft een eigen wachtrij en één opslag tegelijk. De eerste tekst
gaat er meteen in, daarna is er één opslag per seconde, met alles wat er dan wacht. Een
trage of mislukte opslag houdt geen ander assessment op, en ook de aanwezigheid niet. Een
opslag doet voor elk bericht hetzelfde als `_sync`: het document, `cached_state` en de
versiegeschiedenis in één transactie, op naam van wie het typte. Wat van één persoon is, zet
`byAuthor` bij elkaar, want mensen die tegelijk typen wisselen elkaar steeds af. Een
wijziging komt daarbij nooit voor iets waar ze op voortbouwt, dus het document wordt er niet
anders van.

**Wat één persoon stuurt, bepaalt niets over de tekst van een ander.** Elk bericht krijgt een
eigen uitkomst, met de rol van zijn eigen afzender en de `lineage` die er zelf in staat. Geeft
een opslag een fout, dan probeert de server het meteen opnieuw per persoon.

**Na `ahead` gaat er geen `again` uit.** Er ontbreekt dan iets van eerder. Over dat stuk ging
al een `again` uit, of het was nog niet opgeslagen toen een pod wegviel. Het kan ook zonder
dat er iets misgaat: een tabblad gaat naar een andere pod en bouwt voort op tekst die op de
eerste pod nog wacht. De tekst zelf stuurt de afzender opnieuw, dus de collega's hoeven het
document niet te openen om haar daarna weer te krijgen. Komt de afzender niet terug, dan
merkt elk tabblad dat zelf: het kijkt tien seconden nadat het tekst kreeg of die is
opgeslagen, en opent anders het document opnieuw. Zo lang kan er tekst staan die nergens is
opgeslagen.

**Rechten.** Een tabblad van een kijker of commentator krijgt mee wat er wordt getypt en kan
niets sturen. Verandert een rol via dezelfde pod, dan weet de verbinding dat meteen. Verandert
hij via een andere pod, dan merkt deze pod het bij de eerstvolgende opslag van dat assessment,
die voor iedereen die verbonden is de rol opnieuw leest. Zolang er wordt getypt is dat na
ongeveer een seconde. Lukt opslaan niet, dan sluit na vier seconden de verbinding van wie
typte. Langer kan iemand die niet meer mag schrijven dus geen tekst doorgeven. Opgeslagen
wordt die tekst niet: de rol wordt onder de lock nog eens gelezen. De collega's die haar al
zagen, krijgen `again` en openen het document opnieuw, zonder die tekst.

**Vier seconden.** Wat zo lang na binnenkomst niet is opgeslagen, slaat de server ook later
niet meer op. De database houdt zich daar ook aan, via de tijdslimieten van die transactie.
Alleen de verbinding waar het van kwam sluit, en de andere tabbladen krijgen `again`. Het
tabblad stuurt het na vijf seconden opnieuw als verzoek. Staat het er toch al, dan telt het
niet nog eens.

**Als het antwoord van de database wegvalt**, weet de server niet of de opslag gelukt is. Hij
probeert het nog een keer. Voegt een bericht dan niets toe, dan stond het er al, en is niet
meer bekend of de server er de eerste keer antwoorden uit weghaalde. Zo'n bericht krijgt geen
`stored`, en wat dezelfde verbinding daarna stuurde ook geen antwoord. De verbinding sluit met
`1013`, het tabblad stuurt alles zonder antwoord opnieuw als verzoek en ziet in het antwoord
wat er is opgeslagen. De anderen krijgen `changed` zonder `relayed`.

**Een verzoek slaat eerst op wat er wacht.** Een schrijfactie via REST kan voortbouwen op wat
over de live-verbinding binnenkwam. Daarom gaat op dezelfde pod eerst de wachtrij van dat
assessment leeg.

**In het geheugen** staat alleen wat nog niet is opgeslagen, en geen document. De grenzen
daarvan staan bij [Grenzen](#grenzen). Valt de server weg, dan is er niets kwijt wat een
tabblad nog heeft: wat geen `stored` kreeg, stuurt het tabblad opnieuw.

### Token verversen en verlopen

De server onthoudt per verbinding wanneer het token verloopt en vraagt 20 seconden
daarvoor om een nieuw (`connection.requestToken()`). De frontend haalt pas een nieuw
token op als het zijne minder dan 30 seconden heeft, dus eerder vragen levert hetzelfde
token op. Komt er geen nieuwer token, dan vraagt de server opnieuw, steeds op de helft
van de tijd die er nog is en hooguit elke twee seconden.

- Een nieuwer token van hetzelfde account: de verbinding blijft, en de server bepaalt
  de toegang opnieuw.
- Een token dat niet klopt, hetzelfde token of een ouder token: er gebeurt niets. De
  verbinding eindigt als haar eigen token verloopt.
- Een token van een ander account: de server sluit met `4401`.
- Verloopt het token zonder dat er een nieuwer kwam, dan sluit de server met `4401`
  ("Token verlopen"). De provider verbindt daarna zelf opnieuw.

Leeft een token langer dan vijf minuten, dan bepaalt de server de toegang toch elke
vijf minuten opnieuw.

### Toegang die verandert

De REST-routes melden na hun eigen commit wat er is veranderd, via `app.live`:

| Wat er gebeurt | Wat een open verbinding merkt |
|---|---|
| Iemand krijgt een andere rol (`routes/members.ts`) | Een nieuw `session`-signaal met de nieuwe rol |
| Iemand wordt uit het project gehaald | De verbinding sluit met `4403` |
| Een assessment of project wordt verwijderd | Elke verbinding erop sluit met `4403` |
| Iemand wordt toegevoegd | Een login die op dat moment loopt, vraagt de database opnieuw |

Dat werkt direct voor verbindingen op dezelfde pod als het REST-verzoek. Een verbinding op
een andere pod merkt het bij de eerstvolgende controle: als ze een nieuw token krijgt
(tokens van Keycloak leven standaard vijf minuten), bij de controle die de server elke vijf
minuten zelf doet, of eerder als er op die pod [getypte tekst](#getypte-tekst) voor dat
assessment wordt opgeslagen. De REST-routes vragen de database bij elk verzoek, dus daar
werkt het intrekken van toegang altijd direct.

Een geweigerde login onthoudt de server niet. Wie daarna opnieuw aanklopt, krijgt het
antwoord van de database van dat moment, op welke pod ook. Iemand die net is toegevoegd,
komt er dus meteen in.

### Aanwezigheid

Elk tabblad publiceert één toestand, en de server controleert en herschrijft elke
toestand voordat een ander hem ziet (`presence.ts`):

```json
{
  "user": { "id": "<intern gebruikers-id>", "name": "<weergavenaam>" },
  "namespace": "dpia",
  "section": "2",
  "field": "2.1.3[0]"
}
```

- `user` schrijft de server zelf, uit het account van de verbinding. Wat een client
  daar stuurt, verdwijnt. De naam is `users.display_name`, dezelfde naam die de
  versiegeschiedenis en de opmerkingen tonen, zoals die bij het inloggen was.
- `namespace` is `dpia`, `prescan` of `iama`.
- `section` is een taak-id: `^[0-9]+(\.[A-Za-z0-9-]+)*$`.
- `field` is een taak-id met eventueel de index van één exemplaar van een herhaalbare
  taak erachter: `^[0-9]+(\.[A-Za-z0-9-]+)*(\[[0-9]+\])?$`. Dat zijn de vormen die
  `schemas/assessment-output.v2.schema.json` aan `completedTasks` en aan een
  antwoordsleutel geeft. Een test houdt beide bij elkaar.
- Elk van de drie is hooguit 255 tekens. Een waarde van een andere vorm wordt `null`,
  elke andere sleutel verdwijnt.

Een Yjs-client-id hoort bij de persoon die het in dit assessment als eerste gebruikte,
zolang het assessment op deze pod open is. Een toestand of een verwijdering voor het id
van iemand anders valt stil weg en de verbinding blijft open: een gewone browser stuurt
ook een verwijdering voor een collega van wie hij 30 seconden niets hoorde. Eén
verbinding spreekt voor één client-id, het eerste dat ze gebruikt. Per persoon en
assessment onthoudt de server hooguit twee keer `LIVE_MAX_CONNECTIONS_PER_USER`
client-ids (standaard 20). Daarboven vergeet hij het id dat die persoon het langst niet
gebruikte.

Tegen een projectlid dat het erom doet, beschermt dat niet helemaal. Een client-id is
openbaar (het staat in elk aanwezigheidsbericht) en de client kiest het zelf. Is niemand
meer met een assessment verbonden, dan laadt Hocuspocus het document uit en is de server
vergeten wie welk id had. Een lid kan dan als eerste verbinden en het id van een collega
gebruiken. Komt het tabblad van die collega terug met hetzelfde id, dan valt weg wat het
stuurt zolang de ander verbonden blijft: de collega is uit beeld. Zich voor die collega
uitgeven kan niet, want `user` schrijft de server. De server kan dit niet in zijn eentje
voorkomen. De maatregel zit in de frontend: een tabblad neemt bij elke verbinding een
nieuw client-id, dus een id dat iemand eerder zag is niets meer waard. Krijgt een
tabblad onder zijn eigen id een toestand met een `user` erin, dan is het id van een
ander en verbindt het opnieuw onder een nieuw id.

Een verbinding mag 50 aanwezigheidsberichten per 10 seconden sturen. Een browser stuurt
er hooguit 34: zijn positie hooguit eens per 300 milliseconden, en elke 15 seconden een
verversing. Wat erboven komt, valt weg zonder dat de verbinding sluit.

Aanwezigheid wordt niet opgeslagen en niet gelogd. Ze is zichtbaar voor iedereen die met
dat assessment verbonden is, en dat zijn alleen mensen met een rol in het project.

### In leven houden

- Elke `LIVE_PING_INTERVAL` seconden stuurt de server een websocket-ping. Een client
  die de vorige niet heeft beantwoord, wordt bij de volgende verbroken. Een dode
  verbinding (laptop dicht, netwerk weg) is dus na hooguit twee keer
  `LIVE_PING_INTERVAL` weg, standaard 50 seconden, en telt dan niet meer mee voor de
  grens per persoon.
- Elke `LIVE_HEARTBEAT_INTERVAL` seconden gaat het `heartbeat`-signaal naar elke
  ingelogde verbinding.
- Hocuspocus sluit zelf een verbinding waarvan het 60 seconden niets hoorde, met code
  `4408` en de reden "Connection Timeout". Een pong telt als teken van leven, dus bij
  een client die antwoordt gebeurt dat niet.

Valt een verbinding weg zonder dat ze gesloten wordt, dan blijft haar laatste toestand
staan tot iemand merkt dat ze dood is. Komt hetzelfde tabblad intussen terug op een
nieuwe verbinding, dan heeft het een nieuw client-id, en zien collega's die persoon een
tijd op twee plekken: waar hij was en waar hij nu is. Gemeten met twee echte gebruikers
in de browser: van 3,7 tot 31,9 seconden na het wegvallen. Het houdt op als de browser
van de collega de oude toestand opruimt, omdat hij er 30 seconden niets over hoorde. De
frontend doet hier niets aan: hij telt een persoon één keer in de lijst onder de titel,
maar toont elke plek van elk tabblad.

### Grenzen

Alles hieronder telt **per pod** en staat in het geheugen van die pod.

| Grens | Default | Wie erover gaat |
|---|---|---|
| Verbindingen per pod, ingelogd of niet (`LIVE_MAX_CONNECTIONS`) | 500 | Upgrade geweigerd met 503 |
| Nieuwe verbindingen per minuut per adres (`LIVE_MAX_CONNECTS_PER_IP`) | 600 | Upgrade geweigerd met 429 |
| Nog niet ingelogde verbindingen per adres (`LIVE_MAX_UNAUTHENTICATED_PER_IP`) | 50 | Upgrade geweigerd met 429 |
| Tijd om in te loggen (`LIVE_AUTH_TIMEOUT`) | 10 s | Gesloten met `4408` |
| Verbindingen per persoon (`LIVE_MAX_CONNECTIONS_PER_USER`) | 10 | Login geweigerd met `too-many-connections` |
| Verbindingen per assessment (`LIVE_MAX_CONNECTIONS_PER_DOCUMENT`) | 50 | Login geweigerd met `too-many-connections` |
| Logins en nieuwe tokens per minuut per account (`LIVE_MAX_LOGINS_PER_USER`) | 60 | Login geweigerd met `too-many-connections`, een nieuw token wordt niet aangenomen |
| Geweigerde logins op één socket | 3 | Gesloten met `1008` |
| Berichten voor het inloggen | 16 berichten of 16 kB | Gesloten met `4205` (door Hocuspocus) |
| Grootte van één bericht (`LIVE_MAX_MESSAGE_BYTES`) | 64 kB | Gesloten met `1009` |
| Berichten per minuut per verbinding, zonder getypte tekst (`LIVE_MAX_MESSAGES_PER_MINUTE`) | 600 | Gesloten met `1008` |
| Berichten met getypte tekst per minuut per verbinding (`LIVE_MAX_WRITES_PER_MINUTE`) | 1800 | Gesloten met `1008` |
| Eén wijziging in zo'n bericht (`road.maxBytes`) | Wat in een bericht past, hooguit 64 kB. Standaard 48.768 bytes | Het tabblad stuurt haar als verzoek |
| Getypte tekst die wacht op opslaan, per persoon en assessment | 256 kB, over al zijn verbindingen | De verbinding sluit met `1013` |
| Getypte tekst die wacht op opslaan, per assessment | 4 MB | De verbinding die eroverheen gaat sluit met `1013` |
| Nieuwe client-ids per persoon waaronder getypte tekst komt | 60 per minuut | Het bericht krijgt `update-refused` |
| Aanwezigheidsberichten per verbinding | 50 per 10 s | Het meerdere valt weg |
| Wat er klaarstaat voor een verbinding die niet leest | 256 kB | Afgekapt zonder sluitbericht |

Een wachtend bericht telt voor zijn eigen bytes plus 4 kB.

**Een client die niet leest.** Wat de server stuurt en de client niet leest, wacht in
het geheugen van de pod. Staat er voor één verbinding meer dan 256 kB, dan kapt de
server haar bij het eerstvolgende bericht af, zonder sluitbericht: dat zou achteraan in
dezelfde rij komen. De ping vindt zo'n client niet, want die kan pongs blijven sturen.
Met 500 verbindingen is dat hooguit 128 MB per pod. De grens staat vast in
`liveServer.ts` (`MAX_SEND_BUFFER_BYTES`). Een heel document gaat nooit over de lijn, dat
haalt een tabblad via REST op. Dus hoeft er alleen plek te zijn voor wat collega's typen
in de tijd dat een gewone client even niet leest. Een afgekapte client verbindt opnieuw en
haalt op wat hij mist.

Een socket die de server heeft besloten te sluiten, houdt geen plek meer bezet. Voor
ingelogde verbindingen is er bewust geen grens per adres: collega's van één organisatie
komen vanaf een paar adressen. De grens op nieuwe verbindingen per adres is daarom
ruimer dan wat een pod aan verbindingen heeft.

**Wat een login de database kost.** Een login is twee queries, op dezelfde pool als de
REST-routes: het account en de rol. `LIVE_MAX_LOGINS_PER_USER` begrenst ze: één account
veroorzaakt hooguit 120 queries per minuut, wat het ook vraagt en op hoeveel sockets
ook. Een geweigerde login kost dus evenveel als een geslaagde, en die grens is wat het
werk begrenst. De frontend klopt na `too-many-connections` en `unauthenticated` pas na
een minuut opnieuw aan, en het venster van een minuut is vast: tussendoor aankloppen
maakt het wachten niet langer. Na `forbidden` klopt een tabblad pas weer aan als een
poll voor dat assessment een antwoord kreeg, en hooguit één keer per poll: zes keer per
minuut.

### Sluitcodes

Als de server een verbinding beëindigt, sluit hij de websocket zelf, altijd met een
code:

| Code | Reden | Wanneer |
|---|---|---|
| `4401` | `Token verlopen` | Het token verliep zonder dat er een nieuwer kwam |
| `4401` | `Token van een ander account` | Het nieuwe token is van iemand anders dan de verbinding |
| `4403` | `Toegang ingetrokken` | Uit het project gehaald, of het assessment of project is verwijderd |
| `4408` | `Niet op tijd ingelogd` | Niet ingelogd binnen `LIVE_AUTH_TIMEOUT` |
| `4408` | `Connection Timeout` | Van Hocuspocus: 60 seconden niets gehoord |
| `4205` | `Reset Connection` | Van Hocuspocus: meer gestuurd voor het inloggen dan de wachtrij aankan |
| `1008` | `Te vaak geweigerd` | Drie geweigerde logins op één socket |
| `1008` | `Ongeldig bericht` | Een bericht dat geen Hocuspocus-bericht is, of een `write` die niet de afgesproken vorm heeft |
| `1008` | `Te veel berichten` | Meer dan `LIVE_MAX_MESSAGES_PER_MINUTE` of `LIVE_MAX_WRITES_PER_MINUTE` |
| `1009` | | Een bericht groter dan `LIVE_MAX_MESSAGE_BYTES` (van de `ws`-bibliotheek) |
| `1002`, `1007` | | Van de `ws`-bibliotheek: een frame dat niet aan het protocol voldoet, of tekst die geen geldige UTF-8 is |
| `1011` | `Interne fout` | De database gaf een fout bij het inloggen of bij het opnieuw bepalen van de toegang, of bij het opzoeken van wie een client-id is. Alleen die ene verbinding sluit |
| `1013` | `Niet op tijd opgeslagen` | Getypte tekst van deze verbinding stond na vier seconden niet in de database |
| `1013` | `Te veel tekst tegelijk` | Er wachtte meer getypte tekst dan mag, zie [Grenzen](#grenzen) |
| `1012` | `De server wordt herstart` | De server sluit af (rollout of herstart) |
| `1000` | `Verbinding beëindigd` | Hocuspocus liet het document los: de client nam afscheid van zijn document, of stuurde een bericht waar Hocuspocus een fout op geeft (een broadcast bijvoorbeeld) |

De server stuurt het sluitbericht en leest daarna nog hooguit één bericht
(`LIVE_MAX_MESSAGE_BYTES`). Een gewone client antwoordt meteen en dan is de verbinding
direct weg. Wie niet antwoordt of blijft sturen, wordt na twee seconden afgekapt, en
wat hij in die tijd nog stuurt, leest de server niet.

In twee gevallen kapt de server af zonder sluitbericht, en ziet de client `1006`: een
ping bleef onbeantwoord, of er stond te veel klaar voor een client die niet leest.

### Logregels

Alles gaat via pino. In geen enkele regel staat een token, een naam, een e-mailadres,
een intern id, iets van de aanwezigheid of iets van wat iemand typte.

| Niveau | Regel | Velden |
|---|---|---|
| `info` | `Live: login refused` | `reason` (zoals de client hem krijgt) en `cause`: `token`, `no-account`, `no-access`, `per-user`, `per-document`, `login-rate` of `document-name` |
| `info` | `Live: token refused` | Een nieuw token dat niet klopt. De verbinding blijft |
| `info` | `Live: connection closed` | Zie hieronder |
| `warn` | `Live: upgrade refused, origin not allowed` | `origin` (wat de browser stuurde, hooguit 200 tekens) en `allowed` |
| `warn` | `Live: upgrade refused, too many connects from one address` | `address` |
| `warn` | `Live: upgrade refused, too many connections from one address that are not logged in` | `address` |
| `warn` | `Live: upgrade refused, connection limit reached` | `open` |
| `warn` | `Live: connection closed, more messages than typing and moving can explain` | |
| `warn` | `Live: connection closed, token of another account` | |
| `warn` | `Live: connection cut, the client does not read what it is sent` | Er stond meer dan 256 kB klaar |
| `warn` | `Live: connection closed, more waits to be stored than typing can explain` | |
| `warn` | `Live: update refused` | `reason` en `check`: welke controle vooraf niet klopte. Wat bij het opslaan wordt geweigerd, logt `Document: update refused` |
| `warn` | `Live: token not taken, too many logins for one account` | |
| `warn` | `Live: websocket error` | `error` en `code` van de `ws`-bibliotheek, bij `1002`, `1007` en `1009` |
| `warn` | `Live: Hocuspocus did not close in time` | Bij het afsluiten |
| `error` | `Live: login failed` | `error`, `cause` en `code`: de klassenaam van de fout, die van de oorzaak en de SQLSTATE. Nooit de fout zelf, want daarin staan de parameters van de query |
| `error` | `Live: access check failed` | Dezelfde velden |
| `error` | `Live: closing Hocuspocus failed` | Dezelfde velden |
| `error` | `Live: storing text failed` | Dezelfde velden. De tekst wacht nog, tot vier seconden na binnenkomst |
| `error` | `Live: update could not be checked` | Dezelfde velden. De verbinding sluit met `1011` |
| `error` | `Live: connection closed, its text was not stored in time` | `messages`: hoeveel berichten. Het tabblad stuurt ze opnieuw |
| `error` | `Live: signal failed` | Dezelfde velden. Het signaal `changed` ging niet uit. Het verzoek dat de wijziging deed, slaagde wel |

Een geweigerde login staat op `info`: bij een storing van Keycloak of na een rollout
kloppen alle open tabbladen tegelijk aan, en dat hoort de log niet te vullen met
waarschuwingen. Het adres in de twee regels over adressen is hetzelfde adres dat Fastify
bij elk REST-verzoek logt.

Elke verbinding die eindigt geeft één regel op `info`, `Live: connection closed`:

| Veld | Betekenis |
|---|---|
| `code` | De sluitcode. Sloot de server, dan de code die hij stuurde. Anders de code die hij ontving. `1006` betekent dat er geen sluitbericht was |
| `closedBy` | `server`: de server begon de sluiting of kapte de verbinding af. `client`: het sluitbericht kwam van de client. `dropped`: de verbinding viel weg zonder sluitbericht, dus de client verdween of iets ertussen (het netwerk, de ingress) verbrak hem |
| `loggedIn` | Of er op deze verbinding ooit is ingelogd |
| `durationMs` | Hoe lang de verbinding open was, vanaf de upgrade |

Er staat niets in dat zegt wiens verbinding het was. `server` met code `1006` betekent
dat de server zelf afkapte: een ping bleef onbeantwoord, de client las niet wat hij
kreeg (dan gaat er `Live: connection cut` aan vooraf), of er ging een
`Live: websocket error` aan vooraf.

Hocuspocus schrijft in vijf gevallen zelf op de console, dus buiten pino en niet als
JSON. Twee daarvan laten de verbinding open, zodat een client er een regel per bericht
mee kan maken: een bericht van een type dat Hocuspocus niet kent, en een auth-bericht
zonder token op een verbinding die al is ingelogd. Die twee bereiken Hocuspocus niet. De
server laat ze stil vallen, ook voor het inloggen, en telt ze mee voor
`LIVE_MAX_MESSAGES_PER_MINUTE`.

De andere drie blijven:

- Een socket die voor het inloggen meer stuurt dan de wachtrij aankan. De regel noemt
  het id van de socket en het assessment-id.
- Een bericht waarvan het verwerken een fout geeft. De regel noemt de fout, en na het
  inloggen ook dezelfde twee ids.
- Een hook die een `Error` gooit. De hooks van deze module doen dat niet.

In de eerste twee sluit de verbinding, dus dat is één regel per verbinding. Een token of
een naam schrijft Hocuspocus er niet in. De fout van een onleesbaar aanwezigheidsbericht
kan wel een stukje herhalen van wat de client stuurde: Node zet rond de plek van de fout
tot ongeveer twintig tekens van de invoer in de melding, een regeleinde inbegrepen.

### Afsluiten

Vanaf `beginShutdown()` (SIGTERM) weigert de server nieuwe upgrades met 503. Bij
`app.close()` neemt hij geen getypte tekst meer aan en slaat hij op wat er wacht, in hooguit
vier seconden. De verbindingen zijn dan nog open, dus de tabbladen krijgen hun `stored`. Wat
ze daarna nog sturen, sturen ze opnieuw aan de volgende server. Dan sluit hij Hocuspocus,
met een termijn van twee seconden, en krijgt elke open verbinding sluitcode `1012`. Een
client die antwoordt is direct weg, een client die dat niet doet wordt na twee seconden
verbroken. Het afsluiten wacht dus nooit op een stille client, en ook niet op een login die
nog op de database wacht. Dit deel (`SHUTDOWN_DELAY`, vier seconden, twee keer twee
seconden, en hooguit vijf seconden voor de databasepool) duurt standaard hooguit 18 van de
30 seconden die Kubernetes geeft. Een gewoon verzoek dat bij SIGTERM nog loopt, telt daar
niet in mee.

### Meer dan één pod

Hocuspocus draait in elke pod apart en de pods weten niets van elkaar. Twee mensen die
op verschillende pods uitkomen, zien elkaar dus niet als aanwezig, en de grenzen
hierboven gelden per pod. Met één replica speelt dat alleen tijdens een rollout, en
dan sluit de oude pod zijn verbindingen en komen ze op de nieuwe weer bij elkaar. Wie
naar meer replica's wil, moet dit eerst oplossen.

Ook het signaal `changed` bereikt alleen de tabbladen op dezelfde pod. Tijdens een
rollout is de poll het vangnet: een tabblad op de andere pod, of een tabblad dat net
opnieuw verbindt, ziet de wijziging bij zijn volgende poll.

Voor [getypte tekst](#getypte-tekst) geldt hetzelfde. Elke pod geeft door aan zijn eigen
tabbladen en heeft zijn eigen wachtrij. Opslaan gaat onder de rij-lock van het assessment,
dus wat op twee pods tegelijk binnenkomt, komt allebei in het document. Een tabblad op de
andere pod haalt het op bij zijn volgende poll of wijziging.

### Meten hoe vaak de verbinding ontbreekt

`GET /api/v1/assessments/:assessmentId/sync` neemt de queryparameter `live` aan. De
frontend zet hem op elke poll zolang de schakelaar voor live samenwerken aan staat:
`live=connected` als het tabblad zijn live-verbinding heeft, `live=wanted` als het die
wil en niet heeft. Met de schakelaar uit stuurt de frontend de parameter niet, en ook
niet bij het eerste ophalen als een assessment opengaat. De backend leest de parameter
niet en het antwoord is hetzelfde. Er is geen teller in de backend. De parameter staat
in de URL, en die schrijft Fastify bij elk verzoek in de log (`incoming request`, veld
`req.url`). Wie in de verzamelde logs de polls met `live=wanted` en met
`live=connected` telt, weet hoe vaak een tabblad het zonder verbinding deed. Een tabblad
zonder verbinding pollt elke 10 seconden en een verbonden tabblad elke 30, plus een keer
na een signaal. Verzoeken tellen is dus nog geen tijd tellen. De logregel stond er voor
elk verzoek al, met het IP-adres erin. Nieuw is dat er bij een poll in staat of dat
tabblad op dat moment een live-verbinding had. `docs/gegevensverwerking.md` noemt dat.

## Rate limit: per gebruiker, anders per IP

De sleutel bepaalt zowel de emmer als het budget. Verifieert het bearer-token
(handtekening, issuer, `azp`, `exp`), dan telt het verzoek in een emmer van die ene
gebruiker, met `RATE_LIMIT_USER_MAX` als budget. Lukt dat niet - health-probes, docs,
een verlopen of ongeldig token - dan valt het terug op een emmer per IP-adres met
`RATE_LIMIT_MAX`.

Dat verifiëren gebeurt in de `keyGenerator`, dus op `onRequest`, ruim voordat
`requireAuth` als `preHandler` draait. Die volgorde is geen detail: een `sub` die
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

Met een live-verbinding wordt dat minder. Een verbonden tabblad pollt nog elke 30
seconden, dus **4 requests per minuut** zolang er niets gebeurt. Het signaal `changed`
haalt de volgende poll naar voren, maar nooit dichter dan 10 seconden op de vorige. Een
verbonden tabblad doet dus nooit meer requests dan een tabblad zonder verbinding. De
poll blijft het vangnet: zonder verbinding, of met `LIVE_ENABLED` uit, pollt een
tabblad elke 10 seconden zoals hierboven.

Een poll die een signaal naar voren haalt, wacht daarbovenop een willekeurige tijd
tussen 0 en 1 seconde, voor elke poll opnieuw getrokken. Eén opslag bereikt alle
tabbladen op het assessment in hetzelfde ogenblik. Zonder die spreiding vragen ze
allemaal tegelijk dezelfde gegevens op, en dat komt samen op een databasepool van 20
verbindingen. De gewone timer van een tabblad krijgt die wachttijd niet.

Wat dat oplevert, hangt af van hoe de collega werkt. De eerste wijziging na een rustig
moment is er binnen een seconde of twee. Slaat een collega aan één stuk door op, dan
volgt een tabblad dat ongeveer elke 10 seconden: dichter op de vorige poll komt de
volgende niet. Een signaal dat niet aankomt (de collega zit op een andere pod, of de
verbinding van het tabblad is al dood en het tabblad heeft dat nog niet gemerkt) laat
het aan de poll van 30 seconden.

Mislukt een poll, of laat het tabblad de opmerkingen uit het antwoord vallen omdat het
zelf op dat moment iets aan de opmerkingen veranderde, dan komt de volgende poll na 10
seconden, ook met een verbinding. Wat die poll miste, wordt niet opnieuw gemeld. Blijft
het mislukken, dan pollt het tabblad elke 10 seconden en staat de melding dat de
gegevens verouderd kunnen zijn er 20 seconden na de eerste mislukte poll, net als
zonder verbinding. Een verbonden tabblad waar niets gebeurt, merkt een storing van de
REST-API pas bij zijn eerstvolgende poll: tot 30 seconden later waar dat 10 was. De
tussentijden meet het tabblad in verstreken tijd, niet op de klok van het systeem, dus
een klok die wordt teruggezet houdt het pollen niet op.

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

- `POST /versions/_close`: 20 per minuut. Zie "De sluit-aanroep" bij
  [Afsluiten en de hash van een versie](#afsluiten-en-de-hash-van-een-versie).
- `GET /versions/:version`: 60 per minuut, voor elk verzoek aan die route, ook zonder
  `includeState` of `checkState`. Dat is ruim boven wat de versiegeschiedenis vraagt: één
  verzoek per versie waarvan iemand de details opent en één per herstel.

## Graceful shutdown in Kubernetes

De kubelet stuurt SIGTERM op hetzelfde moment dat de endpoint-controller de pod uit de
service haalt, en die twee planten zich onafhankelijk voort. Direct sluiten zou dus
requests weigeren die de ingress nog hierheen stuurt (502's bij elke deploy). De
volgorde is daarom: `/api/health` gaat meteen op **503** → `SHUTDOWN_DELAY` seconden
wachten → lopende requests afronden (`app.close()`) → DB-pool vrijgeven. Dat geheel moet
binnen `terminationGracePeriodSeconds` passen (default 30s). De Containerfile gebruikt
`exec node`, zodat node PID 1 is en SIGTERM ook echt ontvangt.
