import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { FormType, HOST_WRITES_KEY, useAnswerStore, useSchemaStore, useTaskStore, type HostWrites } from '@overheid-assessment/core'
import dpia from '../../../sources/generated/DPIA.json' with { type: 'json' }
import iama from '../../../sources/generated/IAMA.json' with { type: 'json' }
import preScan from '../../../sources/generated/PreScanDPIA.json' with { type: 'json' }
import App from '../src/App.vue'

const at = '2026-01-01T09:00:00.000Z'
const answers = {
  '0.2': { value: 'Naam uit de pre-scan', lastEditedAt: at },
  '1.2.1': { value: 'true', lastEditedAt: at },
  '6.1.1': { value: 'true', lastEditedAt: at },
}

const exported = {
  metadata: { urn: 'urn:nl:prescan:2.0', createdAt: at, completedTasks: ['0', '1'] },
  answers,
}

// What the tool wrote until v0.1.3: no urn, and the name of the form around the answers.
const wrapped = {
  metadata: { savedAt: at, activeNamespace: 'prescan' },
  taskState: { prescan: { completedRootTaskIds: ['0', '1'], taskInstances: {} } },
  answers: { prescan: answers },
}

let wrapper: VueWrapper

/** A visit to the page: the stores start empty, what the browser keeps is still there. */
async function visit(host: HostWrites = {}) {
  wrapper?.unmount()
  setActivePinia(createPinia())
  useSchemaStore().init({ preScan, dpia, iama })
  wrapper = mount(App, { global: { provide: { [HOST_WRITES_KEY as symbol]: host } } })
  await flushPromises()
}

async function press(text: string) {
  await wrapper.get(`nldd-button[text="${text}"]`).trigger('click')
  await flushPromises()
}

async function upload(content: unknown, start: string) {
  const file = new File([JSON.stringify(content)], 'bestand.json', { type: 'application/json' })
  wrapper.get('nldd-file-field').element.dispatchEvent(new CustomEvent('change', { detail: { files: [file] } }))
  await press(start)
}

async function goTo(step: string) {
  useTaskStore().setRootTask(step)
  await flushPromises()
}

async function toOverview() {
  wrapper.getComponent({ name: 'AppBanner' }).vm.$emit('back')
  await flushPromises()
}

/** Continue with one of the saved forms, counted from the top of the overview. */
async function resume(card: number) {
  await wrapper.findAll('nldd-button[text="Verder gaan"]')[card].trigger('click')
  await flushPromises()
}

const stored = (form: FormType) => JSON.parse(localStorage.getItem(`app_state_${form}`) ?? 'null')
const dpiaAnswer = (id: string) => useAnswerStore().answers[FormType.DPIA][id]?.value

beforeEach(async () => {
  localStorage.clear()
  await visit()
})

describe('a pre-scan uploaded on the start page of the DPIA', () => {
  it.each([['an export', exported], ['a file from before the urn', wrapped]])(
    'fills in the questions that refer to it, and is no answer to the DPIA itself: %s', async (_name, file) => {
      await press('Start DPIA')
      await upload(file, 'Beginnen met de DPIA')
      expect(useAnswerStore().answers[FormType.DPIA]).toEqual({})
      expect(useTaskStore().completedRootTaskIds[FormType.DPIA].size).toBe(0)

      await goTo('1')
      expect(wrapper.get('nldd-text-editor').attributes('value')).toBe('Naam uit de pre-scan')
      await goTo('4')
      expect(wrapper.text()).toContain('Informatie uit pre-scan')
      await goTo('12')
      expect(dpiaAnswer('12.1.1')).toBe('true')
      expect(Object.keys(stored(FormType.DPIA).answers)).toEqual(['1.1', '12.1.1'])
    })

  it('goes to a host that takes the pre-fill and the text over', async () => {
    const prefill = vi.fn()
    const bindText = vi.fn(() => () => {})
    await visit({ prefill, bindText })
    await press('Start DPIA')
    await upload(exported, 'Beginnen met de DPIA')
    await goTo('1')
    expect(prefill.mock.calls).toEqual([['1.1', 'Naam uit de pre-scan']])
    expect(bindText).toHaveBeenLastCalledWith(wrapper.get('nldd-text-editor').element, '1.1')
    expect(useAnswerStore().answers[FormType.DPIA]).toEqual({})
  })

  it('still does after a reload, and leaves the pre-scan of this browser alone', async () => {
    localStorage.setItem('app_state_prescan', JSON.stringify({
      metadata: { createdAt: at }, answers: { '0.2': { value: 'Een andere', lastEditedAt: at } },
    }))
    await visit()
    await press('Start DPIA')
    await upload(exported, 'Beginnen met de DPIA')
    await goTo('1')

    await visit()
    await resume(0)
    expect(wrapper.get('nldd-text-editor').attributes('value')).toBe('Een andere')
    await toOverview()
    await resume(1)
    await goTo('12')
    expect(dpiaAnswer('1.1')).toBe('Naam uit de pre-scan')
    expect(dpiaAnswer('12.1.1')).toBe('true')
    expect(stored(FormType.PRE_SCAN).answers['0.2'].value).toBe('Een andere')
  })

  it('still does after a reload before the DPIA has an answer of its own', async () => {
    await press('Start DPIA')
    await upload(exported, 'Beginnen met de DPIA')
    expect(stored(FormType.DPIA).answers).toEqual({})

    await visit()
    await resume(0)
    await goTo('1')
    expect(dpiaAnswer('1.1')).toBe('Naam uit de pre-scan')
  })

  it('does not end up in a pre-scan the user starts next, and stays with the DPIA', async () => {
    await press('Start DPIA')
    await upload(exported, 'Beginnen met de DPIA')
    await toOverview()

    await press('Start pre-scan')
    await press('Beginnen met de pre-scan')
    expect(wrapper.get('nldd-text-editor').attributes('value')).toBe('')
    useAnswerStore().setAnswer('0.3', 'Een eigen doel')
    await flushPromises()
    expect(Object.keys(stored(FormType.PRE_SCAN).answers)).toEqual(['0.3'])

    await toOverview()
    await resume(1)
    await goTo('1')
    expect(dpiaAnswer('1.1')).toBe('Naam uit de pre-scan')
  })

  it('is gone once a new DPIA is started', async () => {
    await press('Start DPIA')
    await upload(exported, 'Beginnen met de DPIA')
    await goTo('1')
    await press('Ja, begin nieuwe DPIA')
    await press('Beginnen met de DPIA')
    await goTo('1')
    expect(dpiaAnswer('1.1')).toBeUndefined()
    expect(JSON.stringify(stored(FormType.DPIA))).not.toContain('Naam uit de pre-scan')
  })
})

it('refuses a DPIA on the start page of the pre-scan', async () => {
  await press('Start pre-scan')
  await upload({ metadata: { urn: 'urn:nl:dpia:3.0', createdAt: at }, answers: { '1.1': { value: 'Naam', lastEditedAt: at } } }, 'Beginnen met de pre-scan')
  expect(wrapper.get('nldd-banner[variant="critical"]').attributes('text')).toBe('Dit bestand bevat geen pre-scan-gegevens.')
  expect(useAnswerStore().answers[FormType.PRE_SCAN]).toEqual({})
})
