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
| `LIVE_ENABLED` | `false` | Zet de live-verbinding op `/api/v1/live` aan. Alleen de letterlijke waarde `true` telt (zie onder) |
| `LIVE_AUTH_TIMEOUT` | `10` | Seconden waarbinnen een nieuwe live-verbinding moet zijn ingelogd. Geclampt op `[1, 60]` |
| `LIVE_PING_INTERVAL` | `25` | Seconden tussen twee websocket-pings. Wie er een onbeantwoord laat, wordt bij de volgende verbroken. Geclampt op `[1, 30]` |
| `LIVE_HEARTBEAT_INTERVAL` | `20` | Seconden tussen twee `heartbeat`-signalen aan elke ingelogde verbinding. Geclampt op `[1, 25]` |
| `LIVE_MAX_MESSAGE_BYTES` | `65536` | Grootste bericht dat een client mag sturen. Geclampt op `[1, 1048576]` |
| `LIVE_MAX_MESSAGES_PER_MINUTE` | `600` | Berichten per minuut per verbinding, pings en pongs meegeteld. Geclampt op `[1, 100000]` |
| `LIVE_MAX_CONNECTIONS` | `500` | Open live-verbindingen **per pod**, ingelogd of niet. Geclampt op `[1, 10000]` |
| `LIVE_MAX_CONNECTIONS_PER_USER` | `10` | Ingelogde live-verbindingen per persoon, per pod. Geclampt op `[1, 1000]` |
| `LIVE_MAX_CONNECTIONS_PER_DOCUMENT` | `50` | Ingelogde live-verbindingen per assessment, per pod. Geclampt op `[1, 10000]` |
| `LIVE_MAX_UNAUTHENTICATED_PER_IP` | `50` | Live-verbindingen van één adres die tegelijk nog niet zijn ingelogd. Geclampt op `[1, 10000]` |
| `LIVE_MAX_CONNECTS_PER_IP` | `600` | Nieuwe live-verbindingen per minuut vanaf één adres. Geclampt op `[1, 100000]` |
| `LIVE_MAX_LOGINS_PER_USER` | `60` | Keren per minuut dat één account op een live-verbinding inlogt of een nieuw token aanbiedt. Geclampt op `[1, 10000]` |

Ongeldige/ontbrekende waarden vallen veilig terug op de default.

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

## Live-verbinding

Met `LIVE_ENABLED=true` luistert de backend op `/api/v1/live` naar websockets. Daarachter
draait Hocuspocus 4.11.0, ingebouwd in de backend zelf en achter onze eigen `ws`-server.
In deze fase gaat er over de lijn wie er in een assessment aanwezig is en waar
(aanwezigheid), plus een paar signalen van de server. De inhoud van een assessment gaat
nog niet over de lijn: opslaan blijft via REST lopen, en elke verbinding is alleen-lezen
voor het document, welke rol je ook hebt. Staat de vlag uit, dan hangt er niets aan de
server en is het pad een gewone 404. De REST-routes melden hun wijzigingen dan aan een
variant die niets doet (`liveDisabled`).

De code staat in `src/live/`: `liveServer.ts` (de verbinding, het inloggen, de grenzen
en het afsluiten), `presence.ts` (de regels voor aanwezigheid, zonder Hocuspocus erin)
en `limits.ts` (de tellers).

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
  direct na het inloggen, en opnieuw als de rol van die persoon verandert.
- `{"type":"heartbeat"}`: elke `LIVE_HEARTBEAT_INTERVAL` seconden naar elke ingelogde
  verbinding. De provider verbindt zelf opnieuw na 30 seconden zonder bericht, en een
  websocket-ping laat een browser niet aan de pagina zien.
- `{"type":"changed","revision":<n>}`: na een opslag die het assessment naar revisie
  `<n>` bracht (`currentVersion`). Een versie of één veld herstellen en een sectie
  afronden zijn ook zo'n opslag.
- `{"type":"changed"}`: na een wijziging in de opmerkingen. Dat is een opmerking of
  een antwoord plaatsen, bewerken, oplossen, heropenen of verwijderen.

`changed` zegt alleen dat er iets op te halen is. Er staat geen inhoud in en niet wie
het deed: het tabblad haalt de wijziging zelf op via REST, met zijn eigen rechten. De
server stuurt het signaal nadat de wijziging in de database staat, nooit vanuit een
transactie, naar elke verbinding op dat assessment in deze pod. Ook de tabbladen van
wie de wijziging deed krijgen het. De server weet niet uit welk tabblad een verzoek
kwam, en een tweede tabblad van dezelfde persoon moet ook bijwerken. Het signaal kan
eerder bij het tabblad zijn dan het antwoord op het REST-verzoek. Aan de revisie ziet
een tabblad of het die opslag al kent.

Er gaat geen signaal uit bij een opslag die geen nieuwe revisie geeft (er veranderde
geen antwoord, of alleen de naam), bij een beschrijving bij een versie en bij een
verzoek dat wordt geweigerd. Lukt het versturen niet, dan slaagt het verzoek toch en
staat er `Live: signal failed` in de log. Het tabblad vindt de wijziging dan bij zijn
volgende poll.

De server neemt in deze fase zelf geen stateless-berichten van clients aan: hij negeert
ze.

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

Dat werkt direct voor verbindingen op dezelfde pod als het REST-verzoek. Een verbinding
op een andere pod merkt het bij de eerstvolgende controle: als ze een nieuw token
krijgt (tokens van Keycloak leven standaard vijf minuten) of bij de controle die de
server elke vijf minuten zelf doet. De REST-routes vragen de database bij elk verzoek,
dus daar werkt het intrekken van toegang altijd direct.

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
| Berichten per minuut per verbinding (`LIVE_MAX_MESSAGES_PER_MINUTE`) | 600 | Gesloten met `1008` |
| Aanwezigheidsberichten per verbinding | 50 per 10 s | Het meerdere valt weg |
| Wat er klaarstaat voor een verbinding die niet leest | 256 kB | Afgekapt zonder sluitbericht |

**Een client die niet leest.** Wat de server stuurt en de client niet leest, wacht in
het geheugen van de pod. Staat er voor één verbinding meer dan 256 kB, dan kapt de
server haar bij het eerstvolgende bericht af, zonder sluitbericht: dat zou achteraan in
dezelfde rij komen. De ping vindt zo'n client niet, want die kan pongs blijven sturen.
Met 500 verbindingen is dat hooguit 128 MB per pod. De grens staat vast in
`liveServer.ts` (`MAX_SEND_BUFFER_BYTES`) en past bij wat er nu over de lijn gaat:
berichten van een paar honderd bytes, bij een document dat leeg is. Krijgen documenten
inhoud (fase 4), dan moet de grens ruim boven de grootste synchronisatie van een
document liggen. Anders kapt de server een gewone client af die een groot document
binnenhaalt.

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
| `1008` | `Ongeldig bericht` | Een bericht dat geen Hocuspocus-bericht is |
| `1008` | `Te veel berichten` | Meer dan `LIVE_MAX_MESSAGES_PER_MINUTE` |
| `1009` | | Een bericht groter dan `LIVE_MAX_MESSAGE_BYTES` (van de `ws`-bibliotheek) |
| `1002`, `1007` | | Van de `ws`-bibliotheek: een frame dat niet aan het protocol voldoet, of tekst die geen geldige UTF-8 is |
| `1011` | `Interne fout` | De database gaf een fout bij het inloggen of bij het opnieuw bepalen van de toegang. Alleen die ene verbinding sluit |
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
een intern id of iets van de aanwezigheid.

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
| `warn` | `Live: token not taken, too many logins for one account` | |
| `warn` | `Live: websocket error` | `error` en `code` van de `ws`-bibliotheek, bij `1002`, `1007` en `1009` |
| `warn` | `Live: Hocuspocus did not close in time` | Bij het afsluiten |
| `error` | `Live: login failed` | `error`, `cause` en `code`: de klassenaam van de fout, die van de oorzaak en de SQLSTATE. Nooit de fout zelf, want daarin staan de parameters van de query |
| `error` | `Live: access check failed` | Dezelfde velden |
| `error` | `Live: closing Hocuspocus failed` | Dezelfde velden |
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
`app.close()` sluit hij eerst Hocuspocus, met een termijn van twee seconden, en krijgt
daarna elke open verbinding sluitcode `1012`. Een client die antwoordt is direct weg,
een client die dat niet doet wordt na twee seconden verbroken. Het afsluiten wacht dus
nooit op een stille client, en ook niet op een login die nog op de database wacht. De
hele reeks (`SHUTDOWN_DELAY`, twee keer twee seconden, en hooguit vijf seconden voor de
databasepool) past ruim in de 30 seconden die Kubernetes geeft.

### Meer dan één pod

Hocuspocus draait in elke pod apart en de pods weten niets van elkaar. Twee mensen die
op verschillende pods uitkomen, zien elkaar dus niet als aanwezig, en de grenzen
hierboven gelden per pod. Met één replica speelt dat alleen tijdens een rollout, en
dan sluit de oude pod zijn verbindingen en komen ze op de nieuwe weer bij elkaar. Wie
naar meer replica's wil, moet dit eerst oplossen.

Ook het signaal `changed` bereikt alleen de tabbladen op dezelfde pod. Tijdens een
rollout is de poll het vangnet: een tabblad op de andere pod, of een tabblad dat net
opnieuw verbindt, ziet de wijziging bij zijn volgende poll.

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

## Graceful shutdown in Kubernetes

De kubelet stuurt SIGTERM op hetzelfde moment dat de endpoint-controller de pod uit de
service haalt, en die twee planten zich onafhankelijk voort. Direct sluiten zou dus
requests weigeren die de ingress nog hierheen stuurt (502's bij elke deploy). De
volgorde is daarom: `/api/health` gaat meteen op **503** → `SHUTDOWN_DELAY` seconden
wachten → lopende requests afronden (`app.close()`) → DB-pool vrijgeven. Dat geheel moet
binnen `terminationGracePeriodSeconds` passen (default 30s). De Containerfile gebruikt
`exec node`, zodat node PID 1 is en SIGTERM ook echt ontvangt.
