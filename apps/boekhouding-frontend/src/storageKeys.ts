export const UI_STORAGE_PREFIX = 'ui:'
export const PENDING_STORAGE_PREFIX = 'pending:'
export const RELOGIN_STORAGE_KEY = 'auth:relogin'
export const COMMENT_ANCHORS_STORAGE_KEY = 'comment-anchors'
// Under the ui: prefix so that logging out removes it too.
export const LIVE_PROBE_STORAGE_KEY = 'ui:live-proef'

// Written by keycloak-js, mirroring its internal STORAGE_KEY_PREFIX: a rename
// upstream makes the logout cleanup silently miss these.
export const KEYCLOAK_CALLBACK_PREFIX = 'kc-callback-'
