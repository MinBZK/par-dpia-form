# `@overheid-assessment/sync`

Vertaalt een assessment tussen de JSON-state (`assessment-output.v2`) en een
Yjs-document. Dit is de datalaag onder live samenwerken: de browser en de
backend gebruiken dezelfde vertaling, zodat beide kanten hetzelfde document op
dezelfde manier lezen en schrijven.

De backend is de eerste afnemer. Hij gebruikt de grenzen voor sleutels en
rij-indexen (`stateLimits.ts`) en maakt er het document van een assessment mee
([README van de backend](../../apps/boekhouding-backend/README.md#het-document-van-een-assessment)).
Deze README is het contract waar de volgende stappen op bouwen: de server die
wijzigingen van browsers bewaakt en doorgeeft, en de koppeling met het
invoerveld in de browser. Onder
[Gemeten en nog niet uitgeprobeerd](#gemeten-en-nog-niet-uitgeprobeerd) staat
welke uitspraken door een test worden bewaakt en welke nog geen afnemer heeft
uitgeprobeerd.

## Wat het pakket wel en niet doet

Wel:

- een document maken uit een state (`docFromState`) en een state lezen uit een
  document (`stateFromDoc`)
- een nieuwe state over een bestaand document leggen met zo min mogelijk
  schrijfacties (`applyStateToDoc`), voor een REST-write of een herstelde
  versie terwijl anderen verbonden zijn
- losse velden schrijven (`setValue`, `setText`, `removeAnswer`, `addInstance`,
  `removeInstance`, `setCompleted`)
- een invoerveld en een tekst gelijk houden terwijl anderen erin typen
  (`typeInText`, `changesForEditor`), zie
  [Wat iemand in het invoerveld typt](#wat-iemand-in-het-invoerveld-typt)
- de replica in een tabblad bijhouden en met de server uitwisselen
  (`DocumentClient`), zie
  [De uitwisseling met de server](#de-uitwisseling-met-de-server)
- zeggen welke adressen een transactie raakte (`changesOf`)
- zeggen of een document zich aan de indeling houdt (`checkDoc`) en welke
  antwoorden zonder rij zijn achtergebleven (`orphansOf`)

Niet:

- geen `fetch`, geen `sessionStorage` en geen klok. `DocumentClient` krijgt ze
  van wie hem gebruikt
- geen autorisatie en geen aanwezigheid (wie kijkt waar)
- geen teksten voor de gebruiker. De client zegt wat er is gebeurd, de host
  bepaalt wat iemand ziet
- geen schema-validatie van waarden. Dat blijft bij de backend
  (`validateState`)
- geen vraagdefinities. Of een antwoord open tekst is, zegt de aanroeper met
  `isText`
- geen tijdstempels en geen auteurs. Die zet de server, zie
  [Wat niet in het document staat](#wat-niet-in-het-document-staat)
- geen rijen voor `assessment_edits`. `changesOf` zegt welke velden de server
  opnieuw moet lezen. De rijen zelf komen uit de vergelijking van de state
  ervoor en erna, zie [Geschiedenis schrijven](#geschiedenis-schrijven)
- geen keuring van een update vóór hij is toegepast. `checkDoc` en `changesOf`
  kijken naar een document en een transactie, niet naar de bytes die
  binnenkomen. Zie [Updates van een browser](#updates-van-een-browser)

## Het document

Eén assessment is één Yjs-document. Alles staat plat op het hoogste niveau: er
zijn geen Yjs-types in andere Yjs-types.

| Root | Type | Sleutel | Waarde |
|---|---|---|---|
| `meta` | `Y.Map` | `urn` | de urn van de vragenlijst, bijvoorbeeld `urn:nl:dpia:3.0` |
| | | `layout` | `1`, de versie van deze indeling |
| `answers` | `Y.Map` | een antwoordadres | `{ "v": <json> }`, `{ "t": 1 }` of `{ "r": <json> }` |
| `instances` | `Y.Map` | een rijadres | `true` |
| `completed` | `Y.Map` | een taak-id | `true` |
| `prescan` | `Y.Map` | een antwoordsleutel | de waarde zoals die in `_prescanAnswers` staat |
| `t:<antwoordadres>` | `Y.Text` | | de tekst van een open-tekstantwoord |

De waarden in `answers`:

- `{ "v": <json> }` is een **waarde**: een korte tekst, een keuze, een lijst
  keuzes, een afbeelding of `null`. Wie het laatst schrijft, wint het hele
  veld.
- `{ "t": 1 }` is een **tekst**. De inhoud staat in de root `t:<adres>` en
  voegt per teken samen.
- `{ "r": <json> }` is iets in een rij dat geen antwoord is. Het schema staat
  daar een geheel getal toe. Het pakket bewaart het zoals het is. Het staat
  alleen onder een rij en is nooit een object met een eigen `value`: dat is
  een antwoord, en daarvan staat alleen de waarde in het document.

Een `{ "r" }` op een adres zonder rij, of met een antwoord erin, schrijft het
pakket nooit en leest het ook niet. Zo'n waarde zou terugkomen als antwoord met
de tijdstempel en de naam die de schrijver er zelf bij zette, langs `stamp`
heen. Buiten een rij kan ze zelfs een hele groep zijn. `checkDoc` meldt
`entry`, en `stateFromDoc` en `readAnswer` weigeren. De schrijvers vervangen
zo'n waarde gewoon.

De rijmarker in `instances` is `true` en niets anders. Elke andere waarde meldt
`checkDoc` als `value`, en `stateFromDoc` weigert het document dan. Een marker
komt nergens in de state terug, dus alles wat erin zou mogen staan is ruimte
die niemand ziet. Komt er later een kenmerk van de maker in, dan is dat een
nieuwe versie van de indeling.

Een waarde is JSON van hooguit 16 niveaus diep. Een state komt tot 4, voor een
rij in de pre-scan-antwoorden. Dieper weigeren de schrijvers met
`InvalidStateError`, en in een document meldt `checkDoc` het als `entry` of
`value`. Zonder die grens eindigt het lezen van een waarde van een paar duizend
niveaus diep in een kale `RangeError`.

Waarom een tekst een eigen root is en geen `Y.Text` als waarde in `answers`:
een genest type wordt gemaakt door wie het eerst schrijft. Doen twee mensen dat
tegelijk, dan vervangt het ene object het andere en is het typwerk van één van
beiden weg. Een root met dezelfde naam is op elke replica hetzelfde object, dus
daar blijft alles staan.

## Adressen

```
antwoordadres = sleutel | rijadres "/" sleutel
rijadres      = sleutel "[" index "]"
sleutel       = ^[0-9]+(\.[A-Za-z0-9-]+){0,31}(\[(0|[1-9][0-9]{0,8})\])?$    hooguit 128 tekens
index         = 0 | [1-9][0-9]*                                               hooguit 6 cijfers
```

`sleutel` is `answerKey` uit
[`assessment-output.v2.schema.json`](../../schemas/assessment-output.v2.schema.json).
De index is een geheel getal zonder voorloopnullen.

| In de state | Adres in het document |
|---|---|
| `answers["0.1"]` | `0.1` in `answers` |
| `answers["2.1"][i]` met `_index: 3` | `2.1[3]` in `instances` |
| het veld `2.1.2` in die rij | `2.1[3]/2.1.2` in `answers` |
| `metadata.completedTasks` bevat `"2"` | `2` in `completed` |
| `answers["1.actiepunten.tekst[1]"]` | `1.actiepunten.tekst[1]` in `answers` |

Het adres van een veld in een rij draagt de groep, omdat de JSON-state rijen
onder de groep hangt en de vertaling geen vraagdefinities heeft om de groep op
te zoeken.

De laatste regel van de tabel is een herhaalbare vraag zonder deelvragen, zoals
de actiepunten in de IAMA. Haar rijen hebben geen velden. Het antwoord staat in
de state op het hoogste niveau, met de index in de sleutel, en de rij staat
ernaast als `"1.actiepunten.tekst": [{ "_index": 1 }]`. In het document hebben
dat antwoord en die rij hetzelfde adres, het ene in `answers` en het andere in
`instances`.

### Grenzen

| Wat | Grens | Waar |
|---|---|---|
| een sleutel of taak-id | 128 tekens | `MAX_KEY_LENGTH` |
| een rij-index | 6 cijfers, dus 0 tot en met 999999 | `MAX_INDEX_DIGITS` |
| het langste adres | 265 tekens (`sleutel[index]/sleutel`) | volgt uit de twee hierboven |

De langste taak-id in `sources/` telt 30 tekens
(`2.2B.4.afbeeldingen.afbeelding` in de IAMA). `test/conformance.test.ts` leest
de bronnen en bewaakt dat elke taak-id vier keer in een sleutel past.

De grenzen zijn er omdat een Yjs-document elke sleutel bewaart die het ooit
had, ook na verwijderen. Zonder grens is een adres van een megabyte geldig.
Drie keer zetten en weghalen maakte van een document van 120 bytes er een van
9 MB, voorgoed, terwijl `checkDoc` leeg bleef.

Het JSON-schema kent deze grenzen niet. Een state met een langere sleutel of
met `_index: 1000000` is geldig voor het schema en wordt hier geweigerd met
`InvalidAddressError`.

### Naar de veld-id's van `assessment_edits`

`editFieldKey(adres)` geeft de sleutel waaronder `diffStates` in de backend een
veld kent. Die gaat ongewijzigd naar `buildFieldUrn`
([`fieldId.ts`](../../apps/boekhouding-backend/src/utils/fieldId.ts)).

| In het document | Sleutel | Veld-id |
|---|---|---|
| antwoord `0.1` | `0.1` | `urn:nl:dpia:3.0?=task_id=0.1` |
| antwoord `2.1[3]/2.1.2` | `2.1.2[3]` | `urn:nl:dpia:3.0?=task_id=2.1.2&task_index=3` |
| rijmarker `2.1[3]` | `2.1[3]` | `urn:nl:dpia:3.0?=task_id=2.1&task_index=3` |
| antwoord `7.1[3]`, een herhaalbare vraag zonder deelvragen | `7.1[3]` | `urn:nl:dpia:3.0?=task_id=7.1&task_index=3`, hetzelfde als haar rij |
| `2` in `completed` | `completed.2` | `urn:nl:dpia:3.0?=task_id=completed.2` |

De groep valt weg in het veld-id, want die heeft er nooit in gestaan. Binnen
één vragenlijst hoort een veld bij één groep, dus er botst niets. Terug van
veld-id naar adres kan alleen wie de vraagdefinities heeft.

Een antwoord onder een losse sleutel (`2.1.1[0]`, zoals een versie die uit de
edits is herbouwd het heeft) en hetzelfde antwoord in zijn rij
(`2.1[0]/2.1.1`) zijn voor de geschiedenis één veld. In het document zijn het
twee adressen. Het pakket voegt ze niet samen.

Welke edit-rij bij een wijziging hoort, staat onder
[Geschiedenis schrijven](#geschiedenis-schrijven).

## Wanneer iets bestaat

- Een **antwoord** bestaat als `answers` een waarde heeft op zijn adres, of als
  de tekst `t:<adres>` niet leeg is.
- Is de tekst `t:<adres>` niet leeg, dan is dát het antwoord, wat er ook in
  `answers` staat. Zo is wat een invoerveld toont altijd wat de state bevat.
- Een leeg tekstantwoord (`{ "t": 1 }` met lege tekst) heeft de waarde `""` en
  is iets anders dan geen antwoord.
- Een **rij** bestaat als haar marker in `instances` staat, of als er een
  antwoord is met een adres onder die rij. Een rij zonder velden bestaat dus
  alleen door haar marker.
- Het antwoord van een herhaalbare vraag zonder deelvragen (`7.1[3]`) laat
  haar rij niet bestaan. Het formulier toont zo'n antwoord alleen als de rij
  er is. Rij 0 is de uitzondering: die toont het formulier ook zonder marker,
  zolang de groep geen enkele rij heeft.
- Een **groep** bestaat als ze een rij heeft. `"2.1": []` in een state komt
  niet in het document en dus ook niet terug.
- Een sleutel is een antwoord of een groep, niet allebei. Is ze allebei, dan
  meldt `checkDoc` `answer-and-group` en weigert `stateFromDoc` het document.

Verwijderen:

- `removeAnswer` haalt de waarde uit `answers` en maakt de tekst leeg. Een
  root kan in Yjs niet weg, een lege tekst telt als afwezig.
- `removeInstance` haalt de marker weg, elk antwoord onder de rij en het
  antwoord op het adres van de rij zelf.

Een **wees** is een antwoord waarvan de rij geen marker heeft: een veld onder
de rij, of het antwoord op het adres van de rij zelf. `orphansOf` noemt ze. De
uitzondering is weer rij 0 van een groep zonder rijen.

### Schrijven in een rij

`setValue` en `setText` op een adres onder een rij (`2.1[0]/2.1.1`) zetten de
rijmarker erbij, in dezelfde transactie, als het document van de schrijver die
niet heeft. Zonder marker is het antwoord een wees, en wezen ruimt de server
op. Het eerste wat iemand in de eerste rij van een groep typt, zou dan
verdwijnen.

Wat daaruit volgt:

- Een bewerking die binnenkomt nadat een collega de rij weghaalde, blijft een
  wees (S2 en S3 hieronder). Het document van de schrijver had de marker nog,
  dus hij schreef er geen.
- Typt iemand in een rij die zijn eigen document al niet meer heeft, omdat het
  formulier haar nog toonde, dan komt de rij terug, met marker.
- Het antwoord op het adres van een rij zelf (`7.1[0]`) krijgt geen marker.
  Hetzelfde adres is een los antwoord in een state die uit de edits is
  herbouwd, en een marker zou van zijn sleutel een groep maken.

### Een rij in een andere rij

Een groep kan in een andere groep staan, zoals `6.1.1` in `6.1` van de DPIA.
`addInstance(doc, groep, index, { group, index })` zet de marker, en in de rij
het nummer van de rij waar ze in staat: `{ "r": 0 }` op `6.1.1[4]/6.1` voor rij 4
van `6.1.1` in rij 0 van `6.1`. Zo staat het ook in de JSON-state. Hebben de twee
hetzelfde nummer, dan staat er niets, want dat betekent hetzelfde.

Bestaat de rij al, dan verhuist ze naar de rij die genoemd is. Wordt er geen
genoemd, dan blijft ze staan waar ze staat. Het pakket kent de vragenlijst niet:
welke groep om een andere heen staat, zegt de aanroeper.

## Tekst of waarde

De aanroeper zegt met `isText(taakId)` of een antwoord open tekst is. De
frontends halen dat uit de vraagdefinitie (`open_text`). Wat `isText` zegt,
telt alleen voor een antwoord dat nog niet bestaat of leeg is. Daarna geldt:

- Een tekst blijft tekst, zolang de waarde een tekst is.
- Een waarde met inhoud wordt nooit naar een tekst gekopieerd. Zouden twee
  replica's dat tegelijk doen, dan voegt elk dezelfde inhoud in en staat die er
  dubbel.
- Een antwoord wordt tekst wanneer er niets te kopiëren valt: het bestaat nog
  niet, het is leeg (`null` of `""`), of de nieuwe tekst is leeg.

Verandert een vraag in een nieuwe versie van de vragenlijst van kort naar open
tekst, dan blijft een bestaand antwoord met inhoud dus een waarde tot iemand
het leegmaakt.

### `setText` en `diffText`

`setText(doc, adres, tekst)` betekent: maak de tekst gelijk aan deze. Het
verschil met wat er staat gaat het document in. `diffText` geeft dat verschil:
het gedeelde begin en einde blijven staan, het midden wordt vervangen. Twee
gevallen krijgen twee wijzigingen in plaats van één: iets om een selectie heen
zetten (vet, een link) en dat weer weghalen.

Drie dingen om te weten:

- **`setText` is geen toetsaanslag.** Het vergelijkt met het document, niet met
  wat het invoerveld toonde. Loopt het invoerveld achter, dan draait `setText`
  terug wat het nog niet liet zien (S14 hieronder). Zie
  [Wat de koppeling met het formulier moet regelen](#wat-de-koppeling-met-het-formulier-moet-regelen).
- **Eén vervangen stuk.** Een wijziging op drie plekken tegelijk vervangt alles
  tussen de eerste en de laatste plek (S10). Voor een invoerveld is er een
  fijner verschil, zie hieronder.
- **Surrogaatparen blijven heel, emoji niet altijd.** Geen wijziging begint of
  eindigt midden in een surrogaatpaar. Een emoji uit meerdere codepunten (een
  gezin, een huidskleur) kan wel in tweeën gaan, en twee mensen die er
  tegelijk aan zitten kunnen er dus een ander teken van maken.

### Wat iemand in het invoerveld typt

Een invoerveld meldt na een toetsaanslag de hele tekst. Een `setText` daarmee
draait terug wat een collega intussen schreef. Daarom gaat een bewerking per
positie:

```ts
let raw = rawText(doc, adres)                              // wat er is opgeslagen
veld.value = viewOf(raw)                                   // wat het veld toont

// iemand typte: de waarde en de cursor van het veld
doc.transact(() => typeInText(doc, adres, waarde, veld.getSelection().end), veld)

// de tekst veranderde, door een collega of door dit veld zelf
answerText(doc, adres).observe((event, transaction) => {
  const nu = rawText(doc, adres)
  if (transaction.origin !== veld) veld.applyChanges(changesForEditor(raw, nu, event.delta))
  raw = nu
})
```

`typeInText` vergelijkt met wat er op dat moment in het document staat, dus er
is geen oude tekst om te bewaren. De cursor is het einde van de selectie, ook
als er iets geselecteerd staat.

Een antwoord dat als waarde is bewaard, geeft geen event van een `Y.Text`. Wie
alleen naar `answerText` luistert, mist daar elke wijziging. Kijk dan met
`changesOf` of het adres is geraakt en geef `changesForEditor` een lege delta
(`[]`): het vergelijkt dan zelf.

**Het veld toont een weergave van de tekst.** `nldd-text-editor` maakt van
`\r\n` en `\r` een `\n` en haalt U+2060 weg. De opgeslagen tekst houdt wat ze
had, want een antwoord openen mag niets schrijven. `viewOf` geeft de weergave.
Typen verandert alleen wat er getypt is. Er is één uitzondering. Komt een
nieuwe `\n` direct achter een losse `\r` te staan, dan zouden die twee samen
één regeleinde worden. De tekst wordt dan opgeslagen zoals het veld haar toont.

Een halve emoji kan een veld wel tonen, maar het document niet bewaren: die
wordt een vervangteken. Wijkt `viewOf(rawText(doc, adres))` na het schrijven af
van de waarde van het veld, geef het veld dan het verschil terug
(`changesForEditor(waarde, rawText(doc, adres), [])`).

**Wat er als wijziging telt.** Van een hele tekst is niet altijd te zien wat
iemand erin deed. Dit zijn de regels:

- Eén stuk erbij of eraf bij de cursor is precies dat. Tussen gelijke tekens
  (lege regels, "aa") zegt de cursor waar het was. Met `setText` komt wat een
  collega ertussen typt soms aan de verkeerde kant terecht (S19).
- Al het andere gaat per woord. Cijfers en leestekens tellen los. Een nieuw
  woord dat letters deelt met het oude, is een nieuw woord. Het blijft dus heel
  als een collega het oude weghaalt (S23).
- Blijft er tussen twee wijzigingen een stukje staan dat niet langer is dan die
  wijzigingen zelf, dan hoort het erbij. "Nee, dat is niet nodig" over "Ja, want
  de wet eist het" is één wijziging, ook al staan er in allebei een komma en
  spaties.
- Een nieuw punt in een genummerde lijst verandert de nummers en laat de punten
  staan (S18, S21, S22), ook met lege regels ertussen. Tekens om regels of
  woorden heen (een lijst maken, vet) laten staan wat ertussen staat (S10).

Waar het mis kan gaan:

- **Dezelfde woorden in de oude en de nieuwe tekst.** Plakt iemand "De termijn is
  vijf jaar." over "De grondslag is een wet.", dan telt "De" als blijven staan.
  Haalt een collega tegelijk de oude zin weg, dan gaat dat woord mee. Hetzelfde
  geldt voor de punt achter een zin, en voor een stuk midden in de zin dat langer
  is dan de wijziging ernaast. Over "Wij bewaren gegevens niet langer dan nodig."
  komt "Het team bewaart dossiers niet langer dan vijf jaar." Haalt een collega de
  oude zin weg, dan staat er "Het team bewaart dossiers vijf jaar".
- **Een woord dat het oude bevat, of begint en eindigt als het oude.** "burgers"
  plakken over "burger" is niet te onderscheiden van een "s" typen, en "heeft"
  over "het" niet van "ef" typen in "het".
- **Hetzelfde punt meermaals in een lijst.** Dan is niet te zien welk punt nieuw
  is, en kan het typwerk van een collega bij het buurpunt terechtkomen.
- **Een zeer grote wijziging.** Het vergelijken heeft een grens van drie miljoen
  stappen voor alles samen (`MAX_DIFF_STEPS` in `src/diff.ts`), genoeg voor
  enkele honderden andere woorden. Is de hele wijziging te veel, dan gaat het
  eerst per regel en dan per woord binnen de regels die verschillen. Is een regel
  dan nog te veel, dan is die als geheel één wijziging. Verbeterde een collega
  tegelijk een woord in die regel, dan staat het oude woord er weer en zijn
  verbetering los ervoor of erachter. Andere regels merken er niets van. Eén stuk
  erbij of eraf heeft geen grens, dus een lange tekst plakken gaat goed. In een
  genummerde lijst verandert dat ook de nummers. Daar gaat het goed tot enkele
  honderden punten, hoe lang die ook zijn.
- **Een accent of teken in opbouw.** Stelt iemand net een accent (´ en dan e) of
  een teken van een andere taal samen, en verandert het veld intussen iets in
  dezelfde regel, ervoor of erna, dan kan het losse accent blijven staan. In een
  andere regel gaat het goed. Dat zit in het veld en de browser, niet in dit
  pakket. De host voorkomt het door wat een collega toevoegt pas te tonen als
  het teken af is.

**`rebaseText(basis, mijn, hun)`** voegt twee teksten samen die uit dezelfde
basis komen, als het document dat dat kon er niet meer is. Het vergelijkt met
dezelfde regels, zonder cursor. Elk woord dat een van beiden toevoegde, staat
heel in het resultaat. Een woord van de basis is alleen weg als een van beiden
het weghaalde. Staat dezelfde nieuwe tekst al in allebei, dan staat ze er daarna
dubbel, tenzij de twee helemaal gelijk zijn. Dat geldt ook voor een woord van de
basis tussen twee woorden die allebei vervingen.

## Wat niet in het document staat

| Wat | Waar het blijft |
|---|---|
| `lastEditedAt`, `lastEditedBy` en elke andere eigenschap van een antwoord behalve `value` | in de opgeslagen state |
| `metadata.createdAt`, `metadata.createdBy` en elke andere sleutel in `metadata` behalve `urn` en `completedTasks` | in de opgeslagen state |
| `$schema` | `stateFromDoc` zet de vaste url |
| sleutels op het hoogste niveau die het pakket niet kent | in de opgeslagen state |

Tijdstempels en auteurs horen niet in het document, omdat de server ze zet en
de browser het document schrijft. Ze zouden ook elke toetsaanslag veertien keer
zo groot maken (2090 bytes voor 2075 aanslagen tegen 28.916 bytes met een
tijdstempel erbij, gemeten in het ontwerp).

`stateFromDoc(doc, { previous, stamp })` zet ze terug:

- `previous` is de laatst opgeslagen state. Een antwoord waarvan de waarde
  gelijk is gebleven, houdt alle eigenschappen die het daar had. `metadata` en
  onbekende sleutels komen er ook vandaan.
- `stamp(adres)` geeft de eigenschappen voor een antwoord dat nieuw of
  veranderd is, bijvoorbeeld `{ lastEditedAt, lastEditedBy }`. Eigenschappen
  die het oude antwoord had, vervallen dan: ze hoorden bij de oude waarde.

Zonder `previous` en `stamp` krijg je alleen waarden terug. Het schema eist
`lastEditedAt` en `createdAt`, dus zo'n state is niet geldig.

Het document moet de urn van `previous` hebben. Heeft het een andere, dan
weigert `stateFromDoc` met het probleem `meta#urn`. De urn bepaalt de veld-id's
in `assessment_edits`, dus een document mag niet ongemerkt van vragenlijst
wisselen. Zonder `previous` geef je de verwachte urn mee als `urn`. Zonder
beide komt de urn uit het document zoals hij er staat.

`_prescanAnswers` is de uitzondering: die antwoorden zijn een kopie die naast
een DPIA wordt meegedragen. Ze staan per sleutel als geheel in `prescan`, met
hun tijdstempels erbij.

## Van state naar document en terug

Een rondje state, document, state geeft de **normaalvorm** van de state:

- elk antwoord en elke eigenschap blijft
- sleutels en rijen staan in een vaste volgorde, `value` staat vooraan in een
  antwoord en `_index` vooraan in een rij
- rijen met dezelfde `_index` worden één rij
- een groep zonder rijen verdwijnt
- `completedTasks` is een gesorteerde verzameling zonder dubbelen, en ontbreekt
  als ze leeg is
- een los surrogaat in een tekst, een sleutel of de urn wordt U+FFFD. Yjs kan
  het niet coderen

Dezelfde documentinhoud geeft op elke replica dezelfde JSON-tekst, teken voor
teken. Dezelfde state geeft met dezelfde client-id dezelfde bytes.

`applyStateToDoc` schrijft alleen wat verschilt. Eén getypt teken in een lang
antwoord is één schrijfactie en een update van enkele tientallen bytes. Een
tweede keer dezelfde state schrijft niets. Tijdstempels tellen niet mee: een
state die alleen daarin verschilt schrijft ook niets.

Een sleutel `__proto__` wordt geweigerd. Yjs decodeert objecten met een gewone
toewijzing, waardoor zo'n sleutel op een andere replica een prototype wordt.
Komt zo'n waarde toch binnen, dan meldt `checkDoc` haar als `entry`.

## De uitwisseling met de server

`DocumentClient` houdt in één tabblad de replica van één assessment bij. Hij
haalt het document op, verstuurt wat iemand doet, neemt over wat anderen doen,
en zet niet-opgeslagen werk terug als het opgeslagen document een ander blijkt.
De klasse kent geen Vue, geen DOM en geen `fetch`. Wie hem gebruikt (hier: de
host) geeft het transport, de opslag, de klok en een willekeurig getal mee, en
bepaalt wat de gebruiker ziet.

```ts
const client = new DocumentClient({ transport, storage, clock, randomId, host })
client.open()                                     // haalt het document op

setValue(client.doc, adres, waarde)               // schrijven zoals altijd
const tekst = client.bindText(adres, (wijzigingen) => veld.applyChanges(wijzigingen))
veld.value = tekst.text
tekst.type(waarde, cursor)                        // bij elke invoer
tekst.release()                                   // als het veld verdwijnt
```

### Wat de client belooft

1. **Elk getypt teken komt precies één keer in de opgeslagen tekst**, ook als
   verzoeken of antwoorden verloren gaan, de pagina herlaadt of iemand twee
   tabbladen heeft. De uitzonderingen staan onder
   [Wat er mis kan gaan](#wat-er-mis-kan-gaan).
2. **`status.saved` is pas waar als de server alles in het document heeft
   bevestigd.** Daar horen de melding "Opgeslagen" en de export op te wachten.
   Wat op de lijst van `unplaced` staat, hoort niet meer bij het document. Staat
   daar iets op, dan is dus niet alles opgeslagen.
3. **Eén verzoek tegelijk**, in het tempo dat de server noemt (`nextAfterMs`).
   Komt er geen antwoord, dan probeert de client het na 5, na 15 en daarna
   steeds na 45 seconden opnieuw. Berichten over [de snelle weg](#de-snelle-weg)
   wachten niet op elkaar, en ook niet op een vraag naar nieuws. De tijd loopt in
   de client alleen vooruit, dus een klok die teruggaat houdt niets op. Een
   wachttijd die geen zinnig getal is, telt niet.
4. **Niet-opgeslagen werk overleeft een herlaadbeurt.** Het ligt na twee
   seconden in de opslag van het tabblad, en bij `keep` en `leave` meteen. De
   volgende pagina stuurt dezelfde updates, dus de server herkent wat hij al
   heeft. Laat de browser de opslag niet toe, dan werkt de client door zonder.
5. **Een ander document kost geen werk.** Is het opnieuw gebouwd, of weigert de
   server een update, dan haalt de client het document opnieuw op en zet hij het
   werk terug. Tekst gaat door `rebaseText`. Een waarde of een rij gaat alleen
   vanzelf terug als niemand anders haar intussen wijzigde. De host hoort welke
   antwoorden zijn teruggezet, en van welke hij niet zeker weet of wat de
   gebruiker weghaalde toch is opgeslagen (`check`). Weigert de server het werk
   twee keer achter elkaar, dan gaat het naar `unplaced` en wacht de client tien
   seconden met de volgende schrijfactie. Een opgeslagen schrijfactie zet die
   telling terug, en een geweigerde vraag naar nieuws telt niet mee.
6. **Een oude waarde vervangt geen nieuwere van een ander.** In Yjs wint bij
   gelijktijdig werk het hoogste client-id, niet het laatste werk. Wachtte een
   waarde of het verwijderen van een rij langer dan tien seconden, dan kijkt de
   client eerst wat er is opgeslagen. Wijzigde iemand anders hetzelfde, dan
   blijft dat staan en gaat het eigen werk naar `unplaced`. Blijft zo een rij
   staan die de gebruiker verwijderde, dan staat ook op de lijst wat hij daar had
   ingevuld en nog niet was opgeslagen. Weet de client dat niet zeker, dan
   noemt `check` het antwoord. Wie daarna opnieuw kiest, heeft gezien wat er
   stond, en die keuze telt gewoon.
7. **Wat geen plek in het document heeft, komt op een lijst** (`unplaced`), met
   de reden en met wat er op dat moment stond (`stored`). De client bewaart die
   lijst bij het andere werk, dus ze overleeft een herlaadbeurt. Er gaat pas iets
   af als de host `dismiss(id)` aanroept. Een fout in de host verandert daar niets
   aan. De host kan er zelf iets bij zetten met `setAside`, en daar geldt
   hetzelfde voor. Zolang het document niet open is, geeft `setAside` een fout.
8. **Wat beschadigd binnenkomt, telt niet.** Een document, antwoord of
   doorgegeven wijziging die niet te lezen is, laat de client liggen en hij
   vraagt het opnieuw. Lukt het overnemen maar half, of past een wijziging
   nergens op, dan haalt hij het document opnieuw op en zet hij het eigen werk
   terug. Van bewaard werk vervalt alleen wat beschadigd is: zonder de updates
   blijft over wat er per antwoord bewaard is.

### Wat de host moet doen

**Meegeven**

- `transport`: `open()` haalt het document op en `exchange()` wisselt uit. Een
  promise die faalt betekent: geen antwoord, misschien wel aangekomen. Het
  transport heeft dus een eigen tijdslimiet en vertaalt elk antwoord volgens
  [de tabel hieronder](#wat-een-antwoord-van-de-server-betekent). `last` hoort bij
  de verzoeken van een pagina die weggaat. `last.keepalive` zegt of ze samen klein
  genoeg zijn voor `keepalive`.
- `storage`: één plek per tabblad, per persoon en per assessment, bijvoorbeeld
  `sessionStorage` met beide in de sleutel. Zonder de persoon erft wie daarna in
  hetzelfde tabblad inlogt het werk van een ander. Dat werk is ook de lijst van
  `unplaced`. Lezen, schrijven en wissen mogen alle drie een fout geven.
- `clock`: tijd sinds 1970, want een bewaard tijdstip wordt na een herlaadbeurt
  vergeleken. De klok mag verzet worden.
- `randomId`: elke keer een nieuw willekeurig geheel getal van 32 bits, uit
  `crypto.getRandomValues`.

**Aanroepen**

| Wanneer | Wat |
|---|---|
| Bij de start, na opnieuw inloggen, en als een pagina terugkomt uit de geschiedenis van de browser (`pageshow` met `persisted`) | `open()` |
| Als de pagina uit beeld gaat (`visibilitychange` naar `hidden`). Telefoons slaan `pagehide` vaak over | `keep()`, dat bewaart en geen verzoek doet |
| Bij `pagehide`, en als iemand binnen de app naar een andere pagina gaat | `leave()`, dat bewaart en nog één keer verstuurt |
| Bij uitloggen | `leave()`, en pas daarna de opslag wissen. Laat eerst zien wat niet is opgeslagen |
| Bij een signaal dat er iets gewijzigd is, en af en toe op een timer | `pull()`. Terwijl het document wordt opgehaald mag het ook: de client vraagt daarna nog een keer wat er nieuw is |
| Weer online, of de knop "Opnieuw proberen" | `retry()` |
| De server geeft een opgeslagen wijziging door, of antwoordt op een los verzoek (een nieuwe rij) | `receive(wijziging)`. Zo'n los verzoek noemt `client.position` |
| De host heeft iets van de gebruiker waar in het document geen plek voor is, omdat een ander de vraag al beantwoordde | `setAside({ address, reason: 'changed', mine })` |
| Het antwoord van een ander verbergt een tekstvraag | `setAside({ address, reason: 'hidden', by })`, zonder `mine`. Wat dit tabblad in die tekst typte, gaat uit het document en komt op de lijst. De rest blijft staan, ook wat de client samen met woorden van een ander terugzette |
| De gebruiker is klaar met iets van de lijst van `unplaced` | `dismiss(id)` |
| Er is geen document en de gewone opslag neemt het over | `unsentWork()` en daarna `discard()`. De lijst van `unplaced` blijft |

**Rekening mee houden**

- Lees `client.doc` elke keer opnieuw. Na `replaced` is het een ander document
  en moet alles wat ervan afgeleid is opnieuw gelezen worden. Een veld aan
  `bindText` loopt vanzelf door.
- Een `replaced` komt ook als een waarde moest wijken, dus gewoon tijdens het
  invullen.
- Verdwijnt een rij, haal haar velden dan in dezelfde taak weg. Wat iemand daar
  nog in typt, heeft geen rij meer.
- Een `input` van `nldd-text-editor` zonder `detail` is de gebeurtenis van de
  browser zelf. Geef die niet door aan `type`.
- Laat zien wat `check` noemt. Het zijn antwoorden om na te kijken: de client
  zette ze samen uit twee versies, of er kan nog staan wat de gebruiker weghaalde.
- **`unplaced` geeft steeds de hele lijst**: na `open()` als er iets op staat, en
  bij elke verandering. Toon die lijst en houd er zelf geen bij. Elk onderdeel
  heeft:
  - `id`, voor `dismiss(id)`
  - `entry`: het adres, wat de gebruiker had (`mine`) en sinds wanneer (`since`)
  - `reason`. Bij `changed` wijzigde iemand anders hetzelfde, bij `gone` is de rij
    of het antwoord weg, bij `not-kept` had de opslag geen ruimte en is alleen het
    adres over. Bij `hidden` verbergt het antwoord van iemand anders de vraag, en
    noemt `by` de vraag met dat antwoord. De andere redenen zijn weigeringen van
    de server
  - `stored`: wat er stond toen het op de lijst kwam. Het ontbreekt als het te
    groot was om te bewaren. Wat er nu staat, geeft `readAnswer(client.doc, adres)`
- `status.kept` is `false` als de opslag vol is of niet te gebruiken. Dan gaat
  werk of een deel van de lijst verloren als de pagina weggaat, en hoort de
  gebruiker dat te weten.
- **Wis de opslag nooit zolang de client in gebruik is.** Een lege plek betekent
  voor hem dat een andere pagina het werk heeft overgenomen, dus dan verdwijnt
  het zonder melding. Na `leave()` schrijft hij er tot de volgende `open()` niets
  meer in, ook niet als iemand verder typt of als `keep()` of `leave()` nog eens
  wordt aangeroepen.
- Na `status.stopped` gebeurt er niets meer tot `open()`. Na `session` is dat na
  het inloggen, na `reload` met een nieuwe versie van de app. Na `forbidden`
  staat het werk op de lijst van `unplaced`.

#### Wat een antwoord van de server betekent

De server noemt een vast woord in `reason`. Een antwoord zonder dat woord komt
van iets anders: de inlog, een grens op het aantal verzoeken, of een tussenstap.

| Antwoord | Wat het transport teruggeeft | Wat de client doet |
|---|---|---|
| 200 | `ok` met de inhoud | Gaat verder |
| 204 | `current` | Niets, er is geen nieuws |
| Een fout met een `reason` die in `Refusal` staat | `refused` met dat woord | Zie `Refusal` |
| 400 of 422 zonder `reason` | `refused` met `update-refused` | Haalt het document opnieuw op en zet het werk terug. De tweede keer gaat het werk naar `unplaced` |
| 401 | `refused` met `session` | Stopt en bewaart het werk |
| 403 of 404 zonder `reason` | `refused` met `forbidden` | Stopt. Het werk gaat naar `unplaced` |
| 413 zonder `reason` | `refused` met `too-large` | Zoals bij 400 |
| 429 | `busy`, met `Retry-After` in milliseconden | Wacht zo lang als de server vraagt |
| 5xx, geen antwoord binnen de tijdslimiet, of een antwoord dat niet te lezen is | De promise faalt | Probeert het later opnieuw |

`open()` kent alleen de redenen om te stoppen (`StopReason`). Elke andere
weigering is daar een promise die faalt.

### Wat de server hiervoor moet doen

- Een update bevat het client-id van één pagina, en dat kan een eerdere pagina
  van dezelfde persoon zijn. Een id hoort dus bij een persoon, niet bij een
  verbinding.
- De vector van een verzoek noemt alleen wat de afzender weet dat opgeslagen is.
  Eigen werk dat nog onderweg is staat er niet in.
- **Bouwt een update op iets wat het document niet heeft, dan is het antwoord
  `ahead`**, van wie het ontbrekende stuk ook is. Dat zegt niets over het werk
  zelf. De server vergelijkt daarvoor de vector en de update met het document,
  alleen bij een verzoek met een update. Een vraag naar nieuws krijgt altijd wat
  er is. De client vraagt het na twee seconden nog eens, en begint na tien
  seconden opnieuw met het eigen werk.
- `nextAfterMs` en `afterMs` zijn hele milliseconden, hoogstens vijf minuten.
- Haalt de server een antwoord weg omdat de rij er niet meer is, dan noemt hij
  het adres in `dropped`. Anders merkt niemand dat die tekst weg is.
- Een update die er al is, telt als opgeslagen.

### De snelle weg

Een transport kan naast de verzoeken een weg hebben (`transport.road`),
bijvoorbeeld een websocket. Dit pakket kent alleen de vorm ervan. Zonder weg, of
als hij dicht is, gaat alles per verzoek.

- Wat iemand doet, gaat binnen ongeveer een tiende seconde weg, zonder op het
  vorige bericht te wachten. De server geeft het meteen door aan de anderen en
  slaat het daarna op.
- Het telt pas als opgeslagen na `stored`. Tot dan is `status.saved` `false` en
  ligt het werk in de opslag van het tabblad.
- Per verzoek gaat wat groter is dan `maxBytes`, wat na vijf seconden nog geen
  antwoord heeft, en wat eerder is verstuurd zonder dat de afloop bekend is. Zo'n
  verzoek houdt tegen wat erna komt.
- Weigert de server werk in een verzoek, dan schrijft de client het pas opnieuw
  als het laatste bericht over de weg vijf seconden oud is. Dat tijdstip ligt bij
  het werk in de opslag, dus een volgende pagina wacht even lang.
- Wat een collega doet, is meteen te zien en telt nog niet als opgeslagen.
  `client.position` noemt alleen wat opgeslagen is. Na tien seconden kijkt de
  client of het er staat. Zo niet, dan haalt hij het document opnieuw op en zet
  hij alleen het eigen werk terug. Wat in een opgehaald document al staat, wacht
  niet meer. Een herlaadbeurt begint die tien seconden niet opnieuw, ook niet na
  `ahead`.
- Eigen werk kan bouwen op werk van een collega dat nog niet is opgeslagen. In
  een verzoek gaat eerst wat past op wat er is opgeslagen, en de rest daarna. Zo
  wachten mensen die door elkaar typten na een storing niet op elkaar.
- Een collega kan eerder horen dat een rij weg is. De tekst die er nog stond ruimt
  hij pas op als het verwijderen is opgeslagen, want de server kan het nog
  weigeren. Wat iemand daar typte en nog niet was opgeslagen, blijft bewaard. Het
  komt helemaal op de lijst van `unplaced` van wie het typte.
- Eigen werk telt nooit als werk van een collega, ook niet als de server het over
  een volgende verbinding teruggeeft. Een update met het client-id van deze
  pagina die iemand anders maakte, slaat de client over. Bij twijfel kijkt hij wat
  er is opgeslagen.

De host opent de weg, opent hem weer na een storing, en vertaalt wat er
binnenkomt. Een weg hoort bij één client, want bij een volgende beginnen de
nummers opnieuw. Maak bij een nieuwe `DocumentClient` dus ook een nieuwe weg.

| Gebeurtenis | Betekenis |
|---|---|
| `opened`, `closed` | De weg is te gebruiken of niet. Hij is dicht tot de eerste `opened`. Nog een `opened` is een nieuwe verbinding, ook zonder `closed` ertussen. Na mislukte verzoeken probeert de client het bij `opened` meteen weer, behalve als de server zelf om een wachttijd vroeg |
| `update` | Werk van een collega, misschien nog niet opgeslagen |
| `stored` | Bericht `n` is opgeslagen. `dropped` zoals bij een verzoek |
| `refused` | Bericht `n` is niet opgeslagen, met de reden. Het telt als een geweigerde schrijfactie: na de tweede achter elkaar wacht ook het volgende bericht tien seconden |
| `again` | Iets wat is doorgegeven, is niet opgeslagen. De client begint opnieuw met het eigen werk, hoogstens eens in de tien seconden. Tot die tijd gaat het typen gewoon door |

Wat de server voor deze weg moet doen:

1. **De volgorde bewaren**, in beide richtingen.
2. **Een update decoderen en keuren voordat hij hem doorgeeft.** De client rekent
   daar niet op: wat hij niet kan overnemen, laat hij liggen.
3. **Binnen vier seconden na binnenkomst opslaan, of nooit meer.** Lukt het niet,
   dan vergeet de server wat er wacht en sluit hij de verbindingen. De client
   gaat er na vijf seconden van uit dat hij het opnieuw mag schrijven. Wordt het
   oude bericht dan alsnog opgeslagen, dan staat de tekst er dubbel.
4. **Ook hier `ahead` antwoorden** als een bericht bouwt op iets wat het document
   niet heeft. Na een storing kan dat eerder werk van dezelfde pagina zijn. Met
   twee servers kan het ook zonder storing: de ene heeft nog niet opgeslagen waar
   een bericht bij de andere op bouwt. De client neemt dan terug wat nog onderweg
   is, en gaat verder zoals bij een verzoek.
5. **`again` sturen naar iedereen** die een update kreeg die niet is opgeslagen.
   Niet na `ahead`: de afzender stuurt die update opnieuw, en wat eraan ontbreekt
   kreeg al `again` of ging bij een storing verloren. Een pagina die wacht op iets
   wat niet meer komt, merkt dat na tien seconden zelf.
6. **Bij een verzoek met een update eerst opslaan wat er al wacht.** Anders kan
   het laatste verzoek van een pagina `ahead` krijgen, en dat antwoord leest
   niemand.
7. **Berichten met een update een eigen, ruime grens geven**, los van de andere
   berichten. Een client stuurt er hoogstens tien per seconde.

### Wat er mis kan gaan

Een tekst die er dubbel staat, noemt `check` altijd.

| Situatie | Uitkomst |
|---|---|
| Het document is opnieuw gebouwd en het antwoord op het laatste verzoek ging verloren | De client kan niet zien of zijn tekst al was opgeslagen. Ze kan er dubbel staan |
| Een verzoek komt aan nadat de client het opgaf, en intussen schreef de client de tekst opnieuw: de server weigerde de herhaling, of een waarde ernaast moest wijken | De tekst kan er dubbel staan |
| Een bericht van de snelle weg wordt pas meer dan vijf seconden na het versturen opgeslagen, en intussen schreef de client de tekst opnieuw. Of de server weigerde dezelfde tekst in een verzoek van de volgende pagina, en die wist niet van het bericht omdat de browser de vorige pagina meteen na het versturen afbrak | De tekst kan er dubbel staan |
| Twee tabbladen hebben hetzelfde werk (een tabblad is gedupliceerd) en schrijven het allebei opnieuw, om een van die twee redenen | De tekst staat er dubbel |
| De opslag had alleen ruimte voor de antwoorden, het antwoord van de server ging verloren en een collega schreef in dezelfde tekst | Na een herlaadbeurt kan de tekst er dubbel staan |
| Een pagina komt terug uit de geschiedenis van de browser nadat een volgende pagina haar werk opnieuw schreef, en er is meteen in getypt | Een woord waarin op twee plekken is getypt kan er dubbel staan |
| De server weigert hetzelfde werk twee keer | Het gaat naar `unplaced` en verdwijnt uit het veld. `saved` wordt daarna weer waar. Een woord waarin de gebruiker op dat moment verder typt en een collega ook, kan er dubbel staan. Had de host in dat antwoord tekst apart gezet, dan kan die nog in het document staan en noemt `check` het antwoord |
| Een tabblad is gedupliceerd, of een pagina komt terug uit de geschiedenis van de browser, en in de andere pagina is iets van de lijst van `unplaced` gehaald | Het kan op de lijst terugkomen. Verloren gaat er niets |
| De pagina gaat weg terwijl een waarde te lang wachtte, of terwijl de client het document opnieuw ophaalt | Er gaat geen laatste verzoek uit. Het werk ligt in de opslag voor de volgende pagina van dit tabblad |
| Een tabblad wordt voorgoed gesloten en het laatste verzoek komt niet aan | Dat werk is weg: de opslag hoort bij het tabblad |
| De server valt uit voordat hij iets opsloeg, en het tabblad van wie het typte is ook weg | Dat werk is weg, ook bij de collega die het al zag |
| De server valt uit en verliest iets waar het werk van een gedupliceerd tabblad op bouwt | Beide tabbladen schrijven hun werk opnieuw. Het staat er dubbel |
| Iemand kiest een waarde over die van een collega heen, en die van de collega wordt nooit opgeslagen | De keuze kan in `unplaced` komen (`changed`), met wat er is opgeslagen ernaast |
| Twee mensen wijzigen een waarde binnen tien seconden | Een van de twee blijft. Bij wie verliest springt het veld om |
| Een collega verwijdert een rij en voegt haar opnieuw toe terwijl iemand erin typt. De client haalt net het document op, en het antwoord op diens bericht komt daarna niet meer of de pagina herlaadt | De tekst van voor het verwijderen staat niet in `unplaced`. De geschiedenis van het assessment heeft haar nog |
| Iemand typt in een rij, het antwoord daarop gaat verloren en hij verwijdert de rij meteen daarna | Duurt het langer dan tien seconden, dan ziet de client de eigen tekst voor die van een ander aan. De rij blijft staan en `unplaced` noemt haar |
| De klok gaat terug terwijl een waarde wacht | De client telt te weinig tijd, dus de waarde kan zonder eerst te kijken over die van een ander gaan |
| De host zet na een herlaadbeurt, of nadat het document opnieuw is gebouwd, apart wat dit tabblad typte | Tekst die daarvoor al was opgeslagen, telt niet meer als van dit tabblad en blijft in het document. Dat geldt ook voor tekst die de client samen met woorden van een ander terugzette, of terwijl werk van een ander nog niet was opgeslagen |
| De host zette tekst apart, en het document wordt opnieuw gebouwd voordat dat was opgeslagen | De tekst staat op de lijst en kan ook nog in het document staan. `check` noemt het antwoord |
| De browser breekt een pagina af direct nadat de host in `changed` tekst apart zette | De lijst is bewaard en het weghalen niet. De tekst staat op de lijst en ook in het document |
| De browser breekt een pagina af zonder `pagehide` | Wat in de laatste twee seconden is getypt en niet was opgeslagen, is weg |
| De opslag is vol | Eerst vervallen de grote antwoorden, dan de updates, en als laatste de grote antwoorden op de lijst van `unplaced`. Is van een groot antwoord alleen het adres nog bewaard, dan is `status.kept` `false`. Gaat de pagina dan weg, dan is de tekst weg en noemt `unplaced` alleen het adres (`not-kept`). Staat het nog in de updates, dan gebeurt dat alleen als het document intussen opnieuw is gebouwd of de rij is verwijderd |
| De opslag is niet te gebruiken, en de pagina herlaadt | Wat niet was opgeslagen en niet met het laatste verzoek meekwam, is weg. Dat geldt ook voor wat meekwam voor een rij die er niet meer is, voor wat bouwt op werk dat nog niet is opgeslagen (`ahead`), en voor de lijst van `unplaced` |

## API

```ts
// vertalen
docFromState(state, { isText, origin? }): Y.Doc
applyStateToDoc(doc, state, { isText, origin? }): number   // aantal schrijfacties
stateFromDoc(doc, { previous?, urn?, stamp? }?): AssessmentState

// losse velden, elk geeft false als het document al zo was
setValue(doc, adres, waarde): boolean                      // zet ook de marker van de rij
setText(doc, adres, tekst): boolean                        // idem
typeInText(doc, adres, waarde, cursor): boolean            // idem, wat een invoerveld toont na een bewerking
removeAnswer(doc, adres): boolean
addInstance(doc, groep, index, { group, index }?): boolean  // met de rij waar ze in staat
removeInstance(doc, groep, index): boolean
setCompleted(doc, taakId, voltooid): boolean

// lezen
readAnswer(doc, adres): { kind: 'text' | 'value', value } | { kind: 'raw', raw } | undefined
answerText(doc, adres): Y.Text                             // geeft geen event voor een antwoord dat een waarde is
rawText(doc, adres): string                                // de tekst zoals ze is opgeslagen
changesOf(transaction): { answers, instances, completed, meta, prescan, foreign }
checkDoc(doc, urn?): { kind, where }[]                     // met urn: ook een andere urn is een probleem
orphansOf(doc): string[]

// adressen
answerAddress(sleutel, { group, index }?): string
instanceAddress(groep, index): string
parseAnswerAddress(adres), parseInstanceAddress(adres)     // null als het geen adres is
editFieldKey(adres): string
taskIdOf(adres): string
MAX_KEY_LENGTH, MAX_INDEX_DIGITS                           // 128 en 6

diffText(oud, nieuw): { from, to, insert }[]

// tussen een invoerveld en een tekst
viewOf(tekst): string                                      // wat het veld toont
changesForEditor(voor, na, delta): { from, to, insert }[]  // voor applyChanges van het veld
rebaseText(basis, mijn, hun): string

// de uitwisseling, zie het hoofdstuk hierboven
new DocumentClient({ transport, storage, clock, randomId, host })
client.open(), client.keep(), client.leave(), client.pull(), client.retry()
client.receive(wijziging), client.discard(), client.dismiss(id)
client.setAside({ address, reason, by?, mine? }, origin?)  // op de lijst, zonder mine de tekst van dit tabblad
client.bindText(adres, toon): { text, type(waarde, cursor), release() }
client.doc: Y.Doc                                          // een fout zolang er geen document is
client.status: { saved, failures, kept, stopped }
client.position: { lineage, layout, seq, vector }
client.unsentWork(): KeptEntry[]
```

Fouten:

- `InvalidAddressError`: een adres, sleutel of index buiten de grammatica of
  buiten de grenzen.
- `InvalidStateError`: een state die geen state is, een waarde die geen JSON
  is of dieper gaat dan 16 niveaus, een state voor een andere vragenlijst dan
  het document (`applyStateToDoc`), of een `previous` en een `urn` die elkaar
  tegenspreken (`stateFromDoc`).
- `MalformedDocError`: het document houdt zich niet aan de indeling, of het is
  voor een andere vragenlijst dan verwacht (`stateFromDoc`). `problems` zegt
  wat en waar.

`applyStateToDoc` controleert alles vóór het schrijft. Bij een fout is het
document onveranderd. Dat is nodig omdat een fout binnen een Yjs-transactie de
schrijfacties tot dan toe gewoon doorvoert.

De schrijvers mogen binnen een eigen `doc.transact(..., origin)` staan. Dan is
het geheel één update met die origin.

`changesOf` werkt voor lokale en binnenkomende transacties. `foreign` noemt
alles wat buiten de indeling valt, in een vaste volgorde: een onbekende root,
een sleutel buiten de grammatica of de grenzen, een Yjs-type in een Yjs-type.
Een sleutel die binnen dezelfde transactie alweer weg is, staat er ook in. Voor
alles wat dit pakket schrijft is `foreign` leeg.

## Wat de server moet regelen

Het pakket levert de middelen. Deze regels horen bij wie het document beheert.
De eerste drie hebben een eigen hoofdstuk.

1. **Een document heeft één afstammingslijn.** Zie
   [Eén afstammingslijn](#eén-afstammingslijn).
2. **Een update van een browser is invoer, geen feit**, en wordt gekeurd
   voordat hij het opgeslagen document raakt. Zie
   [Updates van een browser](#updates-van-een-browser).
3. **De geschiedenis komt uit de state, niet uit `changesOf`.** Zie
   [Geschiedenis schrijven](#geschiedenis-schrijven).
4. **Garbage collection blijft aan.** Dat is de standaard van Yjs. Met
   `gc: false` blijft elke vervangen afbeelding in het document staan. Een
   `UndoManager` houdt verwijderde inhoud ook vast zolang die in zijn
   geschiedenis zit.
5. **Wezen opruimen.** Verwijdert iemand een rij terwijl een ander erin werkt,
   dan blijft dat werk staan als antwoord zonder rijmarker (S2, S3 en S11).
   Het pakket verbergt niets: het antwoord staat in de state. `orphansOf` noemt
   de achterblijvers. `removeAnswer` per wees of `removeInstance` voor de rij
   ruimt ze op.
6. **Tijdstempels en auteurs** zet de server met `stamp`.
7. **`meta` en `prescan` zijn van de server.** Een update van een browser hoort
   ze niet te raken (`changes.meta` en `changes.prescan` leeg). Het pakket
   schrijft `meta` alleen bij het maken van het document. `prescan` draagt zijn
   eigen tijdstempels, en daar komt `stamp` niet aan.
8. **Waarden valideren** doet de server met `readAnswer` en zijn eigen
   validator, voor elk adres dat `changesOf` noemt. Dat geldt ook voor een
   `raw`: het pakket bewaart daar elke JSON die geen antwoord is, het schema
   staat alleen een geheel getal toe.
9. **Eén kopie van Yjs.** Twee kopieën in één proces breken de
   `instanceof`-controles van Yjs. Daarom staat `yjs` hier op één exacte
   versie. Een afnemer neemt dezelfde.
10. **Alleen `assessment-output.v2`.** `docFromState` en `applyStateToDoc`
    weigeren een state in een oudere vorm met `InvalidStateError`. Wat er nog
    zo in `cached_state` staat, zet de server eerst om.

### Eén afstammingslijn

Een Yjs-document is meer dan zijn inhoud. Elk teken draagt het id van wie het
schreef. Twee documenten met dezelfde inhoud en een andere herkomst zijn voor
Yjs twee verschillende documenten, en samenvoegen zet de teksten van beide
achter elkaar. Niets in het document verraadt dat: het houdt zich aan de
indeling en `checkDoc` blijft leeg.

| | Situatie | Uitkomst |
|---|---|---|
| S9 | Twee replica's bouwen elk het document uit dezelfde state | "Bestaand antwoord.Bestaand antwoord." |
| S15 | Twee replica's van hetzelfde document leggen er elk dezelfde state overheen, bijvoorbeeld twee serverprocessen met dezelfde herstelde versie | "Een tekst. Hersteld. Hersteld." Een nieuw tekstantwoord staat er ook dubbel: "Nieuw tekstveldNieuw tekstveld" |
| S16 | Het document wordt opnieuw gebouwd uit zijn eigen state. Daarna synchroniseert een browser die nog een replica van vóór de herbouw heeft | "Bestaande tekst. Offline getypt.Bestaande tekst." en in een rij "rijrij" |

De regels:

1. **Eén plek maakt het document.** De server maakt het met `docFromState`. Een
   browser krijgt het via de synchronisatie en bouwt het nooit zelf uit een
   state.
2. **Een generatie-id buiten het Yjs-document**, bijvoorbeeld in een kolom
   naast het opgeslagen document. Elke herbouw verhoogt hem: een compactie,
   een nieuwe indeling, een verloren document. Een browser noemt bij het
   verbinden de generatie van zijn replica. Is die ouder, dan weigert de server
   voordat er één update is uitgewisseld, en de browser begint opnieuw met het
   document van de server. De generatie staat buiten het document, omdat een
   oude replica het nieuwe document niet eens mag samenvoegen: na de eerste
   uitwisseling staat alles er al dubbel.
3. **`applyStateToDoc` draait alleen tegen het laatst opgeslagen document**,
   onder de vergrendeling van de rij van dat assessment, en het resultaat is
   opgeslagen voordat de vergrendeling vrijkomt. Twee processen die elk hun
   eigen kopie bijwerken, geven S15.
4. **`cached_state` blijft een volledige momentopname**, geschreven in dezelfde
   transactie als het document. Daaruit kan het document altijd opnieuw
   gebouwd worden.
5. **Een nieuwe indeling is een herbouw** uit `cached_state` met een nieuwe
   generatie, geen migratie in het bestaande document. Een `Y.Text` kan niet
   verhuizen: de inhoud naar een andere root kopiëren maakt een nieuwe tekst
   met nieuwe id's, en dat is S16.

De prijs: zolang geen browser een replica bewaart, is een herbouw goedkoop,
want niemand merkt hem. Zodra browsers er een houden (een tabblad dat open
blijft staan, later misschien opslag voor offline werk), kost elke herbouw
elke browser een nieuwe start. Updates die daar nog niet verstuurd waren,
passen niet op het nieuwe document. `DocumentClient` schrijft dat werk opnieuw,
zie [De uitwisseling met de server](#de-uitwisseling-met-de-server).

### Geschiedenis schrijven

`changesOf` zegt welke adressen een transactie raakte. De origin van de
transactie zegt van wie ze kwam. De rijen voor `assessment_edits` volgen daar
niet rechtstreeks uit. Ze komen uit de vergelijking van de state vóór en na,
zoals `diffStates` in de backend die maakt:

1. lees de state vóór de update
2. pas de update toe en lees de state erna
3. vergelijk de twee met `diffStates` en schrijf de verschillen toe aan de
   afzender

Waarom niet rechtstreeks uit `changesOf`:

| Situatie | Wat `changesOf` meldt | Wat er in de state verandert |
|---|---|---|
| Twee mensen voegen dezelfde rij toe. De tweede update komt binnen | de marker van de rij en drie antwoorden | de rij bestond al. Drie keer `answer_change`, geen `instance_added` |
| Een antwoord komt binnen in een rij die een collega net weghaalde | één antwoord, geen marker | de rij is er weer: `instance_added` met dat antwoord erin. Het opruimen daarna is `instance_removed` |
| Twee mensen wijzigen hetzelfde korte veld. De verliezer komt als laatste binnen | het antwoord | niets. Geen edit |

Wat `changesOf` wel garandeert: **geen verschil op state-niveau valt buiten de
velden die het meldde.** Een antwoord onder een rij telt daarbij ook voor de
rij, want het kan het eerste of het laatste zijn wat de rij bevat. Wie niet de
hele state wil vergelijken, hoeft dus alleen de gemelde velden en hun rijen te
bekijken. Andersom geldt het niet: een gemeld adres hoeft geen verschil te
zijn. `test/conformance.test.ts` bewaakt dit voor een state die over een
document wordt gelegd en voor updates van twee mensen die na elkaar
binnenkomen.

Twee regels van `diffStates` om te kennen:

- Komt of gaat een rij, dan is dat één edit: `instance_added` met de inhoud
  van de rij, of `instance_removed`. De antwoorden in die rij krijgen geen
  eigen edit.
- Rij 0 van een groep die er nog niet was, is de uitzondering. Die rij toont
  het formulier altijd al, dus haar komst is geen edit. Haar antwoorden zijn
  dat wel, elk een eigen `answer_change`. Hetzelfde geldt als de groep met
  alleen rij 0 verdwijnt.

## Updates van een browser

Dit hoofdstuk is voor het werk waarmee browsers updates gaan sturen. Er is nog
niets van gebouwd. Het pakket heeft geen functie die een update keurt en geen
controle per adres. Die komen met dat werk.

Het pakket kijkt naar een document en naar een transactie. Wat een update met
het document doet zonder dat er iets zichtbaars verandert, ziet het niet. Bij
elk van deze updates, met de hand gemaakt, blijven `checkDoc` en `changesOf`
leeg (`test/updates.test.ts`):

| Update | Wat er gebeurt |
|---|---|
| Structs die beginnen voorbij de klok die de server van die client kent | Yjs zet ze apart in `store.pendingStructs` tot het ontbrekende stuk komt. Ze worden mee opgeslagen: een document van 120 bytes werd ruim 100 kB, en na herladen staan ze er nog |
| Een verwijderbereik voorbij de bekende klok van een ander | Wacht in `store.pendingDs`. Wat die ander daarna typt, is bij aankomst al gewist |
| Een GC-struct onder de client-id van een ander | De server denkt dat hij die klokken al heeft en gooit weg wat de echte eigenaar daarna stuurt |
| Gewone items onder de client-id van een ander | Hetzelfde. Alleen GC-structs weigeren is dus niet genoeg |

De regels:

1. **Keuren vóór toepassen, niet erna.** De update gaat eerst naar een
   schaduwkopie (een tweede `Y.Doc` met dezelfde inhoud), of wordt bekeken met
   `Y.decodeUpdate`. Pas als hij goed is, raakt hij het opgeslagen document.
   "Eerst toepassen, dan controleren" is met dit pakket niet te herstellen. Yjs
   draait een update niet terug, en `applyStateToDoc` met de goede state
   herstelt 2 van de 13 soorten problemen die we probeerden: een genest type
   op de plek van een antwoord, en een sleutel die antwoord en groep tegelijk
   is. De andere elf blijven staan.
2. **Eén client-id per update, en een id hoort bij één persoon.** Elke struct in
   een update draagt hetzelfde client-id (`struct.id.client` in
   `Y.decodeUpdate(update).structs`). Dat is het id van de pagina die de update
   maakte. Na een herlaadbeurt stuurt een volgende pagina van dezelfde persoon
   hem alsnog, dus een id hoort niet bij één verbinding.
3. **Alleen items.** GC- en Skip-structs worden geweigerd. Deze indeling maakt
   ze nooit: een eigenschapstest bewaakt dat elke update van de schrijvers
   alleen items bevat, onder de eigen client-id. Een browser stuurt dus updates
   die een `Y.Doc` zelf maakte (het `update`-event of `encodeStateAsUpdate`).
   Samengevoegde updates met gaten (`Y.mergeUpdates`) bevatten Skip-structs.
4. **Geen gat in de klok.** Een struct die begint voorbij de klok die de server
   van die client kent (`Y.getState(doc.store, client)`), wordt niet toegepast.
   Het antwoord is `ahead` en geen weigering van het werk: het ontbrekende stuk
   kan verloren zijn of nog komen.
5. **Geen verwijderbereik voorbij de bekende klok** van de client die het
   noemt (`Y.decodeUpdate(update).ds`), geteld na de structs van deze update.
6. **Niets blijft wachten.** Na het toepassen op de schaduwkopie zijn
   `store.pendingStructs` en `store.pendingDs` allebei `null`.
7. **Elke fout is een weigering.** Een waarde van 5000 niveaus diep laat
   `Y.applyUpdate` zelf een `RangeError` gooien. Wat de schaduwkopie daarna
   bevat is onbekend, dus die gaat weg.
8. **Daarna de inhoud**: `changes.foreign`, `changes.meta` en `changes.prescan`
   leeg, en de geraakte adressen houden zich aan de indeling en aan het schema.
   Een adres buiten de grenzen staat in `changes.foreign`, ook als het in
   dezelfde transactie weer verdween. Wie zo'n update eerst op het echte
   document toepast, heeft de megabytes dan al opgeslagen.

De kosten. Een volledige `checkDoc` loopt het hele document af, en de tijd
volgt het aantal stukjes waaruit het document bestaat, niet het aantal bytes.
Op een document van 1,78 MB met 3000 sessies aan geschiedenis (109.000
stukjes) kostte `checkDoc` in twee metingen 5 en 13 ms, en het lezen van de
state 10 tot 14 ms. Op een even groot document van 400 lange teksten zonder
geschiedenis kostte `checkDoc` 0,4 ms.

Dat is te veel voor elke toetsaanslag. Per update hoort er dus een controle op
alleen de geraakte adressen (`changesOf` noemt ze, `readAnswer` leest ze), en
de volledige `checkDoc` hoort bij het wegschrijven. Een schaduwkopie kost het
geheugen van een tweede document, en na een weigering het opnieuw laden ervan
(83 ms voor het document van 1,78 MB hierboven).

## Wat de koppeling met het formulier moet regelen

Nog geen formulier gebruikt dit. De regels volgen uit wat de tests laten zien.
`bindText` van de client regelt de eerste voor een open tekstveld.

1. **Eerst binnenkomende wijzigingen tonen, dan pas een eigen wijziging
   schrijven.** Een invoerveld toont op elk moment `viewOf(rawText(doc, adres))`.
   Loopt het veld achter, dan haalt `typeInText` weg wat het veld nog niet liet
   zien: staat in het document "A B C", toont het veld nog "A C" en typt iemand
   "!", dan wordt het "A C!" en is de "B" van de collega weg (S14).
2. **Rijen zoals het formulier ze toont.** `setValue`, `setText` en `typeInText`
   zetten de marker voor een veld onder een rij zelf. Wie rechtstreeks in
   `answerText(doc, adres)` schrijft, gaat langs de schrijvers heen en roept
   dus eerst `addInstance` aan.
3. **Een herhaalbare vraag zonder deelvragen** (`7.1`) krijgt haar markers
   zoals `groupAnswers` in `assessment-core` de state schrijft: geen marker
   zolang rij 0 de enige rij is, en vanaf de tweede rij een marker voor elke
   rij, ook voor rij 0. Krijgt alleen rij 1 een marker, dan is het antwoord in
   rij 0 een wees.

## Bekende beperkingen

Elke uitkomst hieronder is gemeten en staat als test in `test/`. De gevallen
met gelijktijdig werk staan met vaste client-id's in
`test/concurrency.test.ts`. Bij gelijktijdige schrijfacties wint in een `Y.Map`
de hoogste client-id.

### Nog te beslissen voordat live typen aan gaat

| | Situatie | Uitkomst |
|---|---|---|
| S1 | Anna en Bram voegen tegelijk een rij toe en krijgen allebei index 2. Anna vult "BSN" en "Nodig voor de aanvraag." in, Bram "IBAN", "Leveranciers" en "Voor betalingen." | Eén rij 2 met "IBAN" en "Leveranciers". "BSN" is weg. De toelichting is "Nodig voor de aanvraag.Voor betalingen." |
| S12 | Hetzelfde, maar Bram haalt zijn rij 2 weer weg voordat de twee samenkomen | Heeft Bram de hoogste client-id, dan is van Anna's rij de marker en "BSN" weg en zijn "Aanvragers" en haar toelichting wezen, die de server opruimt: haar hele rij verdwijnt. Heeft Anna de hoogste, dan blijft haar rij heel |
| S4 | Rij 1 wordt verwijderd. Bram maakt een nieuwe rij en die krijgt weer index 1. Daarna komt een bewerking binnen van iemand die offline in de oude rij 1 typte | Het getypte ("ALTIJD ") staat in de nieuwe rij, bij andere gegevens. Niets meldt dat |
| S13 | Anna vult een kort veld in ("nee"). Bram vult hetzelfde veld in en maakt het weer leeg | Heeft Bram de hoogste client-id, dan is het veld leeg en is "nee" weg. Heeft Anna de hoogste, dan staat er "nee" |
| S14 | Het invoerveld van Anna heeft een wijziging van Bram nog niet getoond en schrijft met `setText` | Brams wijziging is teruggedraaid: "A C!" in plaats van "A B C!" |
| S10 | Anna maakt van drie regels een lijst (een wijziging op drie plekken). Bram typt tegelijk " en postcode" achter de tweede regel | " en postcode- Naam\n- Adres\n- Telefoon": Brams woorden blijven, maar staan vooraan. Haalt Bram tegelijk een regel weg, dan staat die er weer |

S14 en S10 gelden voor `setText`. Een invoerveld dat bij is en met `typeInText`
schrijft, heeft ze niet: zie
[Wat iemand in het invoerveld typt](#wat-iemand-in-het-invoerveld-typt) en S10
en S18 onder [Wat goed gaat](#wat-goed-gaat). S13 is "wie het laatst
schrijft, wint" waarbij leegmaken ook schrijven is. Het valt hier op omdat
iemands antwoord verdwijnt zonder dat er iets voor in de plaats komt.

#### Rijen: drie uitwegen

S1, S12 en S4 hebben één oorzaak: een rij heet naar haar index. Twee mensen die
tegelijk een rij toevoegen kiezen dezelfde index (S1, S12), en een index die
vrijkomt wordt opnieuw gebruikt (S4). Er zijn drie uitwegen.

| | A. De server deelt rijnummers uit | B. Een verborgen rij-id in het adres | C. De marker als grafsteen |
|---|---|---|---|
| Hoe | Een browser vraagt de server om een nieuwe rij. De server kiest een index die nooit eerder is gebruikt en zet de marker | Het adres van een rij krijgt een id dat de browser zelf maakt. De `_index` in de state wordt bij het lezen bepaald | `removeInstance` haalt de marker niet weg, maar zet hem op "verwijderd". Een nieuwe rij telt verder na de hoogste marker, ook de verwijderde |
| Twee mensen voegen tegelijk een rij toe (S1, S12) | opgelost | opgelost | niet opgelost |
| Een index wordt hergebruikt (S4) | opgelost | opgelost | opgelost |
| Offline een rij toevoegen | kan niet | kan | kan |
| De indeling | blijft | verandert: andere adressen, en een regel die van rij-id's indexen maakt | verandert licht: een tweede waarde voor de marker |
| Veld-id's in `assessment_edits` | blijven | de index in het veld-id moet vast blijven per rij, anders verwijst de geschiedenis naar de verkeerde rij | blijven |
| Wat het kost | werk aan de server en het formulier: een verzoek om een rij, een teller per groep die verwijderen overleeft, en een controle dat een browser alleen een marker zet voor rij 0 of voor een index die de server uitgaf. Het formulier wacht op de server voor een nieuwe rij | naar schatting een paar dagen nu. Later is het een herbouw van elk opgeslagen document, met een nieuwe generatie | weinig werk. Verwijderde markers blijven voorgoed in het document, enkele tientallen bytes per stuk |

Nu kiezen is goedkoop, want er is nog geen document opgeslagen. A kan ook
later, omdat de indeling gelijk blijft. B wordt duurder met elk document dat
er staat. C lost alleen S4 op en is naast A of B niet nodig.

### Hoort bij de keuzes

| Situatie | Uitkomst |
|---|---|
| Een document met een andere herkomst komt erbij (S9, S15, S16) | Elke tekst staat er dubbel. Zie [Eén afstammingslijn](#eén-afstammingslijn) |
| Een afbeelding is één waarde. Iemand past alleen de titel aan | De hele afbeelding gaat opnieuw over de lijn: een update van ruim 2 MB voor een afbeelding van 2 MB. Het document groeit niet |
| Twee mensen vinken tegelijk een ander vakje aan in dezelfde lijst keuzes | Eén lijst blijft (`["a","c"]`), het vinkje van de ander is weg |
| Twee mensen wijzigen tegelijk hetzelfde korte veld (S6) | Eén waarde blijft |
| Iemand schrijft een waarde in een antwoord waarin een ander tegelijk typt (S17) | De getypte tekst is het antwoord (" Met aanvulling."). De waarde staat erachter en is pas te zien als de tekst leeg is |
| Een kort veld met inhoud dat `isText` later open tekst noemt | Blijft een waarde tot het leeg is |

### Wat goed gaat

| | Situatie | Uitkomst |
|---|---|---|
| S5 | Twee mensen typen in hetzelfde antwoord | "De verwerking is strikt noodzakelijk. Zie ook hoofdstuk 4." |
| | Twee mensen beginnen tegelijk aan hetzelfde lege antwoord | "Anna typt dit.Bram typt dat." |
| | Twee mensen typen elk het eerste antwoord in de eerste rij van een groep | Eén rij 0 met beide antwoorden en een marker, geen wezen |
| S7 | Anna maakt twee woorden vet terwijl Bram er een woord tussen zet of uit haalt | "Dit is een \*\*belangrijk nieuw woord\*\* in de zin." en "Dit is een \*\*woord\*\* in de zin." |
| S10 | Anna maakt in het invoerveld van drie regels een lijst. Bram typt tegelijk " en postcode" achter de tweede regel | "- Naam\n- Adres en postcode\n- Telefoon" |
| S18 | Anna zet een nieuw punt in een genummerde lijst, waardoor de nummers erna opschuiven. Bram typt tegelijk in een later punt | "1. een\n2. \n3. twee en meer\n4. drie" |
| S19 | Anna drukt op Enter achter "A", boven een lege regel. Bram typt tegelijk op die lege regel | "A\n\nx\nB" |
| S20 | Twee mensen typen in een tekst met Windows-regeleinden | De regeleinden blijven zoals ze waren |
| S21 | Anna zet een nieuw punt achter "1. een". Bram typt tegelijk "de " vóór "twee" in het punt eronder, of " en meer" achter "een" | "1. een\n2. \n3. de twee\n4. drie" en "1. een en meer\n2. \n3. twee\n4. drie" |
| S22 | Twee mensen voegen tegelijk een punt toe aan een genummerde lijst | Beide punten staan er: "1. een\n2. \n3. twee\n4. \n4. drie". Een nummer dat allebei veranderden staat er dubbel ("55. vier"). Het veld nummert de lijst goed bij de eerstvolgende bewerking |
| S23 | Anna plakt een zin over een oude zin. Bram haalt de oude zin tegelijk weg, of vervangt haar ook | Annas woorden blijven heel, en die van Bram ook: "Een betrokkeneburger mag dit." |
| S2 | Anna verwijdert rij 1 terwijl Bram in de toelichting typt | De rij komt terug met alleen " als zij daarom vragen". `orphansOf` noemt `2.1[1]/2.1.t` |
| S3 | Anna verwijdert rij 1 terwijl Bram een kort veld wijzigt | De rij komt terug met alleen "Burgers". `orphansOf` noemt het veld |
| S11 | Anna verwijdert actiepunt 1 (een herhaalbare vraag zonder deelvragen) terwijl Bram erin typt | ", met een aanvulling" blijft als antwoord `1.actiepunten.tekst[1]` zonder rij. Het formulier toont het niet. `orphansOf` noemt het |
| S8 | Een antwoord wordt verwijderd terwijl iemand erin typt | " Met aanvulling." blijft |
| | Een REST-write komt binnen terwijl iemand typt | Beide wijzigingen blijven |

### Kosten

Bewaakt door `test/size.test.ts`:

- Een afbeelding van 2 MB twintig keer vervangen: het document blijft 2 MB.
  Met `gc: false` groeit het met elke vervanging.
- 2000 getypte tekens kosten minder dan 2100 bytes.
- Tekst die getypt en weer weggehaald is, laat minder dan 30 bytes achter.
- Een kort veld dat één client vijftig keer overschrijft, bevat één waarde.
- Over sessies heen geldt dat niet. Elke sessie heeft een eigen client-id, en
  Yjs voegt de resten van verschillende clients niet samen. Eén overschreven
  kort veld laat per sessie ongeveer 23 bytes achter (de test bewaakt 15 tot
  30).

Het document groeit dus met het gebruik, ook als de inhoud even groot blijft.
Eén keer gemeten met een los script, 3000 sessies van 5 tot 24 bewerkingen op
een assessment van 19 kB:

| Sessies | JSON | Document | Verhouding |
|---|---|---|---|
| 0 | 18,7 kB | 19,7 kB | 1,1 |
| 100 | 26,5 kB | 82,8 kB | 3,1 |
| 300 | 41,1 kB | 199,3 kB | 4,9 |
| 1000 | 92,7 kB | 621,0 kB | 6,7 |
| 3000 | 234,0 kB | 1776,2 kB | 7,6 |

De groei is lineair in het aantal sessies. Per sessie blijft achter: ongeveer
43 bytes voor een woord dat midden in een tekst is gezet, 23 voor een
overschreven kort veld, 11 voor een aan- of uitgezette voltooiing en 3 voor een
weggehaald teken. Alleen een herbouw uit de state maakt het document weer zo
groot als de JSON (235 kB na 3000 sessies), en een herbouw is een nieuwe
generatie: zie [Eén afstammingslijn](#eén-afstammingslijn). Het document van
1,78 MB laadde in twee metingen in 78 en 83 ms.

Gemeten met een los script op volledig ingevulde vragenlijsten uit
`sources/generated/`, met lange antwoorden en zonder geschiedenis. Geen test
bewaakt deze getallen:

| | JSON | Document | `docFromState` | `stateFromDoc` |
|---|---|---|---|---|
| Pre-scan | 9,7 kB | 8,1 kB | 0,06 ms | 0,05 ms |
| IAMA, 4 rijen per groep | 200,4 kB | 196,4 kB | 0,17 ms | 0,15 ms |
| DPIA, 4 rijen per groep | 220,9 kB | 206,7 kB | 0,86 ms | 0,97 ms |
| DPIA, 12 rijen per groep | 548,9 kB | 512,5 kB | 1,85 ms | 2,22 ms |
| DPIA met vier afbeeldingen van 2 MB | 8413,8 kB | 8399,3 kB | 0,60 ms | 0,77 ms |

## Gemeten en nog niet uitgeprobeerd

**Bewaakt door tests in dit pakket:**

- de indeling, de adressen met hun grenzen, de bestaans- en soortregels en het
  rondje naar de normaalvorm
- dat `applyStateToDoc` alleen schrijft wat verschilt
- dat replica's op hetzelfde document uitkomen in welke volgorde updates ook
  binnenkomen, en dat de schrijvers geen wees onder een rij achterlaten
- de uitkomsten S1 tot en met S23, S21 tot en met S23 voor beide volgordes van
  de client-id's
- dat een invoerveld na elke stap de weergave van zijn tekst toont, ook met een
  collega in dezelfde tekst, en dat openen niets schrijft
  (`test/textProperties.test.ts`)
- dat elk woord dat iemand typt heel en één keer in het resultaat staat, ook
  als een collega tegelijk de tekst eromheen weghaalt of vervangt, en dat
  `rebaseText` hetzelfde doet (`test/typedWords.test.ts`). De test weet zelf wat
  er is getypt. Hij laat de gevallen weg die hierboven onder "Waar het mis kan
  gaan" staan
- dat het vergelijken onder zijn grens blijft (`test/diffWork.test.ts`)
- wat de client belooft, tegen een nagemaakte server en met een klok die alleen
  loopt als de test dat zegt: verloren, late en beschadigde antwoorden,
  herladen, een pagina die de browser afbreekt, twee tabbladen, een gedupliceerd
  tabblad, een verlopen sessie, een computer die slaapt, een tabblad op de
  achtergrond, een opslag zonder ruimte, een klok die verzet wordt en een document
  dat opnieuw gebouwd wordt. Na elke stap klopt wat `saved` en `kept` zeggen,
  en zit er in geen verzoek een gat (`test/exchange.test.ts` en
  `test/putBackProperties.test.ts`)
- hetzelfde over de snelle weg: wegen die breken, een server die uitvalt met werk
  dat nog niet of voor een deel is opgeslagen, twee servers op één document,
  berichten van een oude verbinding, een verzoek dat eerder antwoord krijgt dan
  een bericht, en berichten die geweigerd worden of beschadigd zijn
  (`test/road.test.ts`)
- de kosten uit `test/size.test.ts`
- dat de adressen dezelfde veld-id's geven als de backend en dezelfde patronen
  gebruiken als het schema, en dat geen verschil van `diffStates` buiten de
  velden valt die `changesOf` meldde
- dat een document waar iemand buiten dit pakket om in schreef, wordt geweigerd
  of leest als een state die het pakket zelf had kunnen schrijven, met de
  stempel op elk antwoord en de verwachte urn
- dat de schrijvers alleen items onder hun eigen client-id maken, en dat de
  vier met de hand gemaakte updates uit
  [Updates van een browser](#updates-van-een-browser) doen wat daar staat
  terwijl `checkDoc` en `changesOf` leeg blijven

**Bewaakt buiten dit pakket:**

- dat de backend het pakket vindt in de type-check en in zijn tests, met één
  exemplaar van `yjs` (`test/syncPackage.test.ts` in de backend)
- dat het backend-image het pakket kan laden (`_build-images.yaml`)
- dat de backend een document per assessment bijhoudt met `applyStateToDoc`,
  onder de vergrendeling en met een generatie naast het document, ook met twee
  servers tegelijk (`test/documents/` in de backend)

**Eén keer gemeten, niet bewaakt:**

- de groottes en tijden in de tabellen onder [Kosten](#kosten), en de tijden
  van `checkDoc`
- dat `applyStateToDoc` 2 van de 13 soorten problemen herstelt
- dat een adres van een megabyte een document voorgoed laat groeien als de
  update eerst wordt toegepast
- dat `Y.applyUpdate` een `RangeError` gooit bij een waarde van 5000 niveaus
  diep

**Vastgelegd, door nog geen afnemer uitgeprobeerd:**

- de rest van [Wat de server moet regelen](#wat-de-server-moet-regelen): het
  weigeren van een oude replica, de geschiedenis uit de vergelijking van
  states, wezen opruimen, stempelen met `stamp`
- de regels onder [Updates van een browser](#updates-van-een-browser). De
  tests laten zien wat er misgaat zonder die regels. Een keuring die ze
  uitvoert bestaat nog niet
- de regels onder
  [Wat de koppeling met het formulier moet regelen](#wat-de-koppeling-met-het-formulier-moet-regelen),
  en een echt invoerveld koppelen. De tests gebruiken een nagemaakt veld
- het pakket gebruiken vanuit de frontends, en `DocumentClient` met een echt
  transport, een echte opslag en een echte server
- de snelle weg over een echte websocket
- het gedrag achter een websocket-server: of die garbage collection aan laat,
  en hoe groot een bericht mag zijn
- de drie uitwegen voor rijen. Geen van de drie is gebouwd

## Ontwikkelen

```bash
pnpm --filter @overheid-assessment/sync test           # vitest
pnpm --filter @overheid-assessment/sync test:coverage  # 100%-gate
pnpm --filter @overheid-assessment/sync build          # tsc naar dist/
npx tsc --noEmit                                       # type-check (vanuit deze map)
```

De tests hebben geen database en geen browser nodig.

### Tests

- `test/cov/` dekt elke module apart tot 100%, met voorbeelden.
- `test/concurrency.test.ts` legt de uitkomsten van gelijktijdig werk vast.
- `test/conformance.test.ts` houdt het pakket gelijk met de backend, het
  schema en de taak-id's in `sources/`.
- `test/properties.test.ts` controleert de regels op gegenereerde states,
  bewerkingen en documenten waar buiten het pakket om in geschreven is
  (fast-check).
- `test/textProperties.test.ts` doet dat voor tekst: het verschil bij de cursor,
  de weergave in het invoerveld en `rebaseText`.
- `test/putBackProperties.test.ts` zet werk terug over een ander document.
- `test/exchange.test.ts` speelt willekeurige stappen van een paar tabbladen na
  en vergelijkt wat er getypt is met wat er opgeslagen staat. De nagemaakte
  server, de klok en de tabbladen staan in `test/helpers/`.
- `test/road.test.ts` doet dat met tabbladen die verbonden zijn met een of twee
  nagemaakte live-servers.
- `test/updates.test.ts` legt vast wat een met de hand gemaakte update doet en
  wat het pakket daarvan ziet.
- `test/size.test.ts` bewaakt de kosten.

De eigenschapstests draaien standaard met een vaste seed. Zo is elke run
dezelfde en kan een pull request niet rood worden op een geval dat niemand
eerder zag. Zelf op zoek naar nieuwe gevallen:

```bash
SYNC_PROPERTY_SEED=random pnpm test    # een nieuwe seed, tien keer zoveel gevallen
SYNC_PROPERTY_SEED=1234 pnpm test      # de seed uit een foutmelding opnieuw draaien
SYNC_PROPERTY_RUNS=5000 pnpm test      # meer gevallen met dezelfde seed
```

Een falende eigenschap noemt haar seed in de foutmelding. Met een van deze
twee variabelen krijgt een test tien minuten in plaats van vijf seconden, want
meer gevallen kosten meer tijd.

**Geef het resultaat van `fc.assert` altijd terug, of wacht erop.** Sinds
fast-check 5 geeft `fc.assert` een promise, ook voor een synchrone eigenschap.
Een test die hem laat vallen slaagt voordat de eigenschap gefaald heeft.
`holds` in `test/helpers/property.ts` doet het goed. Gebruik die.

### Verpakking

Het pakket biedt twee ingangen:

```json
"exports": {
  ".": {
    "types": "./src/index.ts",
    "@overheid-assessment/source": "./src/index.ts",
    "default": "./dist/index.js"
  }
}
```

- TypeScript leest de bron via `types`. Een afnemer heeft dus geen build nodig
  om te type-checken.
- Vite, Vitest en `tsx` lezen de bron als ze de conditie
  `@overheid-assessment/source` meekrijgen (`resolve.conditions` en
  `ssr.resolve.conditions`, of `--conditions`).
- Al het andere krijgt `dist/`. Node kan TypeScript onder `node_modules` niet
  zelf uitvoeren, dus een uitgerolde backend heeft de build nodig.

`files` bevat alleen `dist`. Een image dat de backend met `pnpm deploy --prod`
samenstelt, bouwt dit pakket daarom eerst
(`pnpm --filter @overheid-assessment/sync build`) en kopieert de map
`packages/assessment-sync` mee naar de buildstap.

De bron moet compileren met de instellingen van elke afnemer. De backend staat
op ES2023, dus hier geen nieuwere taal- of bibliotheekfuncties.
