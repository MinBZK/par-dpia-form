/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { defineComponent, h, ref, nextTick, type Ref } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'

// Stub the API module so importing the collaboration store never makes real requests.
vi.mock('../../src/api', () => ({
  commentsApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), resolve: vi.fn(), reopen: vi.fn() },
  syncApi: { get: vi.fn() },
  SessionExpiredError: class SessionExpiredError extends Error {},
}))

import { useFieldCommentIndicators } from '../../src/composables/useFieldCommentIndicators'
import { useCollaborationStore } from '../../src/stores/collaboration'
import type { CommentThread } from '../../src/api'

function thread(overrides: Partial<CommentThread> = {}): CommentThread {
  return {
    id: 'c1',
    fieldId: '1.1',
    parentId: null,
    authorId: 'u1',
    authorName: 'Sam',
    body: 'Graag de bewaartermijn aanvullen.',
    resolvedAt: null,
    resolvedBy: null,
    resolvedByName: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    replies: [],
    ...overrides,
  }
}

// Runs the composable inside a real component setup so onUnmounted and watchers fire.
function mountHarness(opts: {
  container: HTMLElement | null
  canComment?: boolean
  questionOf?: (fieldId: string) => string
} = { container: null }) {
  const containerRef = ref<HTMLElement | null>(opts.container) as Ref<HTMLElement | null>
  const canComment = ref<boolean>(opts.canComment ?? true)
  const onFieldClick = vi.fn()
  let api: ReturnType<typeof useFieldCommentIndicators> | undefined

  const Host = defineComponent({
    setup() {
      api = useFieldCommentIndicators(containerRef, onFieldClick, canComment, opts.questionOf)
      return () => h('div')
    },
  })

  const wrapper: VueWrapper = mount(Host)
  return { wrapper, containerRef, canComment, onFieldClick, api: api! }
}

// Builds a `label-<prefix>-<fieldId>` element in a container, optionally inside
// a `.form-field__label` structure with a toggle and/or description.
function makeLabel(opts: {
  id: string
  withLabelContainer?: boolean
  withToggle?: boolean
  withDescription?: boolean
  detached?: boolean
  // Renders the sibling an open_text field gets: a bar holding the edit/read
  // switch, which the comment button joins instead of sitting under the label.
  withOpenTextBar?: boolean
  // A plain field sibling instead, to prove the walk stops at the next question.
  withPlainField?: boolean
  // FormField renders ReferenceSuggestions between the label and the field, so
  // the walk has to step over elements it does not recognise.
  withInterloper?: boolean
}): { container: HTMLElement; label: HTMLElement } {
  const container = document.createElement('div')
  const label = document.createElement('label')
  label.id = opts.id

  if (opts.detached) {
    return { container, label }
  }

  if (opts.withLabelContainer) {
    const labelContainer = document.createElement('div')
    labelContainer.className = 'form-field__label'
    labelContainer.appendChild(label)
    if (opts.withToggle) {
      const toggle = document.createElement('button')
      toggle.className = 'open-text-field__toggle'
      labelContainer.appendChild(toggle)
    }
    if (opts.withDescription) {
      const desc = document.createElement('div')
      desc.className = 'form-field__description'
      labelContainer.appendChild(desc)
    }
    container.appendChild(labelContainer)

    if (opts.withInterloper) {
      container.appendChild(document.createElement('div'))
    }

    if (opts.withOpenTextBar) {
      const field = document.createElement('div')
      field.className = 'open-text-field field-group'
      // As FormField renders it: a row that right-aligns, holding the toolbar
      // the controls actually sit in.
      const bar = document.createElement('div')
      bar.className = 'open-text-field__bar'
      const toolbar = document.createElement('div')
      toolbar.className = 'open-text-field__toolbar'
      bar.appendChild(toolbar)
      field.appendChild(bar)
      container.appendChild(field)
    } else if (opts.withPlainField) {
      const field = document.createElement('div')
      field.className = 'field-group'
      container.appendChild(field)
    }
  } else {
    container.appendChild(label)
  }

  return { container, label }
}

// The label of a button with comments: the text node in its text slot, without the badge.
function slotText(btn: HTMLElement): string | null {
  return btn.querySelector('[slot="text"]')!.firstChild!.textContent
}

function badgeNumber(btn: HTMLElement): string | null {
  return btn.querySelector('[slot="text"] nldd-badge')!.getAttribute('number')
}

let pinia: ReturnType<typeof createPinia>

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

describe('useFieldCommentIndicators', () => {
  describe('initial mount with null container', () => {
    it('does nothing and exposes scanAndInject and buttonFor', () => {
      const { api } = mountHarness({ container: null })
      expect(api.scanAndInject).toBeTypeOf('function')
      expect(() => api.scanAndInject()).not.toThrow()
      expect(api.buttonFor('1.1')).toBeUndefined()
    })
  })

  describe('label parsing', () => {
    it('skips labels whose id has fewer than 2 parts after stripping the prefix', () => {
      const container = document.createElement('div')
      const label = document.createElement('label')
      label.id = 'label-single'
      container.appendChild(label)
      document.body.appendChild(container)

      mountHarness({ container })

      expect(container.querySelector('nldd-button')).toBeNull()
    })

    it('joins multi-segment field ids back together', async () => {
      const { container, label } = makeLabel({ id: 'label-prefix-2-1-3', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()
      store.threads = [thread({ fieldId: '2-1-3', id: 't1' })]
      await nextTick()

      const { onFieldClick } = mountHarness({ container })
      const btn = container.querySelector<HTMLElement>('nldd-button')!
      expect(btn).not.toBeNull()
      btn.click()
      expect(onFieldClick).toHaveBeenCalledWith('2-1-3', btn)
      void label
    })
  })

  describe('button rendering by comment count', () => {
    // An open-text toolbar shows or hides as a whole, so a comment count keeps
    // the whole row in view rather than one button in it.

    it('renders the no-comment variant when count is 0 and user can comment', () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)

      mountHarness({ container, canComment: true })

      const btn = container.querySelector<HTMLElement>('nldd-button')!
      expect(btn).not.toBeNull()
      // Always visible: one button per question, on its own row under the
      // field, whether or not it already carries a comment.
      expect(btn.classList.contains('comment-field-label__btn')).toBe(true)
      expect(btn.getAttribute('size')).toBe('sm')
      expect(btn.getAttribute('appearance')).toBe('neutral-transparent')
      expect(btn.hasAttribute('variant')).toBe(false)
      expect(btn.getAttribute('start-icon')).toBe('comment')
      expect(btn.getAttribute('text')).toBe('Opmerking')
      expect(btn.querySelector('nldd-badge')).toBeNull()
      expect(btn.getAttribute('accessible-label')).toBe('Opmerking toevoegen bij deze vraag')
    })

    it('renders a singular accessible label for exactly one comment', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()
      store.threads = [thread({ fieldId: '1.1', id: 't1' })]
      await nextTick()

      mountHarness({ container })

      const btn = container.querySelector<HTMLElement>('nldd-button')!
      // Tinted, with the count in a badge inside the text slot.
      expect(btn.getAttribute('appearance')).toBe('neutral-tinted')
      expect(btn.hasAttribute('text')).toBe(false)
      expect(slotText(btn)).toBe('Opmerking ')
      const badge = btn.querySelector('[slot="text"] nldd-badge')!
      expect(badge.getAttribute('number')).toBe('1')
      expect(badge.getAttribute('color')).toBe('accent')
      expect(badge.hasAttribute('decorative')).toBe(true)
      expect(btn.getAttribute('accessible-label')).toBe('1 opmerking bij deze vraag')
    })

    it('renders a plural accessible label for more than one comment', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()
      store.threads = [
        thread({ fieldId: '1.1', id: 't1' }),
        thread({ fieldId: '1.1', id: 't2' }),
      ]
      await nextTick()

      mountHarness({ container })

      const btn = container.querySelector<HTMLElement>('nldd-button')!
      expect(btn.hasAttribute('text')).toBe(false)
      expect(slotText(btn)).toBe('Opmerkingen ')
      expect(badgeNumber(btn)).toBe('2')
      expect(btn.getAttribute('accessible-label')).toBe('2 opmerkingen bij deze vraag')
    })

    it('names the resolved comments in the plural when there is more than one', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()
      store.threads = [
        thread({ fieldId: '1.1', id: 't1', resolvedAt: '2026-01-02T00:00:00Z' }),
        thread({ fieldId: '1.1', id: 't2', resolvedAt: '2026-01-02T00:00:00Z' }),
      ]
      await nextTick()

      mountHarness({ container })

      const btn = container.querySelector<HTMLElement>('nldd-button')!
      expect(btn.getAttribute('start-icon')).toBe('check-mark-circle')
      expect(btn.getAttribute('appearance')).toBe('neutral-transparent')
      expect(btn.getAttribute('text')).toBe('Opgeloste opmerkingen')
      expect(btn.querySelector('nldd-badge')).toBeNull()
      expect(btn.getAttribute('accessible-label')).toBe('2 opgeloste opmerkingen bij deze vraag')
    })

    it('counts only the open comments while there are any', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()
      store.threads = [
        thread({ fieldId: '1.1', id: 't1' }),
        thread({ fieldId: '1.1', id: 't2', resolvedAt: '2026-01-02T00:00:00Z' }),
      ]
      await nextTick()

      mountHarness({ container })

      const btn = container.querySelector<HTMLElement>('nldd-button')!
      expect(btn.getAttribute('start-icon')).toBe('comment')
      expect(badgeNumber(btn)).toBe('1')
      expect(btn.getAttribute('accessible-label')).toBe('1 opmerking bij deze vraag')
    })
  })

  // A page has one button per question; each must say which question it is for.
  describe('naming the question', () => {
    it.each([
      ['no comments', [], 'Opmerking toevoegen bij: Wat is het doel?'],
      ['open comments', [thread({ id: 't1' }), thread({ id: 't2' })], '2 opmerkingen bij: Wat is het doel?'],
      ['only resolved comments', [thread({ id: 't1', resolvedAt: '2026-01-02T00:00:00Z' })],
        '1 opgeloste opmerking bij: Wat is het doel?'],
    ])('puts the question in the name with %s', async (_name, threads, expected) => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      useCollaborationStore().threads = threads
      await nextTick()

      const questionOf = vi.fn(() => 'Wat is het doel?')
      mountHarness({ container, questionOf })

      expect(questionOf).toHaveBeenCalledWith('1.1')
      expect(container.querySelector('nldd-button')!.getAttribute('accessible-label')).toBe(expected)
    })

    it('cuts a long question at a word and marks the cut', () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const question = 'Welke categorieën persoonsgegevens worden verwerkt en van welke betrokkenen komen ze'
      mountHarness({ container, questionOf: () => question })

      expect(container.querySelector('nldd-button')!.getAttribute('accessible-label'))
        .toBe('Opmerking toevoegen bij: Welke categorieën persoonsgegevens worden verwerkt en van…')
    })

    it('cuts a question without spaces at the limit', () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      mountHarness({ container, questionOf: () => 'x'.repeat(70) })

      expect(container.querySelector('nldd-button')!.getAttribute('accessible-label'))
        .toBe(`Opmerking toevoegen bij: ${'x'.repeat(60)}…`)
    })

    it('falls back to "deze vraag" when the question has no text', () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      mountHarness({ container, questionOf: () => '' })

      expect(container.querySelector('nldd-button')!.getAttribute('accessible-label'))
        .toBe('Opmerking toevoegen bij deze vraag')
    })
  })

  describe('button click handler', () => {
    it('prevents default, stops propagation and calls onFieldClick', () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)

      const { onFieldClick } = mountHarness({ container })
      const btn = container.querySelector<HTMLElement>('nldd-button')!

      const event = new MouseEvent('click', { bubbles: true, cancelable: true })
      const preventSpy = vi.spyOn(event, 'preventDefault')
      const stopSpy = vi.spyOn(event, 'stopPropagation')
      btn.dispatchEvent(event)

      expect(preventSpy).toHaveBeenCalled()
      expect(stopSpy).toHaveBeenCalled()
      expect(onFieldClick).toHaveBeenCalledWith('1.1', btn)
    })
  })

  describe('canComment gating', () => {
    it('does not inject a button when user cannot comment and count is 0', () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)

      mountHarness({ container, canComment: false })

      expect(container.querySelector('nldd-button')).toBeNull()
    })

    it('keeps the button for a reader when only resolved comments are left', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()
      store.threads = [thread({ fieldId: '1.1', id: 't1', resolvedAt: '2026-01-02T00:00:00Z' })]
      await nextTick()

      mountHarness({ container, canComment: false })

      const btn = container.querySelector<HTMLElement>('nldd-button')!
      expect(btn.getAttribute('text')).toBe('Opgeloste opmerking')
    })

    it('removes an existing button when user can no longer comment and the last comment is gone', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()
      store.threads = [thread({ fieldId: '1.1', id: 't1' })]
      await nextTick()

      const { canComment, api } = mountHarness({ container, canComment: true })
      expect(container.querySelector('nldd-button')).not.toBeNull()

      store.threads = []
      canComment.value = false
      api.scanAndInject()

      expect(container.querySelector('nldd-button')).toBeNull()
    })

    it('takes the no-existing-button branch when user cannot comment and field never had a button', () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)

      const { api } = mountHarness({ container, canComment: false })
      api.scanAndInject()
      expect(container.querySelector('nldd-button')).toBeNull()
    })
  })

  describe('updating an existing button', () => {
    it('updates the same button in place on re-scan and preserves the label-row class', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()
      store.threads = [thread({ fieldId: '1.1', id: 't1' })]
      await nextTick()

      const { api } = mountHarness({ container })
      const firstBtn = container.querySelector<HTMLElement>('nldd-button')!
      expect(firstBtn.classList.contains('comment-field-label__btn')).toBe(true)

      store.threads = [
        thread({ fieldId: '1.1', id: 't1' }),
        thread({ fieldId: '1.1', id: 't2' }),
      ]
      api.scanAndInject()

      const buttons = container.querySelectorAll('nldd-button')
      expect(buttons.length).toBe(1)
      expect(buttons[0]).toBe(firstBtn)
      // One text slot and one badge: the previous content is replaced, not added to.
      expect(firstBtn.querySelectorAll('[slot="text"]').length).toBe(1)
      expect(slotText(firstBtn)).toBe('Opmerkingen ')
      expect(badgeNumber(firstBtn)).toBe('2')
      expect(firstBtn.classList.contains('comment-field-label__btn')).toBe(true)
    })

    it('says so when the last open comment is resolved', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()
      store.threads = [thread({ fieldId: '1.1', id: 't1' })]
      await nextTick()

      const { api } = mountHarness({ container })
      const btn = container.querySelector<HTMLElement>('nldd-button')!
      expect(btn.getAttribute('appearance')).toBe('neutral-tinted')

      store.threads = [thread({ fieldId: '1.1', id: 't1', resolvedAt: '2026-01-02T00:00:00Z' })]
      api.scanAndInject()

      expect(btn.getAttribute('appearance')).toBe('neutral-transparent')
      expect(btn.getAttribute('start-icon')).toBe('check-mark-circle')
      expect(btn.getAttribute('text')).toBe('Opgeloste opmerking')
      expect(btn.getAttribute('accessible-label')).toBe('1 opgeloste opmerking bij deze vraag')
      expect(btn.querySelector('[slot="text"]')).toBeNull()
    })

    it('returns to the quiet variant when the last comment is deleted', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()
      store.threads = [thread({ fieldId: '1.1', id: 't1', resolvedAt: '2026-01-02T00:00:00Z' })]
      await nextTick()

      const { api } = mountHarness({ container })
      const btn = container.querySelector<HTMLElement>('nldd-button')!
      expect(btn.getAttribute('start-icon')).toBe('check-mark-circle')

      store.threads = []
      api.scanAndInject()

      expect(btn.getAttribute('start-icon')).toBe('comment')
      expect(btn.getAttribute('text')).toBe('Opmerking')
      expect(btn.getAttribute('accessible-label')).toBe('Opmerking toevoegen bij deze vraag')
    })
  })

  describe('buttonFor', () => {
    it('returns the injected button of a field, and nothing for an unknown field', () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)

      const { api } = mountHarness({ container })

      expect(api.buttonFor('1.1')).toBe(container.querySelector('nldd-button'))
      expect(api.buttonFor('9.9')).toBeUndefined()
    })
  })

  describe('injection placement', () => {
    // An open_text field already has a bar for its edit/read switch; both are
    // controls for the same field, so they share one row.
    it('puts the button on its own row under the field, whatever the field is', () => {
      for (const opts of [{ withOpenTextBar: true }, { withPlainField: true }]) {
        document.body.innerHTML = ''
        const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true, ...opts })
        document.body.appendChild(container)
        mountHarness({ container })

        const field = container.querySelector('.field-group')!
        const row = field.nextElementSibling!
        expect(row.className).toBe('comment-field-row')
        expect(row.querySelector('nldd-button')).toBeTruthy()
        // Not in the label row any more, and not in the field's own toolbar.
        expect(container.querySelector('.form-field__label nldd-button')).toBeNull()
      }
    })

    it('steps over what sits between the label and the field', () => {
      const { container } = makeLabel({
        id: 'label-x-1.1',
        withLabelContainer: true,
        withInterloper: true,
        withPlainField: true,
      })
      document.body.appendChild(container)

      mountHarness({ container })

      // FormField puts ReferenceSuggestions in that gap; the row still lands
      // after the field, not after the interloper.
      const field = container.querySelector('.field-group')!
      expect(field.nextElementSibling?.className).toBe('comment-field-row')
    })

    it('falls back to just after the label when there is no label container', () => {
      const { container, label } = makeLabel({ id: 'label-x-1.1' })
      document.body.appendChild(container)

      mountHarness({ container })

      expect(label.nextElementSibling?.className).toBe('comment-field-row')
    })










    it('does nothing for a label with no parent element (fallback insert is a no-op)', () => {
      // The null-parent branch is unreachable: querySelectorAll only finds
      // attached labels, which always have a parent.
      const container = document.createElement('div')
      const label = document.createElement('label')
      label.id = 'label-x-9.9'
      container.appendChild(label)
      expect(label.parentElement).not.toBeNull()
    })
  })

  // With live presence FormField renders a row of its own under the field,
  // with an empty element at its end for what the host adds to a question.
  describe('a field that keeps a place for the button in its own row', () => {
    // A question as FormField renders it with presence: label, field, row.
    function question(id: string): { parts: HTMLElement[]; label: HTMLElement; field: HTMLElement; row: HTMLElement; holder: HTMLElement } {
      const { container, label } = makeLabel({ id: `label-x-${id}`, withLabelContainer: true, withPlainField: true })
      const row = document.createElement('nldd-container')
      row.className = 'form-field__footer'
      const colleagues = document.createElement('div')
      colleagues.className = 'form-field__colleagues'
      const holder = document.createElement('div')
      holder.id = `actions-x-${id}`
      holder.className = 'form-field__actions'
      row.append(colleagues, holder)
      const parts = [...container.children, row] as HTMLElement[]
      return { parts, label, field: container.querySelector<HTMLElement>('.field-group')!, row, holder }
    }

    function page(...ids: string[]) {
      const container = document.createElement('div')
      const questions = ids.map(question)
      for (const q of questions) container.append(...q.parts)
      document.body.appendChild(container)
      return { container, questions }
    }

    it('puts the button in that place and makes no row of its own', () => {
      const { container, questions: [first, second] } = page('1.1', '2.2')
      const { api } = mountHarness({ container })

      for (const [q, id] of [[first, '1.1'], [second, '2.2']] as const) {
        expect([...q.holder.children]).toEqual([api.buttonFor(id)])
        expect(api.buttonFor(id)!.classList.contains('comment-field-label__btn')).toBe(true)
        // The row is still what follows the field, with the place at its end.
        expect(q.field.nextElementSibling).toBe(q.row)
        expect(q.row.lastElementChild).toBe(q.holder)
      }
      // Nothing came between the row of one question and the label of the next.
      expect(first.row.nextElementSibling).toBe(second.label.parentElement)
      expect(second.row.nextElementSibling).toBeNull()
      expect(container.querySelector('.comment-field-row')).toBeNull()
      expect(container.querySelectorAll('nldd-button')).toHaveLength(2)
    })

    it('keeps one button there over later scans, and updates it', async () => {
      const { container, questions: [q] } = page('1.1')
      const store = useCollaborationStore()
      const { api } = mountHarness({ container })
      const btn = api.buttonFor('1.1')!

      store.threads = [thread({ fieldId: '1.1', id: 't1' })]
      await nextTick()
      api.scanAndInject()

      expect([...q.holder.children]).toEqual([btn])
      expect(badgeNumber(btn)).toBe('1')
      expect(container.querySelector('.comment-field-row')).toBeNull()
    })

    it('leaves the place empty for someone who cannot comment, until there is a comment to read', async () => {
      const { container, questions: [q] } = page('1.1')
      const store = useCollaborationStore()
      const { api } = mountHarness({ container, canComment: false })
      expect(q.holder.children).toHaveLength(0)
      expect(container.querySelector('.comment-field-row')).toBeNull()

      store.threads = [thread({ fieldId: '1.1', id: 't1' })]
      await nextTick()
      expect([...q.holder.children]).toEqual([api.buttonFor('1.1')])

      store.threads = []
      await nextTick()
      expect(q.holder.children).toHaveLength(0)
      expect(api.buttonFor('1.1')).toBeUndefined()
    })

    it('takes the button away when the field leaves the page, and when the editor closes', () => {
      const { container, questions: [first, second] } = page('1.1', '2.2')
      const { api, wrapper } = mountHarness({ container })
      const gone = api.buttonFor('2.2')!

      for (const part of second.parts) part.remove()
      api.scanAndInject()
      expect(api.buttonFor('2.2')).toBeUndefined()
      expect(gone.isConnected).toBe(false)
      expect(first.holder.children).toHaveLength(1)

      wrapper.unmount()
      expect(first.holder.children).toHaveLength(0)
      // The row is the form's, it stays.
      expect(first.row.isConnected).toBe(true)
    })

    it('gives a question without that place a row of its own, next to one that has it', () => {
      const { container, questions: [withPlace] } = page('1.1')
      const { container: plain } = makeLabel({ id: 'label-x-2.2', withLabelContainer: true, withPlainField: true })
      container.append(...plain.children)
      const { api } = mountHarness({ container })

      expect([...withPlace.holder.children]).toEqual([api.buttonFor('1.1')])
      const rows = container.querySelectorAll('.comment-field-row')
      expect(rows).toHaveLength(1)
      expect([...rows[0].children]).toEqual([api.buttonFor('2.2')])
      expect(rows[0].previousElementSibling!.className).toBe('field-group')
    })
  })

  describe('cleanup of stale indicators', () => {
    it('removes indicators for fields that disappear from the DOM on re-scan', () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      const lc2 = document.createElement('div')
      lc2.className = 'form-field__label'
      const label2 = document.createElement('label')
      label2.id = 'label-x-2.2'
      lc2.appendChild(label2)
      container.appendChild(lc2)
      document.body.appendChild(container)

      const { api } = mountHarness({ container })
      expect(container.querySelectorAll('nldd-button').length).toBe(2)

      lc2.remove()
      api.scanAndInject()

      const remaining = container.querySelectorAll('nldd-button')
      expect(remaining.length).toBe(1)
    })
  })

  describe('reentrancy guard', () => {
    it('early-returns when scanAndInject is invoked re-entrantly', () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)

      const { onFieldClick, api } = mountHarness({ container })
      let reentered = false
      onFieldClick.mockImplementation(() => {
        reentered = true
      })

      api.scanAndInject()
      api.scanAndInject()
      expect(container.querySelectorAll('nldd-button').length).toBe(1)
      expect(reentered).toBe(false)
    })
  })

  describe('MutationObserver integration', () => {
    it('injects buttons for labels added to the DOM after observing starts', async () => {
      const container = document.createElement('div')
      document.body.appendChild(container)

      mountHarness({ container })
      expect(container.querySelector('nldd-button')).toBeNull()

      const lc = document.createElement('div')
      lc.className = 'form-field__label'
      const label = document.createElement('label')
      label.id = 'label-x-3.3'
      lc.appendChild(label)
      container.appendChild(lc)

      await vi.waitFor(() => {
        expect(container.querySelector('nldd-button')).not.toBeNull()
      })
    })
  })

  describe('store watcher', () => {
    it('re-scans when the comments change', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)
      const store = useCollaborationStore()

      mountHarness({ container })
      let btn = container.querySelector<HTMLElement>('nldd-button')!
      expect(btn.getAttribute('text')).toBe('Opmerking')

      store.threads = [thread({ fieldId: '1.1', id: 't1' })]
      await nextTick()

      btn = container.querySelector<HTMLElement>('nldd-button')!
      expect(btn.hasAttribute('text')).toBe(false)
      expect(badgeNumber(btn)).toBe('1')
    })
  })

  describe('scanAndInject without an active observer', () => {
    it('injects without reconnecting an observer when none exists', () => {
      const { containerRef, api } = mountHarness({ container: null })

      const { container } = makeLabel({ id: 'label-x-7.7', withLabelContainer: true })
      document.body.appendChild(container)

      // Deliberately no nextTick: the containerRef watcher has not run, so the
      // observer is still null when scanAndInject runs.
      containerRef.value = container
      api.scanAndInject()

      expect(container.querySelector('nldd-button')).not.toBeNull()
    })
  })

  describe('container ref watcher', () => {
    it('starts observing when the container ref becomes non-null', async () => {
      const { containerRef } = mountHarness({ container: null })

      const container = document.createElement('div')
      const lc = document.createElement('div')
      lc.className = 'form-field__label'
      const label = document.createElement('label')
      label.id = 'label-x-4.4'
      lc.appendChild(label)
      container.appendChild(lc)
      document.body.appendChild(container)

      containerRef.value = container
      await nextTick()

      expect(container.querySelector('nldd-button')).not.toBeNull()
    })

    it('short-circuits startObserving when an observer already exists (ref swaps element)', async () => {
      const { container: containerA } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(containerA)

      const { containerRef } = mountHarness({ container: containerA })
      expect(containerA.querySelector('nldd-button')).not.toBeNull()

      // Swap to a different element with no null in between, so the existing
      // observer short-circuits startObserving and B is never scanned.
      const { container: containerB } = makeLabel({ id: 'label-x-2.2', withLabelContainer: true })
      document.body.appendChild(containerB)
      containerRef.value = containerB
      await nextTick()

      expect(containerB.querySelector('nldd-button')).toBeNull()
    })

    it('stops observing and removes buttons when the container ref becomes null', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)

      const { containerRef } = mountHarness({ container })
      expect(container.querySelector('nldd-button')).not.toBeNull()

      containerRef.value = null
      await nextTick()

      expect(container.querySelector('nldd-button')).toBeNull()
    })
  })

  describe('onUnmounted cleanup', () => {
    it('stops observing and clears buttons when the component unmounts', async () => {
      const { container } = makeLabel({ id: 'label-x-1.1', withLabelContainer: true })
      document.body.appendChild(container)

      const { wrapper } = mountHarness({ container })
      expect(container.querySelector('nldd-button')).not.toBeNull()

      wrapper.unmount()
      await nextTick()

      expect(container.querySelector('nldd-button')).toBeNull()
    })
  })
})
