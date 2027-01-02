# 0015: Live samenwerken via websockets en Yjs

Datum: 2026-12-22

## Status

Geaccepteerd

## Besluit

De samenwerkomgeving krijgt live samenwerken. Wie tegelijk in dezelfde vragenlijst werkt, ziet wie er nog meer is en ziet wijzigingen van collega's direct, ook binnen hetzelfde antwoord. Elk tabblad houdt daarvoor een websocket open naar de bestaande backend, op `wss://<host>/api/v1/live`. Yjs voegt de wijzigingen samen. Hocuspocus draait als module in de Fastify-backend en vervoert, bewaart en beschermt de documenten.

Dit herziet twee uitgangspunten uit [PDR 0008](0008-backend-in-typescript.md): "Geen streaming, geen websockets; sync is polling" en "de backend heeft geen enkele compile-time koppeling met de rest van de monorepo", met de toelichting die daar direct op volgt over het enige gedeelde artefact en een herimplementatie in een andere taal. De taalkeuze en de rest van PDR 0008 blijven staan.

## Achtergrond

Samenwerken werkt nu via opslaan en ophalen van het hele document. Een halve seconde na de laatste wijziging stuurt de browser het hele document naar de server. Elke tien seconden vraagt een tabblad of er iets nieuws is. Alleen als dat zo is, haalt het het hele document op. Wijzigden twee mensen verschillende velden, dan voegt de browser dat samen zonder iets te vragen. Staat de wijziging in de sectie die je open hebt, dan verschijnt eerst een melding met de knop "Bijwerken". Wijzigden ze hetzelfde veld, dan volgt een venster met de keuze "mijn of hun". Je ziet niet wie er nog meer in de vragenlijst zit.

Dat is genoeg voor om de beurt werken, niet voor samen aan één vragenlijst zitten. De samenwerkomgeving is er om een pre-scan, DPIA of IAMA met meerdere mensen in te vullen. Zitten die tegelijk in dezelfde vragenlijst, dan zijn tien seconden vertraging en een keuzevenster bij elk gedeeld antwoord een rem.

PDR 0008 beschreef de backend in augustus 2026 als dun en I/O-gebonden, zonder websockets. Websockets waren tot dan toe bewust buiten de deur gehouden vanwege de complexiteit. Op 22 december 2026 is besloten het nu wel te doen, met een plan dat de complexiteit in kleine, los te beoordelen stappen opdeelt.

## Overweging

- **Polling kan dit niet leveren.** Vaker pollen maakt de vertraging kleiner, maar voegt binnen één antwoord niets samen. Twee mensen in hetzelfde tekstveld houden de keuze "mijn of hun". Daarvoor is een gegevensmodel nodig dat tekst per teken samenvoegt.
- **Yjs is daarvoor de gangbare bouwsteen.** MIT-licentie, in gebruik sinds 2015 en breed toegepast, onder meer in Docs van La Suite numérique. Yjs heeft geen centrale volgorde nodig: wijzigingen komen in elke volgorde op hetzelfde uit. Dat maakt een verbroken verbinding en twee pods tijdens een uitrol veilig.
- **Hocuspocus als module, geen aparte dienst.** Het levert wat we anders zelf zouden bouwen: inloggen via het eerste bericht, alleen-lezen verbindingen, tokenverversing, vertraagd opslaan en netjes afsluiten. Als module in de bestaande backend gebruikt het dezelfde Keycloak-controle en dezelfde rolcontrole als de REST-API, en komt er geen nieuw onderdeel bij op het platform.
- **Het databasebudget blijft heel.** De grens uit `docs/deployment.md` is `pods × DB_POOL_MAX ≤ 20`. Een open websocket houdt geen databaseverbinding vast. Wat iemand typt, gaat meteen door naar collega's en wordt ongeveer elke seconde per vragenlijst in één transactie in PostgreSQL opgeslagen. "Opgeslagen" verschijnt pas als de database het heeft. Lukt opslaan niet binnen vier seconden, dan stuurt het tabblad de wijziging opnieuw.
- **Geen Redis nodig bij deze schaal.** Elke opslag leest eerst de opgeslagen toestand, voegt de eigen toestand erbij en schrijft het resultaat. Omdat Yjs in elke volgorde hetzelfde oplevert, is dat ook veilig als er tijdens een uitrol kort twee pods draaien.
- **Niemand wordt buitengesloten.** Netwerken van overheidsorganisaties houden websockets soms tegen. Wie geen websocket kan openen, krijgt dezelfde samenvoeging via gewone HTTPS-verzoeken, met enkele seconden vertraging.
- **De maat is bescheiden.** Het ontwerp gaat uit van twintig mensen tegelijk in één vragenlijst, met vijftig als bovengrens. Een indicatieve proef met Hocuspocus 4.11.0 (testomgeving, zonder database, dus geen meting van het platform) gaf voor twintig typende mensen in één vragenlijst 7 procent belasting van één processorkern.
- **De standaarden blijven staan.** De NL GOV API Design Rules gelden voor REST, en die routes blijven. Het websocketadres krijgt dezelfde versie in het pad. Het JSON-formaat van een assessment blijft het uitwisselformaat voor de database, de export en de API.

## Details

Wat het besluit concreet inhoudt:

- Yjs 13 en Hocuspocus 4 (`@hocuspocus/server` in de backend, `@hocuspocus/provider` in de frontend). Met hun afhankelijkheden zijn dat twaalf pakketten: elf met een MIT-licentie en één met 0BSD. Versies staan vast en Dependabot houdt ze bij.
- Elk assessment is één Yjs-document: een platte lijst van veldadressen, dezelfde adressen die `assessment_edits` al gebruikt. Open tekstvelden worden per teken samengevoegd. Bij korte velden en keuzes wint de laatste wijziging, zoals in een cel van een spreadsheet.
- De Yjs-toestand staat in PostgreSQL, naast `cached_state`. De JSON in `cached_state` wordt bij elke opslag meegeschreven, zodat REST, de export en de PDF blijven lezen wat ze nu lezen. De versiegeschiedenis blijft op de wijzigingsregels in `assessment_edits` draaien. De server leidt die regels voortaan af uit de wijzigingen in het document.
- Een nieuw pakket `packages/assessment-sync` bevat de vertaling tussen JSON en Yjs. Browser en server moeten exact dezelfde vertaling gebruiken. Dit is de eerste koppeling in de productiecode tussen de backend en de rest van de monorepo, en een bewuste uitzondering op wat PDR 0008 daarover vastlegde. Wie de backend ooit in een andere taal herschrijft, heeft daar ook een Yjs-implementatie nodig. Die bestaat voor Rust (Yrs), met koppelingen voor onder meer Python.
- De server vertrouwt de browser niet. Het token gaat in het eerste bericht en nooit in de URL. Alleen het eigen webadres mag verbinden. De server stelt de rol vast bij het verbinden en opnieuw bij elke tokenverversing. Wijzigt een eigenaar een rol of verwijdert hij een lid, dan past de backend de open verbindingen van die persoon direct aan. Wijzigingen van een kijker of commentator worden genegeerd. Elk gewijzigd veld wordt getoetst aan het schema en aan de afbeeldingsregels. De naam in de aanwezigheid komt van de server.
- Grenzen op verbindingen per pod, per persoon en per document en op de grootte van een bericht zijn omgevingsvariabelen met een veilige standaardwaarde. Er komt geen grens per IP-adres op ingelogde verbindingen, omdat rijksorganisaties met veel mensen vanaf een paar adressen komen.
- Er komt geen vlag om live samenwerken aan of uit te zetten. Het wordt gebouwd op de branch `feature/live-samenwerken` en gaat naar `main` als het af is. Vanaf die release is het de standaard. Een vlag zou twee manieren van opslaan naast elkaar in de code houden, terwijl alleen wij de samenwerkomgeving formeel hosten. Gaat er na de uitrol iets mis, dan gaan we terug naar de vorige release.
- De bouw begint met een proef op een preview-omgeving: een websocket met alleen inloggen en een hartslag. Die meet hoe lang een stille verbinding op het platform open blijft en wat er bij een uitrol gebeurt. Daarna volgen de verbinding met aanwezigheid, de ombouw van de opslag en als laatste het live typen.

Buiten dit besluit vallen de cursor van een collega in de tekst (dat is een verzoek aan het design system), een volledige offline-stand en het formulier zonder account, dat geen samenwerken kent. Hoe versies worden genummerd, afgesloten en van een hash voorzien is op dezelfde dag besloten, maar staat los van dit PDR: dat werk heeft geen websocket nodig.

Wanneer we deze keuze opnieuw wegen:

1. De proef laat zien dat websockets op het platform niet betrouwbaar open blijven, zodat de terugval de hoofdweg zou worden.
2. Er komen blijvend meer pods of veel meer gebruikers. Dan is een seinkanaal tussen pods de volgende stap (Hocuspocus heeft daarvoor een uitbreiding op Redis of Valkey), samen met de connection pooler die `docs/deployment.md` al noemt. Het document blijft hetzelfde Yjs-document, dus dat vraagt geen nieuwe omzetting van gegevens.
3. Yjs of Hocuspocus wordt niet meer onderhouden. Yjs heeft in de praktijk één hoofdonderhouder en Hocuspocus 4 bestaat sinds april 2026.
4. Het beheer verhuist naar een team met een andere taal, scenario 1 uit PDR 0008. Het gedeelde pakket weegt dan mee in die afweging. Scenario 3 uit PDR 0008 speelt hier niet: alleen de vertaling wordt gedeeld, niet de assessment-engine.

## Impact

### Gebruikers

Je ziet wie er in de vragenlijst zit en bij welke vraag. Wat een collega typt verschijnt direct, en twee mensen kunnen in hetzelfde antwoord typen zonder keuzevenster. Een vaste status zegt of alles is opgeslagen en of er verbinding is. Het venster "mijn of hun" komt alleen nog als jij en een collega hetzelfde keuzeveld of korte veld wijzigden terwijl jij geen verbinding had. Zonder websocket werk je gewoon mee, met enkele seconden vertraging.

### Ontwikkelteam

Er komt een tweede transportweg naast REST, een nieuwe module in de backend en een nieuw gedeeld pakket. De backendtests draaien met echte websocket-clients tegen de testdatabase, en een e2e-test met twee browsers hoort in CI. De dekkingsdrempel van 100 procent geldt ook hier. De backend-image moet het gedeelde pakket voortaan meebouwen. Er zijn meer afhankelijkheden om bij te houden.

### Platform en beheer

Geen nieuw onderdeel: geen Redis of Valkey, geen aparte samenwerkserver. Wel een migratie in dezelfde database, mogelijk meer geheugen voor de backend en mogelijk één regel in de CSP van de frontend. Bij een uitrol sluit de backend de verbindingen netjes af en verbinden de tabbladen opnieuw.

### Datamodel en privacy

De Yjs-toestand komt in de database te staan. `cached_state` en het JSON-formaat (`assessment-output.v2`) veranderen niet. Aanwezigheid is een nieuwe verwerking: een naam en een plek in de vragenlijst, zichtbaar voor leden van hetzelfde project en niet opgeslagen. Werk dat de server nog niet heeft bevestigd staat tijdelijk in de opslag van de browser. `docs/gegevensverwerking.md` en de privacyverklaring worden daarop bijgewerkt.

### Andere componenten

De schaalrisico's die PDR 0008 noemt blijven open: de in-memory caches en de rate limiting per pod. Daar komen de werkkopieën van open documenten in het geheugen bij. Het ontwerp hierboven vangt die werkkopieën op voor één pod met kort een tweede tijdens een uitrol.

## Alternatieven

### Bij polling blijven, met aanwezigheid erbij

Laten zien wie in welke vraag zit kan ook over de bestaande poll, en haalt een deel van de botsingen weg. Niet gekozen als eindpunt: de vertraging blijft en binnen één antwoord wordt niets samengevoegd.

### Een veld op slot zetten zodra iemand erin typt

Eenvoudiger te bouwen. Maar het is geen echt tegelijk werken, en een vergeten tabblad houdt een veld bezet. Een veld gaat daarom nooit op slot.

### Het Yjs-protocol zelf implementeren

Minder afhankelijkheden, maar meer eigen code voor inloggen, verversen, opslaan en afsluiten. Dat zijn precies de onderdelen waar een fout gevolgen heeft voor de veiligheid. Het lek bij OpenProject (CVE-2026-24772) zat in hun eigen code rond Hocuspocus, niet in Hocuspocus zelf. Hoe meer we zelf schrijven, hoe groter dat risico.

### Een aparte samenwerkserver

Docs draaide tot versie 6.0.0 op Hocuspocus en gebruikt sindsdien een aparte server van het Yjs-project (y/hub) met Valkey, een eigen databaseschema en een worker. Dat is gebouwd voor veel meer gebruikers dan de invulhulpen hebben. y/hub is bovendien AGPL of commercieel en noemt zichzelf bèta. Het kan later alsnog, zonder de gegevens om te zetten.

### De websocket verplicht stellen, zonder terugval

Minder code om te onderhouden. Maar wie achter een netwerk zit dat websockets tegenhoudt, kan dan niets meer opslaan.
