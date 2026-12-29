/**
 * @vitest-environment jsdom
 *
 * A DPIA carries a copy of the pre-scan it started from. A copy from before
 * 24 August 2026 holds the chosen options with their definition markup. The real
 * editor, Form and ApiPersistence run here, only the network layer is mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { useAnswerStore, useTaskStore, FormType, OUTPUT_SCHEMA_URL, PreScanPreview } from '@overheid-assessment/core'

const { get, update } = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }))
vi.mock('../src/api', () => ({
  assessments: { get, update },
  commentsApi: { list: async () => ({ comments: [], lastModifiedAt: null, currentUserId: 'u1' }) },
  syncApi: { get: async () => ({ version: 1, updatedAt: '2026-08-01T09:00:00.000Z', lastModifiedBySelf: true, commentCount: 0 }) },
  ApiError: class extends Error {},
  SessionExpiredError: class extends Error {},
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))

import AssessmentEditor from '../src/views/AssessmentEditor.vue'

// The option values as the generated pre-scan had them until af5816d0.
const OLD_OTHER = '<span class="aiv-definition">Categorie gewone persoonsgegevens: Overige<span class="aiv-definition-text">Overige is een [categorie gewone persoonsgegevens] met [persoonsgegevens], niet zijnde apparaat- en internetgegevens, content, demografische gegevens, diagnostische gegevens of telemetrie, gegevens verzameld via een website, helpdeskgegevens, logging en naam- en/of contactgegevens.\n<br><strong>Toelichting</strong>: Deze categorie is bedoeld voor gegevens die niet netjes in één van de andere categorieën passen, maar toch herleidbaar zijn tot een persoon.\n\nAls deze categorie wordt geselecteerd in de Pre-scan DPIA, dient een verdere specificatie van de categorie te worden gegeven.\n<br><strong>Voorbeeld(en)</strong>: Handgeschreven notities.</span></span>'
const OLD_SPECIFIC = '<span class="aiv-definition">Categorie betrokkenen: Specificatie categorie betrokkenen<span class="aiv-definition-text">Specificatie categorie betrokkenen is een [categorie betrokkenen] die aangeeft dat [persoonsgegevens] worden verwerkt van [betrokkenen], niet zijnde medewerkers, bewindspersonen, burgers, kinderen jonger dan 16 jaar en andere kwetsbare groepen.\n<br><strong>Toelichting</strong>: Als deze categorie wordt geselecteerd in de Pre-scan DPIA, dient een verdere specificatie van de categorie te worden gegeven.</span></span> (bijv. vanuit uitvoeringswetgeving)'
const OTHER = 'Categorie gewone persoonsgegevens: Overige'
const SPECIFIC = 'Categorie betrokkenen: Specificatie categorie betrokkenen (bijv. vanuit uitvoeringswetgeving)'

const answer = (value: string | string[]) => ({ value, lastEditedAt: '2026-08-01T09:00:00.000Z' })

let wrapper: VueWrapper

async function openDpia(preScanCopy: Record<string, unknown>) {
  get.mockResolvedValue({
    id: 'a1',
    projectId: 'p1',
    name: 'DPIA',
    role: 'owner',
    assessmentType: 'dpia',
    currentVersion: 1,
    updatedAt: '2026-08-01T09:00:00.000Z',
    state: {
      $schema: OUTPUT_SCHEMA_URL,
      metadata: { createdAt: '2026-08-01T09:00:00.000Z', urn: 'urn:nl:dpia:3.0' },
      answers: {},
      _prescanAnswers: preScanCopy,
    },
  })
  wrapper = mount(AssessmentEditor, { props: { assessmentId: 'a1' } })
  await vi.waitFor(() => expect(wrapper.findComponent({ name: 'Form' }).exists()).toBe(true))
  await flushPromises()
  useTaskStore().setRootTask('2')
  await flushPromises()
}

// Past the 500 ms save debounce.
const settle = async () => {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 700))
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  update.mockReset().mockResolvedValue({ currentVersion: 2, updatedAt: '2026-08-02T09:00:00.000Z' })
})

afterEach(() => wrapper.unmount())

describe('a DPIA with a pre-scan copy from before the option values became plain', () => {
  it.each([
    ['1.1.2 and 1.1.3', { '1.1.1': answer('true'), '1.1.2': answer([OLD_OTHER]), '1.1.3': answer('Notities') }, [OTHER, 'Notities']],
    ['1.4.1 and 1.4.2', { '1.4.1': answer([OLD_SPECIFIC]), '1.4.2': answer('Leerlingen') }, [SPECIFIC, 'Leerlingen']],
  ])('shows %s at section 2', async (_name, copy, texts) => {
    await openDpia(copy)
    // An open text answer sits in a read-only editor, any other in a paragraph.
    const shown = wrapper.findComponent(PreScanPreview).findAll('p:not([slot]), nldd-rich-text-editor')
      .map((el) => el.attributes('value') ?? el.text())
    expect(shown.filter((_text, i) => i % 2 === 1)).toEqual(texts)
  })

  it('saves the copy with only the option values changed', async () => {
    const copy = {
      '1.1.1': answer('true'),
      '1.1.2': answer([OLD_OTHER, '<span class="aiv-definition">Vervallen optie</span>']),
      '1.1.3': answer('Tekst met <span class="aiv-definition">eigen</span> opmaak'),
      '1.4.1': answer([OLD_SPECIFIC]),
      '8.1': [{ _index: 1, '8.1.1': answer('Vraag die niet meer bestaat') }],
    }
    await openDpia(copy)
    await settle()
    expect(update).not.toHaveBeenCalled()

    useAnswerStore().setAnswer('2.3', 'Nieuw')
    await settle()
    expect(update).toHaveBeenCalledTimes(1)
    expect(update.mock.calls[0][1]._prescanAnswers).toEqual({
      ...copy,
      '1.1.2': answer([OTHER, '<span class="aiv-definition">Vervallen optie</span>']),
      '1.4.1': answer([SPECIFIC]),
    })
    expect(useTaskStore().activeNamespace).toBe(FormType.DPIA)
  })
})
