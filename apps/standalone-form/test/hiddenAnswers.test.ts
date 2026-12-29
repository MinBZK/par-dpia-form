/**
 * The standalone form has no version history to restore from. What an answer
 * hides leaves the browser only after the user was told so and agreed. Loading
 * takes nothing out, also not what an earlier version left there hidden.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount, type VueWrapper } from '@vue/test-utils'
import {
  Form, FormType, PERSISTENCE_KEY, useAnswerStore, useSchemaStore, useTaskStore,
} from '@overheid-assessment/core'
import preScan from '../../../sources/generated/PreScanDPIA.json'
import dpia from '../../../sources/generated/DPIA.json'
import iama from '../../../sources/generated/IAMA.json'
import { createLocalPersistence } from '../src/LocalPersistence'

let wrapper: VueWrapper

async function openForm() {
  setActivePinia(createPinia())
  useSchemaStore().init({ preScan: preScan as any, dpia: dpia as any, iama: iama as any })
  useTaskStore().setActiveNamespace(FormType.DPIA)
  useAnswerStore().setActiveNamespace(FormType.DPIA)
  wrapper = mount(Form, {
    props: {
      navigation: { goToLanding() {}, goToPreScanDPIA() {}, goToDPIA() {} },
      namespace: FormType.DPIA,
      validData: useSchemaStore().getSchema(FormType.DPIA) as any,
      autoStart: true,
    },
    global: { provide: { [PERSISTENCE_KEY as symbol]: createLocalPersistence() } },
  })
  await vi.advanceTimersByTimeAsync(1000)
  useTaskStore().setRootTask('2')
  await vi.advanceTimersByTimeAsync(1000)
}

const answer = async (selector: string, event: string, value: string) => {
  wrapper.get(selector).element.dispatchEvent(new CustomEvent(event, { detail: { value } }))
  await vi.advanceTimersByTimeAsync(120_000)
}
const choose = (value: string) => answer('[name="group-2.1.6-2.1.6[0]"]', 'change', value)

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
})

afterEach(() => {
  wrapper.unmount()
  vi.useRealTimers()
})

const inBrowser = () => localStorage.getItem('app_state_dpia')
const dialog = () => wrapper.get('.confirm-delete-dialog')
const press = async (text: string) => {
  await dialog().get(`[text="${text}"]`).trigger('click')
  await vi.advanceTimersByTimeAsync(1000)
}

describe('an answer to a question that is not shown', () => {
  beforeEach(async () => {
    await openForm()
    await choose('true')
    await answer('nldd-text-field[input-id="field-2.1.7-2.1.7[0]"]', 'input', 'RDW')
  })

  it.each(['false', ''])('leaves the browser once the user agrees (parent answered with "%s")', async (hides) => {
    await choose(hides)
    expect(dialog().text()).toContain('Je kunt ze daarna niet meer terughalen.')
    expect(inBrowser()).toContain('RDW')

    await press('Ja, wijzig en verwijder')
    expect(wrapper.find('[input-id="field-2.1.7-2.1.7[0]"]').exists()).toBe(false)
    expect(inBrowser()).not.toContain('RDW')
    await choose('true')
    expect(useAnswerStore().getAnswer('2.1.7[0]')).toBeNull()
  })

  it('stays when the user cancels', async () => {
    const before = useAnswerStore().getAnswer('2.1.6[0]')
    await choose('false')
    await press('Annuleer')
    expect(useAnswerStore().getAnswer('2.1.6[0]')).toBe(before)
    expect(wrapper.find('[input-id="field-2.1.7-2.1.7[0]"]').exists()).toBe(true)
    expect(inBrowser()).toContain('RDW')
  })

  it('that was hidden already stays through a reload and returns with its question', async () => {
    const state = JSON.parse(inBrowser()!)
    state.answers['2.1'][0]['2.1.6'].value = 'false'
    wrapper.unmount()
    localStorage.setItem('app_state_dpia', JSON.stringify(state))

    await openForm()
    expect(wrapper.find('[input-id="field-2.1.7-2.1.7[0]"]').exists()).toBe(false)
    expect(inBrowser()).toContain('RDW')
    await choose('true')
    expect(useAnswerStore().getAnswer('2.1.7[0]')).toBe('RDW')
  })
})
