# NLDD in een Vue-SPA

De componenten van `@nldd/design-system` zijn Lit web components met een shadow
root. Deze repo rendert ze vanuit Vue-templates. De officiële skills
`nldd-design` (naslag) en `nldd-design-build` (bouwen) zijn de bron voor
attributen, slots, tokens en patronen. Wat hieronder staat, is alleen wat we in
*deze* repo zijn tegengekomen en niet uit die skills volgt. Spreekt iets hier de
skill tegen, dan wint de skill.

Zusterproject: Wies (`~/wies`) gebruikt hetzelfde design system server-gerenderd
met htmx. De lessen daar over swap-timing (`await el.updateComplete` voor
`show()`, `href` naast `hx-get`) gelden hier niet — Vue kent die swap-grens niet.
Wat wél overdraagbaar is, staat hieronder.

## Importeren: per component, niet de hele bundle

Wies vendort `nldd.min.js` als één `<script>`-tag, want daar is geen bundler.
Hier is Vite er wel, dus importeer per component:

```ts
import '@nldd/design-system/button'
import '@nldd/design-system/form-field'
```

Eén `import '@nldd/design-system/styles'` per app laadt `global.css` — de
variant *met* `rijksoverheid-fonts.css`. Er bestaat ook `styles/system-font`
zonder RijksSans (het font is licentiebeperkt tot Rijksoverheidspublicaties,
zie `NOTICES.md`); die willen we hier niet, anders valt de huisstijl terug op
`system-ui`.

## Namen en attributen niet raden

Een onbekende icoonnaam rendert **stil niets**, een onbekende `variant` valt
terug op de default, en een attribuut dat niet bestaat wordt genegeerd zonder
waarschuwing. De naam die logisch klinkt is vaak net niet de echte
(`edit` → `pencil`, `tertiary` → `neutral-transparent`).

Twee bronnen die niet kunnen liegen, allebei in het geïnstalleerde package:

- `custom-elements.json` — per component alle attributen, slots en events.
- `dist/components/content/icon/icon-registry.js` — de geldige icoonnamen.

```js
// alle geldige icoonnamen
const { iconRegistry } = await import('@nldd/design-system/dist/components/content/icon/icon-registry.js')
console.log([...iconRegistry.keys()])
```

Niet gissen in de geminificeerde bundle.

### Een menu heet naar zijn knop

Zonder eigen `accessible-label` neemt `nldd-menu` de naam van de knop waar het
aan hangt (de `text` of `accessible-label` van die knop), en een submenu de
tekst van het item dat het opent. Geef dus vooral de knop een naam. Zet
`accessible-label` op het menu alleen als het menu anders moet heten dan zijn
knop.

## Foutmeldingen: geen `error-message` meer

`error-message` en `nldd-form-field-error-text` bestaan niet meer. Een melding
is een `nldd-validation-item` in een `nldd-validation-list`, en een fout die
alleen de app kan vaststellen noemt het veld in `unmet`. Het patroon staat in de
skill (`nldd-validation-list` in `nldd-design`). Een achtergebleven
`error-message` of `nldd-form-field-error-text` geeft geen waarschuwing: de
melding verschijnt dan stil niet, of juist altijd.

## Begrippen: `nldd-term`

Een begrip in lopende tekst is een `nldd-term`. Bouw geen eigen tooltip. Een
korte uitleg in platte tekst gaat in `definition`, een uitleg met opmaak in een
eigen `nldd-popover` via `popovertarget`.

De begrippen uit de YAML komen als `span.aiv-definition` binnen via `v-html`
(`script/definition_enricher.py`). `useDefinitionTerms` (in `Form.vue`) zet die
om naar een `nldd-term` met een gedeelde popover. Nieuwe tekst met begrippen
hoeft daar niets voor te doen.

Een `nldd-term` kan nog niet in het `label` van `nldd-form-field`,
`nldd-radio-button-field` of `nldd-checkbox-field` (upstream
[#549](https://github.com/NederlandseDigitaleDienst/design-system/issues/549)).
Daarom heeft een vraag of antwoord met een begrip een eigen `<label>` met een
kaal `nldd-radio-button` of `nldd-checkbox` en een platte `accessible-label`
(`FormField.vue`). Een klik op een begrip in zo'n `<label>` zet anders ook de
keuze om: `keepTermClickFromLabel` houdt hem tegen. Gaat #549 dicht, dan kan dit
terug naar de `*-field`-componenten.

## Dialoogknoppen eerst in de bron

In `nldd-modal-dialog`, `nldd-inline-dialog` en `nldd-banner` komen de
`slot="actions"`-knoppen **vóór** de inhoud. De interne `nldd-button-group`
verbergt `::slotted(:nth-child(n + 4))`, en `:nth-child` telt ook de inhoud van
het default slot mee. Drie inhoudselementen vóór de knoppen en ze zijn weg,
zonder waarschuwing ([NLDD #558](https://github.com/NederlandseDigitaleDienst/design-system/issues/558)).
De knoppen landen in hun eigen slot, dus op het scherm en voor toetsenbord en
screenreader verandert de volgorde niet. `pnpm check:dialog-actions` dwingt
dit af in CI. Is #558 opgelost, dan kan die controle weg.

## Gebruik wat het DS al heeft

Voor je eigen CSS schrijft: bestaat er een component voor?

- **Formulierritme**: `nldd-form` zet de verticale gaps zelf, met container
  queries en een `:has()`-guard zodat verborgen velden geen ruimte innemen.
  Eigen `margin-block-end` op `nldd-form-field` doet dat allemaal niet.
  Zet je eigen `<form>` als direct kind van `nldd-form` — dan spiegelt het
  component de attributen in plaats van Vue's nodes te verplaatsen.
- **Afstand en kolommen**: `nldd-container`, `nldd-spacer`, `nldd-box`.
- **Lijsten en tabellen**: `nldd-list`, `nldd-table` en de cellen.

Een eigen media query voor een mobiele variant is bijna altijd een teken dat je
het verkeerde component gebruikt.

## Eigen CSS op een `nldd-*` element

Mag, maar alleen met een comment erboven die uitlegt **waarom het component het
zelf niet kan** (render-timing, shadow-DOM-grens, of een gat in het DS). Lukt
die zin niet, dan is het smaak-styling en hoort de regel weg. Stuur bij
voorkeur via attributen en slots. De paar `--components-*`-tokens die er zijn,
zijn themahaken die een thema zet. Een tokenset per component is er niet, dus
zoek er geen. Grijp nooit in de shadow DOM zelf.

Kan iets écht niet via die weg, meld het als issue bij het design system (skill
`nldd-design-contribute`) in plaats van er stil omheen te werken.

## Kleur: controleer in beide thema's

`--semantics-*` en `--primitives-color-*` zijn `light-dark()`-paren; alleen
`--primitives-color-reference-*` staat vast. Een hardcoded hex ziet er in het
lichte thema goed uit en breekt pas in het donkere.

Let op de fallback in `var(--token, #eef7fb)`: die hex is *niet* themabewust en
slaat aan zodra de tokennaam een typefout heeft — een niet-bestaand token is
geldige CSS. Meet contrast met canvas-rasterisatie, niet met een regex op
`rgb()`: het DS levert `oklch()` en een regex meet dan stilletjes niets.
