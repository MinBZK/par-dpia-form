import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import dpiaSchema from '../../../../sources/generated/DPIA.json' with { type: 'json' }
import iamaSchema from '../../../../sources/generated/IAMA.json' with { type: 'json' }
import prescanSchema from '../../../../sources/generated/PreScanDPIA.json' with { type: 'json' }
import Form from '../../src/components/Form.vue'
import { HOST_WRITES_KEY, type HostWrites } from '../../src/injectionKeys'
import { FormType, type Task } from '../../src/models/dpia'
import { PERSISTENCE_KEY, type PersistenceProvider } from '../../src/persistence'
import { useAnswerStore, type AnswerValue } from '../../src/stores/answers'
import { useSchemaStore } from '../../src/stores/schemas'
import { useTaskStore } from '../../src/stores/tasks'

export const EARLIER = '2026-01-01T09:00:00.000Z'

/** New stores with the real forms in them, none of them open yet. */
export function initStores(): void {
  setActivePinia(createPinia())
  useSchemaStore().init({
    preScan: structuredClone(prescanSchema),
    dpia: structuredClone(dpiaSchema),
    iama: structuredClone(iamaSchema),
  } as unknown as Parameters<ReturnType<typeof useSchemaStore>['init']>[0])
}

/** Opens a form in the stores alone, without a page. */
export function openForm(namespace: FormType): void {
  useTaskStore().setActiveNamespace(namespace)
  useAnswerStore().setActiveNamespace(namespace)
  useTaskStore().init(useSchemaStore().getSchema(namespace)!.tasks as Task[], true)
}

/** What a load, a merge or a restore does: straight into the store. */
export function put(namespace: FormType, answers: Record<string, AnswerValue>): void {
  const stored = useAnswerStore().answers[namespace]
  for (const [id, value] of Object.entries(answers)) stored[id] = { value, lastEditedAt: EARLIER }
}

/** Shows the DPIA with these answers, as the apps do. */
export async function mountDpia(
  answers: Record<string, AnswerValue> = {}, persistence: Partial<PersistenceProvider> = {}, host: HostWrites = {},
) {
  const wrapper = mount(Form, {
    props: {
      navigation: { goToLanding() {}, goToPreScanDPIA() {}, goToDPIA() {} },
      namespace: FormType.DPIA,
      validData: useSchemaStore().getSchema(FormType.DPIA) as never,
      showBanner: false, showNavHeader: false, showFileActions: false, autoStart: true,
    },
    global: {
      provide: {
        [PERSISTENCE_KEY as symbol]: {
          saveAppState() {}, loadAppState: () => ({}), clearSavedState() {}, setupWatchers() {},
          applyAppState: () => put(FormType.DPIA, answers),
          ...persistence,
        },
        [HOST_WRITES_KEY as symbol]: host,
      },
    },
  })
  await flushPromises()
  return wrapper
}
