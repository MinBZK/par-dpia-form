# Markdown in open tekstvelden

## Overzicht

Open tekstvelden (`open_text` type) bewaren hun waarde als markdown. Het invoerveld is `nldd-text-editor` uit het NLDD Design System: dat toont de opmaak terwijl je typt, met de markeringen gedimd, dus er is geen aparte leesweergave en geen schakelaar tussen bewerken en lezen. Boven het veld staat een werkbalk met de opmaakknoppen (`OpenTextToolbar.vue`).

Wat de editor opmaakt, bepaalt het design system. De omzetting die deze repo zelf doet, is er nog één:

- **PDF-export** via `markdownToPdfContent()` in `packages/assessment-core/src/utils/markdown.ts` — zet markdown om naar pdfmake Content-objecten, aangeroepen vanuit `pdfExport.ts`

De Markdown-export schrijft de opgeslagen markdown ongewijzigd weg en heeft dus geen omzetting nodig.

## Ondersteunde opmaak in de PDF

| Markdown | Voorbeeld | PDF-export |
|----------|-----------|:---|
| Paragrafen | Tekst met lege regel ertussen | ✅ |
| **Vet** | `**vet**` | ✅ |
| *Cursief* | `*cursief*` | ✅ |
| ~~Doorgehaald~~ | `~~doorgehaald~~` | Als platte tekst |
| Kopjes | `## Kop 2` | ✅ |
| Ongeordende lijsten | `- item` | ✅ |
| Geordende lijsten | `1. item` | ✅ |
| Task lists | `- [x] klaar` | Als gewone lijst, het vakje gaat verloren |
| Links | `[tekst](url)` | ✅ (klikbaar) |
| Code (inline) | `` `code` `` | ✅ (grijze achtergrond) |
| Code (blok) | ` ``` code ``` ` | ✅ (grijze achtergrond) |
| Blockquotes | `> citaat` | ✅ (grijze achtergrond) |
| Horizontale lijn | `---` | ✅ |
| Tabellen | GFM tabel-syntax | Verdwijnt |
| Afbeeldingen | `![alt](url)` | Alleen de alt-tekst blijft |

## Beveiliging

**1. Raw HTML wordt gedropt**

HTML-tags in de invoer komen niet in de PDF terecht, ook niet als letterlijke tekst. Zowel het `html`-bloktoken als het inline `html`-token wordt overgeslagen.

**2. Afbeeldingen leveren geen externe request op**

pdfmake krijgt geen afbeelding aangereikt, alleen de alt-tekst. De URL verdwijnt, dus er wordt niets geladen dat een tracking-pixel of andere payload kan zijn.

**3. Link-protocollen zijn beperkt tot een allowlist**

Alleen `https:`, `http:` en `mailto:` worden een klikbare link. Elk ander protocol (waaronder `javascript:`, `data:` en `vbscript:`) wordt gestript: de link-tekst blijft staan, de link zelf niet.

```markdown
Invoer:  [klik hier](javascript:alert(1))
PDF:     klik hier              (geen link)

Invoer:  [website](https://example.com)
PDF:     website                (klikbaar, onderstreept)
```

## Bekende beperkingen

- **Tabellen** verdwijnen uit de PDF: er is geen pdfmake-equivalent aangemaakt, en het onbekende blok-token valt in de `default`-tak van `processBlockTokens`
- **Task lists** verliezen hun vakje, waardoor afgevinkt en niet-afgevinkt in de PDF identiek zijn
- **Een regel die met vier spaties inspringt** wordt in de PDF een codeblok, terwijl de editor hem als gewone tekst toont
