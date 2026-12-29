import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'
import { useAnswerStore } from '../src/stores/answers'
import { useCalculationStore } from '../src/stores/calculations'
import { useSchemaStore } from '../src/stores/schemas'
import { useTaskStore } from '../src/stores/tasks'
import { FormType } from '../src/models/dpia'

import dpiaSchema from '../../../sources/generated/DPIA.json' with { type: 'json' }
import prescanSchema from '../../../sources/generated/PreScanDPIA.json' with { type: 'json' }
import iamaSchema from '../../../sources/generated/IAMA.json' with { type: 'json' }

const NOT_APPLICABLE = 'Niet van toepassing'

// Against the real pre-scan: "Niet van toepassing" is an answer, not an item on
// the list, so it must not lead to a DPIA.
describe('"Niet van toepassing" in the lists of the AP and the EDPB', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useSchemaStore().init({ preScan: prescanSchema, dpia: dpiaSchema, iama: iamaSchema })
    useTaskStore().setActiveNamespace(FormType.PRE_SCAN)
    useAnswerStore().setActiveNamespace(FormType.PRE_SCAN)
    useTaskStore().init(useSchemaStore().getSchema(FormType.PRE_SCAN)!.tasks)
  })

  const dpiaResult = async (ap: string[], edpb: string[]) => {
    const answerStore = useAnswerStore()
    const [apId] = useTaskStore().getInstanceIdsForTask('3.1')
    const [edpbId] = useTaskStore().getInstanceIdsForTask('4.1')
    answerStore.setAnswer(apId, ap)
    answerStore.setAnswer(edpbId, edpb)
    const store = useCalculationStore()
    store.init()
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 20))
    return store.assessmentResults.find(({ id }) => id === 'DPIA')?.level
  }

  it('does not count towards the outcome', async () => {
    const without = await dpiaResult([], [])
    expect(['required', 'recommended']).not.toContain(without)
    expect(await dpiaResult([NOT_APPLICABLE], [NOT_APPLICABLE])).toBe(without)
  })

  it('leaves the count of the items on the list as it was', async () => {
    expect(await dpiaResult([NOT_APPLICABLE], ['Lijst EDPB: Koppelen van datasets'])).toBe('recommended')
    expect(await dpiaResult(['Lijst AP: Cameratoezicht'], [NOT_APPLICABLE])).toBe('required')
  })
})
