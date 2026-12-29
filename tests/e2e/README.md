# End-to-end tests

Browser tests with Playwright (Chromium) against a running stack:

- `sync.spec.mjs`: two users in one DPIA, change notifications and silent merge.
- `forms.spec.mjs`: the new-project and add-member forms reject invalid input, with the message in the field's accessible description.

`pnpm test:e2e` runs every `*.spec.mjs` in this folder, one after the other in alphabetical order, so a new spec needs no registration. Each spec also runs on its own: `node tests/e2e/forms.spec.mjs`.

CI runs them on every PR in `.github/workflows/e2e.yaml`.

## Environment

| Variable | Default | |
|---|---|---|
| `E2E_FRONTEND_URL` | `http://localhost:5174` | Frontend under test |
| `E2E_PASSWORD` | `welkom123` | Password of `sam@example.com` and `noor@example.com` |
| `E2E_ARTIFACTS_DIR` | `tests/e2e/results` | Screenshots and traces of failed tests |

The specs need the seed data (`pnpm --filter @overheid-assessment/boekhouding-backend db:seed`). The seed replaces the projects of Sam and Noor, so do not run it against a database whose data you want to keep.

## Running it like CI

`containers/compose.e2e.yaml` sits on top of `compose.dev.yaml`. It starts its own stack under its own project name, so it does not touch a running dev stack, provided the host ports differ:

```bash
export COMPOSE_FILE=containers/compose.dev.yaml:containers/compose.e2e.yaml
export COMPOSE_PROJECT_NAME=e2e
# Only needed next to a dev stack on the default ports:
export E2E_POSTGRES_PORT=15432 E2E_KEYCLOAK_PORT=18080 E2E_FRONTEND_PORT=15174
export E2E_FRONTEND_URL=http://localhost:15174
# Keycloak only redirects to the frontend URLs in the realm file:
sed 's#localhost:5174#localhost:15174#g' containers/compose-dev-keycloak.json > /tmp/realm-e2e.json
export E2E_KEYCLOAK_REALM=/tmp/realm-e2e.json

podman compose up --detach --build postgres keycloak backend frontend
tests/e2e/wait-for-stack.sh
DATABASE_SERVER_FULL=postgresql://parassessment:parassessment@localhost:${E2E_POSTGRES_PORT:-5432}/parassessment \
  pnpm --filter @overheid-assessment/boekhouding-backend db:seed
pnpm exec playwright install chromium
pnpm test:e2e
podman compose down --volumes
```

The frontend container mounts the source from the working tree, so a change shows up without a rebuild. The backend is built into its image: after a backend change, run `up` with `--build` again.
