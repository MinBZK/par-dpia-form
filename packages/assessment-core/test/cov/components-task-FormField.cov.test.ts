import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { useTaskStore, type FlatTask } from '../../src/stores/tasks'
import { useAnswerStore } from '../../src/stores/answers'
import { FormType, type Task } from '../../src/models/dpia'
import FormField from '../../src/components/task/FormField.vue'

function flatTask(overrides: Partial<FlatTask> = {}): FlatTask {
  return {
    id: '1.1',
    task: 'Een taak',
    type: ['text_input'],
    parentId: null,
    childrenIds: [],
    ...overrides,
  }
}

type MountProps = {
  task: FlatTask
  instanceId: string
  label?: string
  description?: string
}

function mountField(
  props: MountProps,
  reformulateText?: (task: Pick<FlatTask, 'id' | 'task' | 'description'>, answer: string) => Promise<string>,
  getSuggestions?: (
    task: { task: string; description?: string },
    answer: string,
  ) => Promise<{
    answer: string | null
    matches: Array<{ id: string; title: string; text: string; similarity: number }>
  }>,
) {
  return mount(FormField, {
    props,
    global: {
      provide: {
        ...(reformulateText ? { 'aiia-reformulate-text': reformulateText } : {}),
        ...(getSuggestions ? { 'aiia-rag-suggest-text': getSuggestions } : {}),
      },
      // Stub ImageField to keep the image-upload component out of the mount.
      stubs: {
        ImageField: { name: 'ImageField', props: ['task', 'instanceId', 'label', 'description'], template: '<div class="image-field-stub" />' },
      },
    },
  })
}

describe('FormField.vue', () => {
  let taskStore: ReturnType<typeof useTaskStore>
  let answerStore: ReturnType<typeof useAnswerStore>

  beforeEach(() => {
    setActivePinia(createPinia())
    taskStore = useTaskStore()
    answerStore = useAnswerStore()
    taskStore.setActiveNamespace(FormType.DPIA)
    answerStore.setActiveNamespace(FormType.DPIA)
  })

  describe('label, description and open_text toggle', () => {
    it('renders the label and description blocks when provided', () => {
      const wrapper = mountField({
        task: flatTask(),
        instanceId: '1.1[0]',
        label: 'Mijn label',
        description: 'Mijn omschrijving',
      })
      const label = wrapper.find('label.rvo-label')
      expect(label.exists()).toBe(true)
      expect(label.attributes('id')).toBe('label-1.1-1.1[0]')
      expect(label.element.innerHTML).toContain('Mijn label')
      const desc = wrapper.find('.utrecht-form-field-description')
      expect(desc.exists()).toBe(true)
      expect(desc.attributes('id')).toBe('description-1.1-1.1[0]')
      expect(desc.element.innerHTML).toContain('Mijn omschrijving')
    })

    it('omits the label block entirely when no label is given', () => {
      const wrapper = mountField({ task: flatTask(), instanceId: '1.1[0]' })
      expect(wrapper.find('label.rvo-label').exists()).toBe(false)
      expect(wrapper.find('input[type="text"]').attributes('aria-labelledby')).toBeUndefined()
    })

    it('renders the open_text read/edit toggle and switches preview on click', async () => {
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      })
      const toggle = wrapper.find('button.open-text-field__toggle')
      expect(toggle.exists()).toBe(true)
      expect(toggle.text()).toContain('Lezen')
      expect(toggle.attributes('aria-pressed')).toBe('false')
      expect(toggle.attributes('aria-label')).toBe('Lezen')
      expect(wrapper.find('textarea').exists()).toBe(true)
      expect(wrapper.find('.markdown-preview').exists()).toBe(false)

      await toggle.trigger('click')
      expect(toggle.text()).toContain('Bewerken')
      expect(toggle.attributes('aria-pressed')).toBe('true')
      expect(toggle.attributes('aria-label')).toBe('Bewerken')
      expect(wrapper.find('textarea').exists()).toBe(false)
      const preview = wrapper.find('.markdown-preview')
      expect(preview.exists()).toBe(true)
      expect(preview.attributes('aria-label')).toBe('Voorbeeld van de opmaak')
    })

    it('focuses the textarea after a suggestion is adopted', async () => {
      const wrapper = mount(FormField, {
        props: { task: flatTask({ type: ['open_text'] }), instanceId: '1.1[0]', label: 'Toelichting' },
        attachTo: document.body,
      })

      wrapper.findComponent({ name: 'ReferenceSuggestions' }).vm.$emit('adopted')
      await nextTick()

      expect(document.activeElement).toBe(wrapper.find('textarea').element)
      wrapper.unmount()
    })

    it('takes over a suggestion from another form into the textarea and focuses it', async () => {
      // DPIA question 5.1 suggests its answer for IAMA question 1.1.
      taskStore.init(
        [{
          id: '5.1',
          task: 'Bron in de DPIA',
          type: ['open_text'],
          references: { IAMA: [{ id: '1.1', type: 'suggestion' }] },
        }] as unknown as Task[],
        true,
      )
      answerStore.setAnswer('5.1', 'Antwoord uit de DPIA')
      taskStore.setActiveNamespace(FormType.IAMA)
      answerStore.setActiveNamespace(FormType.IAMA)
      taskStore.init([{ id: '1.1', task: 'Doel', type: ['open_text'] }] as unknown as Task[], true)
      answerStore.setAnswer('1.1', 'Eigen tekst')

      const wrapper = mount(FormField, {
        props: {
          task: taskStore.getTasksFromNamespace(FormType.IAMA)['1.1'],
          instanceId: '1.1',
          label: 'Doel',
        },
        attachTo: document.body,
      })
      expect(wrapper.text()).toContain('Suggestie uit de DPIA, vraag 5.1 – Bron in de DPIA')

      await wrapper.findAll('button').find((b) => b.text() === 'Neem antwoord over')!.trigger('click')
      await nextTick()

      const textarea = wrapper.find('textarea').element
      expect(textarea.value).toBe('Eigen tekst\n\nAntwoord uit de DPIA')
      expect(document.activeElement).toBe(textarea)
      expect(answerStore.getAnswerFromNamespace(FormType.DPIA, '5.1')).toBe('Antwoord uit de DPIA')
      wrapper.unmount()
    })

    it('does not throw when the field is gone before focus after adopting', async () => {
      const wrapper = mount(FormField, {
        props: { task: flatTask({ type: ['open_text'] }), instanceId: '1.1[0]', label: 'Toelichting' },
      })

      wrapper.findComponent({ name: 'ReferenceSuggestions' }).vm.$emit('adopted')
      wrapper.unmount()

      await expect(nextTick()).resolves.toBeUndefined()
    })

    it('leaves preview mode and focuses the textarea after a suggestion is adopted', async () => {
      const wrapper = mount(FormField, {
        props: { task: flatTask({ type: ['open_text'] }), instanceId: '1.1[0]', label: 'Toelichting' },
        attachTo: document.body,
      })
      await wrapper.find('button.open-text-field__toggle').trigger('click')
      expect(wrapper.find('textarea').exists()).toBe(false)

      wrapper.findComponent({ name: 'ReferenceSuggestions' }).vm.$emit('adopted')
      await nextTick()
      await nextTick()

      expect(document.activeElement).toBe(wrapper.find('textarea').element)
      wrapper.unmount()
    })

    it('does not render the toggle button when the field is not open_text', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['text_input'] }),
        instanceId: '1.1[0]',
        label: 'Naam',
      })
      expect(wrapper.find('button.open-text-field__toggle').exists()).toBe(false)
    })
  })

  describe('renderedHtml and preview watcher', () => {
    it('renders markdown to HTML in the preview and restores the textarea on switch back', async () => {
      answerStore.setAnswer('1.1[0]', '**vet** tekst')
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      })
      const toggle = wrapper.find('button.open-text-field__toggle')

      await toggle.trigger('click')
      const preview = wrapper.find('.markdown-preview')
      expect(preview.element.innerHTML).toContain('<strong>vet</strong>')

      await toggle.trigger('click')
      await nextTick()
      expect(wrapper.find('textarea').exists()).toBe(true)
    })

    it('renders an empty preview when there is no value', async () => {
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: 'empty[0]',
        label: 'Toelichting',
      })
      await wrapper.find('button.open-text-field__toggle').trigger('click')
      expect(wrapper.find('.markdown-preview').element.innerHTML.trim()).toBe('')
    })

    it('renderedHtml yields an empty string while not in preview mode', async () => {
      answerStore.setAnswer('1.1[0]', '**vet** tekst')
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      })
      expect(wrapper.find('textarea').exists()).toBe(true)
      expect(wrapper.find('.markdown-preview').exists()).toBe(false)
      // Read the computed through the instance: no preview region exists to assert against.
      const setupState = (wrapper.vm as unknown as { $: { setupState: Record<string, unknown> } }).$.setupState
      expect(setupState.renderedHtml).toBe('')
    })
  })

  describe('text_input field', () => {
    it('renders the stored value and writes input back to the store', async () => {
      answerStore.setAnswer('1.1[0]', 'bestaande waarde')
      const wrapper = mountField({
        task: flatTask({ type: ['text_input'] }),
        instanceId: '1.1[0]',
        label: 'Naam',
      })
      const input = wrapper.find('input[type="text"]')
      expect((input.element as HTMLInputElement).value).toBe('bestaande waarde')
      expect(input.attributes('aria-labelledby')).toBe('label-1.1-1.1[0]')

      await input.setValue('nieuwe waarde')
      await input.trigger('input')
      expect(answerStore.getAnswer('1.1[0]')).toBe('nieuwe waarde')
    })
  })

  describe('open_text textarea input', () => {
    it('writes textarea input back to the store and auto-grows', async () => {
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      })
      const textarea = wrapper.find('textarea')
      await textarea.setValue('regel een\nregel twee')
      await textarea.trigger('input')
      expect(answerStore.getAnswer('1.1[0]')).toBe('regel een\nregel twee')
    })

    it('shows a Dutch reformulation proposal in the AIIA without replacing the original until adopted', async () => {   //all tests utai "does not show reformulation action"
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Een lange, onduidelijke tekst met meer dan veertig tekens.')
      const reformulateText = vi.fn(async () => 'Een heldere tekst.')
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      }, reformulateText)

      expect(wrapper.text()).toContain('Vul minimaal 40 tekens in.')
      await wrapper.find('button.rvo-button').trigger('click')
      // The suggestion is shown as a word-level diff: the part the model added
      // ('heldere tekst.') is marked up with <ins>, the removed part with <del>.
      await vi.waitFor(() => expect(wrapper.find('.reformulation-diff').exists()).toBe(true))
      expect(wrapper.find('.rvo-card').text()).toContain('Een heldere tekst.')
      const diff = wrapper.find('.reformulation-diff')
      expect(diff.find('ins.reformulation-diff__added').text()).toContain('heldere tekst.')
      expect(diff.findAll('del.reformulation-diff__removed').length).toBeGreaterThan(0)
      // The original answer stays in the store until the user accepts the proposal.
      expect(answerStore.getAnswer('1.1[0]')).toBe('Een lange, onduidelijke tekst met meer dan veertig tekens.')
      expect(reformulateText).toHaveBeenCalledWith(
        expect.objectContaining({ id: '1.1', task: 'Een taak' }),
        'Een lange, onduidelijke tekst met meer dan veertig tekens.',
      )

      await wrapper.findAll('button.rvo-button').find((button) => button.text().includes('Accepteren'))!.trigger('click')
      expect(answerStore.getAnswer('1.1[0]')).toBe('Een heldere tekst.')
    })

    it('shows the reformulation button disabled until the answer reaches 40 characters', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'x'.repeat(39))
      const reformulateText = vi.fn().mockResolvedValue('Voorstel')
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, reformulateText)
      const button = wrapper.find('button.rvo-button')

      expect(button.exists()).toBe(true)
      expect((button.element as HTMLButtonElement).disabled).toBe(true)
      const setupState = (wrapper.vm as unknown as {
        $: { setupState: { requestReformulation: () => Promise<void> } }
      }).$.setupState
      await setupState.requestReformulation()
      expect(reformulateText).not.toHaveBeenCalled()
      await wrapper.find('textarea').setValue('x'.repeat(40))
      expect((button.element as HTMLButtonElement).disabled).toBe(false)
    })

    it('shows corpus matches after an AIIA answer is embedded and searched', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Een antwoord dat ten minste veertig tekens bevat voor zoeken.')
      const suggestions = [{
        id: 'bron-1',
        title: 'Relevante bron',
        text: 'Een passage uit de kennisbank.',
        similarity: 0.9,
      }]
      const answerSuggestion = 'Een antwoord dat met de gevonden bron is onderbouwd.'
      const getSuggestions = vi.fn(async () => ({ answer: answerSuggestion, matches: suggestions }))
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, undefined, getSuggestions)

      const button = wrapper.findAll('button.rvo-button').find((item) => item.text().includes('Krijg suggesties'))!
      expect(button.exists()).toBe(true)
      expect(button.find('.rvo-icon-lamp').exists()).toBe(true)
      expect(button.element.parentElement?.className).toContain('open-text-field__actions')
      expect(wrapper.find('.open-text-field__actions').findAll('button')).toHaveLength(1)
      await button.trigger('click')
      await vi.waitFor(() => expect(wrapper.text()).toContain(answerSuggestion))
      expect(wrapper.text()).toContain('Gebruikte bronnen (1)')
      expect(wrapper.text()).toContain('Relevante bron')
      expect(wrapper.find('.rvo-card').text()).toContain('Een passage uit de kennisbank.')
      expect(answerStore.getAnswer('1.1[0]')).toBe('Een antwoord dat ten minste veertig tekens bevat voor zoeken.')
      expect(getSuggestions).toHaveBeenCalledWith(
        { task: 'Een taak', description: undefined },
        'Een antwoord dat ten minste veertig tekens bevat voor zoeken.',
      )

      await wrapper.findAll('button.rvo-button').find((item) => item.text().includes('Accepteren'))!.trigger('click')
      expect(answerStore.getAnswer('1.1[0]')).toBe(answerSuggestion)
      expect(wrapper.find('.rvo-card').exists()).toBe(false)
    })

    it('shows a no-match message when the corpus has no relevant passages', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Een antwoord dat ten minste veertig tekens bevat voor zoeken.')
      const getSuggestions = vi.fn(async () => ({ answer: null, matches: [] }))
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, undefined, getSuggestions)

      await wrapper.findAll('button.rvo-button').find((item) => item.text().includes('Krijg suggesties'))!.trigger('click')
      await vi.waitFor(() =>
        expect(wrapper.text()).toContain('Er zijn geen passende suggesties gevonden in de kennisbank.'),
      )
    })

    it('rejects a RAG answer without changing the user answer', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      const originalAnswer = 'Een antwoord dat ten minste veertig tekens bevat voor zoeken.'
      answerStore.setAnswer('1.1[0]', originalAnswer)
      const getSuggestions = vi.fn(async () => ({
        answer: 'Een nieuw antwoord op basis van bronnen.',
        matches: [{
          id: 'bron-1',
          title: 'Relevante bron',
          text: 'Een passage uit de kennisbank.',
          similarity: 0.9,
        }],
      }))
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, undefined, getSuggestions)

      await wrapper.findAll('button.rvo-button').find((item) => item.text().includes('Krijg suggesties'))!.trigger('click')
      await vi.waitFor(() => expect(wrapper.text()).toContain('Een nieuw antwoord op basis van bronnen.'))
      await wrapper.findAll('button.rvo-button').find((item) => item.text().includes('Verwerpen'))!.trigger('click')

      expect(answerStore.getAnswer('1.1[0]')).toBe(originalAnswer)
      expect(wrapper.find('.rvo-card').exists()).toBe(false)
    })

    it('reports an empty generated answer and ignores an attempt to adopt it', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      const originalAnswer = 'Een antwoord dat ten minste veertig tekens bevat voor zoeken.'
      answerStore.setAnswer('1.1[0]', originalAnswer)
      const getSuggestions = vi.fn(async () => ({
        answer: '   ',
        matches: [{ id: 'bron-1', title: 'Bron', text: 'Ondersteunende passage.', similarity: 0.9 }],
      }))
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, undefined, getSuggestions)

      await wrapper.findAll('button.rvo-button').find((item) => item.text().includes('Krijg suggesties'))!.trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[role="alert"]').text()).toContain('geen antwoordvoorstel'))
      const setupState = (wrapper.vm as unknown as {
        $: { setupState: { adoptRagSuggestion: () => void } }
      }).$.setupState
      setupState.adoptRagSuggestion()
      expect(answerStore.getAnswer('1.1[0]')).toBe(originalAnswer)
    })

    it('disables corpus search below 40 trimmed characters', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'x'.repeat(39))
      const getSuggestions = vi.fn(async () => ({ answer: null, matches: [] }))
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, undefined, getSuggestions)
      const button = wrapper.findAll('button.rvo-button').find((item) => item.text().includes('Krijg suggesties'))!

      expect((button.element as HTMLButtonElement).disabled).toBe(true)
      const setupState = (wrapper.vm as unknown as {
        $: { setupState: { requestCorpusSuggestions: () => Promise<void> } }
      }).$.setupState
      await setupState.requestCorpusSuggestions()
      expect(getSuggestions).not.toHaveBeenCalled()
      await wrapper.find('textarea').setValue(` ${'x'.repeat(40)} `)
      expect((button.element as HTMLButtonElement).disabled).toBe(false)
    })

    it('shows stale-answer and service errors without replacing the answer', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      const answer = 'Een antwoord dat ten minste veertig tekens bevat voor zoeken.'
      answerStore.setAnswer('1.1[0]', answer)
      const staleSearch = vi.fn(async () => {
        answerStore.setAnswer('1.1[0]', null)
        await nextTick()
        return { answer: null, matches: [] }
      })
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, undefined, staleSearch)

      await wrapper.findAll('button.rvo-button').find((item) => item.text().includes('Krijg suggesties'))!.trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[role="alert"]').text()).toContain('ondertussen gewijzigd'))
      expect(wrapper.find('[role="status"]').exists()).toBe(false)

      answerStore.setAnswer('1.1[0]', answer)
      const failedSearch = vi.fn().mockRejectedValue(new Error('Embeddingdienst niet beschikbaar'))
      wrapper.unmount()
      const failedWrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, undefined, failedSearch)
      await failedWrapper.findAll('button.rvo-button').find((item) => item.text().includes('Krijg suggesties'))!.trigger('click')
      await vi.waitFor(() => expect(failedWrapper.find('[role="alert"]').text()).toContain('Embeddingdienst niet beschikbaar'))
    })

    it('shows a generic corpus-search error for non-Error rejections and ignores duplicate requests', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Een antwoord dat ten minste veertig tekens bevat voor zoeken.')
      const failedSearch = vi.fn().mockRejectedValue('unexpected rejection')
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, undefined, failedSearch)

      await wrapper.findAll('button.rvo-button').find((item) => item.text().includes('Krijg suggesties'))!.trigger('click')
      await vi.waitFor(() =>
        expect(wrapper.find('[role="alert"]').text()).toContain('onbekende fout'),
      )

      let resolve!: (result: { answer: string | null; matches: [] }) => void
      const delayedSearch = vi.fn(() => new Promise<{ answer: string | null; matches: [] }>(res => { resolve = res }))
      const pendingWrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, undefined, delayedSearch)
      const search = pendingWrapper.findAll('button.rvo-button').find((item) => item.text().includes('Krijg suggesties'))!
      await search.trigger('click')
      const setupState = (pendingWrapper.vm as unknown as {
        $: { setupState: { requestCorpusSuggestions: () => Promise<void> } }
      }).$.setupState
      await setupState.requestCorpusSuggestions()
      expect(delayedSearch).toHaveBeenCalledTimes(1)
      resolve({ answer: null, matches: [] })
      await vi.waitFor(() => expect(pendingWrapper.find('[role="status"]').exists()).toBe(true))
    })

    // Nieuwe UI: 'Verwerpen' wist het voorstel en laat het oorspronkelijke antwoord staan.
    it('discards the reformulation proposal and clears the diff when Verwerpen is clicked', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Een lange, onduidelijke tekst met meer dan veertig tekens.')
      const reformulateText = vi.fn(async () => 'Een heldere tekst.')
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      }, reformulateText)

      await wrapper.find('button.rvo-button').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('.reformulation-diff').exists()).toBe(true))

      // Click Verwerpen — the diff and both action buttons should disappear.
      await wrapper.findAll('button.rvo-button').find((b) => b.text().includes('Verwerpen'))!.trigger('click')
      expect(wrapper.find('.reformulation-diff').exists()).toBe(false)
      // The original answer is preserved.
      expect(answerStore.getAnswer('1.1[0]')).toBe('Een lange, onduidelijke tekst met meer dan veertig tekens.')
    })

    // Als de tekst hetzelfde blijft, toont de UI een korte melding i.p.v. wijzigingen.
    it('shows a "no changes" notice when the model returns the same text', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      const original = 'Een lange, onduidelijke tekst met meer dan veertig tekens.'
      answerStore.setAnswer('1.1[0]', original)
      // The model echoes the input back unchanged.
      const reformulateText = vi.fn(async () => original)
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      }, reformulateText)

      await wrapper.find('button.rvo-button').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('.rvo-card').text()).toContain(original))
      expect(wrapper.find('.reformulation-diff').exists()).toBe(false)
      expect(wrapper.text()).toContain('Het taalmodel stelt geen wijzigingen voor.')
      answerStore.setAnswer('1.1[0]', null)
      await nextTick()
      expect(wrapper.find('.reformulation-diff').exists()).toBe(true)
    })

    // Race-conditie: als de gebruiker ondertussen door typt, vragen we om opnieuw te herformuleren.
    it('shows a stale-answer warning when the text changes while the model is thinking', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Een lange, onduidelijke tekst met meer dan veertig tekens.')
      // The mock changes the stored answer mid-flight to simulate a concurrent edit.
      const reformulateText = vi.fn(async () => {
        answerStore.setAnswer('1.1[0]', null)
        await nextTick()
        return 'Een heldere tekst.'
      })
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, reformulateText)

      await wrapper.find('button.rvo-button').trigger('click')
      await vi.waitFor(() =>
        expect(wrapper.find('[role="alert"]').text()).toContain('ondertussen gewijzigd'),
      )
      // No suggestion card should appear.
      expect(wrapper.find('.reformulation-diff').exists()).toBe(false)
    })

    // Defensief: leeg of whitespace-only voorstel geeft een duidelijke foutmelding.
    it('shows an error when the model returns an empty reply', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Een lange, onduidelijke tekst met meer dan veertig tekens.')
      const reformulateText = vi.fn(async () => '   ')  // whitespace-only = empty
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, reformulateText)

      await wrapper.find('button.rvo-button').trigger('click')
      await vi.waitFor(() =>
        expect(wrapper.find('[role="alert"]').text()).toContain('geen tekstvoorstel'),
      )
      expect(wrapper.find('.reformulation-diff').exists()).toBe(false)
    })

    it('shows API errors and preserves the existing answer', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Bestaande tekst met meer dan veertig tekens.')
      const reformulateText = vi.fn().mockRejectedValue(new Error('Chat niet beschikbaar'))
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, reformulateText)

      await wrapper.find('button.rvo-button').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[role="alert"]').text()).toContain('Chat niet beschikbaar'))

      expect(answerStore.getAnswer('1.1[0]')).toBe('Bestaande tekst met meer dan veertig tekens.')
    })

    // Defensief: ook niet-Error rejections (bv. string) geven een generieke foutmelding.
    it('shows a generic error when the rejection value is not an Error instance', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Bestaande tekst met meer dan veertig tekens.')
      // Reject with a plain string, not an Error object.
      const reformulateText = vi.fn().mockRejectedValue('string-rejection')
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, reformulateText)

      await wrapper.find('button.rvo-button').trigger('click')
      await vi.waitFor(() =>
        expect(wrapper.find('[role="alert"]').text()).toContain('onbekende fout'),
      )
    })

    // Dubbelklik terwijl de call loopt: het tweede verzoek wordt genegeerd.
    it('ignores a second click while a reformulation is already in flight', async () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Een lange, onduidelijke tekst met meer dan veertig tekens.')
      let resolve!: (v: string) => void
      const reformulateText = vi.fn(
        () => new Promise<string>((res) => { resolve = res }),
      )
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, reformulateText)

      const button = wrapper.find('button.rvo-button')
      await button.trigger('click')      // first click — starts the request
      await button.trigger('click')      // second click — ignored (isReformulating)
      const setupState = (wrapper.vm as unknown as {
        $: { setupState: { requestReformulation: () => Promise<void> } }
      }).$.setupState
      await setupState.requestReformulation()
      resolve('Een heldere tekst.')
      await vi.waitFor(() => expect(wrapper.find('.reformulation-diff').exists()).toBe(true))
      // The mock should only have been called once.
      expect(reformulateText).toHaveBeenCalledTimes(1)
    })

    it('reformulationDiff is empty and adoptReformulation is a no-op without a suggestion', () => {
      taskStore.setActiveNamespace(FormType.AIIA)
      answerStore.setActiveNamespace(FormType.AIIA)
      answerStore.setAnswer('1.1[0]', 'Een lange, onduidelijke tekst met meer dan veertig tekens.')
      const reformulateText = vi.fn()
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, reformulateText)

      // No suggestion has been requested, so the diff computed returns [] and
      // adopting is a guarded no-op (defensive branches not reachable via the UI).
      const setupState = (wrapper.vm as unknown as {
        $: { setupState: { reformulationDiff: unknown[]; adoptReformulation: () => void } }
      }).$.setupState
      expect(setupState.reformulationDiff).toEqual([])
      setupState.adoptReformulation()
      // The stored answer is untouched.
      expect(answerStore.getAnswer('1.1[0]')).toBe('Een lange, onduidelijke tekst met meer dan veertig tekens.')
    })

    it('does not show the reformulation action outside AIIA open-text fields', async () => {
      const reformulateText = vi.fn().mockResolvedValue('Voorstel')
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, reformulateText)
      expect(wrapper.find('button.rvo-button').exists()).toBe(false)
      const setupState = (wrapper.vm as unknown as {
        $: {
          setupState: {
            requestCorpusSuggestions: () => Promise<void>
            requestReformulation: () => Promise<void>
          }
        }
      }).$.setupState
      await setupState.requestCorpusSuggestions()
      await setupState.requestReformulation()

      taskStore.setActiveNamespace(FormType.AIIA)
      const ragOnly = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      }, undefined, vi.fn().mockResolvedValue({ answer: null, matches: [] }))
      expect(ragOnly.find('button.rvo-button').exists()).toBe(true)

      taskStore.setActiveNamespace(FormType.AIIA)
      const textInput = mountField({
        task: flatTask({ type: ['text_input'] }),
        instanceId: '1.2[0]',
      }, reformulateText)
      expect(textInput.find('button.rvo-button').exists()).toBe(false)
    })
  })

  describe('radio_option field', () => {
    it('renders options, marks the selected one and updates on change', async () => {
      answerStore.setAnswer('1.1[0]', 'ja')
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          options: [
            { value: 'ja', label: 'Ja' },
            { value: 'nee', label: 'Nee' },
          ],
        }),
        instanceId: '1.1[0]',
        label: 'Akkoord?',
      })
      const radios = wrapper.findAll('input[type="radio"]')
      expect(radios).toHaveLength(2)
      expect((radios[0].element as HTMLInputElement).checked).toBe(true)
      expect((radios[1].element as HTMLInputElement).checked).toBe(false)

      await radios[1].trigger('change')
      expect(answerStore.getAnswer('1.1[0]')).toBe('nee')
    })

    it('handles an option with a null/empty value in the key fallback', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          options: [{ value: null, label: 'Onbekend' }],
        }),
        instanceId: '1.1[0]',
      })
      expect(wrapper.findAll('input[type="radio"]')).toHaveLength(1)
    })
  })

  describe('select_option field', () => {
    it('renders options and writes the selection back to the store', async () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['select_option'],
          options: [{ value: 'a' }, { value: 'b' }],
        }),
        instanceId: '1.1[0]',
        label: 'Kies',
      })
      const select = wrapper.find('select')
      expect(select.exists()).toBe(true)
      expect(select.attributes('aria-labelledby')).toBe('label-1.1-1.1[0]')
      expect(wrapper.findAll('option')).toHaveLength(3)

      await select.setValue('b')
      await select.trigger('input')
      expect(answerStore.getAnswer('1.1[0]')).toBe('b')
    })

    it('renders the option key fallback for a null value option', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['select_option'],
          options: [{ value: null }],
        }),
        instanceId: '1.1[0]',
      })
      expect(wrapper.findAll('option')).toHaveLength(2)
    })
  })

  describe('checkbox_option field', () => {
    it('renders options from task.options and toggles selection on/off', async () => {
      answerStore.setAnswer('1.1[0]', ['email'])
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [
            { value: 'email', label: 'E-mail' },
            { value: 'telefoon', label: 'Telefoon' },
          ],
        }),
        instanceId: '1.1[0]',
        label: 'Gegevens',
      })
      const boxes = wrapper.findAll('input[type="checkbox"]')
      expect(boxes).toHaveLength(2)
      expect((boxes[0].element as HTMLInputElement).checked).toBe(true)
      expect((boxes[1].element as HTMLInputElement).checked).toBe(false)

      ;(boxes[1].element as HTMLInputElement).checked = true
      await boxes[1].trigger('change')
      expect(answerStore.getAnswer('1.1[0]')).toEqual(['email', 'telefoon'])

      ;(boxes[0].element as HTMLInputElement).checked = false
      await boxes[0].trigger('change')
      expect(answerStore.getAnswer('1.1[0]')).toEqual(['telefoon'])
    })

    it('starts from an empty array when there is no stored answer', async () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: 'x' }],
        }),
        instanceId: 'fresh[0]',
        label: 'Keuze',
      })
      const box = wrapper.find('input[type="checkbox"]')
      ;(box.element as HTMLInputElement).checked = true
      await box.trigger('change')
      expect(answerStore.getAnswer('fresh[0]')).toEqual(['x'])
    })

    it('handles an option with a null value via safeString', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: null }],
        }),
        instanceId: '1.1[0]',
      })
      const box = wrapper.find('input[type="checkbox"]')
      expect(box.exists()).toBe(true)
      expect(box.attributes('id')).toBe('1.1-1.1[0]-')
    })
  })

  describe('checkbox_option with source options', () => {
    const sourceTaskTree: Task[] = [
      {
        id: '2',
        task: 'Bron',
        type: ['task_group'],
        repeatable: true,
        tasks: [{ id: '2.1', task: 'Categorie', type: ['text_input'] }],
      },
    ]

    it('renders checkboxes from getSourceOptions and reflects selection', async () => {
      taskStore.init(sourceTaskTree, true)
      answerStore.setAnswer('2.1[0]', 'Klanten')

      const checkboxTask = flatTask({
        id: '3.1',
        type: ['checkbox_option'],
        valueType: 'string[]',
        dependencies: [
          { type: 'source_options', action: 'fill', condition: { id: '2.1', operator: 'eq' } },
        ],
      })
      answerStore.setAnswer('3.1[0]', ['Klanten'])

      const wrapper = mountField({
        task: checkboxTask,
        instanceId: '3.1[0]',
        label: 'Categorieën',
      })
      const boxes = wrapper.findAll('input[type="checkbox"]')
      expect(boxes).toHaveLength(1)
      expect((boxes[0].element as HTMLInputElement).checked).toBe(true)

      ;(boxes[0].element as HTMLInputElement).checked = false
      await boxes[0].trigger('change')
      expect(answerStore.getAnswer('3.1[0]')).toEqual([])
    })
  })

  describe('checkbox_option with no options shows a dependency error', () => {
    const tree: Task[] = [
      { id: '5', task: 'Sectie vijf', type: ['task_group'], tasks: [{ id: '5.1', task: 'Iets', type: ['text_input'] }] },
      { id: '0', task: 'Inleiding', type: ['task_group'], tasks: [{ id: '0.1', task: 'Iets', type: ['text_input'] }] },
    ]

    it('shows the section-named error when source section id is not in the exempt list', () => {
      taskStore.init(tree, true)
      const checkboxTask = flatTask({
        id: '6.1',
        type: ['checkbox_option'],
        dependencies: [
          { type: 'source_options', action: 'fill', condition: { id: '5.1', operator: 'eq' } },
        ],
      })
      const wrapper = mountField({ task: checkboxTask, instanceId: '6.1[0]', label: 'Cat' })
      const err = wrapper.find('.rvo-text--error')
      expect(err.exists()).toBe(true)
      expect(err.text()).toContain('Vul eerst sectie 5')
      expect(err.text()).toContain('Sectie vijf')
    })

    it('shows the generic error when source section id is in the exempt list', () => {
      taskStore.init(tree, true)
      const checkboxTask = flatTask({
        id: '6.1',
        type: ['checkbox_option'],
        dependencies: [
          { type: 'source_options', action: 'fill', condition: { id: '0.1', operator: 'eq' } },
        ],
      })
      const wrapper = mountField({ task: checkboxTask, instanceId: '6.1[0]', label: 'Cat' })
      const err = wrapper.find('.rvo-text--error')
      expect(err.exists()).toBe(true)
      expect(err.text()).toContain('Vul eerst sectie "')
      expect(err.text()).not.toContain('sectie 0')
      expect(err.text()).toContain('Inleiding')
    })

    it('renders an empty dependency name when the source task does not exist', () => {
      const checkboxTask = flatTask({
        id: '6.1',
        type: ['checkbox_option'],
        dependencies: [
          { type: 'source_options', action: 'fill', condition: { id: '9.1', operator: 'eq' } },
        ],
      })
      const wrapper = mountField({ task: checkboxTask, instanceId: '6.1[0]' })
      const err = wrapper.find('.rvo-text--error')
      expect(err.exists()).toBe(true)
      expect(err.text()).toContain('Vul eerst sectie 9')
      expect(err.text()).toContain('""')
    })

    it('renders the generic-but-empty error when there are no dependencies at all', () => {
      const checkboxTask = flatTask({ id: '6.1', type: ['checkbox_option'] })
      const wrapper = mountField({ task: checkboxTask, instanceId: '6.1[0]' })
      const err = wrapper.find('.rvo-text--error')
      expect(err.exists()).toBe(true)
      expect(err.text()).toContain('Vul eerst sectie')
    })
  })

  describe('date field', () => {
    it('renders a date input and writes input back to the store', async () => {
      answerStore.setAnswer('1.1[0]', '2026-01-01')
      const wrapper = mountField({
        task: flatTask({ type: ['date'] }),
        instanceId: '1.1[0]',
        label: 'Datum',
      })
      const input = wrapper.find('input[type="date"]')
      expect(input.exists()).toBe(true)
      expect((input.element as HTMLInputElement).value).toBe('2026-01-01')

      await input.setValue('2026-02-02')
      await input.trigger('input')
      expect(answerStore.getAnswer('1.1[0]')).toBe('2026-02-02')
    })
  })

  describe('image field', () => {
    it('delegates to ImageField for the image type', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['image'] }),
        instanceId: '1.1[0]',
        label: 'Afbeelding',
      })
      expect(wrapper.find('.image-field-stub').exists()).toBe(true)
    })
  })

  describe('currentValue: boolean valueType and defaults', () => {
    it('converts a stored "true"/"false" string for a boolean valueType radio', () => {
      answerStore.setAnswer('1.1[0]', 'true')
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean',
          options: [
            { value: true as unknown as string, label: 'Ja' },
            { value: false as unknown as string, label: 'Nee' },
          ],
        }),
        instanceId: '1.1[0]',
      })
      const radios = wrapper.findAll('input[type="radio"]')
      expect((radios[0].element as HTMLInputElement).checked).toBe(true)
    })

    it('uses a string defaultValue converted to boolean when no answer stored', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean|null',
          defaultValue: 'false',
          options: [
            { value: true as unknown as string, label: 'Ja' },
            { value: false as unknown as string, label: 'Nee' },
          ],
        }),
        instanceId: 'nostore[0]',
      })
      const radios = wrapper.findAll('input[type="radio"]')
      expect((radios[1].element as HTMLInputElement).checked).toBe(true)
    })

    it('uses a non-string boolean defaultValue directly when no answer stored', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean',
          defaultValue: true,
          options: [
            { value: true as unknown as string, label: 'Ja' },
            { value: false as unknown as string, label: 'Nee' },
          ],
        }),
        instanceId: 'nostore2[0]',
      })
      const radios = wrapper.findAll('input[type="radio"]')
      expect((radios[0].element as HTMLInputElement).checked).toBe(true)
    })

    it('converts the literal string "null" to null for a boolean|null valueType', () => {
      answerStore.setAnswer('1.1[0]', 'null')
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean|null',
          options: [
            { value: true as unknown as string, label: 'Ja' },
            { value: false as unknown as string, label: 'Nee' },
          ],
        }),
        instanceId: '1.1[0]',
      })
      const radios = wrapper.findAll('input[type="radio"]')
      expect((radios[0].element as HTMLInputElement).checked).toBe(false)
      expect((radios[1].element as HTMLInputElement).checked).toBe(false)
    })

    it('keeps a non-boolean string value as a string for a boolean valueType', () => {
      answerStore.setAnswer('1.1[0]', 'misschien')
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean',
          options: [{ value: 'misschien', label: 'Misschien' }],
        }),
        instanceId: '1.1[0]',
      })
      const radios = wrapper.findAll('input[type="radio"]')
      expect((radios[0].element as HTMLInputElement).checked).toBe(true)
    })
  })

  describe('currentValue: string[] valueType', () => {
    it('wraps a single stored string into an array', () => {
      answerStore.setAnswer('1.1[0]', 'email')
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: 'email' }, { value: 'telefoon' }],
        }),
        instanceId: '1.1[0]',
      })
      const boxes = wrapper.findAll('input[type="checkbox"]')
      expect((boxes[0].element as HTMLInputElement).checked).toBe(true)
      expect((boxes[1].element as HTMLInputElement).checked).toBe(false)
    })

    it('uses an empty array when there is no stored answer for a string[] field', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: 'email' }],
        }),
        instanceId: 'none[0]',
      })
      const boxes = wrapper.findAll('input[type="checkbox"]')
      expect((boxes[0].element as HTMLInputElement).checked).toBe(false)
    })

    it('keeps an already-array stored value as-is for a string[] field', () => {
      answerStore.setAnswer('1.1[0]', ['telefoon'])
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: 'email' }, { value: 'telefoon' }],
        }),
        instanceId: '1.1[0]',
      })
      const boxes = wrapper.findAll('input[type="checkbox"]')
      expect((boxes[1].element as HTMLInputElement).checked).toBe(true)
    })
  })

  describe('currentValue: pre-scan referenced value', () => {
    const prescanTree: Task[] = [
      {
        id: '0',
        task: 'Pre-scan sectie',
        type: ['task_group'],
        tasks: [
          {
            id: '0.1',
            task: 'Naam',
            type: ['text_input'],
            references: {
              DPIA: [{ id: '1.1', type: 'pre-fill' }],
            },
          },
        ],
      },
    ]

    it('stores and returns the referenced pre-scan value when no DPIA answer exists', () => {
      taskStore.setActiveNamespace(FormType.PRE_SCAN)
      answerStore.setActiveNamespace(FormType.PRE_SCAN)
      taskStore.init(prescanTree, true)
      answerStore.setAnswer('0.1', 'Geref. waarde')

      taskStore.setActiveNamespace(FormType.DPIA)
      answerStore.setActiveNamespace(FormType.DPIA)

      const wrapper = mountField({
        task: flatTask({ id: '1.1', type: ['text_input'] }),
        instanceId: '1.1',
        label: 'Naam',
      })
      const input = wrapper.find('input[type="text"]')
      expect((input.element as HTMLInputElement).value).toBe('Geref. waarde')
      expect(answerStore.getAnswer('1.1')).toBe('Geref. waarde')
    })
  })

  describe('hasType with an undefined type array', () => {
    it('renders nothing (falls through) when task.type is undefined', () => {
      const wrapper = mountField({
        // `type` is deliberately omitted to exercise the optional-chaining branch in hasType.
        task: { id: '1.1', task: 'Een taak zonder type', parentId: null, childrenIds: [] } as unknown as FlatTask,
        instanceId: '1.1[0]',
        label: 'Zonder type',
      })
      expect(wrapper.find('label.rvo-label').exists()).toBe(true)
      expect(wrapper.find('input').exists()).toBe(false)
      expect(wrapper.find('select').exists()).toBe(false)
      expect(wrapper.find('textarea').exists()).toBe(false)
    })
  })

  describe('currentValue: convertStringValue null path', () => {
    it('returns null when a boolean field has no answer and no default', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean',
          options: [
            { value: true as unknown as string, label: 'Ja' },
            { value: false as unknown as string, label: 'Nee' },
          ],
        }),
        instanceId: 'novalue[0]',
      })
      const radios = wrapper.findAll('input[type="radio"]')
      expect((radios[0].element as HTMLInputElement).checked).toBe(false)
      expect((radios[1].element as HTMLInputElement).checked).toBe(false)
    })
  })

  describe('currentValue: defaultValue with a non-boolean valueType', () => {
    it('does not apply the default-value branch for a string[] field', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          defaultValue: 'iets',
          options: [{ value: 'a' }, { value: 'b' }],
        }),
        instanceId: 'defstr[0]',
      })
      const boxes = wrapper.findAll('input[type="checkbox"]')
      expect((boxes[0].element as HTMLInputElement).checked).toBe(false)
      expect((boxes[1].element as HTMLInputElement).checked).toBe(false)
    })
  })

  describe('handleCheckboxInput when currentValue is not an array', () => {
    it('starts from an empty array when the stored value is a plain string', async () => {
      answerStore.setAnswer('1.1[0]', 'losse-string')
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          options: [{ value: 'a' }, { value: 'b' }],
        }),
        instanceId: '1.1[0]',
      })
      const box = wrapper.findAll('input[type="checkbox"]')[0]
      ;(box.element as HTMLInputElement).checked = true
      await box.trigger('change')
      expect(answerStore.getAnswer('1.1[0]')).toEqual(['a'])
    })

    it('leaves the selection unchanged when re-checking an already-selected box', async () => {
      answerStore.setAnswer('1.1[0]', ['a'])
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: 'a' }, { value: 'b' }],
        }),
        instanceId: '1.1[0]',
      })
      const box = wrapper.findAll('input[type="checkbox"]')[0]
      ;(box.element as HTMLInputElement).checked = true
      await box.trigger('change')
      expect(answerStore.getAnswer('1.1[0]')).toEqual(['a'])
    })
  })

  describe('aria-labelledby fallback to undefined without a label', () => {
    it('open_text textarea has no aria-labelledby when there is no label', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      })
      expect(wrapper.find('textarea').attributes('aria-labelledby')).toBeUndefined()
    })

    it('date input has no aria-labelledby when there is no label', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['date'] }),
        instanceId: '1.1[0]',
      })
      expect(wrapper.find('input[type="date"]').attributes('aria-labelledby')).toBeUndefined()
    })
  })

  describe('onMounted and currentValue watcher auto-grow', () => {
    it('auto-grows the textarea on mount and when the value changes', async () => {
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      })
      await nextTick()
      expect(wrapper.find('textarea').exists()).toBe(true)

      answerStore.setAnswer('1.1[0]', 'nieuwe inhoud')
      await nextTick()
      await nextTick()
      expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('nieuwe inhoud')

      wrapper.unmount()
    })
  })

  describe('displayLabel: prefixQuestionIds', () => {
    it('prefixes the label with the task id when the schema enables prefixQuestionIds and the task is official', async () => {
      const { useSchemaStore } = await import('../../src/stores/schemas')
      const schemaStore = useSchemaStore()
      schemaStore.init({
        dpia: {
          name: 'DPIA',
          urn: 'urn:nl:dpia',
          version: '3.0',
          description: 'x',
          tasks: [],
          prefixQuestionIds: true,
        },
        preScan: { name: 'P', urn: 'urn:nl:prescan', version: '2.0', description: 'x', tasks: [] },
        iama: { name: 'I', urn: 'urn:nl:iama', version: '1.0', description: 'x', tasks: [] },
      })

      const wrapper = mountField({
        task: flatTask({ id: '2.3', is_official_id: true }),
        instanceId: '2.3[0]',
        label: 'Mijn vraag',
      })
      const label = wrapper.find('label.rvo-label')
      expect(label.element.innerHTML).toContain('2.3 Mijn vraag')
    })

    it('does NOT prefix the label when the task is explicitly is_official_id: false', async () => {
      const { useSchemaStore } = await import('../../src/stores/schemas')
      const schemaStore = useSchemaStore()
      schemaStore.init({
        dpia: {
          name: 'DPIA',
          urn: 'urn:nl:dpia',
          version: '3.0',
          description: 'x',
          tasks: [],
          prefixQuestionIds: true,
        },
        preScan: { name: 'P', urn: 'urn:nl:prescan', version: '2.0', description: 'x', tasks: [] },
        iama: { name: 'I', urn: 'urn:nl:iama', version: '1.0', description: 'x', tasks: [] },
      })

      const wrapper = mountField({
        task: flatTask({ id: '2.3', is_official_id: false }),
        instanceId: '2.3[0]',
        label: 'Mijn vraag',
      })
      const label = wrapper.find('label.rvo-label')
      expect(label.element.innerHTML).toContain('Mijn vraag')
      expect(label.element.innerHTML).not.toContain('2.3 Mijn vraag')
    })
  })

  describe('multiselect_scrollable rendering', () => {
    it('renders one checkbox per option for a multiselect_scrollable field', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['multiselect_scrollable'],
          options: [{ value: 'Optie A' }, { value: 'Optie B' }, { value: 'Optie C' }],
        }),
        instanceId: 'ms[0]',
        label: 'Kies opties',
      })
      const checkboxes = wrapper.findAll('input[type="checkbox"]')
      expect(checkboxes).toHaveLength(3)
      expect(wrapper.text()).toContain('Optie A')
      expect(wrapper.text()).toContain('Optie B')
      expect(wrapper.text()).toContain('Optie C')
    })

    it('checks the option that is present in the current array answer (Array.isArray && includes branch)', () => {
      answerStore.setAnswer('ms2[0]', ['Optie B'])

      const wrapper = mountField({
        task: flatTask({
          type: ['multiselect_scrollable'],
          valueType: 'string[]',
          options: [{ value: 'Optie A' }, { value: 'Optie B' }],
        }),
        instanceId: 'ms2[0]',
        label: 'Kies opties',
      })
      const boxes = wrapper.findAll('input[type="checkbox"]')
      expect((boxes[0].element as HTMLInputElement).checked).toBe(false)
      expect((boxes[1].element as HTMLInputElement).checked).toBe(true)
    })
  })

  describe('currentValue: string defaultValue for a non-boolean field', () => {
    it('returns the string default when there is no stored answer (else-if string branch)', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['text_input'], defaultValue: 'standaardtekst' }),
        instanceId: 'defstr2[0]',
        label: 'Met default',
      })
      expect((wrapper.find('input[type="text"]').element as HTMLInputElement).value).toBe(
        'standaardtekst',
      )
    })
  })

  describe('currentValue: non-string defaultValue for a non-boolean field', () => {
    it('does not apply the string default branch when defaultValue is not a string (else-if false)', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['multiselect_scrollable'],
          valueType: 'string[]',
          // Non-string, non-boolean default: the `else if typeof === 'string'`
          // condition is false, so no default is returned.
          defaultValue: ['voorgevuld'] as unknown as string,
          options: [{ value: 'voorgevuld' }, { value: 'ander' }],
        }),
        instanceId: 'nonstrdef[0]',
      })
      const boxes = wrapper.findAll('input[type="checkbox"]')
      // No default applied -> nothing checked.
      expect((boxes[0].element as HTMLInputElement).checked).toBe(false)
      expect((boxes[1].element as HTMLInputElement).checked).toBe(false)
    })
  })

  describe('FRIA tag (task.in_fria)', () => {
    it('renders the art. 27 AI-verordening tag link when the task is in_fria', () => {
      const wrapper = mountField({
        task: flatTask({ in_fria: true }),
        instanceId: '1.1[0]',
        label: 'Met FRIA',
      })
      const tag = wrapper.find('a.rvo-tag')
      expect(tag.exists()).toBe(true)
      expect(tag.text()).toContain('art. 27 AI-verordening')
      expect(tag.attributes('rel')).toBe('noopener noreferrer')
    })

    it('does not render the FRIA tag when the task is not in_fria', () => {
      const wrapper = mountField({
        task: flatTask({ in_fria: false }),
        instanceId: '1.1[0]',
        label: 'Zonder FRIA',
      })
      expect(wrapper.find('a.rvo-tag').exists()).toBe(false)
    })
  })

  describe('displayLabel with an absent label (defensive !label branch)', () => {
    it('returns the (falsy) label unchanged when no label is provided', () => {
      const wrapper = mountField({ task: flatTask(), instanceId: '1.1[0]' })
      // displayLabel is only read in-template behind v-if="label"; read it directly
      // to exercise the early `if (!props.label) return props.label` guard.
      const vm = wrapper.vm as unknown as { displayLabel: string | undefined }
      expect(vm.displayLabel).toBeUndefined()
    })
  })
})
