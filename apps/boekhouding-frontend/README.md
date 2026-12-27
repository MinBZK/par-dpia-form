# Boekhouding-frontend

De samenwerkomgeving van Invulhulpen: projecten, leden, opmerkingen, versies en
het formulier uit `packages/assessment-core`. Hoe je haar start, staat in de
[README van de repo](../../README.md). De omgevingsvariabelen staan in
[docs/deployment.md](../../docs/deployment.md).

## Twee manieren om een formulier op te slaan

| | Gewone opslag | Via het document |
|---|---|---|
| Code | `src/ApiPersistence.ts` | `src/documents/` |
| Wanneer | Altijd, tenzij het document er is | `LIVE_TYPING` staat aan, de gebruiker mag wijzigen en de server geeft een document |
| Verstuurt | Alle antwoorden, met het versienummer waar ze op gebaseerd zijn | Alleen wat er veranderde |
| Een ander wijzigde hetzelfde | De gebruiker kiest | Een open tekst komt samen, van de rest blijft één waarde staan |
| Nog niet opgeslagen, in de sessieopslag | `pending:<assessment>`, na een verlopen sessie | `document:<gebruiker>:<assessment>`, de hele tijd |

`openDocument` kiest vóór het formulier op het scherm staat, en het formulier
houdt die keuze. Allebei geven ze de vorm die `PersistenceProvider` in
`assessment-core` vraagt. Staat `LIVE_TYPING` uit, dan laadt de browser niets van
het document, tenzij het tabblad er nog werk van heeft.

## Hoe `src/documents` in elkaar zit

De uitwisseling met de server zit in `packages/assessment-sync`. Lees eerst
[de README daarvan](../../packages/assessment-sync/README.md): die zegt wat deze
map moet doen.

| Bestand | Doet |
|---|---|
| `docPersistence.ts` | Zet alles in elkaar voor één formulier |
| `session.ts` | De client van één assessment in deze pagina, met de signalen van de pagina en de live-verbinding |
| `transport.ts`, `road.ts`, `storage.ts` | Verzoeken, de live-verbinding en de sessieopslag voor die client |
| `formSync.ts`, `formRows.ts` | Houdt de stores van het formulier en het document gelijk, in beide richtingen |
| `typedText.ts`, `typedValues.ts` | Wat de gebruiker hier typte, voor als een ander het weghaalt |
| `hostWrites.ts`, `bindEditor.ts` | Wat het formulier aan het document overlaat: tekst, nieuwe rijen, overgenomen en verborgen antwoorden |
| `leftAnswers.ts`, `describeLeft.ts` | De lijst "Niet-opgeslagen antwoorden" van dit tabblad |
| `interruptions.ts`, `checks.ts` | Welke antwoorden na een onderbreking de markering "Controleer dit antwoord" krijgen |
| `keptWork.ts` | De assessments waarvan het formulier dicht is en waarvan nog werk in de sessieopslag staat |
| `handOver.ts` | Geeft aan de gewone opslag wat niet in het document kwam |
| `inUse.ts` | Welke formulieren nog in de sessieopslag schrijven. Uitloggen sluit ze voordat de opslag leeg gaat |

## Als er iets misgaat

| Wat er gebeurt | Wat de gebruiker ziet | Waar de tekst is |
|---|---|---|
| Geen verbinding | "Nog niet opgeslagen" en een melding. Typen gaat door, een rij toevoegen niet | In het tabblad, en daarna vanzelf in het document |
| Het formulier gaat dicht voordat alles is opgeslagen | Op elke andere pagina een melding met "Open assessment". Uitloggen en het tabblad sluiten vragen of dat mag | In het tabblad, en in het document zodra het assessment weer opengaat. Geeft de server het assessment dan niet meer, dan op de lijst |
| Beiden wijzigden een open tekst, terwijl een van de twee langer dan tien seconden geen verbinding had | De teksten samen. Wie geen verbinding had, krijgt de markering om na te lopen | In het document |
| De server bouwde het document opnieuw op terwijl er nog tekst onderweg was | De tekst staat er weer in, met die markering. Ook als niemand anders iets wijzigde | In het document |
| Twee mensen typen tegelijk in een kort veld | Ieder ziet in het veld de eigen tekst. Na een korte pauze of bij het verlaten van het veld staat er wat is opgeslagen: een van de twee, nooit letters van allebei | De andere tekst staat in zijn geheel, één keer, op de lijst van wie hem typte. Een keuze niet: daar staat kort "Zojuist gewijzigd" bij |
| Een ander verwijdert de rij | Een melding met wat er verwijderd is, en met "Bekijk" als er iets op de lijst kwam. Kwam er niets op en was het veld ingevuld, dan staat erbij dat de versiegeschiedenis het antwoord nog heeft, met een knop daarheen. De focus gaat naar de groep eromheen of naar de stap | Was de laatste wijziging nog niet opgeslagen, dan staat de hele tekst van het veld op de lijst. Was alles al opgeslagen, dan komt er niets op de lijst en staat de tekst in de versiegeschiedenis. Weigert de server de verwijdering, dan staan de rij en de tekst er weer |
| Een ander verbergt de vraag | Een melding dat de vraag niet meer wordt getoond, en verder hetzelfde | Wat de gebruiker sinds het openen in een open tekst typte, staat op de lijst, en gaat daar af als de hele tekst weer in het formulier staat. Verder staat alles wat al was opgeslagen in de versiegeschiedenis |
| Een ander verbergt een vraag waarvan de tekst al eens verborgen was en terugkwam | Hetzelfde | Alleen wat de gebruiker sinds het terugkomen typte, staat op de lijst. De teruggekomen tekst heeft degene die de vraag verbergt, zolang het formulier daar openstaat |
| De server weigert iets | "Nog niet opgeslagen" en een melding | Op de lijst, met de reden |
| Minder rechten | Het formulier is alleen nog te lezen | Op de lijst |
| Geen toegang meer, of het assessment is weg | Een pagina die dat zegt | Op de lijst |
| De sessie is verlopen | De vraag om opnieuw in te loggen | In het tabblad, daarna terug in het document |
| Teruggezette antwoorden die dit formulier niet kan tonen | Een pagina met "Opnieuw laden" | In het tabblad, daarna via de gewone opslag |
| In een oude of ingelezen stand staat een tekst los van zijn rij, bij een andere rij dan de eerste, en een ander had in diezelfde tekst nog iets niet opgeslagen | Alleen de tekst van die ander | De losse tekst staat in de versiegeschiedenis |
| Een nieuwe versie, of geen document meer | Een melding met "Opnieuw laden" | In het tabblad, daarna via de gewone opslag of het document |

De lijst staat op elke pagina en blijft tot de gebruiker iets weghaalt, het
tabblad sluit of uitlogt. Uitloggen vraagt eerst of dat mag.
