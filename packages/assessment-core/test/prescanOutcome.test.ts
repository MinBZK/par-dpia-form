import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useTaskStore } from '../src/stores/tasks'
import { useAnswerStore } from '../src/stores/answers'
import { useSchemaStore } from '../src/stores/schemas'
import { useCalculationStore } from '../src/stores/calculations'
import { FormType, type Task } from '../src/models/dpia'

import dpiaSchema from '../../../sources/generated/DPIA.json' with { type: 'json' }
import prescanSchema from '../../../sources/generated/PreScanDPIA.json' with { type: 'json' }

// The DPIA verdict of the real pre-scan, as the "Tussenresultaten" block shows it.
describe('pre-scan DPIA verdict with the AP and EDPB lists', () => {
  let taskStore: ReturnType<typeof useTaskStore>
  let answerStore: ReturnType<typeof useAnswerStore>
  let calculationStore: ReturnType<typeof useCalculationStore>

  beforeEach(() => {
    setActivePinia(createPinia())
    taskStore = useTaskStore()
    answerStore = useAnswerStore()
    calculationStore = useCalculationStore()
    taskStore.setActiveNamespace(FormType.PRE_SCAN)
    answerStore.setActiveNamespace(FormType.PRE_SCAN)
    useSchemaStore().init({ dpia: dpiaSchema, preScan: prescanSchema })
    taskStore.init((prescanSchema as { tasks: Task[] }).tasks, true)
  })

  const pick = (taskId: string, count: number) => {
    const values = (taskStore.taskById(taskId)?.options ?? []).map(option => String(option.value))
    answerStore.setAnswer(taskStore.getInstanceIdsForTask(taskId)[0], values.slice(0, count))
  }

  const dpiaVerdict = async () => {
    calculationStore.init()
    await calculationStore.runCalculations()
    return calculationStore.assessmentResults.find(result => result.id === 'DPIA')
  }

  it('names the single EDPB item next to the AP list when the DPIA is required', async () => {
    pick('3.1', 2)
    pick('4.1', 1)

    const dpia = await dpiaVerdict()

    expect(dpia?.result).toBe('DPIA verplicht')
    expect(dpia?.criteria?.map(criterion => criterion.id)).toEqual(['aplist', 'edpblist1'])
  })

  it('still only recommends a DPIA for a single EDPB item on its own', async () => {
    pick('4.1', 1)

    const dpia = await dpiaVerdict()

    expect(dpia?.result).toBe('DPIA aanbevolen')
    expect(dpia?.criteria?.map(criterion => criterion.id)).toEqual(['edpblist1'])
  })

  it('does not name the single-item criterion once two EDPB items make the DPIA required', async () => {
    pick('4.1', 2)

    const dpia = await dpiaVerdict()

    expect(dpia?.result).toBe('DPIA verplicht')
    expect(dpia?.criteria?.map(criterion => criterion.id)).toEqual(['edpblist2'])
  })
})

// The international-transfer risk score of the real pre-scan (2.1.8). Cloud use
// is question 0.5.1; the expression used to point at a task id that no longer
// existed, so storage or support outside the EEA never counted.
describe('pre-scan international transfer score', () => {
  let taskStore: ReturnType<typeof useTaskStore>
  let answerStore: ReturnType<typeof useAnswerStore>
  let calculationStore: ReturnType<typeof useCalculationStore>

  beforeEach(() => {
    setActivePinia(createPinia())
    taskStore = useTaskStore()
    answerStore = useAnswerStore()
    calculationStore = useCalculationStore()
    taskStore.setActiveNamespace(FormType.PRE_SCAN)
    answerStore.setActiveNamespace(FormType.PRE_SCAN)
    useSchemaStore().init({ dpia: dpiaSchema, preScan: prescanSchema })
    taskStore.init((prescanSchema as { tasks: Task[] }).tasks, true)
  })

  const answer = (taskId: string, value: string) => {
    answerStore.setAnswer(taskStore.getInstanceIdsForTask(taskId)[0], value)
  }

  const transferScore = async () => {
    calculationStore.init()
    await calculationStore.runCalculations()
    return calculationStore.calculatedScores.internationale_doorgifte
  }

  it('scores 2 for a transfer with cloud storage outside the EEA', async () => {
    answer('0.5.1', 'true')
    answer('2.1.1', 'true')
    answer('2.1.3', 'Buiten EER')
    answer('2.1.8', 'false')

    expect(await transferScore()).toBe(2)
  })

  it('scores 2 for a transfer with cloud support outside the EEA', async () => {
    answer('0.5.1', 'true')
    answer('2.1.1', 'true')
    answer('2.1.3', 'Datacenter EER')
    answer('2.1.4', 'Buiten EER')
    answer('2.1.8', 'false')

    expect(await transferScore()).toBe(2)
  })

  it('scores 1 for a transfer when storage and support stay inside the EEA', async () => {
    answer('0.5.1', 'true')
    answer('2.1.1', 'true')
    answer('2.1.3', 'Datacenter EER')
    answer('2.1.4', 'Binnen EER')
    answer('2.1.8', 'false')

    expect(await transferScore()).toBe(1)
  })

  it('scores 1 for a transfer without cloud use', async () => {
    answer('0.5.1', 'false')
    answer('2.1.1', 'true')
    answer('2.1.3', 'Buiten EER')
    answer('2.1.8', 'false')

    expect(await transferScore()).toBe(1)
  })

  it('scores 2 for a transfer that includes special categories of data', async () => {
    answer('0.5.1', 'false')
    answer('2.1.1', 'true')
    answer('2.1.8', 'true')

    expect(await transferScore()).toBe(2)
  })

  it('scores 0 without an international transfer', async () => {
    answer('0.5.1', 'true')
    answer('2.1.1', 'false')

    expect(await transferScore()).toBe(0)
  })
})
