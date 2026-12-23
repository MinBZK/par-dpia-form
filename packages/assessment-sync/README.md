# `@overheid-assessment/sync`

Met dit pakket kunnen meerdere mensen tegelijk in dezelfde vragenlijst werken
zonder elkaars werk te overschrijven.

Een vragenlijst is één stuk JSON: de **state**. Slaan twee mensen die tegelijk
op, dan moet er iemand kiezen welke versie blijft. Een **Yjs-document** heeft
dat probleem niet. [Yjs](https://docs.yjs.dev) is een bibliotheek die
wijzigingen van verschillende mensen samenvoegt, in welke volgorde ze ook
aankomen. In een open tekstveld gebeurt dat per teken, in de andere velden per
antwoord.

Dit pakket vertaalt tussen die twee: van state naar document en weer terug. De
browser en de backend gebruiken dezelfde vertaling, zodat ze een document op
dezelfde manier lezen en schrijven.

De server bewaart het document naast de state, en in de browser zijn de
invoervelden eraan gekoppeld. Waar die twee zich aan moeten houden, staat onder
[Wat de server moet regelen](#wat-de-server-moet-regelen) en
[Wat de koppeling met het formulier moet regelen](#wat-de-koppeling-met-het-formulier-moet-regelen).

Woorden die vaak terugkomen:

- **Replica**: een kopie van het document, bijvoorbeeld in een tabblad of op de
  server. Replica's sturen elkaar wijzigingen, en komen daarna op dezelfde
  inhoud uit.
- **Update**: het pakketje waarin een replica zijn wijzigingen verstuurt.
- **Client-id**: het nummer waarmee Yjs bijhoudt welke replica iets schreef.
- **Root**: een onderdeel op het hoogste niveau van het document, met een naam.
- **Rijmarker**: de aantekening in het document dat een rij bestaat.

## Wat het pakket wel en niet doet

Wel:

- een document maken uit een state (`docFromState`) en een state lezen uit een
  document (`stateFromDoc`)
- een nieuwe state over een bestaand document leggen met zo min mogelijk
  schrijfacties (`applyStateToDoc`), voor een REST-write of een herstelde
  versie terwijl anderen verbonden zijn
- losse velden schrijven (`setValue`, `setText`, `removeAnswer`,
  `addInstance`, `removeInstance`, `setCompleted`)
- zeggen welke adressen een transactie raakte (`changesOf`)
- zeggen of een document zich aan de indeling houdt (`checkDoc`) en welke
  antwoorden zonder rij zijn achtergebleven (`orphansOf`)

Niet:

- geen netwerk, geen opslag, geen autorisatie en geen aanwezigheid (wie kijkt
  waar)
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
- `{ "r": <json> }` is iets in een rij dat geen antwoord is. Dat is het nummer
  van de rij waar een geneste rij bij hoort: `"6.1": 0` in een rij van `6.1.1`.
  Het pakket bewaart het zoals het is. Het staat alleen onder een rij en is
  nooit een object met een eigen `value`: dat is een antwoord, en daarvan staat
  alleen de waarde in het document.

Een `{ "r" }` op een adres zonder rij, of met een antwoord erin, schrijft het
pakket nooit en leest het ook niet. Zo'n waarde zou terugkomen als antwoord met
de tijdstempel en de naam die de schrijver er zelf bij zette, langs `stamp`
heen. Buiten een rij kan ze zelfs een hele groep zijn. `checkDoc` meldt
`entry`, en `stateFromDoc` en `readAnswer` weigeren. De schrijvers vervangen
zo'n waarde gewoon.

De rijmarker in `instances` is `true` en niets anders. Elke andere waarde meldt
`checkDoc` als `value`, en `stateFromDoc` weigert het document dan. Een marker
komt nergens in de state terug, dus alles wat erin zou mogen staan is ruimte
die niemand ziet.

Een waarde is JSON van hooguit 16 niveaus diep. Een state komt tot 4, voor een
rij in de pre-scan-antwoorden. Dieper weigeren de schrijvers met
`InvalidStateError`, en in een document meldt `checkDoc` het als `entry` of
`value`.

Waarom een tekst een eigen root is en geen `Y.Text` als waarde in `answers`:
een genest type wordt gemaakt door wie het eerst schrijft. Doen twee mensen dat
tegelijk, dan vervangt het ene object het andere en is het typwerk van één van
beiden weg. Een root met dezelfde naam is op elke replica hetzelfde object, dus
daar blijft alles staan.

### Het nummer van de indeling

Een opgeslagen document houdt de indeling waarmee het gemaakt is. Alleen het
nummer in `meta.layout` zegt welke dat is. Wie de indeling verandert, verhoogt
daarom `LAYOUT_VERSION` in `src/layout.ts`. De server bouwt een document met
een ander nummer opnieuw op uit de state, zie
[Eén afstammingslijn](#eén-afstammingslijn).

`test/layoutVersion.test.ts` bewaakt dat. De test heeft een vast
voorbeelddocument en faalt als het pakket het anders schrijft of leest terwijl
het nummer gelijk bleef. Verhoog dan het nummer en leg het nieuwe voorbeeld
vast.

Dit nummer staat los van de versie van de app. Het pakket zelf heeft geen
versienummer: het wordt niet gepubliceerd en gaat mee met de release van de
app.

## Adressen

```
antwoordadres = sleutel | rijadres "/" sleutel
rijadres      = sleutel "[" index "]"
sleutel       = ^[0-9]+(\.[A-Za-z0-9-]+){0,31}(\[(0|[1-9][0-9]{0,8})\])?$
index         = 0 | [1-9][0-9]*
```

`sleutel` is `answerKey` uit
[`assessment-output.v2.schema.json`](../../schemas/assessment-output.v2.schema.json).
De index is een geheel getal zonder voorloopnullen. Hoe lang ze mogen zijn, staat
onder [Grenzen](#grenzen).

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

Het JSON-schema staat meer toe: 256 tekens en een index van 9 cijfers. Een state
die binnen het schema past maar buiten deze grenzen, wordt hier geweigerd met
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
  tussen de eerste en de laatste plek (S10). Dat is een grens van `diffText`,
  niet van de indeling.
- **Surrogaatparen blijven heel, emoji niet altijd.** Geen wijziging begint of
  eindigt midden in een surrogaatpaar. Een emoji uit meerdere codepunten (een
  gezin, een huidskleur) kan wel in tweeën gaan, en twee mensen die er
  tegelijk aan zitten kunnen er dus een ander teken van maken.

## Wat niet in het document staat

| Wat | Waar het blijft |
|---|---|
| `lastEditedAt`, `lastEditedBy` en elke andere eigenschap van een antwoord behalve `value` | in de opgeslagen state |
| `metadata.createdAt`, `metadata.createdBy` en elke andere sleutel in `metadata` behalve `urn` en `completedTasks` | in de opgeslagen state |
| `$schema` | `stateFromDoc` zet de vaste url |
| sleutels op het hoogste niveau die het pakket niet kent | in de opgeslagen state |

Tijdstempels en auteurs horen niet in het document, omdat de server ze zet en
de browser het document schrijft.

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

## API

```ts
// vertalen
docFromState(state, { isText, origin? }): Y.Doc
applyStateToDoc(doc, state, { isText, origin? }): number   // aantal schrijfacties
stateFromDoc(doc, { previous?, urn?, stamp? }?): AssessmentState

// losse velden, elk geeft false als het document al zo was
setValue(doc, adres, waarde): boolean                      // zet ook de marker van de rij
setText(doc, adres, tekst): boolean                        // idem
removeAnswer(doc, adres): boolean
addInstance(doc, groep, index): boolean
removeInstance(doc, groep, index): boolean
setCompleted(doc, taakId, voltooid): boolean

// lezen
readAnswer(doc, adres): { kind: 'text' | 'value', value } | { kind: 'raw', raw } | undefined
answerText(doc, adres): Y.Text                             // om een invoerveld aan te koppelen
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
4. **Garbage collection blijft aan** (`gc: true`). Dat is de standaard van Yjs.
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

De prijs: elk tabblad dat openstaat heeft een replica, en moet na een herbouw
opnieuw beginnen. Updates die daar nog niet verstuurd waren, passen niet meer op
het nieuwe document.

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

Drie regels van `diffStates` om te kennen:

- Komt of gaat een rij, dan is dat één edit: `instance_added` met de inhoud
  van de rij, of `instance_removed`. De antwoorden in die rij krijgen geen
  eigen edit.
- Rij 0 van een groep die er nog niet was, is de uitzondering. Die rij toont
  het formulier altijd al, dus haar komst is geen edit. Haar antwoorden zijn
  dat wel, elk een eigen `answer_change`. Hetzelfde geldt als de groep met
  alleen rij 0 verdwijnt.
- Hoort een geneste rij ineens bij een andere rij, dan is dat één edit van die
  geneste rij: `instance_moved`.

## Updates van een browser

Een update van een browser wordt gekeurd door de server, niet door dit pakket.
Het pakket kijkt naar een document en naar een transactie. Wat een update met
het document doet zonder dat er iets zichtbaars verandert, ziet het niet. Bij
elk van deze updates, met de hand gemaakt, blijven `checkDoc` en `changesOf`
leeg (`test/updates.test.ts`):

| Update | Wat er gebeurt |
|---|---|
| Structs die beginnen voorbij de klok die de server van die client kent | Yjs zet ze apart in `store.pendingStructs` tot het ontbrekende stuk komt. Ze worden mee opgeslagen |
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
2. **Eén client-id hoort bij één verbinding.** Elke struct in een update draagt
   de client-id van de verbinding die hem stuurt (`struct.id.client` in
   `Y.decodeUpdate(update).structs`). De server houdt bij welk id bij wie
   hoort.
3. **Alleen items.** GC- en Skip-structs worden geweigerd. Deze indeling maakt
   ze nooit: een eigenschapstest bewaakt dat elke update van de schrijvers
   alleen items bevat, onder de eigen client-id. Een browser stuurt dus updates
   die een `Y.Doc` zelf maakte (het `update`-event of `encodeStateAsUpdate`).
   Samengevoegde updates met gaten (`Y.mergeUpdates`) bevatten Skip-structs.
4. **Geen gat in de klok.** Een struct die begint voorbij de klok die de server
   van die client kent (`Y.getState(doc.store, client)`), wordt geweigerd. Over
   een websocket komen de updates van één verbinding op volgorde aan, dus een
   gat is geen pech.
5. **Geen verwijderbereik voorbij de bekende klok** van de client die het
   noemt (`Y.decodeUpdate(update).ds`), geteld na de structs van deze update.
6. **Niets blijft wachten.** Na het toepassen op de schaduwkopie zijn
   `store.pendingStructs` en `store.pendingDs` allebei `null`.
7. **Elke fout is een weigering**, ook een die `Y.applyUpdate` zelf gooit. Wat
   de schaduwkopie daarna bevat is onbekend, dus die gaat weg.
8. **Daarna de inhoud**: `changes.foreign`, `changes.meta` en `changes.prescan`
   leeg, en de geraakte adressen houden zich aan de indeling en aan het schema.
   Een adres buiten de grenzen staat in `changes.foreign`, ook als het in
   dezelfde transactie weer verdween.

Per update hoort er een controle op alleen de geraakte adressen: `changesOf`
noemt ze, `readAnswer` leest ze. De volledige `checkDoc` loopt het hele document
af en hoort bij het wegschrijven.

## Wat de koppeling met het formulier moet regelen

De regels volgen uit wat de tests laten zien.

1. **Eerst binnenkomende wijzigingen tonen, dan pas een eigen wijziging
   schrijven.** `setText` maakt de tekst gelijk aan wat het krijgt. Staat in
   het document "A B C", toont het invoerveld nog "A C" en typt iemand "!",
   dan wordt het "A C!" en is de "B" van de collega weg (S14).
2. **Rijen zoals het formulier ze toont.** `setValue` en `setText` zetten de
   marker voor een veld onder een rij zelf. Wie rechtstreeks in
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

### Wat de server en het invoerveld moeten voorkomen

Dit gebeurt er als alleen dit pakket aan het werk is, zonder de regels voor de
server en het invoerveld.

| | Situatie | Uitkomst |
|---|---|---|
| S1 | Anna en Bram voegen tegelijk een rij toe en krijgen allebei index 2. Anna vult "BSN" en "Nodig voor de aanvraag." in, Bram "IBAN", "Leveranciers" en "Voor betalingen." | Eén rij 2 met "IBAN" en "Leveranciers". "BSN" is weg. De toelichting is "Nodig voor de aanvraag.Voor betalingen." |
| S12 | Hetzelfde, maar Bram haalt zijn rij 2 weer weg voordat de twee samenkomen | Heeft Bram de hoogste client-id, dan is van Anna's rij de marker en "BSN" weg en zijn "Aanvragers" en haar toelichting wezen, die de server opruimt: haar hele rij verdwijnt. Heeft Anna de hoogste, dan blijft haar rij heel |
| S4 | Rij 1 wordt verwijderd. Bram maakt een nieuwe rij en die krijgt weer index 1. Daarna komt een bewerking binnen van iemand die offline in de oude rij 1 typte | Het getypte ("ALTIJD ") staat in de nieuwe rij, bij andere gegevens. Niets meldt dat |
| S13 | Anna vult een kort veld in ("nee"). Bram vult hetzelfde veld in en maakt het weer leeg | Heeft Bram de hoogste client-id, dan is het veld leeg en is "nee" weg. Heeft Anna de hoogste, dan staat er "nee" |
| S14 | Het invoerveld van Anna heeft een wijziging van Bram nog niet getoond en schrijft met `setText` | Brams wijziging is teruggedraaid: "A C!" in plaats van "A B C!" |
| S10 | Anna maakt van drie regels een lijst (een wijziging op drie plekken). Bram typt tegelijk " en postcode" achter de tweede regel | " en postcode- Naam\n- Adres\n- Telefoon": Brams woorden blijven, maar staan vooraan. Haalt Bram tegelijk een regel weg, dan staat die er weer |

S14 en S10 gaan over het invoerveld: zie
[`setText` en `diffText`](#settext-en-difftext). S13 is "wie het laatst
schrijft, wint" waarbij leegmaken ook schrijven is. Het valt hier op omdat
iemands antwoord verdwijnt zonder dat er iets voor in de plaats komt.

#### Rijnummers komen van de server

S1, S12 en S4 hebben één oorzaak: een rij heet naar haar index. Twee mensen die
tegelijk een rij toevoegen kiezen dezelfde index (S1, S12), en een index die
vrijkomt wordt opnieuw gebruikt (S4).

Daarom deelt de server de rijnummers uit, en geeft hij een nummer nooit een
tweede keer. Een browser vraagt om een nieuwe rij en zet zelf alleen een
marker voor rij 0 of voor een nummer dat de server uitgaf. Zonder verbinding kun
je dus geen rij toevoegen. De indeling van het document en de veld-id's in
`assessment_edits` hangen er niet van af.

### Hoort bij de keuzes

| Situatie | Uitkomst |
|---|---|
| Een document met een andere herkomst komt erbij (S9, S15, S16) | Elke tekst staat er dubbel. Zie [Eén afstammingslijn](#eén-afstammingslijn) |
| Een afbeelding is één waarde. Iemand past alleen de titel aan | De hele afbeelding gaat opnieuw over de lijn |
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
| S2 | Anna verwijdert rij 1 terwijl Bram in de toelichting typt | De rij komt terug met alleen " als zij daarom vragen". `orphansOf` noemt `2.1[1]/2.1.t` |
| S3 | Anna verwijdert rij 1 terwijl Bram een kort veld wijzigt | De rij komt terug met alleen "Burgers". `orphansOf` noemt het veld |
| S11 | Anna verwijdert actiepunt 1 (een herhaalbare vraag zonder deelvragen) terwijl Bram erin typt | ", met een aanvulling" blijft als antwoord `1.actiepunten.tekst[1]` zonder rij. Het formulier toont het niet. `orphansOf` noemt het |
| S8 | Een antwoord wordt verwijderd terwijl iemand erin typt | " Met aanvulling." blijft |
| | Een REST-write komt binnen terwijl iemand typt | Beide wijzigingen blijven |

## Ontwikkelen

```bash
pnpm --filter @overheid-assessment/sync test           # vitest
pnpm --filter @overheid-assessment/sync test:coverage  # 100%-gate
pnpm --filter @overheid-assessment/sync build          # tsc naar dist/
npx tsc --noEmit                                       # type-check (vanuit deze map)
```

De tests hebben geen database en geen browser nodig. Ze bewaken de indeling, de
vertaling en de uitkomsten S1 tot en met S17. Of de server en het formulier zich
aan hun regels houden, valt erbuiten.

### Tests

- `test/cov/` dekt elke module apart tot 100%, met voorbeelden.
- `test/concurrency.test.ts` legt de uitkomsten van gelijktijdig werk vast.
- `test/conformance.test.ts` houdt het pakket gelijk met de backend, het
  schema en de taak-id's in `sources/`.
- `test/properties.test.ts` controleert de regels op gegenereerde states,
  bewerkingen en documenten waar buiten het pakket om in geschreven is
  (fast-check).
- `test/layoutVersion.test.ts` faalt als de indeling verandert terwijl
  `LAYOUT_VERSION` gelijk blijft.
- `test/updates.test.ts` legt vast wat een met de hand gemaakte update doet en
  wat het pakket daarvan ziet.
- `test/size.test.ts` bewaakt hoeveel ruimte een bewerking in het document
  inneemt.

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
