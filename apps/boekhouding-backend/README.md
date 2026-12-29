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

Ongeldige/ontbrekende waarden vallen veilig terug op de default.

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
de versiegeschiedenis kan zelf zo'n dubbel antwoord sturen: als iemand eerst een hele versie
herstelt en daarna één antwoord. In het log komt een regel met `held an answer more than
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
  vervangt.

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

## Graceful shutdown in Kubernetes

De kubelet stuurt SIGTERM op hetzelfde moment dat de endpoint-controller de pod uit de
service haalt, en die twee planten zich onafhankelijk voort. Direct sluiten zou dus
requests weigeren die de ingress nog hierheen stuurt (502's bij elke deploy). De
volgorde is daarom: `/api/health` gaat meteen op **503** → `SHUTDOWN_DELAY` seconden
wachten → lopende requests afronden (`app.close()`) → DB-pool vrijgeven. Dat geheel moet
binnen `terminationGracePeriodSeconds` passen (default 30s). De Containerfile gebruikt
`exec node`, zodat node PID 1 is en SIGTERM ook echt ontvangt.
