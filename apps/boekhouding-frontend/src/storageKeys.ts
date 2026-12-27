export const UI_STORAGE_PREFIX = 'ui:'
export const PENDING_STORAGE_PREFIX = 'pending:'
export const DOCUMENT_STORAGE_PREFIX = 'document:'
export const RELOGIN_STORAGE_KEY = 'auth:relogin'
export const COMMENT_ANCHORS_STORAGE_KEY = 'comment-anchors'

// Written by keycloak-js, mirroring its internal STORAGE_KEY_PREFIX: a rename
// upstream makes the logout cleanup silently miss these.
export const KEYCLOAK_CALLBACK_PREFIX = 'kc-callback-'

/** Whether a key of the session storage holds answers that are not stored on the server. */
export const isUnsentWork = (key: string): boolean =>
  key.startsWith(PENDING_STORAGE_PREFIX) || key.startsWith(DOCUMENT_STORAGE_PREFIX)
