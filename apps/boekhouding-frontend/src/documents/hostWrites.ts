import { shallowReactive } from 'vue'
import { hasValue, taskIsOfTaskType, useAnswerStore, useTaskStore, type AnswerValue, type FormType, type HostWrites } from '@overheid-assessment/core'
import type { AnswerRead, KeptEntry } from '@overheid-assessment/sync'
import { bindEditor } from './bindEditor'
import { sameValue, type FormSync } from './formSync'
import { NotDoneError, type DocumentSession } from './session'

export interface HostWritesOptions {
  form: FormType
  session: DocumentSession
  formSync: FormSync
  addRow: (group: string, parentInstanceId?: string) => Promise<number | null>
  /** What this person typed or chose has no place in the document. */
  leaveOut: (work: AnswerWork[], reason: 'forbidden') => void
  /** Whether this person may change answers now. */
  mayWrite: () => boolean
  /** Says something to the person about what they just did. */
  tell: (message: string) => void
}

/** The wait before the server is asked once more to answer a question. */
const FILL_RETRY_MS = 15_000

const ROW_NEEDS_CONNECTION = 'Een rij toevoegen kan alleen met verbinding. Typen kan wel.'
const ROW_NOT_ADDED = 'De rij is niet toegevoegd. Probeer het opnieuw.'
const ROW_WITHOUT_PLACE = 'De rij is niet toegevoegd. Het onderdeel waar die in hoort, is intussen verwijderd.'

type AnswerWork = Extract<KeptEntry, { kind: 'answer' }>

/** What a form leaves to the document, because several people work in the same answers. */
export function createHostWrites({ form, session, formSync, addRow, leaveOut, mayWrite, tell }: HostWritesOptions) {
  const answerStore = useAnswerStore()
  const taskStore = useTaskStore()
  const { client } = session

  const answerTo = (instanceId: string) => answerStore.answers[form][instanceId]
  const isInForm = (instanceId: string) => instanceId in taskStore.taskInstances[form]
  /** Whether something can still give this question its answer. */
  const isOpen = (instanceId: string) => !session.isOver && mayWrite() && isInForm(instanceId) && !answerTo(instanceId)
  const isOpenText = (instanceId: string) => {
    const { taskId } = taskStore.taskInstances[form][instanceId]
    return taskIsOfTaskType(taskStore.flatTasks[form][taskId], 'open_text')
  }

  const valueHeld = (value: AnswerValue): AnswerRead => ({ kind: 'value', value: JSON.parse(JSON.stringify(value)) })
  const textWork = (instanceId: string, value: string): AnswerWork =>
    ({ kind: 'answer', address: formSync.addressOf(instanceId), since: Date.now(), mine: { kind: 'text', value } })
  /** Somebody else answered this question. */
  const setAside = (instanceId: string, mine: AnswerRead) =>
    client.setAside({ address: formSync.addressOf(instanceId), reason: 'changed', mine })

  // ---- Answers that the server fills in

  /** Per question what the server is asked to answer. */
  const filling = new Map<string, { value: string; done: Promise<boolean> }>()
  const pauses = new Set<ReturnType<typeof setTimeout>>()

  const pause = () => new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      pauses.delete(timer)
      resolve()
    }, FILL_RETRY_MS)
    pauses.add(timer)
  })

  async function askUntilAnswered(instanceId: string, wanted: { value: string }): Promise<boolean> {
    while (isOpen(instanceId)) {
      // First what this person did here themselves: the row, or the removal of the answer that was here.
      if (await session.becomesStored() && isOpen(instanceId)) {
        const request = { address: formSync.addressOf(instanceId), value: wanted.value }
        if (await session.fill(request).catch(() => false)) return true
      }
      if (isOpen(instanceId)) await pause()
    }
    return false
  }

  /**
   * Let the server answer a question that has no answer, so that it happens once
   * when more tabs do this. Says whether this became the answer.
   */
  function fill(instanceId: string, value: string): Promise<boolean> {
    const underWay = filling.get(instanceId)
    if (underWay) {
      underWay.value = value
      return underWay.done
    }
    const wanted = { value, done: Promise.resolve(false) }
    filling.set(instanceId, wanted)
    wanted.done = askUntilAnswered(instanceId, wanted).finally(() => filling.delete(instanceId))
    return wanted.done
  }

  // ---- Hidden answers

  /** Texts that this tab brings back, and that are nowhere else until the server has them. */
  const comingBack = shallowReactive(new Map<string, string>())

  /**
   * Several tabs can have the same text to put back, and the letters of each
   * would stay. So the server does it, except where the person who makes the
   * question show again would have to wait for that.
   */
  async function bringBack(instanceId: string, value: string): Promise<void> {
    const isOwnChoice = formSync.isEditing()
    const address = formSync.addressOf(instanceId)
    if (isOwnChoice && (client.status.failures > 0 || client.unsentWork().some((work) => work.address === address))) {
      formSync.answer(instanceId, value)
      return
    }
    comingBack.set(instanceId, value)
    const isFilled = await (isOwnChoice ? session.fill({ address, value }).catch(() => false) : fill(instanceId, value))
    comingBack.delete(instanceId)
    const held = answerTo(instanceId)
    if (!mayWrite() && !isFilled) leaveOut([textWork(instanceId, value)], 'forbidden')
    else if (held && !isFilled && held.value !== value) setAside(instanceId, { kind: 'text', value })
    else if (isOwnChoice && isOpen(instanceId)) formSync.answer(instanceId, value)
  }

  function putBack(instanceId: string, { value }: { value: AnswerValue }): void {
    const held = answerTo(instanceId)
    const isText = isOpenText(instanceId) && typeof value === 'string' && value !== ''
    if (held) {
      if (!hasValue(value) || sameValue(held.value, value)) return
      setAside(instanceId, isText ? { kind: 'text', value } : valueHeld(value))
    } else if (isText) {
      void bringBack(instanceId, value)
    } else {
      formSync.answer(instanceId, value)
    }
  }

  function onHidden(instanceId: string, by: string): void {
    if (isOpenText(instanceId)) formSync.hide(instanceId, by)
  }

  const hostWrites = {
    bindText: (editor, instanceId) => bindEditor(editor, instanceId, formSync),

    prefill(instanceId, value) {
      if (value !== '' && !comingBack.has(instanceId)) void fill(instanceId, value)
    },

    async requestRow(taskId, parentInstanceId) {
      try {
        // The server has to know the row that this one goes in.
        if (client.unsentWork().some(({ kind }) => kind === 'row')) await session.becomesStored()
        const index = await addRow(taskId, parentInstanceId)
        if (index === null) tell(ROW_WITHOUT_PLACE)
        return index
      } catch (error) {
        tell(error instanceof NotDoneError ? ROW_NOT_ADDED : ROW_NEEDS_CONNECTION)
        throw error
      }
    },

    // The rows that follow others come from the document too: `formSync` sees to them.
    isOwnChange: () => false,

    hiddenAnswers: { putBack, onHidden },
  } satisfies HostWrites

  return {
    hostWrites,
    /** Whether the server gives this question its answer, so that nobody else did. */
    isFilling: (instanceId: string) => filling.has(instanceId) || comingBack.has(instanceId),
    /** An answer of this person had to make way for one that somebody else gave at the same moment. */
    keepAside: (instanceId: string, mine: AnswerValue): void => setAside(instanceId, valueHeld(mine)),
    /** Whether something that somebody typed is only here for the moment. */
    isBusy: () => comingBack.size > 0,
    busyWith: (): AnswerWork[] => [...comingBack].map(([instanceId, value]) => textWork(instanceId, value)),
    stop: () => pauses.forEach(clearTimeout),
  }
}
