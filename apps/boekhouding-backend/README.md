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
| `VERSION_IDLE_MINUTES` | `15` | Minuten zonder opslag waarna een versie sluit. Geclampt op `[1, 1440]` (zie onder) |
| `VERSION_MAX_MINUTES` | `60` | Minuten na het openen waarna een versie sluit, ook als er nog gewerkt wordt. Nooit lager dan `VERSION_IDLE_MINUTES`, hoogstens `1440` |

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

De eerstvolgende opslag opent dan een nieuwe versie. In versie 1, de beginversie, komt
nooit een latere opslag terecht.

Een beschrijving sluit een versie zolang ze er staat. Wordt de beschrijving leeggemaakt,
dan kan een volgende opslag binnen de tijdsgrenzen weer in die versie terechtkomen. Dat
geldt ook voor een versie die door terugzetten is ontstaan.

De regel staat in één functie, `joinsRunningVersion` in `src/utils/versionSession.ts`.
PostgreSQL meet de stilte en de leeftijd zelf, met `now()` tegen `updated_at` en
`created_at` van de versie, en schrijft die tijdstempels ook zelf. De klok van de pod
speelt daardoor geen rol.

**Wie eraan werkte.** De auteurs van een versie zijn degene die haar opende en iedereen
van wie er een wijziging in staat (`assessment_edits.edited_by`). De versielijst geeft
hun namen als `authorNames`, met de opener vooraan. `GET /versions/:version/edits` geeft
per wijziging `editedByName`. De namen komen bij het opvragen uit `users.display_name`
en worden niet naar de geschiedenis gekopieerd.

Schrijven twee leden binnen dezelfde versie na elkaar in hetzelfde veld, dan toont het
overzicht alleen de waarde van vóór de versie en de laatste waarde. De tussenstap staat
nog in `assessment_edits`, maar is in het scherm niet te zien en niet terug te zetten.

**Wie het laatst wijzigde.** `assessment_instances.last_modified_by` wordt gezet in
dezelfde `UPDATE` die de revisieteller ophoogt. `/sync` leidt daar `lastModifiedBySelf`
uit af. De kolom zelf komt in geen enkel antwoord voor. Ze is leeg bij een assessment
dat sinds de invoering niet meer is opgeslagen. Dan geldt degene die de nieuwste versie
opende.

Tijdens een uitrol schrijft een pod van de vorige release de kolom niet, waardoor
`lastModifiedBySelf` even kan achterlopen. Dat kost hoogstens een overbodige ophaalactie.
De editor haalt de stand altijd op zodra de revisieteller hoger is dan wat het tabblad
heeft, wat `lastModifiedBySelf` ook zegt.

## Wijzigingsregels en herbouwen

**Opslaan zonder wijziging.** Een opslag zonder wijzigingsregels bewaart de inhoud die hij
meekrijgt en hoogt de revisieteller (`current_version`) niet op. Ook deze opslag toetst
`expectedVersion` en geeft een 409 als iemand intussen heeft opgeslagen.

**Een antwoord dat twee keer in de gegevens staat.** Een antwoord uit een rij kan op meer
dan één plek staan: in zijn rij en onder een losse sleutel (`2.1.1[0]`), of in de rijen
van twee groepen. De server leest dan de rij vóór de losse sleutel, en van twee groepen
de groep met de langste sleutel (bij gelijke lengte de laatste op alfabet). Bij opslaan
en aanmaken bewaart hij alleen die ene kopie en schrijft hij een logregel
`Assessment state held an answer more than once` (bij aanmaken
`Initial assessment state held an answer more than once`), met het aantal weggelaten
kopieën (`repeated`) en de plek van de eerste twintig (`places`), zonder het antwoord. Er
komt geen 400, want de versiegeschiedenis stuurt zo'n dubbel antwoord als iemand één
antwoord herstelt nadat een hele versie is hersteld. De wijzigingsregels lezen de
gegevens via één functie, `answersById` in `src/utils/answersById.ts`.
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

Geschiedenis van vóór deze release kan één antwoord in één opslag twee keer noemen: in de
rij die erbij kwam, en als losse sleutel die leeg werd. Het naspelen herkent de regels
van één opslag aan hun versie en hun tijdstip. Binnen één opslag haalt een sleutel die
leeg werd geen antwoord weg dat dezelfde opslag een waarde gaf.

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

De in-memory rate-limit is per pod: bij meerdere replica's is de effectieve limiet een
veelvoud van `RATE_LIMIT_MAX` respectievelijk `RATE_LIMIT_USER_MAX`.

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

## Graceful shutdown in Kubernetes

De kubelet stuurt SIGTERM op hetzelfde moment dat de endpoint-controller de pod uit de
service haalt, en die twee planten zich onafhankelijk voort. Direct sluiten zou dus
requests weigeren die de ingress nog hierheen stuurt (502's bij elke deploy). De
volgorde is daarom: `/api/health` gaat meteen op **503** → `SHUTDOWN_DELAY` seconden
wachten → lopende requests afronden (`app.close()`) → DB-pool vrijgeven. Dat geheel moet
binnen `terminationGracePeriodSeconds` passen (default 30s). De Containerfile gebruikt
`exec node`, zodat node PID 1 is en SIGTERM ook echt ontvangt.
