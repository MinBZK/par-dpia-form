# Changelog

Alle noemenswaardige wijzigingen aan dit project worden gedocumenteerd in dit
bestand. Het formaat is gebaseerd op
[Keep a Changelog](https://keepachangelog.com/nl/1.1.0/). Het project volgt
[Calendar Versioning](https://calver.org/) in de vorm `YYYY.M.D`
(bijvoorbeeld `2026.6.6`). Releases tot en met [0.1.3] (4 juni 2026) volgden
Semantic Versioning; daarna is het project overgestapt op Calendar Versioning.
De versie is sindsdien de datum, dus staat er geen datum meer naast; de oudere
SemVer-secties houden die wel.

Per release staan eerst de wijzigingen die voor gebruikers van de invulhulp
merkbaar zijn. Meer technische wijzigingen (zoals dependency-updates, CI en
build) staan kort onder "Onder de motorkap".

## [Unreleased]

### Toegevoegd

* Een export (PDF, Markdown of JSON) van een vragenlijst waar je met een
  account aan werkt, noemt nu de versie waaruit hij komt, bijvoorbeeld "versie
  12". In Markdown en JSON staat ook de hash van die versie. Exporteren sluit
  de lopende versie af, dus je volgende wijziging begint een nieuwe versie. Is
  er geen versie te noemen, bijvoorbeeld omdat de verbinding weg is, dan krijg
  je de export toch. Een melding zegt dan waarom er geen versienummer in staat.
  Je krijgt ook een melding als er antwoorden zijn op vragen die niet meer
  getoond worden: die bewaart de versie wel, maar ze staan niet in het bestand.
  Het formulier zonder account kent geen versies en exporteert zoals altijd.
* De versiegeschiedenis toont in de details van een versie het nummer met een
  korte hash. Klik je op die hash, dan zie je de volledige hash en kun je hem
  kopiëren. De hash is een kenmerk dat uit de inhoud is berekend: twee versies
  met precies dezelfde antwoorden hebben dezelfde hash. De versie die nog
  loopt, heeft het label "Lopend" en nog geen hash. Die volgt zodra de versie
  is afgesloten. Herstel je een oude versie, dan krijgt de nieuwe versie een
  nieuw nummer. De hash is die van de oude versie, zolang de vragenlijst
  intussen niet is vernieuwd en de geschiedenis van die versie compleet is.
  Versies die vóór deze release al een opvolger hadden, hebben geen hash. In
  hun details staat waarom. Je kunt voortaan elke versie uitklappen, ook de
  eerste.
* Bij een assessment met oudere geschiedenis kan in de details van een versie
  staan dat de geschiedenis van die versie niet helemaal compleet is. Je
  antwoorden zijn dan niet veranderd. Het zegt alleen dat je na het herstellen
  van die versie moet controleren of alle antwoorden kloppen. Je leest het ook
  in het venster waarin je het herstel bevestigt.
* Werk je met een account, dan zie je tijdens het invullen naast de titel of je
  antwoorden zijn opgeslagen, bijvoorbeeld "Opgeslagen om 14:32". Duurt opslaan
  langer dan een seconde, dan staat er "Wordt opgeslagen...". "Nog niet
  opgeslagen" betekent dat je zelf iets moet doen. Dat is zo als opslaan blijft
  mislukken, als je moet kiezen tussen jouw waarde en die van een collega, of
  als je bent uitgelogd terwijl er nog een wijziging wacht. Het staat er ook als
  het formulier niet kon worden geladen.
* Lukt opslaan in het formulier zonder account niet, bijvoorbeeld omdat de
  opslag van je browser vol is, dan staat er "Nog niet opgeslagen" en krijg je
  een melding met het advies om je antwoorden als PDF of JSON te exporteren.
  Eerder ging dat ongemerkt mis.

### Gewijzigd

* Een afgesloten versie blijft afgesloten. Geef je de nieuwste versie een
  beschrijving en haal je die later weer weg, dan komen nieuwe wijzigingen toch
  in een volgende versie. Eerder ging de versie dan weer open.
* Een versie waarvan de geschiedenis te groot is om op te bouwen, kun je niet
  herstellen. De versiegeschiedenis zegt dat dan. Ze zegt het ook als het
  opbouwen te lang duurde of als de server op dat moment te veel versies
  opbouwt, en dan lees je erbij dat je het later opnieuw kunt proberen. Een los
  antwoord uit een versie die te groot is of te lang duurde, kun je nog wel
  terugzetten.
* Een versie in de versiegeschiedenis is voortaan een werksessie, ook als je
  met collega's tegelijk werkt. Alles wat jullie opslaan komt in dezelfde
  versie, tot er een kwartier niets is opgeslagen. Werk je langer dan een uur
  door, dan begint daarna een nieuwe versie. Eerder begon er elk kwartier een
  nieuwe versie, en ook telkens als een collega na jou opsloeg.
* De versiegeschiedenis noemt bij een versie iedereen die eraan werkte, en bij
  elk gewijzigd antwoord wie het wijzigde. Werk je met meerdere mensen in
  dezelfde versie aan hetzelfde antwoord, dan zie je in de geschiedenis het
  antwoord van vóór die versie en het laatste antwoord. Wat er tussendoor
  stond, zie je niet.
* In de versiegeschiedenis staat het pijltje om een versie uit te klappen nu in
  dezelfde kolom als het nummer. Het label "Lopend" staat eronder. Alle tekst
  heeft de gewone grootte en het gewone lettertype.
* Op het voorblad van een PDF staat de datum nu op een eigen regel. Eerder brak
  de regel midden in de datum af.
* Verberg je met een antwoord een andere vraag, dan verdwijnt ook wat daar was
  ingevuld. Je krijgt eerst een venster dat laat zien welke antwoorden
  verdwijnen, en kunt dan nog annuleren. Kies je bij vraag 12 van de DPIA
  alsnog "Nee" en bevestig je dat, dan zijn de teksten die erbij hoorden weg en
  blijven alleen de lege rijen bewaard.
* Werk je met een account, dan kan een eigenaar zo'n verwijderd antwoord later
  herstellen vanuit de versiegeschiedenis. Kies daarna ook "Ja", want pas dan
  zie je het weer. Het standalone formulier heeft geen versiegeschiedenis. Daar
  is het antwoord na je bevestiging echt weg, en dat staat ook in het venster.
* Wat al verborgen was, blijft bewaard tot iemand de vraag erboven opnieuw
  beantwoordt.

### Opgelost

* Versienummers in de versiegeschiedenis lopen voortaan gewoon door: een nieuwe
  versie krijgt het eerstvolgende nummer en houdt dat, ook als je nog even
  doortypt. Eerder sprong het nummer bij elke opslag omhoog, waardoor een
  geschiedenis eruitzag als 1, 41, 42, 67. Bestaande versies houden het nummer
  dat ze hadden.
* De versiegeschiedenis noemt bij een oude waarde de versie waar die echt uit
  komt, ook in de omschrijving "Antwoord uit versie ... hersteld". Eerder stond
  daar het versienummer min één, en dat was bij een gat in de nummering een
  versie die niet bestaat. Omschrijvingen die al waren opgeslagen, houden hun
  tekst.
* Herstelde je één antwoord uit een rij nadat je een hele versie had hersteld,
  dan bleef soms het oude antwoord staan. Het herstelde antwoord komt nu in de
  rij en het oude verdwijnt.
* Klapte je in de versiegeschiedenis snel na elkaar twee versies uit, dan kon je
  bij de tweede de wijzigingen van de eerste zien. Je ziet nu altijd de
  wijzigingen van de versie die open is.
* Typ je terwijl de wijzigingen van een collega door een trage verbinding nog
  binnenkomen, dan draait een verouderde stand jouw tekst of die van je collega
  niet meer terug.
* De versiegeschiedenis toont nu ook tekst die binnen dezelfde versie is getypt
  en weer verdwenen, en rijen die daarin zijn toegevoegd en weer verwijderd.
  Een eigenaar kan ze daar herstellen.
* Lukt het maken van een PDF niet, bijvoorbeeld door een beschadigde
  afbeelding, dan krijg je daar nu een melding van. Eerder kwam er via
  "Download als PDF" geen bestand en ook geen melding.

### Onder de motorkap

* De API geeft het nummer van de nieuwste versie nu als eigen veld
  (`latestVersion`), naast `currentVersion`. Dat laatste is de teller waarmee
  gelijktijdig opslaan wordt bewaakt, en geen versienummer.
* De API geeft bij een versie `closedAt` en `contentHash`: wanneer de versie is
  afgesloten en de hash van haar inhoud. De server bewaart ook onder welke urn
  van de vragenlijst de hash is berekend (`contentUrn`), zodat een oude versie
  te controleren blijft als de vragenlijst is vernieuwd. De versielijst geeft
  daarnaast `running`: of een opslag van dit moment nog in die versie
  terechtkomt. Nieuw is `POST /api/v1/assessments/{id}/versions/_close`.
  Daarmee legt een client het afsluiten van de lopende versie vast. Stuurt hij
  inhoud mee, dan krijgt hij het versienummer alleen als de server daar
  dezelfde hash voor berekent als voor de versie. Voor die aanroep geldt een
  eigen limiet van 20 verzoeken per minuut per gebruiker. Vraag je een versie
  op met `checkState=true`, dan staat erbij of de geschiedenis dezelfde inhoud
  opbouwt als waar de hash bij hoort.
* Een assessment dat zonder inhoud wordt aangemaakt, begint voortaan met de urn
  van zijn vragenlijst. `POST /api/v1/projects/{id}/assessments` geeft die
  begintoestand terug in `cachedState`, waar eerder een leeg object stond.
* Een opslag met twee rijen met hetzelfde nummer in één herhaalbare groep wordt
  geweigerd. De editor las zulke rijen al als één rij en slaat ze zo op.
* Voeg je in de DPIA een gegevensverwerking toe, dan worden de lege rijen bij
  de vragen die daarop verdergaan meteen mee opgeslagen. Eerder gebeurde dat
  pas bij het volgende antwoord dat je gaf.
* De JSON-export kent twee nieuwe, optionele velden in `metadata`: `version` en
  `versionHash`. Een import neemt die niet over.
* Een opslag met de urn van een ander soort assessment, zoals de urn van een
  IAMA bij een DPIA, wordt geweigerd met een 400.
* De server controleert bij een opslag of de vastgelegde wijzigingen dezelfde
  inhoud opbouwen als wat hij opslaat, en meldt een verschil in het log. Een
  opslag die een antwoord zou wijzigen zonder vastgelegde wijziging, weigert
  hij met een 500. Er is geen invoer bekend waarbij dat gebeurt.
* De server weigert sleutels die langer zijn dan een vragenlijst ooit gebruikt.
  Een antwoordsleutel en het id van een afgeronde sectie hebben hooguit 32 delen
  en 256 tekens, en de urn hooguit 256 tekens. Een rijnummer heeft hooguit
  9 cijfers en geen voorloopnullen.
* Voor het opbouwen van een oude versie gelden grenzen: 400.000 wijzigingen,
  2.000 MiB aan antwoorden en 45 seconden. Daarboven krijgt een verzoek met
  `includeState=true` een 422.
* Per gebruiker bouwt de server één oude versie tegelijk op, en hooguit vier
  verzoeken wachten op hun beurt. Een verzoek daarboven krijgt een 429, en wie
  langer dan 10 seconden wacht een 503. Voor het lezen van één versie geldt een
  limiet van 60 verzoeken per minuut per gebruiker.
* Herstel je een versie of een antwoord uit oudere gegevens met twee rijen met
  hetzelfde nummer, dan voegt de versiegeschiedenis die rijen eerst samen,
  zoals de editor ze al las. Zo wordt het herstel niet geweigerd.
* Hoe lang een versie open blijft, is instelbaar met `VERSION_IDLE_MINUTES`
  (standaard 15) en `VERSION_MAX_MINUTES` (standaard 60). De database meet die
  tijd zelf, zodat een afwijkende klok op de server geen invloed heeft.
* Typ je door in één veld, dan legt de server dat vast als één wijziging in
  plaats van één per automatische opslag.
* Het besluit om live samenwerken te bouwen, met websockets en Yjs, staat in
  een nieuw Product Decision Record (PDR 0015). PDR 0008 verwijst ernaar.
* Voor het live samenwerken staat er een eerste proef klaar: een
  websocket-verbinding met alleen inloggen en een hartslag, en een meting
  daarvan op de statuspagina. Beide staan standaard uit, dus je merkt er nog
  niets van.
* Het interne pakket `packages/assessment-sync` vertaalt een vragenlijst naar een
  document waarin wijzigingen van meerdere mensen samenkomen, en weer terug.

## [2026.12.30]

### Let op

* **Heb je een DPIA van vóór deze release? Loop dan vraag 5 tot en met 13 na.**
  Extra rijen binnen een gegevensverwerking die uit beeld waren verdwenen, zijn
  terug, maar kunnen bij de verkeerde gegevensverwerking staan. In een eerder
  opgeslagen vragenlijst staat namelijk niet bij welke gegevensverwerking zo'n
  rij hoort.
* **Heb je een pre-scan met internationale doorgifte en cloudgebruik? Bekijk de
  uitkomst dan opnieuw.** Opslag of support buiten de EER telt nu zwaarder mee.
  Een pre-scan die eerder op "Niet verplicht" uitkwam, kan nu op "DPIA
  verplicht" uitkomen.
* **Herstel je een versie van vóór deze release? Controleer dan de eerste rij
  van elke herhaalbare groep.** Het eerste antwoord in die rij kan in oude
  versies ontbreken en verdwijnt dan bij het herstellen uit de vragenlijst. De
  versiegeschiedenis laat daarna zien wat er stond.

### Toegevoegd

* Ook als je geen eigenaar van een project bent, zie je via "Leden" bij de
  projectacties wie er lid is en met welke rol. Alleen eigenaren kunnen leden
  toevoegen, verwijderen en hun rol wijzigen.
* Geef je in de pre-scan aan dat er een cloudoplossing wordt gebruikt, dan wijst
  de invulhulp op het cloudbeleid, het contact met CIO en CTO en het
  cloudregister.
* "Over Invulhulpen" noemt een e-mailadres voor vragen en tips.

### Gewijzigd

#### Teksten in de pre-scan en DPIA

De achtergrond van deze teksten en van de nieuwe cloudmelding staat in
[PDR 0011](https://github.com/MinBZK/par-dpia-form/blob/main/docs/PDR/0011-DPIA-PreScan-aanpassingen-backlog-informatiemodel-en-invulhulpen.md).

* De pre-scan heeft versienummer 2.1, omdat vraagteksten en de berekening van de
  uitkomst zijn veranderd. Een pre-scan van versie 2.0 open en importeer je nog
  gewoon.
* De AP-lijst in de pre-scan vraagt nu welke van de genoemde gegevensverwerkingen
  gaan plaatsvinden, en de EDPB-lijst welke criteria van toepassing zijn. Eerder
  vroegen beide naar betrokkenen. Bij de EDPB-lijst staat ook hoe het aantal
  criteria de uitkomst bepaalt.
* De inleiding van de pre-scan noemt ook afspraken binnen je eigen organisatie
  over het uitvoeren van een DPIA. Er staat nu ook dat je de ingevulde gegevens
  kunt hergebruiken, bijvoorbeeld voor het verwerkingsregister, ook als er geen
  DPIA nodig is.
* Bij de grondslagvraag in de pre-scan staat dat een grondslag altijd nodig is en
  dat je bij twijfel contact opneemt met de privacyprofessional van je
  organisatie.
* Bij de vraag of het algoritme een hoog-risico AI-systeem is (pre-scan 6.1.2)
  verwijst de toelichting naar artikel 6, bijlage I en bijlage III van de
  AI-verordening, met links naar de officiële tekst.
* De resultaatpagina van de pre-scan adviseert om de resultaten te bespreken met
  de privacyprofessional van je organisatie, en zegt dat het advies nog kan
  veranderen als je overgeslagen vragen alsnog invult.
* In de DPIA heet het veld bij persoonsgegevens (vraag 2) nu "Bron
  persoonsgegevens" in plaats van "Bron betrokkenen", met de vraag of de
  persoonsgegevens via een derde partij zijn gekomen.

#### Overig

* Een klacht over de verwerking van je persoonsgegevens dien je volgens de
  privacyverklaring in bij CIO Rijk (privacy-ciorijk@minbzk.nl). Kom je er samen
  niet uit, dan kun je terecht bij de Functionaris gegevensbescherming van BZK.
  Bij de Autoriteit Persoonsgegevens kun je altijd direct een klacht indienen.
* Op de startpagina staat dat alleen het SSO-systeem van de Rijksoverheid is
  aangesloten.
* Laad je in het formulier zonder account een eerdere pre-scan, DPIA of IAMA in,
  dan staat daar nu dat je het PDF- of JSON-bestand gebruikt dat je in deze
  invulhulp hebt geëxporteerd.
* De formulieren "Nieuw project" en "Lid toevoegen" melden bij het veld zelf wat
  er mist: "Dit veld is verplicht.". Ook een projectnaam langer dan 200 tekens
  wordt daar meteen tegengehouden, in plaats van pas na het versturen.

### Opgelost

#### Rijen in de DPIA

* Extra rijen binnen een gegevensverwerking, zoals een tweede betrokken partij
  bij vraag 6, blijven staan als je de vragenlijst opnieuw opent. Ze verhuizen
  ook niet meer als je een gegevensverwerking toevoegt. Zie ook "Let op".
* Het verwerkingsdoeleinde bij een extra bewaartermijn (vraag 10) verdwijnt niet
  meer.
* Verwijder je een gegevensverwerking, dan verdwijnen ook de antwoorden die er
  bij andere vragen onder vielen, zoals de melding al zei.

#### Samenwerken en opslaan

* Voegt een collega een rij, actiepunt of afbeelding toe, dan verschijnt die ook
  bij jou, zelfs in het onderdeel dat je open hebt. Sla je daarna zelf iets op,
  dan verdwijnt die niet meer. Wat een collega verwijdert, komt niet meer leeg
  terug. Verwijderen jullie samen de laatste rijen, dan houd je een lege rij om
  in te vullen.
* Wat je typt terwijl de wijzigingen van een collega binnenkomen, gaat niet meer
  verloren. Kies je bij een bewerkingsconflict voor "Jouw waarde", dan blijft
  die staan, ook op een trage verbinding.
* Een tabblad dat achterloopt, zet de antwoorden van een collega niet meer
  ongemerkt terug naar een oudere stand.
* Lukt het ophalen van de wijzigingen van een collega niet, dan probeert het
  formulier het opnieuw. Blijft het mislukken, dan krijg je een melding. Eerder
  kon opslaan stilvallen zonder dat je het zag.
* Twee tabbladen kunnen elkaar niet meer aan de gang houden, waarbij ze meerdere
  keren per seconde bleven opslaan.
* Werd je uitgelogd met niet-opgeslagen wijzigingen, dan worden die direct na
  het inloggen opgeslagen. Heeft een collega intussen hetzelfde antwoord
  gewijzigd, dan kies je zelf welke waarde blijft.
* Bij het sluiten van een tabblad krijg je de waarschuwing voor niet-opgeslagen
  wijzigingen alleen nog als er echt iets niet is opgeslagen.

#### Starten en importeren

* Lukt importeren of opslaan niet doordat de verbinding wegvalt of de server
  niet reageert, dan zie je een Nederlandse uitleg in plaats van een technische
  melding zoals "Failed to fetch".
* Importeer je een bestand zonder antwoorden, dan krijg je daar een melding van.
  Eerder begon je ongemerkt met een leeg formulier.
* Importeer je een bestand met een afbeelding die niet wordt ondersteund, zoals
  een SVG, dan noemt de melding de vraag waar die afbeelding staat. Het formulier
  zonder account nam zo'n bestand eerder zonder melding over.
* Kies je bij het starten van een pre-scan, DPIA of IAMA een bestand en daarna
  toch een andere optie, dan wordt dat bestand vergeten. Eerder leek het veld
  leeg als je terugging naar importeren, maar werd het oude bestand toch
  gebruikt. Ook een foutmelding van de vorige optie verdwijnt als je wisselt.
* Het startvenster blijft open tot de nieuwe pre-scan, DPIA of IAMA is
  aangemaakt, ook als je op Escape drukt. Eerder sloot het, terwijl het formulier
  daarna toch openging.

#### Versiegeschiedenis

* Bij een toegevoegd of verwijderd actiepunt zie je de tekst, zoals "Actiepunt:
  Plan een gesprek met de FG", in plaats van technische namen als
  "lastEditedAt". Zet je een verwijderd actiepunt terug met "Herstel dit
  antwoord", dan komt het met zijn tekst terug en blijven je andere actiepunten
  staan. Draai je het toevoegen terug, dan gaat ook de tekst weg.
* Zet je een rij binnen een gegevensverwerking terug, dan komt die weer bij de
  goede gegevensverwerking. Is die verwijderd, dan krijg je daar een melding
  over.
* Het eerste antwoord in de eerste rij van een herhaalbare groep, zoals de
  eerste categorie persoonsgegevens, staat nu ook in de geschiedenis. Eerder
  ontbrak het, waardoor een collega het ongemerkt kon overschrijven en het bij
  het herstellen van een versie niet terugkwam. Zie ook "Let op".
* Een afbeelding komt alleen nog in de geschiedenis als je haar verandert.

#### Pre-scan en DPIA

* In de pre-scan telt internationale doorgifte weer zwaarder mee in de
  risicoscore als je een cloudoplossing gebruikt en de opslag of support buiten
  de EER plaatsvindt
  ([#281](https://github.com/MinBZK/par-dpia-form/issues/281)). Zie ook "Let op".
* De tussenresultaten van de pre-scan noemen bij "DPIA verplicht" nu ook een
  enkele keuze uit de EDPB-lijst. Die viel weg als de DPIA ook om een andere
  reden verplicht was, bijvoorbeeld door de AP-lijst.
* Begrippen die eindigen op een haakje, zoals "Privacy Impact Assessment (PIA)"
  en "Besluit (Awb)", tonen weer hun eigen definitie en toelichting. Eerder
  verscheen soms de definitie van een korter begrip.
* In het formulier zonder account neemt een nieuwe DPIA geen antwoorden meer over
  uit een pre-scan die je eerder in dezelfde sessie invulde. Wil je die
  meenemen, laad dan het geëxporteerde bestand in bij de start van de DPIA. Ook
  tussen DPIA en IAMA gaan geen antwoorden meer over.
* Upload je een pre-scan op de startpagina van de DPIA, dan neemt de DPIA de
  antwoorden weer zichtbaar over. Eerst kwamen ze ongezien in de DPIA terecht en
  stonden stappen op afgerond die je nog moest invullen. De startpagina van de
  pre-scan weigert nu een DPIA, en de samenwerkomgeving leest ook oudere
  pre-scan- en IAMA-bestanden in.
* De DPIA neemt alleen antwoorden over op vragen die in de pre-scan getoond
  worden, en wat al in je DPIA staat, blijft staan. Maak je een overgenomen
  antwoord leeg, dan blijft het leeg, ook in de export.
* Een DPIA die je begon met een oudere pre-scan, toont de gekozen opties als
  gewone tekst, zonder HTML-code eromheen.

#### Vragen die niet getoond worden

* Antwoorden op vragen die niet getoond worden, tellen niet meer mee. Ze laten
  geen andere vragen meer verschijnen (zoals 1.3.4 in het IAMA) en bepalen de
  uitkomst van de pre-scan niet meer. Kies je daar bij vraag 6 dat je toch geen
  algoritme gebruikt, dan vervalt ook het advies voor een IAMA.
* Ze staan ook niet meer in de JSON-export en in de gegevens die met de PDF
  meegaan. In je vragenlijst blijven ze bewaard: ze komen terug zodra de vraag
  weer getoond wordt. Na het importeren van een export zijn ze er niet meer.
* Kies je bij vraag 12 van de DPIA "Nee", dan verdwijnen alle rijen die je daar
  had toegevoegd uit beeld, niet alleen de eerste.

#### Exporteren

* De PDF toont de tekst zoals je die in het tekstveld zag. Vet, cursief en
  doorgehaalde tekst komen mee, een tabel of een lijst in een lijst valt niet
  meer weg, een ingesprongen regel wordt geen codeblok en een afvinklijstje
  houdt zijn vinkje.
* In de PDF en de Markdown van de DPIA staat nu ook je tekst bij "Inleiding"
  (vraag 0). In de Markdown staat ook "Vaststelling en ondertekening". Die
  antwoorden waren wel opgeslagen.

#### Overig

* Klik je op de tekst van een antwoord en beweegt je muis daarbij een klein
  stukje, dan wordt het antwoord nu vaker toch gekozen. Bij de keuze hoe je een
  nieuw assessment start, gaat er geen klik meer verloren. Bij antwoorden met een
  begrip in de tekst werkt het in Chrome en Edge, nog niet in Firefox.
* Dialogen tonen hun knoppen weer. Bij "Project verwijderen", "Assessment
  verwijderen" en "Versie herstellen" ontbraken ze helemaal, in andere dialogen
  soms de tweede knop, zoals "Annuleer". Dat kwam door het NLDD Design System en
  is opgelost met de update naar 0.35.1.
* Verwijder je een rij, dan noemt het venster dat om bevestiging vraagt de rij
  zelf, zoals "Actiepunt 2", in plaats van het hele onderdeel. Bij het IAMA staat
  eronder ook de juiste naam van het deel.
* Kies je in het formulier zonder account voor "Start nieuwe ..."
  of "Wis alle opgeslagen gegevens", dan zijn je oude antwoorden meteen weg.
  Eerder kwamen ze terug zolang je de pagina niet opnieuw laadde, ook voor wie
  na jou op een gedeelde computer verderging.

### Beveiliging

* Wat wordt bewaard als je wordt uitgelogd, hoort nu bij jou. Logt daarna
  iemand anders in hetzelfde tabblad in, dan wordt het niet meer onder diens
  naam opgeslagen.
* De versiegeschiedenis toont een tekst die op een datum lijkt altijd als
  gewone tekst, ook als er HTML-code in staat.
* De server controleert of je bent ingelogd voordat hij de inhoud van een
  verzoek leest.
* Het logboek van de server legt bij een mislukte databaseopdracht alleen de
  oorzaak vast, zonder ingevulde gegevens.

### Onder de motorkap

* Staat een antwoord uit een rij twee keer in wat wordt opgeslagen, in de rij
  en nog eens los ernaast, dan bewaart de server alleen het antwoord uit de
  rij. De versiegeschiedenis en het scherm lezen zo'n antwoord op dezelfde
  manier.
* Bij het opslaan blijven van een antwoord alleen de velden over die het
  uitvoerformaat kent.
* Werd een vraag een herhaalbare groep nadat hij al was beantwoord, of
  andersom, dan legt de versiegeschiedenis het oude antwoord nu vast.
* CI test meer: de browsertests (`tests/e2e`) draaien bij elke pull request
  tegen een volledige stack, en na elke build opent CI het standalone formulier
  in een browser.
* De tests en builds in CI draaien op dezelfde Node-versie (26) als productie.
  Een controle voorkomt dat die twee weer uit elkaar lopen.
* pnpm is bijgewerkt naar versie 12 en wordt in CI en in de containers
  geïnstalleerd vanuit een lockfile met een gecontroleerde hash. Dependabot
  houdt de versie bij. De licentielijst van gebruikte bibliotheken telt
  ontwikkelgereedschap (zoals Vite en TypeScript) niet meer mee.
* NLDD Design System 0.35.1 en TypeScript 6.0. Dependabot stelt
  TypeScript-updates weer voor, tot 7.0.
* Diverse dependency-updates (o.a. Vite 8.4.6, vue-router 5.7, Fastify 5.12.10,
  Playwright 1.66, marked 18.4.4, pyyaml 6.0.5, zad-actions 4.5.2).
* De Keycloak-realm voor ontwikkeling zet `email_verified` weer in het token,
  zodat inloggen op een vers opgezette stack werkt.
* De markdown-renderer van de verdwenen leesweergave is opgeruimd. De
  PDF-export verandert daar niet door.

## [2026.12.18]

### Gewijzigd

* Invulhulpen heeft een eigen tabbladpictogram: een document met een pen op
  het Rijksblauw, in plaats van het blauwe vlak van eerder.
* Een selectievakje staat weer op één lijn met de eerste regel van zijn label.
* De verwijzing naar art. 27 AI-verordening is weer een label ter grootte van
  zijn tekst, in plaats van een balk over de volle kolombreedte, en leest een
  maat groter.
* De hele interface is overgezet naar het NLDD Design System van de
  Nederlandse Digitale Dienst. De vormgeving is vernieuwd (Rijkshuisstijl
  blijft), met onder meer een inhoudsopgave die op smalle schermen inklapt,
  duidelijker statuslabels bij de pre-scan-uitkomst en toegankelijkere
  menu's en dialogen. Alle functionaliteit werkt zoals voorheen.
* Het exportmenu noemt onder de knop "Exporteer" alleen nog het formaat
  ("PDF", "JSON", "Markdown") in plaats van drie keer "Exporteer als ...".
* De melding dat Invulhulpen in ontwikkeling is, staat nu als smalle
  statusbalk boven aan het scherm in plaats van als blok in de pagina.
* De terugkoppeling naar het overzicht of het project staat nu als
  terugknop in de bovenbalk, niet meer als losse link in de pagina. De
  knop noemt de bestemming ("Projecten", "Assessment"), niet "Terug
  naar ...", zodat hij ook op een smal scherm past.
* Onder aan elke pagina staat een voettekst met de verwijzingen naar de
  privacyverklaring, de toegankelijkheidsverklaring en de uitleg.
* De interface volgt standaard de donker- of lichtstand van je apparaat.
  Wil je daarvan afwijken, dan kies je dat onder Weergave in het
  accountmenu. Die keuze wordt onthouden.
* Lopende tekst is groter en rustiger gezet, en tekstpagina's zoals de
  uitleg, de privacyverklaring en de toegankelijkheidsverklaring hebben
  een beperkte regelbreedte zodat ze prettiger lezen.
* Meldingen tijdens het samenwerken, zoals wijzigingen van anderen,
  verschijnen nu rechtsboven in beeld en op smalle schermen boven aan.
* Project- en assessmentkaarten zijn nu echte links: je kunt ze met het
  toetsenbord bereiken, ze krijgen een zichtbare focusring en je kunt ze
  met ctrl- of cmd-klik in een nieuw tabblad openen. Ze lichten niet meer
  op bij hover. De muisaanwijzer wijst de link aan.
* De inhoudsopgave heeft haar tijdlijn terug: elke stap is een bolletje,
  verbonden door een doorlopende lijn. Een afgeronde stap krijgt een vinkje,
  een stap waar je mee bezig bent een gevuld rondje met "Mee bezig" eronder, en
  de stap waar je nu bent licht op. Het hoofdstuknummer staat weer voor de
  titel. Staan er in een stap open opmerkingen, dan zie je dat aan een
  pictogram onder de titel.
* Open tekstvelden tonen de opmaak terwijl je typt: vet is vet, een kop is
  groter. De schakelaar tussen bewerken en lezen is daarmee overbodig en
  verdwenen. De tekst blijft gewoon markdown, dus de PDF-export verandert niet.
* De opmaaktekens zelf verdwijnen ook uit beeld: de `#` voor een kop en de
  sterretjes om vet staan er alleen nog op de regel waar je cursor staat, zodat
  je ze kunt bewerken. De rest van je antwoord leest als gewone tekst.
* Onder elk open tekstveld staat een balk met opmaakknoppen: kop of gewone
  tekst, vet, cursief, doorhalen, een opsomming of genummerde lijst, een citaat
  en een link. Markdown intypen blijft werken. Op een smal scherm schuiven de
  minst gebruikte knoppen naar een "..."-menu. In de Markdown-export komen de
  koppen uit een antwoord onder de kop van de vraag te staan.
* Opmerkingen lees en schrijf je bij de vraag zelf: de knop "Opmerking" onder
  een veld opent een kaartje met de opmerkingen van die vraag. Het
  opmerkingenpaneel naast het formulier, met alle opmerkingen per hoofdstuk,
  en de knop "Opmerkingen" in de titelbalk zijn daarmee verdwenen. Welke
  stappen open opmerkingen hebben, zie je in de inhoudsopgave. Het kaartje
  sluit je met Escape of met een klik ernaast. Wat je aan het schrijven was,
  staat er weer als je het kaartje van die vraag opnieuw opent.
* Staan er opmerkingen bij een vraag die niet getoond wordt, omdat een ander
  antwoord haar verbergt of omdat ze bij een verwijderd onderdeel hoorde, dan
  noemt een melding boven aan de stap die vragen. Een klik op de vraag opent
  haar opmerkingen.
* De knop "Opmerking" staat bij elke vraag op dezelfde plek: op een eigen regel
  onder het veld, altijd zichtbaar. Zijn er open opmerkingen, dan valt de knop
  op en staat het aantal erbij.
* Opgeloste opmerkingen vind je terug in het kaartje van de vraag, achter de
  schakelaar "Opgeloste opmerkingen". Daar kun je ze ook heropenen. Een vraag
  met alleen opgeloste opmerkingen laat dat op haar knop zien.
* De ledenlijst is een lijst geworden in plaats van een tabel: de naam
  staat boven het e-mailadres, de kolomkoppen zijn verdwenen en de rijen
  passen zich vanzelf aan smalle schermen aan.
* Bij een bewerkingsconflict kies je nu per vraag tussen twee duidelijk
  benoemde opties ("Jouw waarde" en "Andere waarde") in plaats van in een
  tabel met drie kolommen. Het venster is daardoor ook niet meer extra
  breed.
* De wijzigingen tussen twee versies staan nu per vraag als een paar
  "Was" en "Wordt", naast elkaar waar het past en onder elkaar waar het
  niet past, met een rood en een groen label en even hoge vlakken.
* In de ledenlijst staan de rolkeuzes onder elkaar uitgelijnd. De knop
  "Verwijderen" staat bij elk lid, maar is uitgeschakeld bij de laatste
  eigenaar, net als diens rolkeuze. Het formulier om iemand toe te voegen
  is niet langer zo breed als de pagina.
* De kolomkoppen in de versiegeschiedenis blijven staan tijdens het
  scrollen, en de regels staan iets dichter op elkaar.
* De drie puntjes van een actiemenu staan nu rechtop.
* "Leden beheren" staat bij de projectacties achter dezelfde drie puntjes
  als "Project verwijderen", in plaats van als losse knop ernaast.
* De inhoudsopgave is een echte lijst geworden: de hele regel licht op
  als je erover beweegt of hem met het toetsenbord bereikt, je loopt er
  met de pijltjestoetsen doorheen, de regels staan compacter en nog niet
  bezochte hoofdstukken hebben de gewone tekstkleur. Het bolletje geeft
  de status al aan.
* De inhoudsopgave heeft geen eigen schuifbalk meer maar scrollt mee met
  de pagina.
* In de inhoudsopgave blijft het hoofdstuknummer staan als een hoofdstuk is
  afgevinkt. De gevulde stip geeft aan dat het klaar is, zonder tweede vinkje.
* De toelichting onder een vraag staat in de gewone tekstkleur. Het is tekst
  die je moet lezen, geen bijschrift.
* De knop "Lezen" staat bij het tekstvak waar hij bij hoort, niet meer
  rechtsboven bij de vraag.
* De uitleg bij een begrip opent pas als je op het begrip klikt of tikt, of
  op Enter of de spatiebalk drukt, en niet meer zodra je er met de muis
  overheen gaat. Hij opent als kaartje bij het begrip, op een telefoon als
  paneel onderin, en sluit met Escape of een klik ernaast.
* De inhoudsopgave blijft in beeld terwijl je door een stap scrollt. Is ze
  langer dan het scherm, dan scrolt ze mee tot haar onderkant in beeld is en
  blijft ze daar staan, zonder eigen scrollbalk.
* Naam en beschrijving van een project wijzig je via het menu met de drie
  puntjes naast de titel, net als de naam van een assessment. De potloodjes
  en de losse knop "Beschrijving toevoegen" zijn weg. Bij het wijzigen staat
  er een label boven het veld en zijn Opslaan en Annuleer gewone knoppen.
* Elk menu met acties heeft dezelfde knop met drie puntjes.
* Selectievakjes en keuzerondjes staan weer op één lijn met hun label.
* De vragen staan op een vaste leesbreedte in plaats van de volle
  paginabreedte.
* Bij het standalone formulier staan "Begin nieuwe ..." en "Exporteer" in de
  bovenbalk, zodat de pagina zelf alleen nog inhoud bevat.
* De versie leest zonder de "v" van de tag: "2026.8.24" in plaats van
  "v2026.8.24".
* Een hoofdstuk waar je in bezig bent houdt zijn nummer in de inhoudsopgave.
  De kleur van de stip geeft aan dat je ermee bezig bent.
* De blokken op de startpagina van het standalone formulier staan verder uit
  elkaar.
* De tussenresultaten van de pre-scan hebben echte kopjes per assessment, meer
  ruimte boven dan onder een kopje, en geen extra lijnen meer in de kaart.
* Onder aan een stap staat "Markeer als voltooid" op zijn eigen regel boven de
  knoppen, op elke schermbreedte hetzelfde.
* De titelbalk van een assessment (naam, menu) lijnt uit met de
  inhoudsopgave en de vragen eronder, in plaats van met een eigen kolom.
* De toelichting onder een startkeuze leest in de gewone tekstkleur.
* De uitleg- en verklaringpagina's staan in het midden van het scherm, op een
  leesbare regelbreedte.
* De terugknop noemt de pagina waar je vandaan komt, in plaats van "Terug".
* Op de statuspagina is de uitkomst per onderdeel een gekleurd vlak in plaats
  van een klein labeltje, en het icoon voor de achterkant is een server.
* Elke pagina gebruikt dezelfde paginabreedte en marges van het design system,
  zodat koppen, kaarten en tekst overal op dezelfde lijn beginnen.
* De startpagina en de statuspagina staan weer op een leesbare breedte in
  plaats van schermbreed, en er zit minder lucht tussen de bovenbalk en de
  eerste inhoud.
* Tussen een paginakop en de kaarten eronder zit meer ruimte.
* De terugknop op een uitleg- of verklaringpagina brengt je terug naar de
  pagina waar je aan het werk was, ook als je eerst nog een andere uitlegpagina
  opende.
* Onder aan elke pagina staat nu ook wie de invulhulp uitgeeft.
* De datum onder de toegankelijkheidsverklaring leest als gewone (cursieve)
  tekst.
* Als je alleen mag lezen of alleen mag reageren, kun je nog steeds door
  de inhoudsopgave navigeren. Eerder lag de hele kolom vast.
* De vragen krijgen meer ruimte: de kolom is breder en de inhoudsopgave
  staat verder naar links.
* Bij het uploaden van een eerder bestand stond het label "Optioneel"
  midden in de vraagzin. Dat is weggehaald.
* Het e-mailadres bij "Lid toevoegen" wordt gecontroleerd voor het
  versturen, met de melding onder het veld in plaats van een
  browservenstertje.
* De hoofdnavigatie toont niet langer een knop "Projecten" naast de
  terugknop. Het logo brengt je naar het projectoverzicht.
* In de IAMA linkt vraag 4.2.1 nu rechtstreeks naar de eisen voor hoog-risico
  AI-systemen in de AI-verordening op EUR-Lex. De link naar de Beslishulp
  AI-verordening gaat naar de nieuwe plek op algoritmes.overheid.nl.

### Opgelost

* Wie alleen mag lezen of becommentariëren, hoort met een schermlezer nu ook
  de antwoorden. De velden stonden helemaal op slot, waardoor een
  schermlezer alleen de vragen voorlas. Nu zijn ze alleen-lezen en kun je de
  tekst selecteren en kopiëren. Het formulier wordt voor hen ook niet meer
  lichter weergegeven, zodat tekst en links goed leesbaar blijven.
* Na "Volgende stap", "Vorige stap" of een klik in de inhoudsopgave staat de
  focus op de kop van de nieuwe stap, zodat een schermlezer meldt waar je
  bent. Op een smal scherm sluit de inhoudsopgave daarbij vanzelf. Ook na het
  wisselen van pagina begint de focus bij de inhoud.
* Elke pagina heeft een eigen titel in het tabblad, zoals "Projecten -
  Invulhulpen" of de naam van het assessment.
* De koppen volgen een vaste volgorde: één hoofdkop per pagina en geen
  overgeslagen niveaus.
* De naam en beschrijving van een project of assessment worden weer gewoon
  voorgelezen. Bewerken doe je via het menu met de drie puntjes ernaast.
* Selectievakjes worden samen met hun vraag voorgelezen, en de toelichting
  onder een vraag hoort nu bij het veld. Klikken op de tekst van een optie
  vinkt die aan.
* Een opmerking verwijderen vraagt eerst om bevestiging.
* Na oplossen, heropenen, reageren of verwijderen in het kaartje met
  opmerkingen blijft de focus in het kaartje, en een schermlezer meldt wat
  er gebeurd is.
* De knoppen voor opmerkingen noemen de vraag waar ze bij horen.
* De ledenlijst past op een smal scherm: rol en verwijderen staan dan in een
  menu. Een andere rol kiezen sla je op met "Opslaan", en de lijst zegt
  waarom de enige eigenaar niet te wijzigen is. Verlaat je de pagina met een
  rol die nog niet is opgeslagen, dan vraagt de pagina of je dat zeker weet.
* De versiegeschiedenis wordt als tabel voorgelezen, en meldt het als laden
  mislukt.
* In het conflictvenster wordt bij elke keuze de waarde voorgelezen.
* Links die in een nieuw tabblad openen, zeggen dat ook. De link "hier" in de
  inleiding van de DPIA heeft een beschrijvende tekst, en twee links in IAMA
  vraag 4.2.2 die niets deden zijn weg.
* De alt-tekst van de risicomatrix beschrijft nu de matrix. De toelichting
  erbij staat als gewone tekst boven de afbeelding.
* De zelfstandige invulhulp is als Nederlandstalig gemarkeerd en heeft een
  link om de navigatie over te slaan.
* Een mislukte export of een mislukt opgeslagen naam wordt gemeld.
* Op een smal scherm klapte de inhoudsopgave weg zonder knop om haar terug te
  halen: je kon dan niet meer tussen de stappen navigeren. Er staat nu een
  knop "Stappen" die haar opent. Wordt de balk te smal, dan schuift "Stappen"
  mee het menu achter de drie puntjes in, bij de andere assessmentacties.
* Op smalle schermen kon de pagina horizontaal meeschuiven. Dat is
  verholpen, tot en met een schermbreedte van 320 pixels.
* Wie een assessment alleen mag lezen of becommentariëren, kon de
  toelichting bij een begrip niet meer openen en de knoppen onder de vragen
  niet gebruiken. Alleen de invoervelden staan nu op slot.
* De inhoudsopgave had een eigen, onzichtbare schuifbalk waardoor de laatste
  hoofdstukken buiten beeld bleven. Hij schuift nu gewoon met de pagina mee.
* Bij de pre-scan verschoof de pagina zijwaarts bij elke volgende stap: korte
  stappen passen op het scherm en lange niet, waardoor de schuifbalk steeds
  verscheen en verdween. De ruimte voor de schuifbalk blijft nu gereserveerd,
  zodat de vragen en de inhoudsopgave op hun plek blijven staan.

* Een melding na een eerdere, zoals "Opslaan lukt even niet" of "Bijwerken"
  na een wijziging van een collega, verschijnt weer. Na de eerste melding
  kwam de volgende niet meer in beeld, en las een schermlezer hem ook niet
  voor.
* Een datum die niet bestaat of niet te lezen is, zoals 31-02-2027, maakt het
  antwoord niet meer stilletjes leeg. Het veld wordt rood met de uitleg "Een
  geldige datum zoals 31-12-2026." en het vorige antwoord blijft bewaard.
* "(opent in nieuw tabblad)" staat niet meer in de PDF- en Markdown-export.
  Die tekst is bedoeld voor schermlezers bij een link op het scherm.
* Het zelfstandige formulier op /zonder-account/ toont het versienummer
  zonder "v", net als de download en de statuspagina.
* In de uitkomst van de pre-scan sluiten de redenen onder "Een ... wordt
  aanbevolen omdat:" weer aan op die kop. Bij het IAMA stond er een regel die
  het advies herhaalde in plaats van een reden te geven
  ([#323](https://github.com/MinBZK/par-dpia-form/issues/323)).
* In de IAMA verwijst vraag 4.2.1 over hoog-risico AI-systemen nu naar de
  eisen in hoofdstuk III, afdeling 2 van de AI-verordening. Er stond hoofdstuk
  2, maar dat gaat over verboden AI-praktijken
  ([#635](https://github.com/MinBZK/par-dpia-form/issues/635)).

### Beveiliging

* Onderliggende pakketten bijgewerkt waarvoor beveiligingsmeldingen openstonden
  (pyasn1, fast-uri, glob, minimatch). Voor wie de invulhulp gebruikt verandert
  er niets.

### Onder de motorkap

* Een bron bij een vraag moet een beschrijving hebben: die is de alt-tekst van
  een bronafbeelding. Een bron zonder beschrijving wordt nu bij de
  bronvalidatie afgekeurd
  ([#555](https://github.com/MinBZK/par-dpia-form/issues/555)).
* `@nldd/design-system` van 0.8.83 naar 0.33.0. De hernoemingen onderweg zijn
  meegenomen: `variant` heet `appearance`, `nldd-app-view` heet `nldd-shell`,
  `nldd-timeline-track-cell` heet `nldd-step-cell`, foutmeldingen lopen via
  `nldd-validation-list`, en de `--components-*`-variabelen waarmee we
  componenten bijstuurden bestaan niet meer. Sinds 0.32.0 zijn hoeken
  vierkant. Het open-tekstveld en de afbeeldingsdropzone volgen nu de tokens
  voor hun rand, zodat ze meegaan. Begrippen in de vragen zijn
  `nldd-term`s. De eigen hover-uitleg met zijn plaatsingsscript is weg.
  De titels van project en assessment zijn `nldd-title`s met hun acties in
  het `end`-slot. De eigen kop-CSS en een rij overrides in `app.css` zijn
  daarmee weg, en de inhoudsopgave gebruikt weer het sticky gedrag van
  `nldd-sidebar-section`.
* Dependencies bijgewerkt, waaronder Vue, Vite, vitest, marked en DOMPurify
  (beveiligingsfix). De CSP-hashes van het zelfstandige formulier worden weer
  ná het inlinen berekend.
* De RVO component library (`@nl-rvo/*`) is volledig vervangen door
  `@nldd/design-system` (Lit web components). De styling gebruikt nu de
  NLDD design-tokens. De Trusted-Types-CSP staat de `lit-html`-policy toe.
  Het standalone single-file formulier is hierdoor fors kleiner (de losse
  RVO-CSS met fonts en iconenset verviel).
* Het formulier "Nieuw project" gebruikt nu `nldd-form` voor zijn
  velduitlijning in plaats van eigen marges, zodat het ritme meebeweegt met
  het design system.
* Een opmerking kan bij een stuk tekst in een open tekstveld horen, met een
  markering in de tekst. Dat staat uit, want het tekstbereik wordt nog alleen
  in de browser van de schrijver bewaard. Wie het wil proberen, bouwt de
  frontend met `VITE_COMMENT_ANCHORS=true`. Staat het uit, dan ruimt de app
  eerder bewaarde tekstbereiken op, net als bij uitloggen.
* De valkuilen van het design system die de NLDD-plugin niet dekt, staan nu
  in `.claude/rules/nldd-integration.md` (namen verifiëren tegen het
  package, foutmeldingen koppelen, eigen CSS verantwoorden).

* Meldingen gaan via `NLDDNotification.show()` (composable
  `useNotification`) in plaats van een `nldd-notification` in de template.
  De end-to-end-test van de sync-meldingen dekt nu twee meldingen na elkaar
  en opent een stap met invoervelden.
* `.npm-cache/` staat in `.gitignore`. De twee meegecommitte cachebestanden
  zijn weg.

## [2026.11.25]

### Toegevoegd

* Een geüploade afbeelding kan je nu ook verwijderen, niet alleen vervangen.
  Bij meerdere afbeeldingen in één groep blijft de knop per afbeelding zoals
  die was.
* In de IAMA kan je bij vraag 2.2B.4 (dataminimalisatie) en vraag 3.1.1 (het
  proces rond het algoritme) optioneel afbeeldingen toevoegen, zoals een
  procesplaat.
* In de IAMA staat onder vraag 1.3.1 en 1.3.2 een optioneel veld om je keuze
  toe te lichten ([#567](https://github.com/MinBZK/par-dpia-form/issues/567)).

### Beveiliging

* Bekende kwetsbaarheden in onderdelen van de server en de invulhulp zijn
  verholpen door die onderdelen bij te werken (onder meer Fastify, dat
  kwetsbaar was voor het omzeilen van aanmelding en validatie).

### Opgelost

* Open je na een assessment een tweede assessment van hetzelfde soort zonder de
  pagina te herladen, dan worden de antwoorden van de eerste niet langer
  overschreven met die van de tweede. Dit kon de antwoorden van een assessment
  ongemerkt wissen. Een eerdere versie is via de versiegeschiedenis terug te
  zetten.
* Heb je een assessment met hetzelfde account in twee tabbladen of op twee
  apparaten open, dan overschrijft een wijziging in het ene tabblad niet langer
  het werk uit het andere.
* Werk je tegelijk met een collega in een assessment, dan wordt je eigen
  wijziging weer opgeslagen nadat die van je collega is overgenomen. Dat gold
  ook voor een keuze voor je eigen versie in het conflictvenster. Zo'n
  wijziging bleef liggen tot je opnieuw iets aanpaste, en ging verloren als je
  het venster eerder sloot.
* Een wijziging die je vlak voor het wisselen van sectie of het verlaten van
  het assessment maakt, wordt nu direct opgeslagen. Typte je binnen een halve
  seconde voor zo'n klik, dan bleef die wijziging liggen of ging ze verloren.
* De pre-scan weegt de vragen over categorieën betrokkenen en basisregistraties
  weer mee in de risicoscore. Die telden voor nul, ongeacht de aangevinkte
  antwoorden; een pre-scan kan nu op "DPIA verplicht" uitkomen waar eerder geen
  verplichting volgde.
* De PDF- en Markdown-export van de IAMA tonen bij de inleiding, de
  instructies en de inhoudsoverzichten per deel weer de tekst van dat onderdeel.
  Daar stond "Vraag is niet ingevuld", terwijl er geen vraag te beantwoorden
  valt ([#560](https://github.com/MinBZK/par-dpia-form/issues/560)).
* De titelpagina van de PDF noemt de invulhulpen voor pre-scan, DPIA en IAMA,
  in plaats van de oude naam "DPIA Rapportagemodel Editor".

### Onder de motorkap

* Een editor slaat alleen nog op zolang de gegevens in beeld bij zijn eigen
  assessment horen. Dat is een extra vangnet tegen het overschrijven van een
  ander assessment.
* De boekhouding-frontend doorstaat de volledige type-check weer. Achttien
  typefouten in de opslaglogica en de versiegeschiedenis zijn opgelost, zonder
  gedragsverandering.

## [2026.8.25]

### Gewijzigd

* De invulhulp laadt sneller bij een tweede bezoek. Afbeeldingen, pictogrammen
  en lettertypen worden nu net zo lang bewaard als scripts en stijlen, in plaats
  van bij elk bezoek opnieuw te worden gecontroleerd. Een nieuwe versie komt nog
  steeds meteen door.

### Opgelost

* Een IAMA bewaart weer alle antwoorden. Vanaf stap 2 gingen antwoorden
  verloren bij het opnieuw openen, en een geëxporteerd IAMA-bestand werd
  geweigerd met "ongeldige veldnamen". De oorzaak zat in de controle op
  veldnamen, die alleen cijfers toestond, terwijl het IAMA vraagnummers als
  "2.2A.1" en "5.A.grp-gediend" gebruikt.

### Beveiliging

* De invulhulp stuurt nu ook `X-Permitted-Cross-Domain-Policies: none` mee, zodat
  oudere browserplug-ins geen eigen regels kunnen aannemen over het ophalen van
  gegevens van het domein.
* De browser wordt gevraagd de invulhulp apart te houden van andere applicaties
  op rijksapp.nl. Een handvol browserfuncties waarmee pagina's binnen hetzelfde
  domein onderling gegevens kunnen uitwisselen, werkt daardoor niet meer voor de
  invulhulp.

### Onder de motorkap

* Twee guards in CI houden de beveiligingsinstellingen op hun plek: de build
  valt om als nginx ooit weer door de Alpine-variant wordt vervangen, en een
  check bewaakt dat de security-headers van de website en de API niet
  ongemerkt uit elkaar lopen.
* De frontend-container start zonder foutmelding over een logbestand dat niet
  geschreven kan worden. Bij het bijwerken van beveiligingspatches werd nginx
  zelf vervangen door de Alpine-variant, die bij het opstarten een ander,
  onbereikbaar logpad probeerde te openen.

## [2026.8.24]

### Toegevoegd

* Op de startpagina van het standalone formulier staat nu "Wis alle opgeslagen
  gegevens". Die verschijnt zodra er iets in je browser is opgeslagen en noemt
  om welke invulhulpen het gaat.

### Gewijzigd

* Lange lijsten laden in delen, met een "Meer laden"-knop. Projecten, leden,
  assessments, versiegeschiedenis en opmerkingdiscussies blijven zo ook bij
  duizenden regels vlot.
* De invulhulp laadt sneller op een trage verbinding: pagina's, scripts en
  antwoorden gaan gecomprimeerd over de lijn.
* Een eerdere versie terugkijken gaat merkbaar sneller, doordat een al
  opgebouwde versie wordt hergebruikt.
* Afbeeldingen mogen nu tot 2400 bij 1800 groot zijn, in plaats van 1200 bij
  900. Grote diagrammen worden dus minder verkleind en blijven scherp in de
  PDF; kleinere afbeeldingen houden hun eigen formaat.
* "Begin nieuwe..." vraagt eerst om bevestiging en noemt hoeveel antwoorden je
  kwijtraakt. Die knop wiste eerder alles in één klik.
* Is een assessment te groot om op te slaan, dan noemt de melding de
  vermoedelijke oorzaak in plaats van een technische foutcode.
* `SUPPORT.md` beschrijft per soort vraag waar je terechtkunt. Alle
  contactadressen wijzen nu naar één rol-mailbox (digigilde@rijksoverheid.nl),
  ook die in de privacyverklaring en de toegankelijkheidsverklaring.
* De IAMA-tekst benoemt samenwerking nadrukkelijker.

### Opgelost

* Verliet je een DPIA precies toen een collega iets opsloeg, dan kon die
  stilletjes zijn overgenomen pre-scan-antwoorden kwijtraken, ook na opnieuw
  laden. Een assessment dat je hebt verlaten slaat nu niets meer op; wat je
  vlak voor je vertrek wijzigde gaat daarmee verloren en kun je opnieuw
  invullen.
* Verwijderde je de eerste van twee herhaalbare groepen, dan kreeg de
  overgebleven groep na opnieuw openen nummer 1, en verwijzingen ernaar
  schoven mee. De groep houdt nu zijn eigen nummer.
* Doortypen kon twee gelijktijdige opslagpogingen veroorzaken, met een extra
  versie in de geschiedenis en soms een conflictvenster met je eigen vorige
  opslag. Er gaat nu één opslag tegelijk de deur uit.
* Mislukte het opslaan, het ophalen van wijzigingen of een opmerkingactie, dan
  gebeurde er zichtbaar niets. Alle drie melden dat nu, opslaan en ophalen pas
  na meer dan een enkele hapering. Opslaan probeert het vanzelf opnieuw, ook na
  een samenvoeging met het werk van een collega, met een knop om niet te hoeven
  wachten. Bij een verlopen bevoegdheid of een verwijderde opmerking staat er
  wat er aan de hand is, zonder zinloze herhaalknop.
* Opmerkingen liepen achter: een opgeloste kon weer als openstaand terugkomen,
  en een reactie van een collega verscheen pas als er ook iets aan de
  hoofdopmerking veranderde. Wat je zelf doet gaat nu voor, en reacties
  verschijnen direct.
* Loste een collega een opmerking op terwijl jij een reactie typte, dan
  verdween de opmerking met je tekst. Die blijft nu staan zolang je iets
  openstaan hebt, met een regel erboven dat een collega hem heeft opgelost.
* Opmerkingen bij vragen vlak onder elkaar schoven over elkaar heen, waardoor
  tekst wegviel en "Reageren", "Verwijderen" en "Oplossen" onbereikbaar werden.
  Ze schuiven nu netjes onder elkaar door.
* Was je toegevoegd op een e-mailadres dat bij de inlogdienst anders geschreven
  stond of dat je daarna wijzigde, dan zag je je project niet staan en kreeg je
  een tweede, leeg account. Adressen worden nu eenduidig vergeleken en dubbele
  accounts samengevoegd, met behoud van je rollen.
* In de PDF- en Markdown-export stond bij DPIA-hoofdstuk 13 (Doelbinding)
  opmaakcode in plaats van je antwoord. Bestaande DPIA's worden bij het openen
  bijgewerkt, dus ook eerdere antwoorden exporteren weer goed.
* De vervolgvraag "Specificatie van het wetsartikel" in hoofdstuk 13 verscheen
  nooit, ook niet na het kiezen van "Toelaatbaar op grond van Unie- of
  lidstaatrechtelijk recht".
* Een lege versiebeschrijving kon een nieuwe versie zonder wijziging aanmaken.
* Meldingen onderaan het scherm braken hun tekst onnodig af, vooral op een
  telefoon. Ze gebruiken nu de volle breedte.
* De bevestiging bij "Start nieuwe..." in het standalone formulier sluit nu met
  Escape, houdt de toetsenbordfocus binnen het venster en geeft die daarna
  terug aan de knop die hem opende.
* Het standalone formulier op `/zonder-account/` toonde in productie
  "ontwikkel" met een commit. Het toont nu de release-versie, en het uitbrengen
  stopt als dat versienummer er niet in komt.
* De verwijzingen naar het Model DPIA Rijksdienst wezen naar een verlopen
  KCBR-URL met een foutpagina.
* Een tekstlabel in de DPIA bevatte een schrijffout.

### Beveiliging

* Bij uitloggen worden nu ook de niet-opgeslagen antwoorden en de laatst
  bekeken sectie uit de browser gewist. Op een gedeelde computer kan de
  volgende gebruiker die niet meer terugzien.
* Inloggen is strenger gecontroleerd: alleen een toegangsbewijs met een geldige
  vervaltijd telt, en de sleutels van de inlogdienst komen uitsluitend over een
  beveiligde verbinding.
* Een e-mailadres dat de inlogdienst niet heeft bevestigd kan zich niet meer
  aan een account koppelen. Zo neemt iemand die zich op jouw adres registreert
  je project niet over.
* De server herkent zijn eigen proxy nu aan het adres van de directe
  verbinding, niet meer aan het aantal tussenstations. Een bezoeker kan zich
  daarmee niet voordoen als iemand anders, en de verzoeklimiet telt per echte
  bezoeker.
* De API controleert elk verzoek vooraf: onbekende of te lange invoer, een
  ongeldig project- of assessment-adres en een onleesbare datum geven een nette
  Nederlandse foutmelding in plaats van een serverfout. Naam en omschrijving
  van een project hebben bij wijzigen dezelfde lengtegrenzen als bij aanmaken.
* Alleen het opslaan van een assessment leest nog een groot verzoek in, tot
  50 MB (was 25 MB). Andere routes verwachten een paar velden en krijgen die
  ruimte niet meer.
* Alleen een eigenaar kan nog een nieuwe versie afdwingen. Een bewerker kon dat
  eerder ook, zolang hij geen omschrijving meestuurde.
* Het tijdstip waarop een opmerking is afgehandeld bepaalt de server, niet de
  browser.
* Pre-scan-antwoorden die bij een DPIA worden meegeladen gaan nu langs dezelfde
  controle als gewone antwoorden.
* Een geïmporteerd bestand kan geen antwoorden meer binnensmokkelen: veldnamen
  die geen vraagnummer zijn en beeldformaten die de invulhulp niet opslaat
  leiden tot een weigering met melding, niet tot gedeeltelijk inlezen.
* De weergave van opgemaakte tekst is dichtgezet met Trusted Types en een
  centrale opschoonstap.
* Het standalone formulier draait zonder `unsafe-inline` in de
  Content-Security-Policy; scripts en stijlen worden per build op hun
  vingerafdruk toegelaten.
* De webserver stuurt drie extra beveiligingsheaders mee, die een andere site
  afschermen van deze pagina en die bij uitloggen de opslag van de browser
  laten wissen. De Content-Security-Policy dwingt daarnaast Trusted Types af en
  schakelt verbindingen naar https.
* Het overzicht van assessments in een project haalt niet langer de volledige
  inhoud van elk assessment op. Een lijst die alleen namen en datums toont,
  vraagt nu ook alleen die op; antwoorden en afbeeldingen komen pas binnen als
  je het assessment zelf opent.
* `/.well-known/security.txt` wordt nu zelf gehost in plaats van doorverwezen
  naar het NCSC, met een beleidsverwijzing naar `SECURITY.md`. Het NCSC blijft
  het meldpunt; melden via GitHub kan nu ook rechtstreeks bij dit team.

### Onder de motorkap

* `GOVERNANCE.md` beschrijft wie de invulhulp onderhoudt, hoe besluiten tot
  stand komen en wanneer een tweede persoon meekijkt. Ook waarom de inhoud van
  de assessments niet in deze repository wordt bepaald.
* De repository is getoetst aan de Standard for Public Code. De uitkomst staat
  per criterium in `docs/standard-for-public-code.md`, inclusief de punten die
  nog open staan.
* Het metadatabestand `publiccode.yaml` heet nu `publiccode.yml`, de naam waar
  open-sourcecatalogi op zoeken, en noemt de laatste uitgebrachte versie plus
  het ministerie met zijn officiële overheidsidentificatie.
* Van elk bestand is machine-leesbaar onder welke licentie het valt, volgens de
  REUSE-specificatie. De fontbestanden van de Rijkshuisstijl zijn expliciet als
  uitzondering vastgelegd.
* Het licentieoverzicht van gebruikte bibliotheken is bijgewerkt en staat nu in
  `docs/third-party-licenses.txt`, met een CI-controle die het bijhoudt.
* Het uitwisselformaat van assessmentgegevens ligt strakker vast: alleen de
  beschreven velden worden opgeslagen. Velden uit een oudere versie worden
  weggelaten in plaats van geweigerd, zodat een bestaand assessment te bewerken
  blijft.
* Het formaat van veld-identificatiecodes stond in vier kopieën, elk met een
  eigen reguliere expressie. Er is nu één implementatie per pakket, met een
  test die backend en invulhulp gelijk houdt.
* De databaseverbindingen van de API zijn begrensd en krijgen time-outs. Bij
  een nieuwe versie worden lopende verzoeken netjes afgerond.
* Het aantal verzoeken per minuut is instelbaar zonder release en telt per
  ingelogde gebruiker. Alleen verzoeken zonder geldig toegangsbewijs tellen nog
  per IP-adres.
* De identiteit van een ingelogde gebruiker wordt kortstondig onthouden, zodat
  pollende clients niet elke keer dezelfde opzoeking doen. Autorisatie wordt
  onveranderd per verzoek getoetst.
* Een release draait eerst alle controles en zet de versietag pas als die
  slagen. Eerder viel een misser pas op nadat de tag er stond.
* De assessments-plugin voor ontwikkelaars volgt nu dezelfde CalVer als de
  applicatie; de release stopt als plugin en tag niet overeenkomen.
* Containerimages worden gescand bij elke pull request (een kwetsbaarheid met
  een oplossing blokkeert de merge), bij het uitbrengen van een release, en
  wekelijks op de draaiende omgevingen. Het gescande image is ook het
  uitgerolde image. De wekelijkse scan keek eerder alleen naar acceptatie.
* De API-container bevat geen pakketbeheerders meer. Die waren alleen nodig om
  te bouwen en brachten hun eigen kwetsbaarheden mee.
* De containerimages staan niet langer onder een pad met `dev` in de naam.
* De nginx-configuratie van de frontend is gebundeld in
  `containers/frontend/nginx/`.
* Preview-omgevingen worden alleen nog opgezet bij een `preview`-label, en gaan
  net als acceptatie na vier uur zonder uitrol in slaapstand; de eerste
  bezoeker daarna wacht op een koude start. Productie doet niet mee. Vastgelegd
  in `docs/deployment.md`.
* Preview-omgevingen werkten niet meer doordat het platform de hostnaam-indeling
  wijzigde; die ligt nu expliciet vast.
* CI aangescherpt: minimale rechten voor tokens en controle op de integriteit
  van de lockfile.
* De bewaking tegen ongecontroleerde `v-html` scant nu hele bestanden in plaats
  van losse regels, dekt ook raw `innerHTML`/`outerHTML`/`insertAdjacentHTML`
  in `.ts` en het standalone formulier, en hasht de body van de onderliggende
  `computed` mee.
* De linkcontrole sloeg alle verwijzingen tussen documenten over, waardoor
  kapotte links in de Product Decision Records ruim een jaar onopgemerkt
  bleven. Die uitzondering is weg, de links zijn hersteld, en
  `open.overheid.nl`, de eigen schema-URL's en `/.well-known/security.txt`
  worden weer meegenomen.
* De verwijzingen naar het meldpunt van het NCSC wezen naar verplaatste
  pagina's.
* De ontwikkelinstructies voor knoppen beschreven nog RVO-klassen die sinds
  versie 4.16 van de componentenbibliotheek niet meer bestaan.
* Diverse dependency- en container-updates.

## [2026.6.20]

### Toegevoegd

* Samenwerkomgeving: log in en werk met meerdere mensen aan dezelfde
  assessments. Maak projecten aan, nodig collega's uit per e-mailadres en
  bepaal per lid de rol (eigenaar, bewerker, commentator of lezer).
* Opmerkingen per vraag: plaats opmerkingen en reacties bij individuele
  velden, markeer discussies als opgelost en zie per assessment hoeveel
  open opmerkingen er zijn.
* Versiegeschiedenis: bekijk per versie wie wat wanneer heeft gewijzigd
  (per veld, met oude en nieuwe waarde), zet een individueel antwoord
  terug of herstel een volledige eerdere versie.
* Gelijktijdig werken: wijzigingen van collega's worden automatisch
  gesignaleerd en bij een opslagconflict kies je per veld welke versie
  behouden blijft.
* Markdown-opmaak in open tekstvelden, met een lees-/bewerkknop en
  veilige weergave (HTML en onveilige links worden gestript).
* Afbeeldingen toevoegen aan assessments; metadata (zoals EXIF) wordt
  bij het uploaden automatisch verwijderd.
* De invulhulp blijft zonder account te gebruiken via `/zonder-account/`:
  formulieren invullen zonder in te loggen, met opslag in de browser en
  import/export via JSON en PDF.
* Mobiele weergave: de invulhulp is geoptimaliseerd voor telefoons met een
  responsieve lay-out; het opmerkingen-paneel verschijnt als bottom-sheet en
  er is een skip-link toegevoegd voor toetsenbord- en screenreadergebruik.
* Versie-informatie en statuspagina: in de interface is zichtbaar welke versie
  draait en een statuspagina toont de beschikbaarheid van de dienst.

### Opgelost

* Kapotte link naar het IAMA-toelichtingsdocument hersteld.

### Onder de motorkap

* Herbouwd als pnpm-monorepo: gedeelde assessment-engine
  (`packages/assessment-core`), Vue-frontend met projectbeheer,
  Fastify-API met PostgreSQL en het standalone formulier als aparte app.
  Authenticatie via Keycloak, API onder `/api/v1/` met foutmeldingen
  volgens RFC 9457.
* Deploystraat heringericht: elke push naar `main` werkt de
  acceptatie-omgeving op ZAD bij, een CalVer-tag (`vJJJJ.M.D`) promoot de
  geteste images zonder rebuild naar productie en pull requests krijgen
  een eigen preview-omgeving.
* Geautomatiseerde releases ingericht op basis van deze changelog; de
  release hangt ook het standalone formulier (offline single-file) als
  downloadbare asset aan.
* Testdekking van 100% afgedwongen in CI voor alle workspaces.
* Beveiliging aangescherpt: de server valideert de begintoestand bij het
  aanmaken én de volledige assessment-state server-side, geüploade
  afbeeldingen worden tegen een allowlist gecontroleerd (SVG wordt geweigerd,
  ook in de versievergelijking) en de frontend-container draait met een
  alleen-lezen rootbestandssysteem.
* `@nl-rvo/component-library-css` bijgewerkt naar 4.20.2 (met design-tokens
  2.4.1); knoppen gemigreerd van `utrecht-button` naar `rvo-button`.
* `publiccode.yml` bijgewerkt naar v0.5 en de landingspagina omgezet naar
  invulhulpen.rijksapp.nl.
* Externe links openen nu met `rel="noopener noreferrer"`.
* Linkcontrole (lychee) robuuster gemaakt bij tijdelijke fouten en
  root-relatieve links; Dependabot bewaakt nu ook GitHub Actions,
  containers en de Python-pipeline (configuratie samengevoegd in
  `dependabot.yml`).
* Diverse dependency-updates (@types/node 25, @vitejs/plugin-vue 6.0.6,
  @types/pdfmake 0.3, string-strip-html 13.5, en aanvullende npm-, GitHub
  Actions- en Python-bumps).

## [0.1.3] - 2026-06-04

### Toegevoegd

* IAMA (Impact Assessment Mensenrechten en Algoritmes) toegevoegd aan de
  invulhulp.

### Gewijzigd

* Links in de beslishulp voor de AI-verordening gecorrigeerd.

### Onder de motorkap

* `publiccode.yml` toegevoegd voor publicatie als open source.
* pre-commit en PR-preview toegevoegd aan de CI.
* Diverse dependency-updates (o.a. Vite 7, pdfmake 0.3, ESLint 9.38).

## [0.1.2] - 2025-06-26

### Gewijzigd

* Het begrippenkader wordt automatisch gesynchroniseerd met de externe bron,
  zodat definities actueel blijven.

### Onder de motorkap

* Release-workflow aangepast: via een pull request in plaats van een push naar
  `main`.
* Diverse dependency-updates.

## [0.1.1] - 2025-06-18

### Gewijzigd

* Tekstuele aanpassingen aan de IAMA-teksten.

## [0.1.0] - 2025-06-02

### Gewijzigd

* Naam en introductietekst van de tool bijgewerkt.

## [0.0.013] - 2025-05-27

### Gewijzigd

* Nummering van de vragen gedetailleerder en consistenter gemaakt.
* Begrippenkader en datamodel bijgewerkt.

### Verwijderd

* Pre-scan: vragen over gebruikersgroepen verwijderd.

### Onder de motorkap

* Beschrijvingen toegevoegd aan de documentatiebestanden.
* Diverse dependency-updates.

## [0.0.12] - 2025-05-22

### Toegevoegd

* Vragen over bewaartermijn en omvang van de gegevensset.

## [0.0.11] - 2025-05-22

### Gewijzigd

* Rechtsgrond afgestemd op het datamodel.
* Diverse tekst- en lay-outverbeteringen.

### Onder de motorkap

* Aanvullende Product Decision Records (PDR's) toegevoegd.

## [0.0.10] - 2025-05-20

### Gewijzigd

* Pre-scan en DPIA kunnen nu ongeacht de namespace worden geüpload.

### Onder de motorkap

* Diverse dependency-updates.

## [0.0.9] - 2025-05-19

### Onder de motorkap

* Diverse dependency-updates.

## [0.0.8] - 2025-05-13

### Onder de motorkap

* Controle op kapotte links en op ontbrekende definities toegevoegd aan de CI.

## [0.0.7] - 2025-05-09

### Opgelost

* Diverse fouten hersteld.

## [0.0.6] - 2025-05-09

### Opgelost

* Diverse fouten hersteld.

## [0.0.5] - 2025-05-09

### Toegevoegd

* Fijnmazigere resultaten van de pre-scan.

## [0.0.4] - 2025-05-09

### Toegevoegd

* Pre-scan is verplicht bij beleid of wetgeving.

### Gewijzigd

* Homepagina en styling bijgewerkt.

### Onder de motorkap

* Contributing-bestanden en bekende beperkingen gedocumenteerd.

## [0.0.3] - 2025-05-08

### Onder de motorkap

* Releaseproces via Git-tags ingericht.

## [0.0.2] - 2025-05-08

### Onder de motorkap

* Releaseproces via Git-tags ingericht.

## [0.0.1] - 2025-05-08

### Toegevoegd

* Eerste versie van de invulhulp: een DPIA-formulier op basis van het NL Design
  System, met formulierlogica, voortgangsindicatie en navigatie.

### Onder de motorkap

* Projectopzet en eerste dependency-configuratie.

[Unreleased]: https://github.com/MinBZK/par-dpia-form/compare/v2026.12.30...HEAD
[2026.12.30]: https://github.com/MinBZK/par-dpia-form/releases/tag/v2026.12.30
[2026.12.18]: https://github.com/MinBZK/par-dpia-form/releases/tag/v2026.12.18
[2026.11.25]: https://github.com/MinBZK/par-dpia-form/releases/tag/v2026.11.25
[2026.8.25]: https://github.com/MinBZK/par-dpia-form/releases/tag/v2026.8.25
[2026.8.24]: https://github.com/MinBZK/par-dpia-form/releases/tag/v2026.8.24
[2026.6.20]: https://github.com/MinBZK/par-dpia-form/releases/tag/v2026.6.20
[0.1.3]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.1.3
[0.1.2]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.1.2
[0.1.1]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.1.1
[0.1.0]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.1.0
[0.0.013]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.013
[0.0.12]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.12
[0.0.11]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.11
[0.0.10]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.10
[0.0.9]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.9
[0.0.8]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.8
[0.0.7]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.7
[0.0.6]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.6
[0.0.5]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.5
[0.0.4]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.4
[0.0.3]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.3
[0.0.2]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.2
[0.0.1]: https://github.com/MinBZK/par-dpia-form/releases/tag/v0.0.1
