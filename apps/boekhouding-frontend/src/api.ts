import { useAuth, SessionExpiredError } from './composables/useAuth'

export { SessionExpiredError }

const BASE = ''

function errorMessage(data: { detail?: string; error?: string }): string {
  return data.detail || data.error || 'Verzoek mislukt'
}

// A proxy in front of the API answers with HTML or nothing at all, so the body
// is only a problem detail when it parses.
function unreadableErrorMessage(status: number): string {
  if (status === 413) return 'Het verzoek is te groot om te verwerken. Gebruik een kleiner bestand of kleinere afbeeldingen.'
  if (status >= 500) return 'De server is tijdelijk niet bereikbaar. Probeer het later opnieuw.'
  return 'Verzoek mislukt'
}

async function apiError(res: Response): Promise<ApiError> {
  const message = await res.json().then(errorMessage, () => unreadableErrorMessage(res.status))
  return new ApiError(message, res.status, retryAfterSeconds(res))
}

// RFC 9110 also allows Retry-After as an HTTP-date; callers only use the delta
// form, so anything non-numeric is treated as absent.
function retryAfterSeconds(res: Response): number | undefined {
  const raw = res.headers.get('Retry-After')
  if (raw === null) return undefined
  const seconds = Number(raw)
  return Number.isFinite(seconds) ? seconds : undefined
}

async function sendRequest(path: string, options: RequestInit): Promise<Response> {
  const { getToken, sessionExpired } = useAuth()
  const token = await getToken()

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    ...options.headers as Record<string, string>,
  }
  if (options.body) {
    headers['Content-Type'] = 'application/json'
  }

  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, {
      ...options,
      headers,
    })
  } catch {
    throw new ApiError('Geen verbinding met de server. Controleer je internetverbinding en probeer het opnieuw.', 0)
  }

  if (res.status === 401) {
    sessionExpired.value = true
    throw new SessionExpiredError()
  }

  return res
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await sendRequest(path, options)

  if (res.status === 204) return undefined as T

  if (!res.ok) throw await apiError(res)

  return await res.json() as T
}

// Paged variant of `request`: returns the array plus the total row count read
// from the X-Total-Count header (falls back to the page length when absent).
async function requestPaged<T>(path: string, options: RequestInit = {}): Promise<{ items: T[]; total: number }> {
  const res = await sendRequest(path, options)

  if (!res.ok) throw await apiError(res)

  const items = await res.json() as T[]
  const raw = res.headers.get('X-Total-Count')
  const total = raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : items.length
  return { items, total }
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public retryAfterSeconds?: number) {
    super(message)
    this.name = 'ApiError'
  }
}

// Projects
export interface Project {
  id: string
  name: string
  description: string
  createdAt: string
  updatedAt: string
  role?: string
}

export const projects = {
  list: (page: number, pageSize: number) =>
    requestPaged<Project>(`/api/v1/projects?page=${page}&pageSize=${pageSize}`),
  get: (id: string) =>
    request<Project>(`/api/v1/projects/${id}`),
  create: (name: string, description?: string) =>
    request<Project>('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    }),
  update: (id: string, data: { name?: string; description?: string }) =>
    request<Project>(`/api/v1/projects/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  delete: (id: string) =>
    request<void>(`/api/v1/projects/${id}`, { method: 'DELETE' }),
}

// Members
export interface Member {
  userId: string
  email: string
  displayName: string
  role: string
  invitedAt: string
  acceptedAt: string | null
}

export const members = {
  list: (projectId: string, page: number, pageSize: number) =>
    requestPaged<Member>(`/api/v1/projects/${projectId}/members?page=${page}&pageSize=${pageSize}`),
  add: (projectId: string, email: string, role?: string) =>
    request<{ userId: string; role: string }>(`/api/v1/projects/${projectId}/members`, {
      method: 'POST',
      body: JSON.stringify({ email, role }),
    }),
  update: (projectId: string, userId: string, role: string) =>
    request<Member>(`/api/v1/projects/${projectId}/members/${userId}`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    }),
  remove: (projectId: string, userId: string) =>
    request<void>(`/api/v1/projects/${projectId}/members/${userId}`, { method: 'DELETE' }),
}

// Assessments
export interface AssessmentInstance {
  id: string
  projectId: string
  assessmentType: 'dpia' | 'prescan' | 'iama'
  name: string
  currentVersion: number
  createdAt: string
  updatedAt: string
  state?: unknown
}

export interface AssessmentVersion {
  id: string
  version: number
  createdBy: string
  createdByName: string
  createdAt: string
  updatedAt: string
  changeDescription: string | null
  state?: unknown
}

export interface VersionEdit {
  id: string
  fieldId: string
  editType: string
  oldValue: unknown
  newValue: unknown
  editedBy: string
  editedAt: string
  version: number
}

export const assessments = {
  list: (projectId: string, page: number, pageSize: number) =>
    requestPaged<AssessmentInstance>(`/api/v1/projects/${projectId}/assessments?page=${page}&pageSize=${pageSize}`),
  get: (assessmentId: string) =>
    request<AssessmentInstance>(`/api/v1/assessments/${assessmentId}`),
  create: (projectId: string, assessmentType: 'dpia' | 'prescan' | 'iama', name?: string, state?: unknown) =>
    request<AssessmentInstance>(`/api/v1/projects/${projectId}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ assessmentType, ...(name && { name }), state }),
    }),
  update: (assessmentId: string, state: unknown, options?: { changeDescription?: string; expectedVersion?: number; newVersion?: boolean }) =>
    request<AssessmentInstance>(`/api/v1/assessments/${assessmentId}`, {
      method: 'PUT',
      body: JSON.stringify({ state, ...options }),
    }),
  rename: (assessmentId: string, name: string) =>
    request<AssessmentInstance>(`/api/v1/assessments/${assessmentId}`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
    }),
  delete: (assessmentId: string) =>
    request<void>(`/api/v1/assessments/${assessmentId}`, { method: 'DELETE' }),
  versions: (assessmentId: string, page: number, pageSize: number) =>
    requestPaged<AssessmentVersion>(`/api/v1/assessments/${assessmentId}/versions?page=${page}&pageSize=${pageSize}`),
  version: (assessmentId: string, version: number, options?: { includeState?: boolean }) =>
    request<AssessmentVersion>(`/api/v1/assessments/${assessmentId}/versions/${version}${options?.includeState ? '?includeState=true' : ''}`),
  versionEdits: async (assessmentId: string, version: number): Promise<VersionEdit[]> => {
    // Load the full edit set for the version (paged) so the diff is never truncated.
    const items: VersionEdit[] = []
    for (let page = 1; ; page++) {
      const res = await requestPaged<VersionEdit>(`/api/v1/assessments/${assessmentId}/versions/${version}/edits?page=${page}&pageSize=2000`)
      items.push(...res.items)
      if (res.items.length === 0 || items.length >= res.total) break
    }
    return items
  },
  updateVersionDescription: (assessmentId: string, version: number, changeDescription: string) =>
    request<AssessmentVersion>(`/api/v1/assessments/${assessmentId}/versions/${version}`, {
      method: 'PATCH',
      body: JSON.stringify({ changeDescription }),
    }),
}

// Comments
export interface CommentReply {
  id: string
  parentId: string
  authorId: string
  authorName: string
  body: string
  createdAt: string
  updatedAt: string
}

export interface CommentThread {
  id: string
  fieldId: string
  parentId: null
  authorId: string
  authorName: string
  body: string
  resolvedAt: string | null
  resolvedBy: string | null
  resolvedByName: string | null
  createdAt: string
  updatedAt: string
  replies: CommentReply[]
}

export interface CommentsResponse {
  comments: CommentThread[]
  lastModifiedAt: string | null
  currentUserId: string
}

export interface SyncResponse {
  version: number
  updatedAt: string
  lastModifiedBySelf: boolean
  commentCount: number
}

export const commentsApi = {
  list: (assessmentId: string, since?: string) =>
    request<CommentsResponse>(`/api/v1/assessments/${assessmentId}/comments${since ? `?since=${encodeURIComponent(since)}` : ''}`),
  create: (assessmentId: string, fieldId: string, body: string, parentId?: string) =>
    request<CommentThread>(`/api/v1/assessments/${assessmentId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ fieldId, body, ...(parentId && { parentId }) }),
    }),
  update: (assessmentId: string, commentId: string, body: string) =>
    request<CommentThread>(`/api/v1/assessments/${assessmentId}/comments/${commentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ body }),
    }),
  delete: (assessmentId: string, commentId: string) =>
    request<void>(`/api/v1/assessments/${assessmentId}/comments/${commentId}`, { method: 'DELETE' }),
  resolve: (assessmentId: string, commentId: string) =>
    request<CommentThread>(`/api/v1/assessments/${assessmentId}/comments/${commentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ resolvedAt: new Date().toISOString() }),
    }),
  reopen: (assessmentId: string, commentId: string) =>
    request<CommentThread>(`/api/v1/assessments/${assessmentId}/comments/${commentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ resolvedAt: null }),
    }),
}

export const syncApi = {
  get: (assessmentId: string) =>
    request<SyncResponse>(`/api/v1/assessments/${assessmentId}/sync`),
}
