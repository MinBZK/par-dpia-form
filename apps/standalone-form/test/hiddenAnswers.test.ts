/**
 * The standalone form has no version history to restore from, so an answer that
 * hides a question leaves the text there in the browser, however long it takes.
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

describe('an answer to a question that is not shown', () => {
  it.each(['false', ''])('stays in the browser (parent answered with "%s")', async (hides) => {
    await openForm()
    await choose('true')
    await answer('nldd-text-field[input-id="field-2.1.7-2.1.7[0]"]', 'input', 'RDW')
    await choose(hides)
    expect(wrapper.find('[input-id="field-2.1.7-2.1.7[0]"]').exists()).toBe(false)
    expect(localStorage.getItem('app_state_dpia')).toContain('RDW')

    wrapper.unmount()
    await openForm()
    expect(localStorage.getItem('app_state_dpia')).toContain('RDW')
    await choose('true')
    expect(useAnswerStore().getAnswer('2.1.7[0]')).toBe('RDW')
  })
})
