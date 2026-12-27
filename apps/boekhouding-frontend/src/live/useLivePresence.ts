import { computed, onUnmounted, provide, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import { FIELD_PRESENCE_KEY, useTaskStore, type FieldPresence, type PresentPerson } from '@overheid-assessment/core'
import { useAuth } from '../composables/useAuth'
import { getConfig } from '../config'
import { createLiveConnection, type LiveProviderLoader } from './connection'
import { byName, describeChanges, groupPeople, sameValue, type Person, type Place } from './presence'

// Tabbing through a form is one message, not one per field.
export const POSITION_DELAY_MS = 300
// A tab nobody looks at stops counting as present after this long. The
// connection stays open.
export const HIDDEN_AFTER_MS = 60_000
// Someone who drops out stays listed this long, so a reload or a reconnect,
// theirs or this tab's, shows as nothing at all.
export const LEAVE_GRACE_MS = 8000
// Arrivals and departures within this window are announced as one message.
export const ANNOUNCE_DELAY_MS = 2000

type Timer = ReturnType<typeof setTimeout>

/**
 * The live connection of one open assessment: publishes where this tab is and
 * tells who else is there. Belongs to the component that calls it and ends
 * with it.
 */
export function useLivePresence(
  assessmentId: string,
  contentReadonly: Readonly<Ref<boolean>>,
  loadProvider?: LiveProviderLoader,
) {
  const enabled = getConfig().liveEnabled
  const taskStore = useTaskStore()
  const connection = createLiveConnection({
    assessmentId,
    getToken: () => useAuth().getToken(),
    loadProvider,
  })

  // Own position
  const formStarted = ref(false)
  const focusedField = ref<string | null>(null)
  const away = ref(false)
  const section = computed(() => taskStore.currentRootTaskId[taskStore.activeNamespace])
  // A field is where someone works on an answer. Who can only read is at a
  // step and not at a field, also when that changes with the focus in one.
  // The role the page loaded with can be out of date: the server names the
  // role of this moment in the session signal.
  const readsOnly = computed(() => {
    const role = connection.session.value?.role
    return contentReadonly.value || role === 'viewer' || role === 'commenter'
  })
  const place = computed<Place | null>(() =>
    formStarted.value && !away.value
      ? {
          namespace: taskStore.activeNamespace,
          section: section.value,
          field: readsOnly.value ? null : focusedField.value,
        }
      : null,
  )

  let positionTimer: Timer | undefined
  watch(place, () => {
    clearTimeout(positionTimer)
    positionTimer = setTimeout(() => connection.setPosition(place.value), POSITION_DELAY_MS)
  })

  // A field that leaves the page with the step does not report losing the focus.
  watch(section, () => {
    focusedField.value = null
  })

  let awayTimer: Timer | undefined
  function onVisibility(): void {
    clearTimeout(awayTimer)
    if (document.hidden) {
      awayTimer = setTimeout(() => {
        away.value = true
      }, HIDDEN_AFTER_MS)
      return
    }
    away.value = false
    // Straight away, and also when nothing changed here: the provider drops
    // this tab's state when the page is put aside (pagehide).
    connection.setPosition(place.value)
  }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pageshow', onVisibility)
  onVisibility()

  // The others. Every awareness change lands here, this tab's own moves
  // included, so each list below keeps the value it had when nothing in it
  // changed: only what shows a change renders again.
  const present = computed<Person[]>((previous) => {
    const now = groupPeople(connection.peerStates.value, connection.session.value?.userId ?? null)
    return previous && sameValue(previous, now) ? previous : now
  })
  const people = shallowRef<Person[]>([])
  const leaving = new Map<string, Timer>()
  watch(present, (now) => {
    const here = new Set(now.map((person) => person.id))
    for (const id of here) {
      clearTimeout(leaving.get(id))
      leaving.delete(id)
    }
    const gone = people.value.filter((person) => !here.has(person.id))
    for (const { id } of gone) {
      if (leaving.has(id)) continue
      leaving.set(id, setTimeout(() => {
        leaving.delete(id)
        people.value = people.value.filter((person) => person.id !== id)
      }, LEAVE_GRACE_MS))
    }
    people.value = [...now, ...gone].sort(byName)
  })

  // Where a person is within the assessment type on screen, a tab at a time.
  function placesOf(person: Person, key: 'section' | 'field'): Set<string> {
    const ids = new Set<string>()
    for (const at of person.places) {
      const id = at[key]
      if (at.namespace === taskStore.activeNamespace && id !== null) ids.add(id)
    }
    return ids
  }

  const presentInRootTasks = computed<Record<string, string[]>>((previous) => {
    // Without a prototype: the section is a colleague's word, and "constructor"
    // would find a member of Object there.
    const bySection: Record<string, string[]> = Object.create(null)
    for (const person of people.value) {
      for (const id of placesOf(person, 'section')) (bySection[id] ??= []).push(person.name)
    }
    return previous && sameValue(previous, bySection) ? previous : bySection
  })

  const peopleByFieldNow = computed(() => {
    const byField = new Map<string, PresentPerson[]>()
    for (const person of people.value) {
      for (const id of placesOf(person, 'field')) {
        byField.set(id, [...(byField.get(id) ?? []), { id: person.id, name: person.name }])
      }
    }
    return byField
  })
  // A field reads its own entry, and an entry is replaced only when the
  // people at that field change. A colleague who moves makes two fields render
  // again and not every field on the page.
  const peopleByField = shallowReactive(new Map<string, PresentPerson[]>())
  watch(peopleByFieldNow, (now) => {
    for (const id of [...peopleByField.keys()]) {
      if (!now.has(id)) peopleByField.delete(id)
    }
    for (const [id, list] of now) {
      if (!sameValue(peopleByField.get(id), list)) peopleByField.set(id, list)
    }
  }, { flush: 'sync' })

  const nobody: PresentPerson[] = []
  const fieldPresence: FieldPresence = {
    peopleAt: (instanceId) => peopleByField.get(instanceId) ?? nobody,
    fieldFocused: (instanceId) => {
      focusedField.value = instanceId
    },
    // A window that loses the focus takes it from the field as well, while
    // the reader is still in that field when they come back.
    fieldBlurred: (instanceId) => {
      if (focusedField.value === instanceId && document.hasFocus()) focusedField.value = null
    },
  }
  // Only with the flag on: FormField keeps a row under every field for it.
  if (enabled) provide(FIELD_PRESENCE_KEY, fieldPresence)

  // Coming and going is said once and together. Moving about is not said.
  const announcement = ref('')
  let announced = new Map<string, string>()
  let announceTimer: Timer | undefined
  watch([people, connection.state], () => {
    announceTimer ??= setTimeout(() => {
      announceTimer = undefined
      // Without a connection of its own this tab does not know who is there.
      // Nothing is said, and who was announced stays announced, so nobody is
      // said to have left or to have come back when the connection returns.
      if (connection.state.value !== 'connected') return
      const now = new Map(people.value.map((person) => [person.id, person.name]))
      const arrived = [...now].filter(([id]) => !announced.has(id)).map(([, name]) => name)
      const left = [...announced].filter(([id]) => !now.has(id)).map(([, name]) => name)
      announced = now
      if (arrived.length > 0 || left.length > 0) announcement.value = describeChanges(arrived, left)
    }, ANNOUNCE_DELAY_MS)
  })

  onUnmounted(() => {
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pageshow', onVisibility)
    clearTimeout(positionTimer)
    clearTimeout(awayTimer)
    clearTimeout(announceTimer)
    leaving.forEach((timer) => clearTimeout(timer))
    connection.destroy()
  })

  return {
    enabled,
    state: connection.state,
    session: connection.session,
    people,
    peopleAt: fieldPresence.peopleAt,
    presentInRootTasks,
    announcement,
    connect: connection.connect,
    retryAfterForbidden: connection.retryAfterForbidden,
    onSignal: connection.onSignal,
    send: connection.send,
    // Before the form has started the task store still names the first step.
    formStarted: () => {
      formStarted.value = true
    },
  }
}
