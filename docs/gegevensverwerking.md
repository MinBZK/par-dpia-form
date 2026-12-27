# Gegevensverwerking Invulhulpen

## Status

Dit document beschrijft welke persoonsgegevens Invulhulpen verwerkt. Het dient als input voor privacy-gerelateerde besluitvorming.

**Te bespreken met het team:**

- Bewaartermijnen en archivering (zie [Archivering](#archivering))
- E-mailnotificatie bij uitnodiging van nieuwe leden
- Pre-scan DPIA formaliseren als bijlage
- Soft delete i.p.v. permanent verwijderen (zie [Aanbevelingen](#aanbevelingen))
- Bewaartermijn configureerbaar maken per organisatie
- Export voor archivering (PDF/A, JSON) conform DUTO-eisen
- Bewaartermijnenbeleid documenteren (vereist door AP)

## Verwerkte persoonsgegevens

| Gegeven | Bron | Doel | Bewaartermijn |
|---------|------|------|---------------|
| E-mailadres | Keycloak (OIDC login) | Authenticatie, autorisatie, samenwerking | Zolang account actief is |
| Weergavenaam | Keycloak (OIDC login) | Identificatie in bewerkingsgeschiedenis | Zolang account actief is |
| OIDC Subject ID | Keycloak (OIDC login) | Koppeling met identity provider | Zolang account actief is |
| Registratietijdstip | Automatisch bij eerste login | Accountbeheer | Zolang account actief is |
| Projectlidmaatschap | Gebruikersinvoer (uitnodiging) | Rolgebaseerde toegangscontrole | Zolang project bestaat |
| Uitnodigings- en acceptatietijdstip | Automatisch bij uitnodiging/eerste login | Audit trail lidmaatschap | Zolang project bestaat |
| Bewerkingsgeschiedenis: wie welk antwoord wijzigde en wanneer. Bij een open vraag ook het tijdstip van de laatste wijziging. Schreven meerdere mensen samen aan dat antwoord, dan staan ze bij dezelfde wijziging, met wanneer ieder erbij kwam en hoeveel tekens er daarna verdwenen. Wie welk deel schreef of weghaalde, staat er dan niet bij | Automatisch bij opslaan | Audit trail, verantwoording | Zolang assessment bestaat |
| Reacties (commentaren) | Gebruikersinvoer | Samenwerking: opmerkingen bij vragen, met auteur, inhoud, oplosstatus en tijdstippen (zichtbaar voor projectleden) | Zolang assessment bestaat |
| Assessment-antwoorden | Gebruikersinvoer | Kernfunctionaliteit DPIA-proces | Zolang assessment bestaat |
| Document per assessment: een tweede kopie van de antwoorden. Namen en tijdstempels van wie ze invulde staan er niet in, behalve wat een meegenomen pre-scan-antwoord zelf draagt: wanneer het voor het laatst is gewijzigd en, als dat is vastgelegd, door wie. Alleen als dit per omgeving is aangezet | Automatisch bij opslaan | Voorbereiding op tegelijk werken in één invulhulp | Zolang assessment bestaat. Weggehaalde tekst verdwijnt bij de opslag die hem weghaalt, zolang het aan staat |
| Welke gebruiker onder welk nummer in dat document schrijft: intern gebruikers-id, het willekeurige nummer van een geopende pagina en het tijdstip van de eerste wijziging. Elk teken in het document draagt het nummer van de pagina waarin het is getypt. Zo is te herleiden wie welk stuk tekst typte, ook waar de bewerkingsgeschiedenis meerdere mensen bij dezelfde wijziging noemt. Dat kan elk projectlid, ook een lezer: die haalt het hele document op, en de bewerkingsgeschiedenis noemt bij de meeste wijzigingen één naam. Alleen als het document per omgeving leidend is gemaakt | Automatisch bij de eerste wijziging vanuit een geopende pagina | Voorkomen dat iemand op naam van een ander schrijft | Zolang het document bestaat: tot het assessment wordt verwijderd, of tot het document opnieuw wordt opgebouwd of leeggemaakt. Eerder als de gebruiker wordt verwijderd, maar dat kan alleen bij iemand zonder bewerkingen in een geschiedenis |
| Aanwezigheid bij live samenwerken (weergavenaam, intern gebruikers-id en plek in het assessment: soort assessment, stap en, voor wie antwoorden kan wijzigen, veld) | Automatisch, zolang een assessment open is en alleen als live samenwerken aan staat | Samenwerking: projectleden die hetzelfde assessment op dat moment open hebben, zien elkaars naam en plek | Niet opgeslagen en niet gelogd, zie [Live-verbinding (aanwezigheid)](#live-verbinding-aanwezigheid) |
| IP-adres en request-metadata | Automatisch (serverlogboeken) | Beveiliging, foutopsporing | Conform logrotatie-instellingen server |

## Rechtsgrond

**Gerechtvaardigd belang** ([artikel 6, lid 1, sub f AVG][avg-art6]).

Onderbouwing: De Pre-scan DPIA van deze applicatie wijst uit dat een volledige DPIA niet verplicht is, gezien:

- De beperkte schaal van de verwerking (alleen medewerkers die actief DPIA's uitvoeren)
- Het niet-gevoelige karakter van de verwerkte gegevens (e-mail, naam)
- Het gerechtvaardigd belang bij traceerbare samenwerking aan privacy-assessments

## Gegevenssynchronisatie

Bij elke authenticatie worden het e-mailadres en de weergavenaam uit Keycloak gesynchroniseerd met de lokale database. Als een gebruiker deze gegevens wijzigt in de identity provider, worden ze automatisch bijgewerkt bij de eerstvolgende login.

## Rate limiting

De API hanteert een limiet van 1000 verzoeken per minuut per ingelogde gebruiker (via `@fastify/rate-limit`). Voor het openen van het document van een assessment geldt een eigen limiet van 60 verzoeken per minuut per gebruiker. Haalt een browser op wat er in dat document veranderde, dan geldt daarvoor een limiet van 3000 verzoeken per minuut per gebruiker, en voor het schrijven in dat document een van 300. Verzoeken zonder geldig token tellen mee in een limiet van 100 verzoeken per minuut per IP-adres. Hiervoor worden de gebruikersidentificatie uit het token respectievelijk het IP-adres tijdelijk in het geheugen bijgehouden. Deze gegevens worden niet persistent opgeslagen.

## Serverlogs

Voor de beveiliging en het beheer van de dienst worden technische serverlogs vastgelegd:

- De **backend-API** logt per verzoek de methode, het opgevraagde pad, de HTTP-statuscode en het IP-adres van de aanvrager. De inhoud van formulierantwoorden, authenticatietokens en het `Authorization`-veld worden **niet** gelogd.
- Op het **ZAD-platform** (ingress) worden daarnaast toegangslogs bijgehouden.

**Doel:** het detecteren en onderzoeken van misbruik en beveiligingsincidenten, het waarborgen van beschikbaarheid en foutopsporing.

**Bewaartermijn:** de backend schrijft logs naar de standaarduitvoer (`stdout`), die door het ZAD-platform worden verzameld. De bewaartermijn volgt de logretentie van het platform; er worden geen logbestanden in de applicatiecontainer zelf bewaard.

Dit staat los van de inhoudelijke **auditlogging** van wijzigingen (de bewerkingsgeschiedenis in de `assessment_edits`-tabel), die hierboven onder "Verwerkte persoonsgegevens" valt.

## Live-verbinding (aanwezigheid)

Voor het live samenwerken kan de backend een websocket-verbinding aanbieden waarover projectleden zien wie er in een assessment aanwezig is en bij welke vraag. De verbinding staat achter een vlag die standaard uit staat, en staat op acceptatie en productie niet aan.

- **Wat er wordt verwerkt:** de weergavenaam en het interne gebruikers-id van wie verbonden is, en de plek in het assessment waar die persoon is (soort assessment, stap en het veld waar de cursor staat). Van wie de antwoorden alleen kan lezen, stuurt de browser geen veld, alleen de stap. Wordt iemands rol verlaagd terwijl het assessment open staat, dan stopt de browser met het veld zodra de server de nieuwe rol meldt: direct, of binnen vijf minuten als de verbinding via een andere pod loopt. De browser stuurt alleen de plek. Naam en id zet de backend erbij vanuit de ingelogde verbinding, zodat niemand zich voor een ander kan uitgeven. Antwoorden gaan alleen over deze verbinding als per omgeving ook is aangezet dat mensen samen in één antwoord typen, zie hieronder. Verandert er iets aan een assessment of aan de opmerkingen, dan krijgen de verbonden tabbladen daar een signaal van, zonder inhoud en zonder wie het deed.
- **Wat iemand typt:** staat samen typen aan, dan slaat het formulier op via het document van het assessment. Wat iemand met de rol bewerker of eigenaar typt of kiest, gaat dan over deze verbinding meteen naar de andere open tabbladen op hetzelfde assessment. Dat zijn tabbladen van projectleden, die deze antwoorden ook zonder deze verbinding mogen lezen. De naam van wie typt staat er niet bij, wel het nummer van de geopende pagina (zie de tabel hierboven). De server houdt de tekst alleen in het werkgeheugen tot ze in de database staat, meestal ongeveer een seconde en hooguit vier. Hij logt haar niet.
- **Waar aanwezigheid staat:** alleen in het werkgeheugen van de server en van de open browsers, zolang de verbinding open is. Ze wordt niet opgeslagen en niet gelogd. Wie het assessment sluit, verdwijnt bij de anderen. Wie het tabblad een minuut niet in beeld heeft, ook.
- **Wie het ziet:** wie op dat moment met hetzelfde assessment verbonden is. Verbinden kan alleen met een rol in het project, welke rol dan ook. Zij zien de naam en de plek. Het gebruikers-id gaat mee naar hun browser om twee tabbladen van één persoon als één persoon te tellen, en staat nergens op het scherm. Niemand ziet zichzelf.
- **Grenzen:** voor de grenzen op het aantal verbindingen houdt de server het IP-adres en de gebruikersidentificatie uit het token tijdelijk in het geheugen bij, net als bij de rate limiting.
- **Serverlogs:** elke verbinding die eindigt geeft één logregel met de sluitcode en de duur, zonder iets over de persoon. Weigert de server een verbinding om een grens per IP-adres, dan staat dat adres in de logregel, net als bij een gewoon verzoek. In de logregel van een gewoon verzoek, waar ook het IP-adres in staat, staat bij het periodieke ophalen bovendien of dat tabblad op dat moment een live-verbinding had (`?live=connected` of `?live=wanted` in het opgevraagde pad).

**Toegang die wordt ingetrokken.** Voor de REST-API werkt dat direct, omdat elk verzoek de database vraagt. Een open live-verbinding sluit direct als ze op dezelfde pod zit als het verzoek dat de toegang introk. Op een andere pod sluit ze bij de eerstvolgende controle, binnen vijf minuten. Wordt er op die pod in het assessment getypt, dan controleert de server de toegang van iedereen die verbonden is bij elke opslag, dus meestal binnen ongeveer een seconde.

## Nog niet opgeslagen antwoorden in het tabblad

Wat iemand in de samenwerkomgeving invult en nog niet op de server staat, bewaart de browser in de sessieopslag van dat tabblad, met het interne gebruikers-id erbij. Zo gaat het bij herladen of een verlopen sessie niet verloren. Slaat het formulier op via het document van het assessment, dan geldt dat ook voor:

- **Niet-opgeslagen antwoorden:** wat iemand invulde en wat niet in het assessment kon komen, bijvoorbeeld omdat een ander de rij verwijderde. Daar staat bij wat er bij die vraag was ingevuld toen het formulier voor het laatst open was, ook als iemand anders dat schreef. Het staat er tot de gebruiker het weghaalt.
- **Antwoorden om te controleren:** alleen bij welke vragen dat is, met het interne gebruikers-id.
- **De naam en het soort van het assessment:** zolang er nog iets van moet worden opgeslagen, zodat een andere pagina kan zeggen waar dat is.

Dit staat alleen in dat ene tabblad. Een ander tabblad en de server kennen het niet. Het verdwijnt als het tabblad dichtgaat of de gebruiker uitlogt. Logt daarna een ander in hetzelfde tabblad in, dan krijgt die het niet te zien.

## Ontvangers

Persoonsgegevens worden niet gedeeld met derden en niet doorgegeven aan landen buiten de Europese Economische Ruimte (EER). De gegevens zijn uitsluitend toegankelijk voor:

- Gebruikers die lid zijn van hetzelfde project
- Systeembeheerders

## Beveiligingsmaatregelen

- Versleutelde verbindingen (TLS)
- Authenticatie via SSO Rijk / RIG Keycloak (OpenID Connect)
- Rolgebaseerde toegangscontrole (eigenaar, bewerker, commentator, lezer)
- Veld-niveau auditlogging (bewerkingsgeschiedenis)
- Security headers via `@fastify/helmet` (CSP, X-Frame-Options, etc.)
- Rate limiting (1000 verzoeken per minuut per ingelogde gebruiker, 60 voor het openen van het document, 3000 voor het ophalen van wijzigingen erin, 300 voor het schrijven erin, 100 per IP voor overig verkeer)

## Geautomatiseerde besluitvorming

De applicatie maakt geen gebruik van geautomatiseerde besluitvorming of profilering.

## Aandachtspunt: uitnodiging van leden

Bij het toevoegen van een lid aan een project wordt het e-mailadres opgeslagen, ook als de persoon nog niet eerder heeft ingelogd (placeholder-account). De betrokkene ontvangt momenteel **geen notificatie** hiervan. Dit is een aandachtspunt voor verdere ontwikkeling — overweeg een uitnodigingsmail of een melding bij eerste login.

## Archivering

### Huidige situatie

Wanneer een project wordt verwijderd, worden alle bijbehorende gegevens permanent verwijderd (cascade delete). Er is geen archiveringsfunctionaliteit.

### Richtlijnen

#### Archiefwet

De **[Archiefwet 1995][archiefwet-1995]** (en de [nieuwe Archiefwet][archiefwet-nieuw], aangenomen door de Tweede Kamer februari 2025, in behandeling bij de Eerste Kamer) is van toepassing op alle overheidsorganen. DPIA-documenten zijn **bedrijfsvoeringsdocumenten** die vallen onder de selectielijst van het betreffende overheidsorgaan.

De nieuwe Archiefwet introduceert:
- **Archivering by design** — archiveringscapaciteit inbouwen vanaf het begin
- **Verkorte overbrengingstermijn** — van 20 naar 10 jaar (voor documenten aangemaakt na inwerkingtreding)
- **Risicogebaseerd informatiebeheer**

#### AVG en bewaartermijnen voor DPIA's

- **De AVG stelt geen expliciete bewaartermijn** voor DPIA-documenten, maar [artikel 35 lid 11 AVG][avg-art35] vereist dat een DPIA wordt herzien wanneer de verwerking verandert ([WP29 WP248 rev.01][wp248]: minimaal elke 3 jaar)
- **Accountability-beginsel** ([art. 5 lid 2][avg-art5], [art. 24 AVG][avg-art24]): de verwerkingsverantwoordelijke moet compliance kunnen aantonen, wat inhoudt dat DPIA-documentatie bewaard moet worden zolang de verwerking actief is
- **De [Autoriteit Persoonsgegevens][ap-dpia]** schrijft geen specifieke bewaartermijn voor, maar beoordeelt of de gekozen termijn redelijk en onderbouwd is
- **Praktijkrichtlijn**: bewaar DPIA's voor de duur van de verwerking + 7 jaar (verjaringstermijn voor bestuursrechtelijke handhaving AVG-overtredingen). Sommige selectielijsten classificeren beleidsmatige DPIA's als "blijvend bewaren"

#### DUTO-raamwerk (Duurzame Toegankelijkheid van Overheidsinformatie)

Het [DUTO-raamwerk][duto] schrijft voor dat overheidsinformatie vindbaar, beschikbaar, leesbaar, interpreteerbaar en betrouwbaar moet blijven gedurende de gehele bewaartermijn. Dit betekent:
- Opslag in open formaten (JSON, PDF/A)
- Voldoende metadata (maker, datum, context, classificatie)
- Onderscheid tussen actieve, semi-statische, gearchiveerde en vernietigde records

### Aanbevelingen

1. **Soft delete implementeren** — projecten en assessments markeren als "gearchiveerd" in plaats van permanent verwijderen, met vernietigingslogging
2. **Bewaartermijn configureerbaar maken** — per organisatie instelbaar op basis van eigen selectielijst
3. **Export voor archivering** — PDF/A- en JSON-export als archiefwaardig formaat aanbieden, in lijn met DUTO-eisen
4. **Automatische notificatie** — gebruikers waarschuwen wanneer de bewaartermijn nadert
5. **Bewaartermijnenbeleid documenteren** — de gekozen bewaartermijnen en onderbouwing vastleggen (vereist door AP)

[avg-art5]: https://eur-lex.europa.eu/legal-content/NL/TXT/HTML/?uri=CELEX:32016R0679 "AVG artikel 5 — Beginselen inzake verwerking van persoonsgegevens"
[avg-art6]: https://eur-lex.europa.eu/legal-content/NL/TXT/?uri=CELEX%3A32016R0679#d1e1883-1-1 "AVG artikel 6 — Rechtmatigheid van de verwerking"
[avg-art24]: https://eur-lex.europa.eu/legal-content/NL/TXT/HTML/?uri=CELEX:32016R0679 "AVG artikel 24 — Verantwoordelijkheid van de verwerkingsverantwoordelijke"
[avg-art35]: https://eur-lex.europa.eu/legal-content/NL/TXT/HTML/?uri=CELEX:32016R0679 "AVG artikel 35 — Gegevensbeschermingseffectbeoordeling"
[wp248]: https://ec.europa.eu/newsroom/article29/items/611236 "WP29 Guidelines on DPIA (WP248 rev.01, 4 oktober 2017)"
[ap-dpia]: https://www.autoriteitpersoonsgegevens.nl/en/themes/basic-gdpr/gdpr-in-practice/data-protection-impact-assessment-dpia "Autoriteit Persoonsgegevens — DPIA"
[archiefwet-1995]: https://wetten.overheid.nl/BWBR0007376/ "Archiefwet 1995 — wetten.overheid.nl"
[archiefwet-nieuw]: https://www.eerstekamer.nl/wetsvoorstel/35968_archiefwet_2026 "Archiefwet 2026 (35.968) — Eerste Kamer"
[duto]: https://www.nationaalarchief.nl/archiveren/kennisbank/duto-raamwerk "DUTO-raamwerk — Nationaal Archief"
