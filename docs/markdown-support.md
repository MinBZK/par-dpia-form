# Markdown in open tekstvelden

## Overzicht

Open tekstvelden (`open_text` type) bewaren hun waarde als markdown. Het invoerveld is `nldd-rich-text-editor` uit het NLDD Design System: dat toont de opmaak terwijl je typt, met de markeringen gedimd, dus er is geen aparte leesweergave en geen schakelaar tussen bewerken en lezen. Boven het veld staat een werkbalk met de opmaakknoppen (`OpenTextToolbar.vue`).

Wat de editor opmaakt, bepaalt het design system. De omzetting die deze repo zelf doet, is er nog één:

- **PDF-export** via `markdownToPdfContent()` in `packages/assessment-core/src/utils/markdown.ts` — zet markdown om naar pdfmake Content-objecten, aangeroepen vanuit `pdfExport.ts`

De Markdown-export schrijft de opgeslagen markdown ongewijzigd weg en heeft dus geen omzetting nodig.

## Ondersteunde opmaak in de PDF

| Markdown | Voorbeeld | PDF-export |
|----------|-----------|:---|
| Paragrafen | Tekst met lege regel ertussen | ✅ |
| **Vet** | `**vet**` | ✅ |
| *Cursief* | `*cursief*` | ✅ |
| ~~Doorgehaald~~ | `~~doorgehaald~~` | ✅ |
| Kopjes | `## Kop 2` | ✅ |
| Ongeordende lijsten | `- item` | ✅ |
| Geordende lijsten | `1. item` | ✅ |
| Task lists | `- [x] klaar` | Als lijst met `[x]` / `[ ]` ervoor |
| Links | `[tekst](url)` | ✅ (klikbaar) |
| Code (inline) | `` `code` `` | ✅ (grijze achtergrond) |
| Code (blok) | ` ``` code ``` ` | ✅ (grijze achtergrond) |
| Blockquotes | `> citaat` | ✅ (grijze achtergrond) |
| Horizontale lijn | `---` | ✅ |
| Tabellen | GFM tabel-syntax | De pijp-regels als platte tekst |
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

## De PDF volgt de tekstverwerker

Drie gevallen zijn bewust zo geregeld dat de PDF toont wat de invuller in de tekstverwerker zag:

- **Een tabel** wordt geen pdfmake-tabel. De tekstverwerker maakt een markdown-tabel niet op (het design system ondersteunt dat niet), dus de PDF houdt de pijp-regels als platte tekst aan. Een getekende tabel zou juist afwijken van het scherm.
- **Een regel die met vier spaties inspringt** blijft gewone tekst. De tokenizer voor ingesprongen code staat uit (`noIndentedCode`), omdat de tekstverwerker zo'n regel ook als tekst toont. Een blok tussen ``` blijft wel code.
- **Een afvinklijstje** krijgt `[x]` of `[ ]` voor het item. Geen ☑ of ☐: RijksoverheidSansText bevat 231 glyphs en geen symbolen, dus een unicode-vakje komt als leeg blokje uit de PDF.

## Bekende beperkingen

- **Afbeeldingen** leveren alleen hun alt-tekst op (bewuste securitykeuze)
- **Een tabel, geneste lijst of horizontale lijn binnen een lijstitem** valt weg uit de PDF
- **Een citaat of codeblok binnen een lijstitem** verliest zijn opmaak en plakt aan de tekst ervoor: `- a` met daaronder `> q` wordt "aq"
