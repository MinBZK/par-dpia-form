# PAR Assessments

[![Status: Beta](https://img.shields.io/badge/Status-Beta-yellow.svg)](https://github.com/MinBZK/par-dpia-form)
[![License: EUPL v1.2](https://img.shields.io/badge/License-EUPL_v1.2-blue.svg)](LICENSE)

Webapplicatie voor het uitvoeren van Pre-scan-, DPIA- en IAMA-assessments, volgens het Rijksmodel DPIA en het IAMA (Impact Assessment Mensenrechten en Algoritmes) van de Nederlandse overheid. Gebouwd met het [NLDD Design System](https://minbzk.github.io/storybook/) van de Nederlandse Digitale Dienst.

## Kenmerken

- Pre-scan, DPIA en IAMA invullen in de browser als losstaande applicatie
- Samenwerken aan Pre-scans, DPIA's en IAMA's via Invulhulpen:
  - Samenwerken aan assessments met meerdere gebruikers
  - Projectbeheer met rollen (eigenaar, bewerker, kijker)
  - Voortgang opslaan en later hervatten
  - PDF-export van ingevulde assessments

## Architectuur

pnpm monorepo:

| Package                      | Omschrijving                                                                    |
|------------------------------|---------------------------------------------------------------------------------|
| `packages/assessment-core`   | Gedeelde assessment-engine: formulierweergave, navigatie, validatie, PDF-export |
| `apps/boekhouding-frontend`  | Vue 3 SPA — projectbeheer, samenwerken, Keycloak-login                          |
| `apps/boekhouding-backend`   | Fastify REST API — PostgreSQL, JWT-authenticatie                                |
| `apps/standalone-form`       | Standalone formulier — draait zonder backend, exporteert als single HTML        |
| `sources/`                   | YAML-bronbestanden voor Pre-scan-, DPIA- en IAMA-assessments                    |

### Technologie

- **Frontend**: Vue 3 (Composition API), TypeScript, Vite, Pinia
- **Backend**: Fastify 5, Drizzle ORM, PostgreSQL 17
- **Auth**: Keycloak (OIDC), JWT-verificatie via `jose`
- **Styling**: NLDD Design System (`@nldd/design-system`, Lit web components)
- **Standalone**: Vite single-file build — alles (HTML, CSS, JS) in één bestand
- **PDF**: pdfmake

## Aan de slag

### Vereisten

- **Volledige stack**: Podman of Docker
- **Standalone formulier**: Node.js in de versie uit `.node-version` en [pnpm](https://pnpm.io/installation) in de versie uit `containers/package.json` (zie hieronder)

### Volledige stack

Start PostgreSQL, Keycloak en de applicatie met één commando. Wil je alleen een formulier invullen zonder backend? Zie [Standalone formulier](#standalone-formulier).

```bash
podman compose -f containers/compose.dev.yaml up -d
pnpm db:seed  # testdata laden (idempotent)
```

| Service              | URL                                              |
|----------------------|--------------------------------------------------|
| Frontend             | http://localhost:5174                            |
| Backend API          | http://localhost:3000                            |
| Standalone formulier | http://localhost:5175                            |
| Keycloak admin       | http://localhost:8080 (`admin` / `admin`)        |

Testgebruikers: `sam@example.com` / `welkom123`, `noor@example.com` / `welkom123`

De seed maakt drie projecten aan (een pre-scan met antwoorden, een DPIA met versiegeschiedenis, en een leeg project) gekoppeld aan de testgebruikers. Database-migraties draaien automatisch bij het starten van de backend container.

### Standalone formulier

Voor ontwikkeling zonder backend (vereist Node.js in de versie uit `.node-version` en [pnpm](https://pnpm.io/installation)):

```bash
npm ci --prefix containers   # pnpm uit containers/package-lock.json, met gecontroleerde hash
export PATH="$PWD/containers/node_modules/.bin:$PATH"
pnpm install
pnpm dev
```

De pnpm-versie staat in `containers/package.json` en Dependabot houdt die bij. CI en de Containerfiles installeren pnpm op dezelfde manier. Een globale pnpm van precies die versie werkt ook.

### Bouwen

```bash
pnpm build:standalone   # Standalone HTML-bestand
pnpm build:backend      # Backend
pnpm build:frontend     # Frontend
```

## Commando's

| Commando              | Omschrijving                              |
|-----------------------|-------------------------------------------|
| `pnpm dev`            | Start standalone formulier                |
| `pnpm dev:backend`    | Start backend (vereist PostgreSQL)        |
| `pnpm dev:frontend`   | Start frontend                            |
| `pnpm db:generate`    | Genereer database-migraties               |
| `pnpm db:migrate`     | Voer migraties uit                        |
| `pnpm db:seed`        | Vul database met testdata (idempotent)    |
| `pnpm lint`           | Lint de code                              |

## Assessment-bronbestanden

De `sources/` directory bevat de assessment-definities in YAML:

| Bestand                      | Omschrijving                            |
|------------------------------|-----------------------------------------|
| `prescan.yaml`               | Pre-scan DPIA-definitie                 |
| `dpia.yaml`                  | Volledige DPIA-definitie                |
| `iama.yaml`                  | IAMA-definitie                          |
| `begrippenkader_dpia.yaml`   | Begrippenlijst met tooltips             |
| `begrippenkader_iama.yaml`   | Begrippenlijst IAMA / Algoritmekader    |

### YAML verwerken

Vereist [uv](https://docs.astral.sh/uv/getting-started/installation/) (Python package manager).

```bash
# Valideer en genereer JSON voor standalone formulier
uv run script/run_all.py \
  --schema schemas/assessment-definition.v1.schema.json \
  --source sources/dpia.yaml \
  --begrippen-yaml sources/begrippenkader_dpia.yaml \
  --output-json form-app/src/assets/DPIA.json \
  --output-md docs/questions/questions_DPIA.md
```

`--output-md` schrijft een leesbaar overzicht van de vragen. Dat overzicht staat niet in de repository (`docs/questions/` staat in `.gitignore`, zie [PDR 0013](docs/PDR/0013-vragenoverzichten-niet-in-de-repository.md)); genereer het wanneer je het nodig hebt.

### Domeinkennis-plugin (AI-assistent)

Voor **ontwikkelaars en redacteuren** die in de editor (Claude Code / Cursor) aan déze repo werken is er een Claude-plugin met domeinkennis over de assessment-definities: schema's, begrippenkaders, NLDD-styling en een validatie-agent. Het is een hulpmiddel bij het *bouwen en onderhouden* van de definities en applicatie — **niet** een invul-assistent voor eindgebruikers die een pre-scan, DPIA of IAMA uitvoeren.

Installeren:

```
/plugin marketplace add MinBZK/par-dpia-form
/plugin install assessments@assessment-tools
```

Zie het [ontwerp](docs/ai-assistent/assessments-plugin-design.md) en de [verantwoording](docs/ai-assistent/verantwoording.md) van de marketplace en plugin.

## Standaarden en compliance

Invulhulpen conformeert aan de volgende overheidsstandaarden:

| Standaard | Status |
|-----------|--------|
| [NL GOV API Design Rules](https://logius-standaarden.github.io/API-Design-Rules/) | URI-versioning (`/api/v1/`), `application/problem+json`, security headers, `API-Version` header |
| [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/) | Gedeeltelijk — actieve verbetering, zie [toegankelijkheidsverklaring](apps/boekhouding-frontend/src/views/AccessibilityStatement.vue) |
| [BIO2](https://www.digitaleoverheid.nl/overzicht-van-alle-onderwerpen/cybersecurity/bio-en-ensia/) | JWT audience-validatie, rate limiting, input-validatie, security headers |
| [AVG / GDPR](https://autoriteitpersoonsgegevens.nl/) | Dataminimalisatie, RBAC, auditlog, [privacyverklaring](apps/boekhouding-frontend/src/views/PrivacyStatement.vue) |
| [EUPL-1.2](LICENSE) | Open source licentie conform open-tenzij beleid |

### Privacy en gegevensverwerking

Zie [docs/gegevensverwerking.md](docs/gegevensverwerking.md) voor een overzicht van verwerkte persoonsgegevens, rechtsgrond en bewaartermijnen.

## Documentatie

- [Product Decision Records](docs/PDR/README.md) — productbeslissingen en achtergrond
- [Gegevensverwerking](docs/gegevensverwerking.md) — privacy en dataminimalisatie
- [Standard for Public Code](docs/standard-for-public-code.md) - zelfevaluatie tegen de zestien criteria

## Bijdragen en hulp

- Een vraag of iets werkt niet: [SUPPORT.md](SUPPORT.md), of kijk in de [issues](https://github.com/MinBZK/par-dpia-form/issues)
- Zelf iets bijdragen: [CONTRIBUTING.md](CONTRIBUTING.md) en de [openstaande pull requests](https://github.com/MinBZK/par-dpia-form/pulls)
- Wie het project onderhoudt en hoe besluiten tot stand komen: [GOVERNANCE.md](GOVERNANCE.md)
- Omgangsvormen: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- Een kwetsbaarheid melden: [SECURITY.md](SECURITY.md)
