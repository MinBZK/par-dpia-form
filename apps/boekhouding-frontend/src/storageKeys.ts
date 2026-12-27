export const UI_STORAGE_PREFIX = 'ui:'
export const PENDING_STORAGE_PREFIX = 'pending:'
export const DOCUMENT_STORAGE_PREFIX = 'document:'
export const LEFT_ANSWERS_STORAGE_PREFIX = 'left-answers:'
export const CHECK_STORAGE_PREFIX = 'to-check:'
export const RELOGIN_STORAGE_KEY = 'auth:relogin'
export const COMMENT_ANCHORS_STORAGE_KEY = 'comment-anchors'

// Written by keycloak-js, mirroring its internal STORAGE_KEY_PREFIX: a rename
// upstream makes the logout cleanup silently miss these.
export const KEYCLOAK_CALLBACK_PREFIX = 'kc-callback-'

/** Whether a key of the session storage is about answers of this person that are not, or not simply, stored on the server. */
export const isUnsentWork = (key: string): boolean =>
  [PENDING_STORAGE_PREFIX, DOCUMENT_STORAGE_PREFIX, LEFT_ANSWERS_STORAGE_PREFIX, CHECK_STORAGE_PREFIX].some((prefix) => key.startsWith(prefix))
