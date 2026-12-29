<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { assessments as assessmentsApi, type AssessmentVersion, type VersionEdit } from '../api'
import { useTaskStore, useAnswerStore, useSchemaStore, FormType, getPlainTextWithoutDefinitions, OUTPUT_SCHEMA_URL, isImageValue, parseFieldUrn, parseInstanceId } from '@overheid-assessment/core'
import '@nldd/design-system/banner'
import '@nldd/design-system/box'
import '@nldd/design-system/simple-section'
import '@nldd/design-system/tag'
import '@nldd/design-system/button'
import '@nldd/design-system/container'
import '@nldd/design-system/form-field'
import '@nldd/design-system/icon'
import '@nldd/design-system/icon-button'
import '@nldd/design-system/menu'
import '@nldd/design-system/modal-dialog'
import '@nldd/design-system/multi-line-text-field'
import '@nldd/design-system/text-field'
import '@nldd/design-system/title'
import '@nldd/design-system/visually-hidden'
import KebabMenu from '../components/KebabMenu.vue'
import { useBackLink } from '../composables/useBackLink'
import { escapeHtml, stripHtml } from '../utils/html'
import { dropRowsUnder, groupsUnder, groupsWithoutRow, linkRestoredRow } from '../utils/nestedRows'

const props = defineProps<{
  assessmentId: string
}>()

const router = useRouter()
const schemaStore = useSchemaStore()
const taskStore = useTaskStore()
const answerStore = useAnswerStore()

useBackLink().set({ text: 'Assessment', to: `/assessment/${props.assessmentId}` })

// Reset stores on unmount so the assessment editor starts with a clean slate
onUnmounted(() => {
  taskStore.reset()
  answerStore.reset()
})

const VERSIONS_PAGE_SIZE = 100
const versions = ref<AssessmentVersion[]>([])
const totalVersions = ref(0)
const versionsPage = ref(1)
const loadingMore = ref(false)
const reachedEnd = ref(false)
const loadError = ref('')
const loadStatus = ref('')
const loadStatusRef = ref<HTMLElement | null>(null)
const hasMoreVersions = computed(() => !reachedEnd.value && versions.value.length < totalVersions.value)
const nextBatchSize = computed(() => Math.min(VERSIONS_PAGE_SIZE, totalVersions.value - versions.value.length))
// nextBatchSize is only 1 when exactly one version remains, i.e. the last one.
const loadMoreLabel = computed(() =>
  nextBatchSize.value === 1 ? 'Laad de laatste versie' : `Laad de volgende ${nextBatchSize.value} versies`)
const role = ref<string | null>(null)
const projectId = ref<string | null>(null)
const loading = ref(true)
const pageLoadFailed = ref(false)
const canEdit = computed(() => role.value === 'owner' || role.value === 'editor')
const canRestore = computed(() => role.value === 'owner')

// Expandable diff state
const expandedVersion = ref<number | null>(null)
const diffLoading = ref(false)
type DiffField = { fieldId: string; label: string; groupLabel?: string; editType?: string; oldValue: string; newValue: string; rawOldValue?: unknown; oldTimestamp?: string; originVersion?: number; canRestore: boolean }
type RestoreTarget = Pick<DiffField, 'fieldId' | 'label' | 'editType' | 'rawOldValue' | 'originVersion'>

const diffFields = ref<DiffField[]>([])
// The rows that went in the expanded version, with what they held.
let removedRows: { key: string; fields: unknown }[] = []

// show/hide are optional: they only exist once the custom element is upgraded
// (not in jsdom unit tests).
type ModalDialogElement = HTMLElement & { show?: () => void; hide?: () => void }

// Description modal
const descDialogRef = ref<ModalDialogElement | null>(null)
const descModalOpen = ref(false)
const descModalVersion = ref<number | null>(null)
const descModalText = ref('')

function onDescInput(event: Event) {
  descModalText.value = (event as CustomEvent).detail?.value ?? (event.target as HTMLTextAreaElement).value
}

// Field-level restore
const fieldRestoreDialogRef = ref<ModalDialogElement | null>(null)
const fieldRestoreModalOpen = ref(false)
const fieldRestoreTarget = ref<RestoreTarget | null>(null)

function openFieldRestoreModal(field: RestoreTarget) {
  fieldRestoreTarget.value = field
  fieldRestoreModalOpen.value = true
}

// Puts an answer where the form saves it: in the row of the group its question
// is in, or under a key of its own. null takes the answer out.
function placeAnswer(answers: Record<string, any>, { namespace, key }: { namespace?: string; key: string }, answer: unknown) {
  const { taskId, index } = parseInstanceId(key)
  const tasks = taskStore.getTasksFromNamespace(formTypeForNamespace(namespace))
  const groupId = tasks?.[taskId]?.parentId
  let holder = answers
  let name = key
  if (index !== undefined && groupId && tasks[groupId]?.repeatable) {
    const rows: Record<string, unknown>[] = Array.isArray(answers[groupId]) ? answers[groupId] : []
    let row = rows.find((el) => el._index === index)
    if (!row) {
      if (!answer) return
      row = { _index: index }
      rows.push(row)
      rows.sort((a: any, b: any) => a._index - b._index)
      answers[groupId] = rows
    }
    holder = row
    name = taskId
  }
  if (answer) holder[name] = answer
  else delete holder[name]
}

// Puts the rows that a restore brings back under the parent row they had.
// Returns false when that parent row is no longer there.
async function placeRestoredRows(
  answers: Record<string, unknown>,
  { namespace, key }: { namespace?: string; key: string },
  field: RestoreTarget,
  before: Record<string, unknown>,
  version: number,
): Promise<boolean> {
  const { taskId, index } = parseInstanceId(key)
  const tasks = taskStore.getTasksFromNamespace(formTypeForNamespace(namespace))
  const bringsBack = field.editType === 'instance_removed' || field.rawOldValue
  if (index === undefined || !tasks || !bringsBack) return true

  const restoredIds = [taskId, String(tasks[taskId]?.parentId), ...Object.keys(Object(field.rawOldValue))]
  const loadShown = async () => {
    const shown = await assessmentsApi.version(props.assessmentId, version, { includeState: true })
    return Object((shown.state as { answers?: Record<string, unknown> } | null)?.answers)
  }
  for (const groupId of groupsWithoutRow(before, tasks, restoredIds, index)) {
    if (!await linkRestoredRow(answers, tasks, groupId, index, removedRows, loadShown)) return false
  }
  return true
}

// Undoing an added row takes the rows under it along, such as the parties of a processing.
const restoreTakesRowsAlong = computed(() => {
  const target = fieldRestoreTarget.value
  if (target?.editType !== 'instance_added') return false
  const tasks = taskStore.getTasksFromNamespace(formTypeForNamespace(target.fieldId.split('.')[0]))
  return groupsUnder(tasks, parseInstanceId(keyOf(target.fieldId)).taskId).length > 0
})

async function handleFieldRestore() {
  const field = fieldRestoreTarget.value
  const version = expandedVersion.value
  if (!field || !version) return

  // No namespace means the field id is neither a URN nor dot format, so there is
  // no telling which assessment the answer belongs to: leave the state alone.
  const parsed = parseFieldUrn(field.fieldId)
  if (!parsed?.namespace) return
  const key = parsed.key

  try {
    // Fetch the current (latest) state from the API so we only modify the one field
    const assessment = await assessmentsApi.get(props.assessmentId)
    const currentState = JSON.parse(JSON.stringify(assessment.state || {}))
    if (!currentState.answers) currentState.answers = {}

    if (key.startsWith('completed.')) {
      const taskId = key.substring('completed.'.length)
      if (!currentState.metadata) currentState.metadata = {}
      const completed: string[] = currentState.metadata.completedTasks || []
      if (field.rawOldValue === true) {
        if (!completed.includes(taskId)) completed.push(taskId)
      } else {
        const idx = completed.indexOf(taskId)
        if (idx !== -1) completed.splice(idx, 1)
      }
      currentState.metadata.completedTasks = completed
    } else if (field.editType === 'instance_added' || field.editType === 'instance_removed') {
      // Undo instance add/remove on the grouped array
      const { taskId: parentKey, index } = parseInstanceId(key)
      if (index !== undefined) {
        if (field.editType === 'instance_added') {
          // Undo add = remove the instance
          const arr = currentState.answers[parentKey]
          if (Array.isArray(arr)) {
            currentState.answers[parentKey] = arr.filter((el: any) => el._index !== index)
            if (currentState.answers[parentKey].length === 0) {
              delete currentState.answers[parentKey]
            }
          }
          // An answer of the row itself is not in that array.
          placeAnswer(currentState.answers, parsed, null)
          dropRowsUnder(currentState.answers, taskStore.getTasksFromNamespace(formTypeForNamespace(parsed.namespace)), parentKey, index)
        } else {
          // Undo remove = add the instance back with its old values
          if (!Array.isArray(currentState.answers[parentKey])) {
            // Without an array there is one row, 0. An array has to name it, or
            // the form drops that row.
            currentState.answers[parentKey] = index === 0 ? [] : [{ _index: 0 }]
          }
          const arr = currentState.answers[parentKey] as Array<Record<string, unknown>>
          if (!arr.find((el: any) => el._index === index)) {
            const element: Record<string, unknown> = { _index: index }
            if (field.rawOldValue && typeof field.rawOldValue === 'object') {
              const { [parentKey]: own, ...fields } = field.rawOldValue as Record<string, unknown>
              Object.assign(element, fields)
              if (own) placeAnswer(currentState.answers, parsed, own)
            }
            arr.push(element)
            arr.sort((a: any, b: any) => a._index - b._index)
          }
        }
      }
    } else {
      const rawVal = field.rawOldValue as { value?: unknown } | null | undefined
      const newAnswer = rawVal && typeof rawVal === 'object' && 'value' in rawVal
        ? { value: rawVal.value, lastEditedAt: new Date().toISOString() }
        : null

      placeAnswer(currentState.answers, parsed, newAnswer)
    }

    const before = ((assessment.state as { answers?: Record<string, unknown> } | null)?.answers) ?? {}
    if (!await placeRestoredRows(currentState.answers, parsed, field, before, version)) {
      alert('Dit hoort bij een onderdeel dat is verwijderd, zoals een gegevensverwerking of een betrokken partij. Herstel dat onderdeel eerst.')
      return
    }

    const originVer = field.originVersion ?? (version! - 1)
    const restoreDesc = key.startsWith('completed.')
      ? `Status uit versie ${originVer} hersteld`
      : field.editType === 'instance_added' || field.editType === 'instance_removed'
      ? `Groep uit versie ${originVer} hersteld`
      : `Antwoord uit versie ${originVer} hersteld`
    // Legacy state (saved before $schema was emitted) lacks it; emit a canonical
    // $schema so the strict backend accepts the field restore.
    currentState.$schema = currentState.$schema || OUTPUT_SCHEMA_URL
    await assessmentsApi.update(props.assessmentId, currentState, { changeDescription: restoreDesc, newVersion: true, expectedVersion: assessment.currentVersion })

    // Refresh version list (back to the first page)
    const refreshed = await assessmentsApi.versions(props.assessmentId, 1, VERSIONS_PAGE_SIZE)
    versions.value = refreshed.items
    totalVersions.value = refreshed.total
    versionsPage.value = 1
    reachedEnd.value = false

    fieldRestoreModalOpen.value = false
    fieldRestoreTarget.value = null
  } catch {
    alert('Herstel mislukt. Probeer het opnieuw.')
    return
  }
}

// Restore modal
const restoreDialogRef = ref<ModalDialogElement | null>(null)
const restoreModalOpen = ref(false)
const restoreModalVersion = ref<number | null>(null)
const restoreConfirmText = ref('')
const restoreConfirmWord = 'HERSTELLEN'

function onRestoreConfirmInput(event: Event) {
  restoreConfirmText.value = (event as CustomEvent).detail?.value ?? (event.target as HTMLInputElement).value
}

watch(descModalOpen, (open) => {
  if (open) {
    descDialogRef.value?.show?.()
  } else {
    descDialogRef.value?.hide?.()
  }
})

watch(restoreModalOpen, (open) => {
  if (open) {
    restoreDialogRef.value?.show?.()
  } else {
    restoreDialogRef.value?.hide?.()
  }
})

watch(fieldRestoreModalOpen, (open) => {
  if (open) {
    fieldRestoreDialogRef.value?.show?.()
  } else {
    fieldRestoreDialogRef.value?.hide?.()
  }
})

// Load schemas so task labels can be resolved in diffs
async function initStores() {
  if (!schemaStore.isInitialized) {
    const [dpiaModule, preScanModule, iamaModule] = await Promise.all([
      import('../../../../sources/generated/DPIA.json'),
      import('../../../../sources/generated/PreScanDPIA.json'),
      import('../../../../sources/generated/IAMA.json'),
    ])
    schemaStore.init({ preScan: preScanModule.default, dpia: dpiaModule.default, iama: iamaModule.default })
  }
  for (const ns of [FormType.PRE_SCAN, FormType.DPIA, FormType.IAMA]) {
    if (!taskStore.isInitialized[ns]) {
      const schema = schemaStore.getSchema(ns)
      if (schema) {
        taskStore.setActiveNamespace(ns)
        taskStore.init(schema.tasks)
      }
    }
  }
}

async function loadPage() {
  loading.value = true
  pageLoadFailed.value = false
  try {
    await initStores()
    const [assessment, v] = await Promise.all([
      assessmentsApi.get(props.assessmentId),
      assessmentsApi.versions(props.assessmentId, 1, VERSIONS_PAGE_SIZE),
    ])
    role.value = (assessment as any).role || null
    projectId.value = assessment.projectId
    versions.value = v.items
    totalVersions.value = v.total
    versionsPage.value = 1
    reachedEnd.value = false
  } catch {
    pageLoadFailed.value = true
  } finally {
    loading.value = false
  }
}

onMounted(loadPage)

async function loadMoreVersions() {
  loadingMore.value = true
  loadError.value = ''
  try {
    const next = await assessmentsApi.versions(props.assessmentId, versionsPage.value + 1, VERSIONS_PAGE_SIZE)
    versionsPage.value += 1
    totalVersions.value = next.total
    // Offset paging can overlap when a version is created concurrently; dedupe by
    // id and stop once a page adds nothing new so the button cannot get stuck.
    const seen = new Set(versions.value.map((v) => v.id))
    const fresh = next.items.filter((v) => !seen.has(v.id))
    if (fresh.length === 0) {
      reachedEnd.value = true
    } else {
      versions.value.push(...fresh)
    }
    await announceLoaded()
  } catch {
    loadError.value = 'Meer versies laden is mislukt. Probeer het opnieuw.'
  } finally {
    loadingMore.value = false
  }
}

// Announce the load to assistive tech, and when the last page has loaded (button
// gone) move focus to the status node so keyboard users are not dumped to the top.
async function announceLoaded() {
  loadStatus.value = hasMoreVersions.value
    ? `${versions.value.length} van ${totalVersions.value} versies geladen`
    : `Alle ${versions.value.length} versies geladen`
  if (!hasMoreVersions.value) {
    await nextTick()
    loadStatusRef.value!.focus()
  }
}

const formatDate = (dateStr: string) =>
  new Date(dateStr).toLocaleString('nl-NL', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

// Description modal
function openDescModal(version: number, current: string | null) {
  descModalVersion.value = version
  descModalText.value = current || ''
  descModalOpen.value = true
}

async function saveDescription() {
  if (descModalVersion.value === null) return
  await assessmentsApi.updateVersionDescription(props.assessmentId, descModalVersion.value, descModalText.value)
  const v = versions.value.find((v) => v.version === descModalVersion.value)
  if (v) v.changeDescription = descModalText.value || null
  descModalOpen.value = false
}

// Restore modal
function openRestoreModal(version: number) {
  restoreModalVersion.value = version
  restoreConfirmText.value = ''
  restoreModalOpen.value = true
}

const restoreConfirmed = computed(() =>
  restoreConfirmText.value.trim() === restoreConfirmWord,
)

async function handleRestore() {
  if (!restoreConfirmed.value || restoreModalVersion.value === null) return

  try {
    const [versionData, currentAssessment] = await Promise.all([
      assessmentsApi.version(props.assessmentId, restoreModalVersion.value, { includeState: true }),
      assessmentsApi.get(props.assessmentId),
    ])

    const restoredState = (versionData.state || {}) as Record<string, unknown>
    const currentState = (currentAssessment.state || {}) as Record<string, unknown>
    const currentMeta = (currentState.metadata || {}) as Record<string, unknown>
    const restoredMeta = (restoredState.metadata || {}) as Record<string, unknown>

    // Merge metadata: urn and createdAt from current (not tracked in edits),
    // completedTasks from the restored version
    restoredState.metadata = {
      ...currentMeta,
      completedTasks: restoredMeta.completedTasks || [],
    }
    // Always emit a canonical $schema so the strict backend accepts the restored
    // save, even when the current state is legacy data without one.
    restoredState.$schema = currentState.$schema || OUTPUT_SCHEMA_URL
    if (!restoredState.answers) {
      restoredState.answers = {}
    }

    await assessmentsApi.update(
      props.assessmentId,
      restoredState,
      { changeDescription: `Hersteld naar versie ${restoreModalVersion.value}`, newVersion: true, expectedVersion: currentAssessment.currentVersion },
    )
    restoreModalOpen.value = false
    router.push(`/assessment/${props.assessmentId}`)
  } catch {
    alert('Herstel mislukt. Probeer het opnieuw.')
    return
  }
}

// Field label lookup
const namespaceLabels: Record<string, string> = {
  dpia: 'DPIA',
  prescan: 'Pre-scan DPIA',
  iama: 'IAMA',
}

function stripInstanceSuffix(taskId: string): string {
  return taskId.replace(/\[\d+\]$/, '').replace(/_.*$/, '')
}

function getFieldLabel(fieldId: string): { label: string; groupLabel?: string } {
  const dotIndex = fieldId.indexOf('.')
  if (dotIndex === -1) return { label: fieldId }

  const ns = fieldId.substring(0, dotIndex)
  const raw = fieldId.substring(dotIndex + 1)
  const taskId = stripInstanceSuffix(raw)
  const indexMatch = raw.match(/\[(\d+)\]$/)

  const formType = formTypeForNamespace(ns)
  const task = taskStore.getTaskByIdFromNamespace(formType, taskId)

  if (task?.task) {
    const plain = getPlainTextWithoutDefinitions(task.task)
    const label = plain.length > 80 ? plain.substring(0, 77) + '...' : plain
    const fieldLabel = task.is_official_id ? `${task.id}. ${label}` : label

    if (indexMatch) {
      const groupLabel = getRepeatableParentLabel(formType, taskId, parseInt(indexMatch[1]))
      if (groupLabel) return { label: fieldLabel, groupLabel }
    }

    return { label: fieldLabel }
  }

  return { label: fieldId }
}

function getRepeatableParentLabel(formType: FormType, taskId: string, index: number): string | null {
  const flatTasks = taskStore.getTasksFromNamespace(formType)
  if (!flatTasks) return null

  const task = flatTasks[taskId]
  if (!task?.parentId) return null

  const parent = flatTasks[task.parentId]
  if (!parent?.repeatable) return null

  const name = parent.task ? getPlainTextWithoutDefinitions(parent.task) : task.parentId
  const shortName = name.length > 40 ? name.substring(0, 37) + '...' : name
  return `${shortName} #${index + 1}`
}

function formatInstanceFields(fields: unknown, formType: FormType): string {
  if (!fields || typeof fields !== 'object') return ''
  // A number is not an answer but the link to a parent row.
  const entries = Object.entries(fields as Record<string, unknown>).filter(([, value]) => typeof value !== 'number')
  if (entries.length === 0) return ''

  const parts: string[] = []
  for (const [childTaskId, value] of entries) {
    const task = taskStore.getTaskByIdFromNamespace(formType, childTaskId)
    const fieldName = task?.task ? getPlainTextWithoutDefinitions(task.task) : childTaskId
    const options = task ? getFieldOptions(`${formType}.${childTaskId}`) : null
    parts.push(`<strong>${escapeHtml(fieldName)}</strong>: ${formatValue(value, options)}`)
  }
  return parts.join('<br>')
}

function getFieldOptions(fieldId: string): Record<string, string> | null {
  const dotIndex = fieldId.indexOf('.')
  if (dotIndex === -1) return null

  const ns = fieldId.substring(0, dotIndex)
  const taskId = stripInstanceSuffix(fieldId.substring(dotIndex + 1))

  const formType = formTypeForNamespace(ns)
  const task = taskStore.getTaskByIdFromNamespace(formType, taskId)

  if (task?.options && task.options.length > 0) {
    const map: Record<string, string> = {}
    for (const opt of task.options) {
      map[String(opt.value)] = opt.label || String(opt.value)
    }
    return map
  }
  return null
}

const isoDatePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

function formatTimestamp(val: string): string {
  const date = new Date(val)
  if (isNaN(date.getTime())) return escapeHtml(val)
  return date.toLocaleString('nl-NL', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatValue(val: unknown, options: Record<string, string> | null): string {
  if (val === null || val === undefined) return '\u00a0'
  if (typeof val === 'boolean') return val ? 'Ja' : 'Nee'

  if (typeof val === 'string') {
    if (!val) return '\u00a0'
    if (val === 'true') return 'Ja'
    if (val === 'false') return 'Nee'
    // Try to parse JSON arrays stored as strings
    if (val.startsWith('[')) {
      try {
        const parsed = JSON.parse(val)
        return formatValue(parsed, options)
      } catch { /* not JSON, treat as plain string */ }
    }
    if (options && options[val]) return escapeHtml(stripHtml(options[val]))
    if (isoDatePattern.test(val)) return formatTimestamp(val)
    return escapeHtml(stripHtml(val))
  }

  if (Array.isArray(val)) {
    if (val.length === 0) return 'Geen selectie'
    const items = options
      ? val.map((v) => stripHtml(options[String(v)] || String(v)))
      : val.map((v) => stripHtml(String(v)))
    return '<ul class="value-list">' + items.map((item) => `<li>${escapeHtml(item)}</li>`).join('') + '</ul>'
  }

  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>
    const parts: string[] = []

    // Show main value without label
    if ('value' in obj && obj.value !== null && obj.value !== undefined && obj.value !== '') {
      const v = obj.value
      // ImageValue: render as thumbnail
      if (typeof v === 'object' && v !== null && 'data' in (v as Record<string, unknown>)) {
        const img = v as Record<string, unknown>
        // Reuse the shared raster-only predicate (rejects SVG) so the diff view
        // matches the write-time image policy instead of a looser local regex.
        if (isImageValue(v)) {
          const alt = escapeHtml(String(img.title || 'Afbeelding'))
          let html = `<img src="${(img.data as string).replace(/"/g, '&quot;')}" alt="${alt}" class="diff-image">`
          const meta: string[] = []
          if (img.title) meta.push(`<strong>${escapeHtml(String(img.title))}</strong>`)
          if (img.description) meta.push(escapeHtml(String(img.description)).replace(/\n/g, ' '))
          if (img.source) meta.push(`<em>Bron: ${escapeHtml(String(img.source))}</em>`)
          if (meta.length > 0) html += `<div class="diff-image-meta">${meta.join('<br>')}</div>`
          return html
        }
      }
      if (Array.isArray(v)) {
        if (v.length === 0) {
          parts.push('Geen selectie')
        } else {
          const items = options
            ? v.map((item) => stripHtml(options[String(item)] || String(item)))
            : v.map((item) => stripHtml(String(item)))
          parts.push('<ul class="value-list">' + items.map((item) => `<li>${escapeHtml(item)}</li>`).join('') + '</ul>')
        }
      } else {
        const formatted = typeof v === 'boolean' ? (v ? 'Ja' : 'Nee')
          : v === 'true' ? 'Ja' : v === 'false' ? 'Nee'
          : typeof v === 'string' ? escapeHtml(stripHtml(v)) : escapeHtml(JSON.stringify(v))
        parts.push(formatted)
      }
    }

    // Skip timestamp — rendered separately in template

    // Any remaining keys
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'value' || k === 'timestamp' || k === 'lastEditedAt' || v === null || v === undefined || v === '') continue
      const formatted = typeof v === 'string' && isoDatePattern.test(v)
        ? formatTimestamp(v)
        : typeof v === 'boolean' ? (v ? 'Ja' : 'Nee')
        : typeof v === 'string' ? escapeHtml(v) : escapeHtml(JSON.stringify(v))
      parts.push(`${escapeHtml(k)}: ${formatted}`)
    }

    if (parts.length === 0) return '\u00a0'
    return parts.join('\n')
  }

  return escapeHtml(String(val))
}

/**
 * Convert a fieldId (URN or dot-format) to dot-format for label lookup.
 */
function toDotFieldId(fieldId: string): string {
  const parsed = parseFieldUrn(fieldId)
  if (!parsed?.namespace) return fieldId
  return `${parsed.namespace}.${parsed.key}`
}

/** The part of a fieldId after the namespace, such as "6.1.1[2]". */
function keyOf(fieldId: string): string {
  return toDotFieldId(fieldId).replace(/^[a-z]+\./, '')
}

/** Map the namespace out of a field ID onto the assessment it belongs to. */
function formTypeForNamespace(namespace?: string): FormType {
  if (namespace === 'dpia') return FormType.DPIA
  if (namespace === 'iama') return FormType.IAMA
  return FormType.PRE_SCAN
}

// Diff — fetch edits from the API instead of diffing full states
async function toggleDiff(version: number) {
  if (expandedVersion.value === version) {
    expandedVersion.value = null
    return
  }

  expandedVersion.value = version
  diffFields.value = []
  removedRows = []

  if (version <= 1) {
    return
  }

  diffLoading.value = true
  try {
    const edits = await assessmentsApi.versionEdits(props.assessmentId, version)
    diffFields.value = mapEditsToDiffFields(edits, version)
    removedRows = edits
      .filter(edit => edit.editType === 'instance_removed')
      .map(edit => ({ key: keyOf(edit.fieldId), fields: edit.oldValue }))
  } catch {
    diffFields.value = []
  } finally {
    diffLoading.value = false
  }
}

function isRowEdit(edit: VersionEdit): boolean {
  return edit.editType === 'instance_added' || edit.editType === 'instance_removed'
}

// The fields of a row, with the answer the row itself holds.
function withAnswer(fields: unknown, taskId: string, answer: unknown): unknown {
  return answer ? { ...(fields as Record<string, unknown> | null), [taskId]: answer } : fields
}

function mapEditsToDiffFields(
  edits: VersionEdit[],
  version: number,
): DiffField[] {
  // During consolidation, multiple edits for the same field can exist within one version.
  // Collapse them to show only the net change: first oldValue → last newValue.
  // If the net result is no change, skip the field entirely.
  const relevant = edits.filter(edit =>
    edit.editType !== 'initial_state' &&
    // Which parent row a row belongs to: follows from adding rows, no answer.
    edit.editType !== 'instance_moved' &&
    edit.editType !== 'task_instance_add' &&
    edit.editType !== 'task_instance_remove',
  )

  // A question that is a row by itself, such as an action point, has one field
  // id for the row and for its answer: keep the two apart until both are known.
  const byField = new Map<string, { rows: VersionEdit[]; answers: VersionEdit[] }>()
  for (const edit of relevant) {
    const dotId = toDotFieldId(edit.fieldId)
    const field = byField.get(dotId) ?? { rows: [], answers: [] }
    byField.set(dotId, field)
    ;(isRowEdit(edit) ? field.rows : field.answers).push(edit)
  }

  const collapsed = new Map<string, Pick<VersionEdit, 'editType' | 'fieldId' | 'oldValue' | 'newValue'>>()
  for (const [dotId, { rows, answers }] of byField) {
    const added = rows[0]?.editType === 'instance_added'
    const present = rows.at(-1)?.editType === 'instance_added'
    // Added and removed again, without answers in it: nothing is left to show.
    if (added && !present && !rows.at(-1)!.oldValue) continue
    // Removed and added again under the same number: the row stayed, and what
    // changed is its answer.
    const replaced = rows.length > 0 && !added && present
    const edits = rows.length === 0 || (replaced && answers.length > 0) ? answers : rows
    const net = { editType: edits[0].editType, fieldId: edits[0].fieldId, oldValue: edits[0].oldValue, newValue: edits.at(-1)!.newValue }
    if (edits === rows && answers.length > 0) {
      const { taskId } = parseInstanceId(parseFieldUrn(net.fieldId)?.key ?? net.fieldId)
      net.oldValue = withAnswer(net.oldValue, taskId, answers[0].oldValue)
      net.newValue = withAnswer(net.newValue, taskId, answers.at(-1)!.newValue)
    }
    collapsed.set(dotId, net)
  }

  const result: DiffField[] = []

  for (const [dotId, edit] of collapsed) {
    // Instance added/removed: both values are null, so handle before the no-change check
    if (edit.editType === 'instance_added' || edit.editType === 'instance_removed') {
      const parsed = parseFieldUrn(edit.fieldId)
      const { taskId, index } = parsed ? parseInstanceId(parsed.key) : { taskId: dotId, index: undefined }
      const formType = formTypeForNamespace(parsed?.namespace)
      const task = taskStore.getTaskByIdFromNamespace(formType, taskId)
      const name = task?.task ? getPlainTextWithoutDefinitions(task.task) : taskId
      const indexLabel = index !== undefined ? ` #${index + 1}` : ''
      const label = task?.is_official_id ? `${task.id}. ${name}${indexLabel}` : `${name}${indexLabel}`
      const added = edit.editType === 'instance_added'
      const fieldValues = added ? edit.newValue : edit.oldValue
      const formattedFields = formatInstanceFields(fieldValues, formType)
      result.push({
        fieldId: dotId,
        label,
        editType: edit.editType,
        oldValue: added ? '\u00a0' : (formattedFields || '<em>Aanwezig</em>'),
        newValue: added ? (formattedFields || '<em>Toegevoegd</em>') : '<em>Verwijderd</em>',
        rawOldValue: added ? null : edit.oldValue,
        originVersion: version - 1,
        canRestore: true,
      })
      continue
    }

    // Skip if net result is no change
    if (JSON.stringify(edit.oldValue) === JSON.stringify(edit.newValue)) continue

    const options = getFieldOptions(dotId)

    if (edit.editType === 'section_complete') {
      const parsed = parseFieldUrn(edit.fieldId)
      const taskId = parsed ? (parsed.key.startsWith('completed.') ? parsed.key.substring('completed.'.length) : parsed.key) : edit.fieldId
      const formType = formTypeForNamespace(parsed?.namespace)
      const task = taskStore.getTaskByIdFromNamespace(formType, taskId)
      const name = task?.task ? getPlainTextWithoutDefinitions(task.task) : taskId
      result.push({
        fieldId: dotId,
        label: `Status sectie ${taskId} "${name}"`,
        oldValue: edit.oldValue === true ? 'Voltooid' : 'Niet voltooid',
        newValue: edit.newValue === true ? 'Voltooid' : 'Niet voltooid',
        rawOldValue: edit.oldValue,
        originVersion: version - 1,
        canRestore: true,
      })
      continue
    }

    // answer_change
    const { label, groupLabel } = getFieldLabel(dotId)
    result.push({
      fieldId: dotId,
      label,
      groupLabel,
      oldValue: formatValue(edit.oldValue, options),
      newValue: formatValue(edit.newValue, options),
      rawOldValue: edit.oldValue,
      originVersion: version - 1,
      canRestore: true,
    })
  }

  return result
}
</script>

<template>
  <nldd-simple-section padding-top="24">
    <nldd-title size="display-3"><h1>Versiegeschiedenis</h1></nldd-title>

    <p v-if="loading" role="status">Laden...</p>

    <nldd-banner v-else-if="pageLoadFailed" variant="critical"
      text="De versiegeschiedenis kon niet worden geladen."
      supporting-text="Controleer je verbinding en probeer het opnieuw.">
      <nldd-button slot="actions" text="Opnieuw proberen" @click="loadPage"></nldd-button>
    </nldd-banner>

    <template v-else>
      <div v-if="versions.length === 0">
        <p>Geen versies gevonden.</p>
      </div>

      <div v-else class="version-list" :aria-busy="loadingMore">
        <!-- ARIA table roles rather than nldd-table: a version unfolds into a
             panel across every column, which nldd-table rows cannot span. -->
        <div role="table" aria-label="Versies">
          <div role="row" class="version-row version-row--header">
            <span role="columnheader" class="version-col--toggle"><nldd-visually-hidden>Verschillen</nldd-visually-hidden></span>
            <span role="columnheader" class="version-col--nr">Versie</span>
            <span role="columnheader" class="version-col--date">Opgeslagen op</span>
            <span role="columnheader" class="version-col--who">Door</span>
            <span role="columnheader" class="version-col--desc">Beschrijving</span>
            <span v-if="canEdit" role="columnheader" class="version-col--action"><nldd-visually-hidden>Acties</nldd-visually-hidden></span>
          </div>

          <template v-for="version in versions" :key="version.id">
            <div role="row" class="version-row" :class="{ 'version-row--expanded': expandedVersion === version.version }">
              <span role="cell" class="version-col--toggle">
                <nldd-icon-button
                  v-if="version.version > 1"
                  size="xs"
                  appearance="neutral-transparent"
                  :icon="expandedVersion === version.version ? 'chevron-down' : 'chevron-right'"
                  :expanded="expandedVersion === version.version || undefined"
                  :text="expandedVersion === version.version ? `Verschillen van versie ${version.version} inklappen` : `Verschillen van versie ${version.version} tonen`"
                  @click="toggleDiff(version.version)"
                ></nldd-icon-button>
              </span>
              <span role="cell" class="version-col--nr">{{ version.version }}</span>
              <span role="cell" class="version-col--date">{{ formatDate(version.updatedAt) }}</span>
              <span role="cell" class="version-col--who">{{ version.createdByName }}</span>
              <span role="cell" class="version-col--desc">
                <button
                  v-if="canEdit && version.changeDescription"
                  class="desc-edit-btn"
                  @click="openDescModal(version.version, version.changeDescription)"
                >
                  {{ version.changeDescription.split('\n')[0] }}<span v-if="version.changeDescription.includes('\n')">...</span>
                  <span class="sr-only">- beschrijving bewerken</span>
                </button>
                <span v-else-if="version.changeDescription">{{ version.changeDescription.split('\n')[0] }}<span v-if="version.changeDescription.includes('\n')">...</span></span>
                <span v-else></span>
              </span>
              <span v-if="canEdit" role="cell" class="version-col--action">
                <KebabMenu :label="`Acties voor versie ${version.version}`">
                  <nldd-menu-item
                    :text="version.changeDescription ? 'Beschrijving bewerken' : 'Beschrijving toevoegen'"
                    @select="openDescModal(version.version, version.changeDescription)"
                  ></nldd-menu-item>
                  <template v-if="canRestore">
                    <nldd-menu-divider></nldd-menu-divider>
                    <nldd-menu-item
                      text="Herstellen naar deze versie"
                      destructive
                      @select="openRestoreModal(version.version)"
                    ></nldd-menu-item>
                  </template>
                </KebabMenu>
              </span>
            </div>

            <!-- Diff panel -->
            <div v-if="expandedVersion === version.version" role="row" class="diff-panel">
              <div role="cell" :aria-colspan="canEdit ? 6 : 5">
                <div v-if="version.changeDescription && version.changeDescription.includes('\n')" class="diff-description">
                  <strong>Volledige beschrijving</strong>
                  <p>{{ version.changeDescription }}</p>
                </div>
                <div v-if="diffLoading" class="diff-loading" role="status">Verschillen laden...</div>
                <div v-else-if="version.version <= 1" class="diff-empty">Eerste versie - geen vorige versie om mee te vergelijken.</div>
                <div v-else-if="diffFields.length === 0" class="diff-empty">Geen inhoudelijke wijzigingen gevonden.</div>
                <div v-else class="diff-list">
                  <div v-for="field in diffFields" :key="field.fieldId" class="diff-row">
                    <p class="diff-field">
                      {{ field.label }}
                      <span v-if="field.groupLabel" class="diff-field__group">{{ field.groupLabel }}</span>
                    </p>
                    <!-- grid auto-fits at 280px per column: two side by side where
                         there is room, stacked where there is not. -->
                    <nldd-container layout="grid" gap="8">
                      <nldd-box class="diff-old">
                        <nldd-container padding="8" gap="4" class="diff-value">
                          <nldd-tag class="diff-value__label" size="sm" color="critical" text="Was"></nldd-tag>
                          <span v-html="field.oldValue.replace(/\n/g, '<br>')"></span>
                          <div v-if="field.canRestore" class="diff-old-footer">
                            <em class="diff-timestamp">
                              <template v-if="field.oldTimestamp">{{ field.oldTimestamp }} · </template>versie {{ field.originVersion ?? (expandedVersion! - 1) }}
                            </em>
                            <KebabMenu v-if="canRestore" class="diff-kebab" :label="`Acties voor: ${field.label}`">
                              <nldd-menu-item text="Herstel dit antwoord" @select="openFieldRestoreModal(field)"></nldd-menu-item>
                            </KebabMenu>
                          </div>
                        </nldd-container>
                      </nldd-box>
                      <nldd-box class="diff-new">
                        <nldd-container padding="8" gap="4" class="diff-value">
                          <nldd-tag class="diff-value__label" size="sm" color="success" text="Wordt"></nldd-tag>
                          <span v-html="field.newValue.replace(/\n/g, '<br>')"></span>
                        </nldd-container>
                      </nldd-box>
                    </nldd-container>
                  </div>
                </div>
              </div>
            </div>
          </template>
        </div>

        <div v-if="hasMoreVersions" class="version-list__more">
          <nldd-button
            appearance="neutral-tinted"
            size="sm"
            :disabled="loadingMore || undefined"
            :text="loadMoreLabel"
            @click="loadMoreVersions"
          ></nldd-button>
        </div>

        <p v-if="loadError" class="version-list__error" role="alert">{{ loadError }}</p>
        <p ref="loadStatusRef" tabindex="-1" role="status" aria-live="polite" class="sr-only">{{ loadStatus }}</p>
      </div>
    </template>

    <!-- Description modal -->
    <nldd-modal-dialog
      ref="descDialogRef"
      :text="`Beschrijving versie ${descModalVersion} bewerken`"
      @close="descModalOpen = false"
    >
      <nldd-form-field label="Beschrijving">
        <nldd-multi-line-text-field
          resize="auto"
          rows="1"
          :value="descModalText"
          @input="onDescInput"
        ></nldd-multi-line-text-field>
      </nldd-form-field>
      <nldd-button slot="actions" appearance="primary" text="Opslaan" @click="saveDescription"></nldd-button>
      <nldd-button slot="actions" appearance="secondary" text="Annuleer" @click="descModalOpen = false"></nldd-button>
    </nldd-modal-dialog>

    <!-- Restore confirmation modal -->
    <nldd-modal-dialog
      ref="restoreDialogRef"
      variant="alert"
      text="Versie herstellen"
      @close="restoreModalOpen = false; restoreConfirmText = ''"
    >
      <p>
        Dit overschrijft de huidige versie van het assessment met de gegevens uit
        <strong>versie {{ restoreModalVersion }}</strong>.
      </p>
      <p>Typ <strong>{{ restoreConfirmWord }}</strong> om te bevestigen</p>
      <nldd-text-field
        :accessible-label="`Typ ${restoreConfirmWord} om te bevestigen`"
        :placeholder="restoreConfirmWord"
        :value="restoreConfirmText"
        @input="onRestoreConfirmInput"
        @keyup.enter="restoreConfirmed && handleRestore()"
      ></nldd-text-field>

      <!-- The safe way out is the primary action; the destructive action is the
           secondary one (NLDD design guideline). -->
      <nldd-button slot="actions" appearance="primary" text="Annuleer"
        @click="restoreModalOpen = false; restoreConfirmText = ''"></nldd-button>
      <nldd-button slot="actions" appearance="destructive" text="Herstellen"
        :disabled="!restoreConfirmed || undefined"
        @click="handleRestore"></nldd-button>
    </nldd-modal-dialog>

    <!-- Field restore confirmation modal -->
    <nldd-modal-dialog
      ref="fieldRestoreDialogRef"
      text="Antwoord herstellen"
      @close="fieldRestoreModalOpen = false; fieldRestoreTarget = null"
    >
      <p>
        Weet je zeker dat je <strong>"{{ fieldRestoreTarget?.label }}"</strong>
        wilt herstellen naar de waarde uit versie {{ fieldRestoreTarget?.originVersion ?? (expandedVersion! - 1) }}?
      </p>
      <p v-if="restoreTakesRowsAlong">
        Hiermee verdwijnen ook de antwoorden die hieronder vallen bij andere vragen, ook als ze later zijn ingevuld.
        Je vindt ze terug in de versiegeschiedenis.
      </p>
      <nldd-button slot="actions" appearance="primary" text="Herstellen" @click="handleFieldRestore"></nldd-button>
      <nldd-button slot="actions" appearance="secondary" text="Annuleer" @click="fieldRestoreModalOpen = false"></nldd-button>
    </nldd-modal-dialog>
  </nldd-simple-section>
</template>
