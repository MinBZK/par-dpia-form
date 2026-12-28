import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick, reactive, ref } from 'vue'

type Task = { repeatable?: boolean; item_name?: string; task: string; type?: string[] }
const store = vi.hoisted(() => ({
  instances: {} as Record<string, { taskId: string; parentInstanceId: string | null }>,
  tasks: {} as Record<string, unknown>,
}))
const answers = reactive<Record<string, unknown>>({})
vi.mock('@overheid-assessment/core', async () => ({
  STEP_HEADING_ID: 'current-section-heading',
  getPlainTextWithoutDefinitions: (await vi.importActual<typeof import('../../../../packages/assessment-core/src/utils/stripHtml')>(
    '../../../../packages/assessment-core/src/utils/stripHtml',
  )).getPlainTextWithoutDefinitions,
  parseInstanceId: (id: string) => ({ taskId: id.replace(/\[\d+\]$/, '') }),
  taskIsOfTaskType: (task: Task, type: string) => task.type?.includes(type) ?? false,
  useAnswerStore: () => ({ getAnswer: (id: string) => answers[id] ?? null }),
  useTaskStore: () => ({ getInstanceById: (id: string) => store.instances[id], taskById: (id: string) => store.tasks[id] }),
}))

import { HIDDEN, useLostFocus } from '../../src/composables/useLostFocus'
import { useLeftAnswers } from '../../src/documents/leftAnswers'

const { happened } = useLeftAnswers()
const TASKS: Record<string, Task> = {
  8: { task: 'Verwerkingslocaties' },
  '8.1': { repeatable: true, item_name: 'gegevensverwerking', task: 'Verwerkingen' },
  '8.1.1': { repeatable: true, task: '<span class="aiv-definition">Locatie<span class="aiv-definition-text">Een land.</span></span>' },
  '8.1.1.1': { task: 'Land', type: ['text_input'] },
  '8.2': { repeatable: true, task: 'Actiepunt', type: ['open_text'] },
}
let isShared = true
let isReadonly = false
let wrapper: VueWrapper
const isShown = ref(true)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  store.tasks = TASKS
  store.instances = {
    8: { taskId: '8', parentInstanceId: null },
    '8.1[1]': { taskId: '8.1', parentInstanceId: '8' },
    '8.1.1[4]': { taskId: '8.1.1', parentInstanceId: '8.1[1]' },
    '8.1.1.1[4]': { taskId: '8.1.1.1', parentInstanceId: '8.1.1[4]' },
    '8.2[0]': { taskId: '8.2', parentInstanceId: null },
  }
  Object.keys(answers).forEach((id) => delete answers[id])
  isShared = true
  isReadonly = false
  isShown.value = true
  wrapper = mount(defineComponent(() => {
    const containerRef = ref<HTMLElement | null>(null)
    useLostFocus({ containerRef, isShared: () => isShared, isReadonly: () => isReadonly })
    return () => isShown.value ? h('div', {
      ref: containerRef,
      innerHTML: `<h2 id="current-section-heading" tabindex="-1"></h2>
        <fieldset id="outer"><legend id="group-8.1-8.1[1]-legend" tabindex="-1"></legend>
          <fieldset id="inner"><legend id="group-8.1.1-8.1.1[4]-legend" tabindex="-1"></legend>
            <div id="question"><div class="form-field__label"><label id="label-8.1.1.1-8.1.1.1[4]"></label></div>
              <p></p><div class="field-group"><input id="field"></div></div></fieldset>
          <input id="other"><nldd-button id="add" tabindex="0"></nldd-button>
        </fieldset>
        <div id="row"><div class="form-field__label"><label id="label-8.2-8.2[0]"></label></div>
          <div class="field-group"><input id="point"></div></div>
        <div class="field-group"><input id="alone"></div><input id="bare">`,
    }) : null
  }), { attachTo: document.body })
})
afterEach(() => {
  wrapper.unmount()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const OUTER = 'group-8.1-8.1[1]-legend'
const at = (id: string) => document.getElementById(id)!
const focused = () => document.activeElement?.id
const pass = async (ms = 100) => {
  await Promise.resolve()
  await vi.advanceTimersByTimeAsync(ms)
}

it('goes to the group that is left around what is gone', async () => {
  at('field').focus()
  at('inner').remove()
  await pass()
  expect(focused()).toBe(OUTER)
  expect(happened.value?.text).toBe(HIDDEN)
})

it('says nothing about a question when a button goes, or when the form is only there to read by then', async () => {
  at('add').focus()
  at('add').remove()
  await pass()
  expect(focused()).toBe(OUTER)

  at('field').focus()
  isReadonly = true
  at('field').remove()
  await pass(50)
  isReadonly = false
  at('inner').append(document.createElement('input'))
  await pass()
  expect(document.activeElement).toBe(at('inner').querySelector('legend'))
  expect(happened.value).toBeNull()
})

it('goes to the step when there is no group', async () => {
  at('field').focus()
  at('bare').focus()
  at('alone').focus()
  at('alone').remove()
  await pass()
  expect(focused()).toBe('current-section-heading')

  at('field').focus()
  at('outer').remove()
  await pass()
  expect(focused()).toBe('current-section-heading')
  expect(happened.value?.text).toBe(HIDDEN)
})

it.each([
  ['the row', 'field', ['8.1.1[4]', '8.1.1.1[4]'], 'locatie'],
  ['the row around it, which takes the others along', 'field', ['8.1[1]', '8.1.1[4]', '8.1.1.1[4]'], 'gegevensverwerking'],
  ['a question that is a row by itself', 'point', ['8.2[0]'], 'actiepunt'],
])('names what somebody else removed: %s', async (_what, id, gone, name) => {
  at(id).focus()
  for (const each of gone) delete store.instances[each]
  at(id).closest('#inner, #row')!.remove()
  await pass()
  expect(happened.value?.text).toBe(`Iemand anders heeft een ${name} verwijderd waarin je bezig was.`)
  isShown.value = false
  await pass()
  expect(happened.value).toBeNull()
})

describe('what the version history still has', () => {
  const TEXT = 'De tekst staat nog in de versiegeschiedenis.'
  const LAND = '8.1.1.1[4]'
  // The form takes out the answer and the question in one render.
  async function takeAway(id = LAND, element = 'question') {
    delete answers[id]
    at(element).remove()
    await pass()
    return happened.value!.inHistory
  }

  it.each([
    ['a short text', ['text_input'], 'Nederland', TEXT],
    ['an open text', ['open_text'], 'Nederland', TEXT],
    ['a choice', ['radio_option'], 'false', 'Het antwoord staat nog in de versiegeschiedenis.'],
    ['nothing', ['text_input'], null, null],
    ['white space', ['text_input'], ' \n', null],
    ['no option', ['multiselect_scrollable'], [], null],
  ])('is %s', async (_what, type, value, expected) => {
    store.tasks = { ...TASKS, '8.1.1.1': { task: 'Land', type } }
    answers[LAND] = value
    at('field').focus()
    expect(await takeAway()).toBe(expected)
  })

  it('is what somebody typed since they came in the field', async () => {
    at('field').focus()
    answers[LAND] = 'Nederland'
    await nextTick()
    expect(await takeAway()).toBe(TEXT)
  })

  it('is not told of a text that was cleared before, nor of a place without a question', async () => {
    answers[LAND] = 'Nederland'
    at('field').focus()
    await nextTick()
    answers[LAND] = ''
    await nextTick()
    expect(await takeAway()).toBeNull()

    at('alone').focus()
    expect(await takeAway(LAND, 'alone')).toBeNull()
  })
})

it('leaves it to what the form does with the focus itself', async () => {
  at('field').focus()
  at('inner').remove()
  await pass(50)
  at('other').focus()
  await pass()
  expect(focused()).toBe('other')
  expect(happened.value).toBeNull()

  at('outer').remove()
  await pass()
  expect(focused()).toBe('current-section-heading')
})

it('lets go of what somebody left, but not of what they left for another window', async () => {
  at('field').focus()
  at('field').blur()
  await Promise.resolve()
  at('inner').remove()
  await pass()
  expect(document.activeElement).toBe(document.body)
  expect(happened.value).toBeNull()

  at('other').focus()
  vi.mocked(document.hasFocus).mockReturnValue(false)
  at('other').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  at('other').remove()
  await pass()
  expect(focused()).toBe(OUTER)
})

it('does nothing for something else that goes, or in a form of one person', async () => {
  at('field').focus()
  at('other').remove()
  await pass()
  expect(focused()).toBe('field')

  isShared = false
  at('inner').remove()
  await pass()
  expect(document.activeElement).toBe(document.body)
  expect(happened.value).toBeNull()
})

it('knows a question that is taken away while the browser still has it', async () => {
  at('field').focus()
  at('field').blur()
  at('inner').remove()
  await pass()
  expect(focused()).toBe(OUTER)
})

it('lets go when the form is gone', async () => {
  at('field').focus()
  at('inner').remove()
  await Promise.resolve()
  isShown.value = false
  await pass()
  expect(happened.value).toBeNull()
})
