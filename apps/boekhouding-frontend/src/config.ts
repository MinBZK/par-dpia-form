export interface AppConfig {
  keycloakUrl: string
  keycloakRealm: string
  keycloakClientId: string
  standaloneUrl: string
  liveEnabled: boolean
  liveTyping: boolean
}

let config: AppConfig

export async function loadConfig(): Promise<AppConfig> {
  try {
    const res = await fetch('/config.json')
    const served = await res.json()
    // envsubst renders a flag as a string, and as '' when the env var is unset.
    config = {
      ...served,
      liveEnabled: served.liveEnabled === 'true',
      liveTyping: served.liveTyping === 'true',
    }
  } catch {
    // Fallback for local development (Vite dev server)
    config = {
      keycloakUrl: import.meta.env.VITE_KEYCLOAK_URL || 'http://localhost:8080',
      keycloakRealm: import.meta.env.VITE_KEYCLOAK_REALM || 'invulhulpen',
      keycloakClientId: import.meta.env.VITE_KEYCLOAK_CLIENT_ID || 'boekhouding-frontend',
      standaloneUrl: import.meta.env.VITE_STANDALONE_URL || '/zonder-account/',
      liveEnabled: import.meta.env.VITE_LIVE_ENABLED === 'true',
      liveTyping: import.meta.env.VITE_LIVE_TYPING === 'true',
    }
  }
  return config
}

export function getConfig(): AppConfig {
  if (!config) throw new Error('Config not loaded: call loadConfig() first')
  return config
}
