# Invulhulpen voor pre-scan, DPIA en IAMA

Pre-scan-, DPIA- en IAMA-assessment-applicatie voor de overheid, gebouwd op het NLDD Design System (`@nldd/design-system`, Lit web components van de Nederlandse Digitale Dienst).

## Structuur

pnpm monorepo met workspaces:

- `packages/assessment-core` — gedeelde assessment-engine (formulierweergave, navigatie, validatie, PDF-export)
- `apps/boekhouding-frontend` — Vue 3 SPA met multi-user projectbeheer, Keycloak-login
- `apps/boekhouding-backend` — Fastify REST API, PostgreSQL via Drizzle ORM
- `apps/standalone-form` — standalone formulier zonder backend (single HTML export)
- `sources/` — YAML-bronnen voor Pre-scan-, DPIA- en IAMA-assessments
- `containers/` — Containerfiles, nginx.conf, compose.yaml voor development en productie

## Conventies

- Taal: code in het Engels, UI-teksten en foutmeldingen in het Nederlands
- Comments in code: Engels
- Styling: NLDD Design System (`@nldd/design-system`, Lit web components met `nldd-*` tags), geen `<style scoped>` in Vue-componenten. Vue moet `nldd-*` als custom elements herkennen (`isCustomElement` in de vite- en vitest-configs).
- Package scope: `@overheid-assessment/*`
- Node: de versie in `.node-version` (gelijk aan de Containerfiles). pnpm staat vast in `containers/package.json` + `package-lock.json` en Dependabot bumpt die. CI en de Containerfiles installeren hem met `npm ci --prefix containers`. Geen corepack: dat zit vanaf Node 25 niet meer in Node
- Transitive dependencies van `assessment-core` (zoals `pdfmake`) moeten ook in de consumerende app staan als Vite ze niet resolved via de workspace-link. In de container-omgeving worden ze automatisch mee-geïnstalleerd via `pnpm install`.
- Geen eenregelige wrapper-functies — roep de oorspronkelijke functie direct aan

## Pull requests

Weeg bij elke PR af of `CHANGELOG.md` bijgewerkt moet worden. Meestal wel. Voeg toe onder `## [Unreleased]`, in de bestaande secties (`Toegevoegd` / `Gewijzigd` / `Opgelost` / `Beveiliging` / `Onder de motorkap`). Schrijf voor gebruikers van de invulhulp: wat merken zij ervan, niet welke functie is aangepast. Puur technische wijzigingen gaan kort onder "Onder de motorkap".

Overslaan mag bij uitzondering, en dan bewust: een wijziging die niemand buiten de repo merkt (losse dependency-bump zonder gedragsverandering, typo in een comment, testonderhoud). Bij twijfel: wel opnemen.

## Ontwikkelen

```bash
# Volledige stack (backend + frontend + Keycloak + PostgreSQL)
podman compose -f containers/compose.dev.yaml up -d
pnpm db:seed  # testdata laden (idempotent, na eerste keer optioneel)

# Alleen standalone formulier (geen backend nodig)
npm ci --prefix containers   # pnpm in de vastgezette versie
export PATH="$PWD/containers/node_modules/.bin:$PATH"
pnpm install
pnpm dev
```

### Compose override voor host-specifieke poorten of reverse proxy

`containers/compose.dev.yaml` staat vast (gecommit) en gaat uit van directe poort-bindings (5432, 8080, 3000, 5174, 5175). Voor hosts waar die poorten bezet zijn of waar een reverse proxy (bijv. Caddy) voor staat, gebruik een niet-gecommitte `containers/compose.override.yaml`:

```bash
podman compose -f containers/compose.dev.yaml -f containers/compose.override.yaml up -d
```

Let op: compose voegt lijsten **samen** in plaats van te vervangen. Alleen een override met `ports: - "5433:5432"` levert zowel `5432:5432` als `5433:5432` op (en faalt als 5432 bezet is). Gebruik de YAML-tag `!override` om de lijst te **vervangen** (en `!reset []` om 'm leeg te maken). Let op: `!reset` gevolgd door lijst-items doet niet wat je zou denken: de docker-compose-provider wist de lijst én negeert de opgegeven items. Gebruik daar dus `!override`:

```yaml
services:
  postgres:
    ports: !override
      - "5433:5432"
  keycloak:
    ports: !reset []     # niet rechtstreeks exposen; via reverse proxy
  backend:
    ports: !override
      - "3001:3000"
```

Host-lokale bestanden die bij zo'n override horen (`Caddyfile.local`, `certs/`, `compose-dev-keycloak.local.json`, `compose.override.yaml`) staan in `.gitignore` en worden niet gedeeld tussen machines.

### TypeScript-configs met extends

De tsconfigs in `apps/*` en `packages/*` erven gedeelde instellingen via `extends` (bijv. `@vue/tsconfig/tsconfig.dom.json`). Houd project-specifieke afwijkingen in de bestaande `tsconfig.json` / `tsconfig.app.json` / `tsconfig.node.json`; voeg geen lokale override-bestanden toe. Cross-package type-resolution loopt via pnpm workspace-links, niet via TypeScript `references`.

## Backend

- Fastify 5, TypeScript, ESM (`"type": "module"`)
- Database: PostgreSQL 17 via Drizzle ORM
- Auth: Keycloak JWT-verificatie via `jose` met audience-validatie (geen cookies/sessies)
- Migraties: `pnpm db:generate` → `pnpm db:migrate`
- Realm: `invulhulpen`, client: `boekhouding-frontend`
- API-routes onder `/api/v1/` (NL GOV API Design Rules: major versie in URI-pad)
- Foutresponses: `application/problem+json` (RFC 9457)
- Security: `@fastify/helmet` (security headers), `@fastify/rate-limit`, `API-Version` response header
- Env-variabelen, de schaalgrenzen en het DB-connectiebudget staan in `apps/boekhouding-backend/README.md`

## Frontend

- Vue 3 Composition API, TypeScript, Vite
- Auth: `keycloak-js` met `onLoad: 'check-sso'` (publieke pagina's zonder login, router guard voor beschermde routes)
- API-calls via `api.ts` naar `/api/v1/`, Bearer token via `useAuth().getToken()`
- Gedeelde componenten komen uit `@overheid-assessment/core`
- Dialogen: `nldd-modal-dialog` via het show()/hide()-spiegelpatroon (ref op de host, `watch(open)` → `show?.()`/`hide?.()`, `@close` → emit; voor non-dismissable dialogen heropenen-op-close). Veilige actie is de primary, destructieve `appearance="destructive"` (NLDD-richtlijn).
- Knoppen: direct `nldd-button` met `appearance` (`primary`/`secondary`/`accent-transparent`/`neutral-transparent`/`destructive`), `size` (`xs`/`sm`/`md`), `start-icon`/`end-icon`. Iconen: `nldd-icon icon="..."` (namen uit de NLDD-registry). Kebab-menu's: gedeeld `KebabMenu` (nldd-icon-button met een `nldd-menu` in het `popup`-slot; de knop ankert en togglet de menu zelf). Let op: `nldd-menu` is zelf de popover (niet nesten in `nldd-popover`).
- NLDD-componenten renderen in shadow DOM: aria-labelledby/for koppelt niet over de grens, gebruik `accessible-label` (plain text). Begrippen zijn `nldd-term`. Een vraag of antwoord met een begrip houdt een eigen `<label>` in light DOM, met een kaal `nldd-radio-button`/`nldd-checkbox` en een platte `accessible-label`: een `nldd-term` kan nog niet in het `label` van de `*-field`-componenten (zie `rules/nldd-integration.md`). NLDD-velden leveren hun waarde in `event.detail` - lees `event.detail?.value ?? event.target.value`.

## NLDD-plugin voor Claude Code

Het NLDD-team publiceert een Claude Code-plugin met de componentreferentie, de
changelog per versie en de ontwerprichtlijnen van het design system. Gebruik die
bij elke UI-wijziging: hij zegt welke attributen, slots en tokens een component
echt heeft, in plaats van dat je het gokt.

Draait de plugin nog niet, installeer hem dan zo (de marketplace van de NLDD):

```
/plugin marketplace add NederlandseDigitaleDienst/ai-plugins
/plugin install nldd-design-system@nldd
```

De plugin heet `nldd-design-system` en heeft deze skills:

- `nldd-design`: de naslag. `reference.md` (alle `nldd-*`-elementen met
  attributen, slots, events en icoonnamen), `changelog.md` en
  `design-guidelines.md` (de ontwerpkeuzes: invoer, navigatie, feedback,
  microcopy).
- `nldd-design-build`: bouwen. Hoe je componenten stuurt, de tokenlagen, de
  patronen en werkende voorbeelden.
- `nldd-design-upgrade` (versie verhogen: lees elke `Breaking`-sectie tussen
  jouw versie en de doelversie), `nldd-design-validate` (`nldd lint`) en
  `nldd-design-contribute` (iets melden bij het design system).

De oude skill `nldd` is alleen nog een wegwijzer naar deze skills. Houd de
plugin-versie gelijk aan de `@nldd/design-system`-versie in `package.json`: de
referentie hoort bij precies die release.

**Laad vóór elke UI-wijziging met `nldd-*` de skill `nldd-design-build`, en zoek
attributen, slots, tokens en patronen op in `nldd-design`.** De skill is de bron
van waarheid, niet je geheugen en niet deze instructies. Spreekt iets hier de
skill tegen, dan wint de skill: werk de instructie dan bij.

Kom je iets tegen dat niet via attributen of slots kan, meld het dan als issue
bij het design system: de skill `nldd-design-contribute` zegt hoe. Een eigen
lijst in de repo houden we niet bij.

Wat de skills niet dekken, de valkuilen die we in *deze* repo tegenkwamen
(importeren per component, namen verifiëren tegen het package, foutmeldingen,
begrippen in labels, eigen CSS voorleggen), staat in
`rules/nldd-integration.md`. Daar hoort alleen wat de skill niet al zegt.

## Ontwerpinstructies

Deze regels komen steeds terug bij review; houd je eraan voordat je een scherm oplevert.

**Tekstkleur.** Lopende tekst, labels, koppen en waarden krijgen de gewone tekstkleur. Grijs (`--semantics-content-secondary-color`) is alleen voor tekst die echt ondergeschikt is: een veldtoelichting, een tijdstempel, een bijschrift. Nooit voor een alinea die iemand moet lezen, nooit voor een label bij een invoerveld. Zet nooit zelf een grijstint op iets dat de gebruiker als inhoud leest. Rendert een NLDD-component zijn eigen tekst grijs (bijvoorbeeld de `supporting-text` van `nldd-text-cell`), dan is dat de keuze van het design system en laat je die staan - maar meld het als je twijfelt of die tekst daar wel ondergeschikt is.

**Stuur componenten via attributen en slots, niet via overrides.** Wil je een NLDD-component er anders uit laten zien, kijk dan eerst of een attribuut, een slot of een ander component het doet. Een tokenset per component bestaat niet: de paar `--components-*`-tokens die er zijn, zijn themahaken die een thema zet, niet de app. Bouw je een eigen element, kleur dat dan met `--semantics-*`, `--primitives-*` en de `--context-*`-tokens (skill `nldd-design-build`, "CSS-variabelen"). Grijp nooit in de shadow DOM en overschrijf nooit wat een component zelf tekent. Kan het niet via die weg, koppel dat dan terug in plaats van er stil omheen te werken. Vaak is het een gat in het design system dat een issue verdient.

**Geen nieuwe eigen CSS zonder akkoord.** Bouw het met NLDD-componenten en probeer ook combinaties. Lukt dat niet, leg dan eerst voor wat je hebt geprobeerd en welke CSS je wilt toevoegen. Zie `rules/nldd-integration.md`.

**Bouw niet na wat het DS al heeft.** Kijk eerst of er een component of een layout-primitive voor bestaat. Lijsten en tabellen (`nldd-list`, `nldd-table`, de cellen), formulierritme (`nldd-form`, `nldd-form-section`, `nldd-form-actions`), afstand en kolommen (`nldd-container`, `nldd-spacer`, `nldd-box`). Een eigen media query voor een mobiele variant is bijna altijd een teken dat je het verkeerde component gebruikt: `nldd-container layout="grid"` vouwt zelf om, een lijstrij past zich zelf aan.

**Controleer in beide thema's.** Alle `--primitives-color-*` en `--semantics-*` zijn `light-dark()`-paren; alleen `--primitives-color-reference-*` staat vast. Een hardcoded hex of een reference-token ziet er in donker thema fout uit. Meet contrast met een canvas-rasterisatie, niet met een regex op `rgb()`: het DS levert `oklch()` en een regex meet dan stilletjes niets.

**Chroom verdient zijn plek.** Twee navigatie-ingangen naast elkaar die hetzelfde doen (een terugknop en een menu-item naar dezelfde plek) is er een te veel. Het logo linkt al naar de startpagina.

## Database

- Credentials dev: `parassessment` / `parassessment`
- Schema in `apps/boekhouding-backend/src/db/schema.ts`
- Na schemawijziging: `pnpm db:generate` en controleer gegenereerde SQL (Drizzle kan DROP+CREATE genereren i.p.v. ALTER TABLE RENAME). Controleer ook dat gegenereerde migraties geen `"public".` schema-prefix gebruiken bij tabelreferenties — nieuwere drizzle-kit versies voegen dit toe, maar eerdere migraties gebruiken het niet, wat FK-fouten veroorzaakt in containers.
- Testdata: `pnpm db:seed` (script in `scripts/seed-dev.ts`, niet in productie-code). Idempotent — kan herhaaldelijk gedraaid worden. Vereist draaiende PostgreSQL.

## Keycloak dev-omgeving

- Config: `containers/compose-dev-keycloak.json` (realm import bij eerste start)
- Admin: `admin` / `admin` op http://localhost:8080
- Testgebruikers: `sam@example.com` / `welkom123`, `noor@example.com` / `welkom123`
- Na wijziging realm config: `podman compose -f containers/compose.dev.yaml down -v && podman compose -f containers/compose.dev.yaml up -d`
- Na wijziging backend/frontend code in containers: `podman compose -f containers/compose.dev.yaml up -d --build`

## Testing & coverage

Elke workspace test met **Vitest**. Scripts per workspace: `test` (`vitest run`) en `test:coverage` (`vitest run --coverage`). Volledige suite zoals CI: `pnpm -r --if-present test:coverage` (backend vereist `TEST_DATABASE_URL`, zie hieronder).

- **Coverage-provider: istanbul, niet v8.** v8 kan ongedekte Vue SFC's niet parsen (PARSE_ERROR via rollup); istanbul instrumenteert via de Vite-transformpipeline, dus `.vue`-bestanden tellen volwaardig mee. Daarom staat `@vitejs/plugin-vue` ook in de devDeps van `assessment-core`.
- **100%-drempel, hard afgedwongen.** Élk bronbestand telt mee, niet alleen geïmporteerde: alle vier configs zetten `coverage.include: ['src/**']`, en vitest 4 rapporteert standaard álle matchende bestanden (de oude `coverage.all: true`-vlag is in vitest 4 uit het `CoverageOptions`-type verwijderd en niet meer nodig). Alle vier hebben `thresholds` op 100 voor statements/branches/functions/lines. Nieuwe of gewijzigde code moet de dekking op 100% houden — anders faalt CI.
- **Uitsluitingen** (`coverage.exclude`): alleen niet-uitvoerbare/bootstrap-bestanden — `*.d.ts`, `src/index.ts` (barrel), `src/assets/**` (CSS/fonts), en backend `db/migrate.ts` + `db/migrations/**`.
- **Testbestanden**: hand-geschreven tests in `test/`. De fijnmazige per-module dekkingstests staan onder `test/cov/` als `<naam>.cov.test.ts` — één self-contained bestand per bronmodule (dekt dat bestand zelfstandig, los van andere tests).
- **`istanbul ignore` alleen voor aantoonbaar onbereikbare defensieve code**, telkens mét een `-- reden`-justificatie. Geef de voorkeur aan een echte test, of het verwijderen van dode code, boven een ignore.
- **Snel één bestand controleren**: `pnpm --filter <pkg> exec vitest run <testbestand> --coverage --coverage.include='<bronbestand>'` — dan meet de drempel-100 alléén dat bestand, dus **exit 0 = bestand op 100%**.

### Backend-tests (integratie, vereisen Postgres)

- Draaien tegen een echte Postgres-testdatabase via `app.inject()` (de app wordt niet gemockt). Auth end-to-end met echte JWT's tegen een loopback-JWKS (`test/helpers/testJwks.ts`).
- Env `TEST_DATABASE_URL` (default `postgresql://parassessment:parassessment@localhost:5432/parassessment_test`). De database moet bestaan; migraties draaien idempotent in `test/setup.ts`.

  ```bash
  # eenmalig: testdatabase aanmaken (dev-postgres moet draaien)
  podman exec containers-postgres-1 psql -U parassessment -d parassessment -c "CREATE DATABASE parassessment_test"
  TEST_DATABASE_URL="postgresql://parassessment:parassessment@localhost:5432/parassessment_test" \
    pnpm --filter @overheid-assessment/boekhouding-backend test
  ```

- `fileParallelism: false` — suites delen één DB; `truncateAll` in `beforeEach` houdt tests geïsoleerd. Seed-helpers: `test/helpers/fixtures.ts`.

### standalone-form

- Heeft een **aparte** `vitest.config.ts`, los van `vite.config.ts`: de productie-vite-config laadt de singlefile-/favicon-inline-plugins die onder Vitest niet nodig (en storend) zijn.

## Containers & CI/CD

- Container config: `containers/` directory met Containerfiles, nginx.conf, compose.dev.yaml
- Frontend: `nginxinc/nginx-unprivileged` op poort 8080, security headers conform NCSC/BIO2
- Lokaal bouwen: `podman build -f containers/frontend/Containerfile -t frontend .` (vereist `sources/generated/`)
- CI: GitHub Actions workflows in `.github/workflows/` (main is leidend; zie `docs/deployment.md`):
  - `deploy-acceptatie.yaml` — bouwt frontend + backend containers → GHCR en werkt ZAD-deployment `acceptatie` bij (push naar main)
  - `deploy-productie.yaml` — promoot de acceptatie-images naar de CalVer-tag (geen rebuild) en werkt ZAD-deployment `productie` bij; `workflow_dispatch`-only, gestart door `release.yaml` (of handmatig)
  - `pr-images.yaml` — bouwt en scant beide images op elke PR naar main of een `feature/**`-branch; publiceert naar GHCR en zet een preview-omgeving op (kloon van `acceptatie`) alleen bij het label `preview`
  - `release.yaml` — bij een CalVer-tag: maakt de GitHub-release (changelog-notes), start daarna `deploy-productie`, en hangt het standalone formulier (offline single-file) als release-asset aan
  - `build-standalone.yaml` — bouwt standalone formulier als artifact (main branch)
  - `test.yaml` — type-check, tests én coverage (100%-drempel over alle workspaces; Postgres-service voor backend-integratietests)
- GHCR images: `ghcr.io/minbzk/par-dpia-form/frontend` en `/backend` (publiek leesbaar); previews onder `preview/`

## Assessment state format

Eén unified format voor DB (`cachedState`), file export én API communicatie. Gevalideerd door `schemas/assessment-output.v2.schema.json`.

```json
{
  "$schema": "...assessment-output.v2.schema.json",
  "metadata": {
    "createdAt": "2026-03-20T12:00:00Z",
    "urn": "urn:nl:dpia:3.0",
    "completedTasks": ["0", "1"]
  },
  "answers": {
    "0.1": { "value": "Inleiding", "lastEditedAt": "..." },
    "2.1": [
      { "_index": 0, "2.1.1": { "value": "E-mailadres" }, "2.1.2": { "value": "Medewerkers" } },
      { "_index": 2, "2.1.1": { "value": "Telefoon" }, "2.1.2": { "value": "Klanten" } }
    ]
  }
}
```

- Geen namespace-wrapping (`prescan`/`dpia`/`iama`) — namespace afgeleid uit `metadata.urn` (bijv. `urn:nl:prescan`, `urn:nl:dpia`, `urn:nl:iama`)
- Repeatable groepen als arrays met `_index` per element (gaps mogelijk bij verwijdering)
- Een rij van een herhaalbare groep binnen een herhaalbare groep noemt onder het id van de bovenliggende groep de `_index` van de rij waar hij bij hoort: `"6.1.1": [{ "_index": 1, "6.1": 0, ... }]`. Weggelaten als beide indexen gelijk zijn. Oudere states missen dit gegeven, zie `rebuildNestedInstances` in `applyState.ts`
- `completedTasks` in `metadata`, geen apart `taskState` object
- `taskInstances` worden NIET opgeslagen — herbouwd bij laden uit task definities + answers
- `currentRootTaskId` en `activeNamespace` zijn UI-state → `localStorage` (per assessmentId)

### URN field identifiers (assessment_edits tabel)

De `assessment_edits` tabel gebruikt URN-based field IDs conform RFC 8141 r-component syntax:

- `urn:nl:dpia:3.0?=task_id=2.1.3` — niet-herhaalbaar veld
- `urn:nl:dpia:3.0?=task_id=2.1.3&task_index=0` — herhaalbaar veld met index
- `urn:nl:dpia:3.0?=task_id=completed.1` — sectie-voltooiing

De `?=` is de URN r-component (resolution), niet een typo voor `?`.

## Markdown in open tekstvelden

Open tekstvelden (`open_text` type) bewaren hun waarde als markdown. Het invoerveld is `nldd-rich-text-editor`: die toont de opmaak terwijl je typt, dus er is geen leesweergave en geen schakelaar. De werkbalk erboven staat in `OpenTextToolbar.vue`.

### Architectuur

- `packages/assessment-core/src/utils/markdown.ts` — één output: `markdownToPdfContent()` levert pdfmake Content-objecten voor de PDF-export (`pdfExport.ts`). Er is geen HTML-renderer meer: die hoorde bij de verdwenen preview-modus.
- De Markdown-export schrijft de opgeslagen markdown ongewijzigd weg.
- Wat de editor zelf opmaakt, bepaalt het design system, niet deze repo. Een markdown-tabel hoort daar niet bij: die blijft in de editor staan als kale pijp-regels.

### Beveiligingsmaatregelen in het PDF-pad

| Maatregel | Implementatie |
|-----------|---------------|
| Raw HTML dropping | `html`-tokens worden overgeslagen, inline en als blok — ook niet als letterlijke tekst |
| Image stripping | een image-token levert alleen zijn alt-tekst, de URL verdwijnt |
| Protocol allowlist (links) | Alleen `https:`, `http:` en `mailto:` worden klikbaar. `javascript:`, `data:`, `vbscript:` etc. worden gestript: de link-tekst blijft, de link niet. |

### Ondersteunde markdown-features in de PDF

Paragraphs, headings, bold, italic, strikethrough, ordered/unordered lists, code (inline + block), blockquotes, horizontal rules, links.

### De PDF volgt de tekstverwerker

- Een tabel wordt geen pdfmake-tabel maar platte pijp-regels, want de tekstverwerker maakt een markdown-tabel ook niet op
- Een regel met vier spaties inspringing blijft tekst (`noIndentedCode` zet de tokenizer voor ingesprongen code uit); een blok tussen ``` blijft code
- Een afvinklijstje krijgt `[x]` / `[ ]`, geen ☑/☐: RijksoverheidSansText heeft 231 glyphs en geen symbolen, dus unicode-vakjes worden lege blokjes

### Bekende beperkingen

- Afbeeldingen leveren alleen hun alt-tekst op (security-first beslissing)
- Een tabel, geneste lijst of horizontale lijn binnen een lijstitem valt weg
- Een citaat of codeblok binnen een lijstitem verliest zijn opmaak en plakt aan de tekst ervoor

## Debugging en verificatie

- Gebruik Playwright (via MCP) om UI-issues zelf te onderzoeken en te verifiëren. Log in als testgebruiker, navigeer naar de relevante pagina, en controleer het resultaat — zonder de gebruiker om screenshots te vragen.
- Bij visuele bugs of onverwacht gedrag: neem een screenshot, inspecteer de DOM via snapshots, en lees console messages om de oorzaak te achterhalen.
- Test altijd zowel de **standalone form** (`localhost:5175`) als de **boekhouding-frontend** (`localhost:5174`). Beide gebruiken assessment-core maar met verschillende persistence providers.
- Sluit na een Playwright-testronde altijd de browser met `browser_close` om te voorkomen dat Chrome-processen blijven hangen en volgende sessies blokkeren.
