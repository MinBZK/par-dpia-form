/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { flushPromises, mount, type DOMWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import CommentCard from '../../src/components/CommentCard.vue'
import { useCollaborationStore } from '../../src/stores/collaboration'
import { commentAnchors, pendingAnchor } from '../../src/composables/useCommentAnchors'
import type { CommentThread, CommentReply } from '../../src/api'
import { clearCommentDrafts } from '../../src/commentDrafts'

const mountedWrappers: Array<{ unmount: () => void }> = []

beforeEach(() => {
  setActivePinia(createPinia())
  // Module-level state, shared by every card.
  localStorage.clear()
  commentAnchors.value = {}
  pendingAnchor.value = null
  clearCommentDrafts()
})

afterEach(() => {
  for (const w of mountedWrappers.splice(0)) w.unmount()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

const RESOLVED = '2026-04-13T00:00:00Z'

function reply(id: string, authorId = 'user-2', authorName = 'Noor'): CommentReply {
  return {
    id,
    parentId: 'root',
    authorId,
    authorName,
    body: `reactie ${id}`,
    createdAt: '2026-04-12T10:00:00Z',
    updatedAt: '2026-04-12T10:00:00Z',
  }
}

function thread(overrides: Partial<CommentThread> & { id: string }): CommentThread {
  return {
    fieldId: '1.1',
    parentId: null,
    authorId: 'user-1',
    authorName: 'Sam',
    body: 'Een opmerking',
    resolvedAt: null,
    resolvedBy: null,
    resolvedByName: null,
    createdAt: '2026-04-12T10:00:00Z',
    updatedAt: '2026-04-12T10:00:00Z',
    replies: [],
    ...overrides,
  } as CommentThread
}

// Mounts the card against a real pinia store whose action methods are spied
// so the component can be asserted against without hitting the network layer.
function mountCard(opts: {
  role?: string
  fieldId?: string
  question?: string
  threads?: CommentThread[]
  currentUserId?: string | null
  loading?: boolean
} = {}) {
  const store = useCollaborationStore()
  store.threads = opts.threads ?? []
  store.currentUserId = opts.currentUserId ?? 'user-1'
  store.loading = opts.loading ?? false

  const spies = {
    createComment: vi.spyOn(store, 'createComment').mockResolvedValue(undefined),
    createReply: vi.spyOn(store, 'createReply').mockResolvedValue(undefined),
    updateComment: vi.spyOn(store, 'updateComment').mockResolvedValue(undefined),
    deleteComment: vi.spyOn(store, 'deleteComment').mockResolvedValue(undefined),
    resolveThread: vi.spyOn(store, 'resolveThread').mockResolvedValue(undefined),
    reopenThread: vi.spyOn(store, 'reopenThread').mockResolvedValue(undefined),
  }

  const wrapper = mount(CommentCard, {
    attachTo: document.body,
    props: {
      role: opts.role ?? 'owner',
      fieldId: opts.fieldId ?? '1.1',
      question: opts.question,
    },
  })
  mountedWrappers.push(wrapper)

  return { wrapper, store, spies }
}

type Card = ReturnType<typeof mountCard>['wrapper']

// NLDD fields deliver their value in event.detail, which is what the card
// reads; setValue() would only touch a native textarea that isn't there.
function setFieldValue(field: DOMWrapper<Element>, value: string): Promise<void> {
  field.element.dispatchEvent(new CustomEvent('input', { detail: { value } }))
  return nextTick()
}

// Edit and delete sit behind the ellipsis menu of a comment or reply; a menu
// item reports its activation as `select`.
type Scope = { findAll: (s: string) => DOMWrapper<Element>[] }

function menuItem(scope: Scope, text: string): DOMWrapper<Element> | undefined {
  return scope.findAll('nldd-menu-item').find((i) => i.attributes('text') === text)
}

async function selectMenuItem(scope: Scope, text: string): Promise<void> {
  menuItem(scope, text)!.element.dispatchEvent(new CustomEvent('select'))
  // startEdit awaits a tick before it focuses the field.
  await nextTick()
  await nextTick()
}

function footerTexts(wrapper: Card) {
  return wrapper.findAll('.comment-item__footer nldd-button').map((b) => b.attributes('text'))
}

async function openReply(wrapper: Card) {
  await wrapper.get('.comment-item__footer nldd-button[text="Reageren"]').trigger('click')
  await nextTick()
  return wrapper.get('.comment-reply-form')
}

function filterButton(wrapper: Card) {
  return wrapper.get('.comment-card__filter nldd-toggle-button')
}

async function toggleResolved(wrapper: Card, selected: boolean) {
  filterButton(wrapper).element.dispatchEvent(new CustomEvent('change', { detail: { selected } }))
  await nextTick()
}

// What sits in the body of the card, top to bottom. The status line is left
// out: it is always there, and empty until an action reports back.
function bodyLayout(wrapper: Card) {
  return Array.from(wrapper.get('.comment-card__body').element.children)
    .filter((c) => !c.classList.contains('comment-card__status'))
    .map((c) => c.localName === 'nldd-divider' ? 'divider' : c.className)
}

function statusLine(wrapper: Card) {
  return wrapper.get('.comment-card__status')
}

function deleteDialog(wrapper: Card) {
  return wrapper.get('nldd-modal-dialog')
}

// Deleting asks first; the dialog's own close event is what hands focus back.
async function confirmDelete(scope: Scope, wrapper: Card): Promise<void> {
  await selectMenuItem(scope, 'Verwijder')
  await deleteDialog(wrapper).get('nldd-button[appearance="destructive"]').trigger('click')
  deleteDialog(wrapper).element.dispatchEvent(new Event('close'))
  await flushPromises()
}

describe('CommentCard', () => {
  describe('title bar', () => {
    it('closes on the title bar\'s own dismiss button', async () => {
      const { wrapper } = mountCard()
      // nldd-top-title-bar draws that button itself and reports it as `dismiss`.
      const bar = wrapper.get('nldd-top-title-bar')
      expect(bar.attributes('text')).toBe('Opmerkingen')
      expect(bar.attributes('dismiss-text')).toBe('Sluit')

      bar.element.dispatchEvent(new CustomEvent('dismiss'))
      await nextTick()
      expect(wrapper.emitted('close')).toHaveLength(1)
    })

    it('names the question it belongs to', () => {
      const { wrapper } = mountCard({ question: 'Wat is het doel?' })
      expect(wrapper.get('nldd-top-title-bar').attributes('supporting-text')).toBe('Wat is het doel?')
    })

    it('has no supporting text without a question', () => {
      const { wrapper } = mountCard({ question: '' })
      expect(wrapper.get('nldd-top-title-bar').attributes('supporting-text')).toBeUndefined()
    })
  })

  describe('loading', () => {
    it('shows the loading state instead of the threads and the form', () => {
      const { wrapper } = mountCard({ loading: true, threads: [thread({ id: 'a' })] })
      const status = wrapper.get('.comment-card__body [role="status"]:not(.comment-card__status)')
      expect(status.text()).toBe('Laden...')
      expect(wrapper.find('.comment-thread').exists()).toBe(false)
      expect(wrapper.find('.comment-inline-form').exists()).toBe(false)
    })
  })

  describe('threads of one question', () => {
    it('shows only the threads of its own field', () => {
      const { wrapper } = mountCard({
        threads: [
          thread({ id: 'a', body: 'Bij deze vraag' }),
          thread({ id: 'b', fieldId: '1.2', body: 'Bij een andere vraag' }),
        ],
      })

      const threads = wrapper.findAll('.comment-thread')
      expect(threads).toHaveLength(1)
      expect(threads[0].element.localName).toBe('nldd-container')
      expect(threads[0].text()).toContain('Bij deze vraag')
    })

    it('lays the threads flat, with a divider between them and before the form', () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a' }), thread({ id: 'b' })] })

      expect(bodyLayout(wrapper))
        .toEqual(['comment-thread', 'divider', 'comment-thread', 'divider', 'comment-inline-form'])
    })

    it('starts with the form alone when the question has no comments yet', () => {
      const { wrapper } = mountCard()

      expect(bodyLayout(wrapper)).toEqual(['comment-inline-form'])
    })

    it('shows a reader the thread without a form or a divider for one', () => {
      const { wrapper } = mountCard({ role: 'viewer', threads: [thread({ id: 'a' })] })

      expect(bodyLayout(wrapper)).toEqual(['comment-thread'])
    })
  })

  describe('resolved comments', () => {
    it('offers no toggle when the question has no resolved comment', () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a' })] })
      expect(wrapper.find('.comment-card__filter').exists()).toBe(false)
    })

    it('labels the toggle and gives it checkbox semantics', () => {
      const { wrapper } = mountCard({
        threads: [thread({ id: 'a' }), thread({ id: 'b', resolvedAt: RESOLVED })],
      })
      const button = filterButton(wrapper)
      // No accessible-label beside the text: that would rename the visible
      // text and break "click Opgeloste opmerkingen" for voice control.
      expect(button.attributes('text')).toBe('Opgeloste opmerkingen')
      expect(button.attributes('accessible-label')).toBeUndefined()
      expect(button.attributes('icon')).toBe('check-mark-circle')
      // A filter is on or off, not an action: checkbox, not button.
      expect(button.attributes('type')).toBe('checkbox')
    })

    it('hides the resolved threads until the toggle is switched on', async () => {
      const { wrapper } = mountCard({
        threads: [
          thread({ id: 'a', body: 'Nog open' }),
          thread({ id: 'b', body: 'Al opgelost', resolvedAt: RESOLVED }),
        ],
      })
      expect(filterButton(wrapper).attributes('selected')).toBeUndefined()
      expect(wrapper.findAll('.comment-thread')).toHaveLength(1)
      expect(wrapper.text()).not.toContain('Al opgelost')

      await toggleResolved(wrapper, true)
      expect(filterButton(wrapper).attributes('selected')).toBeDefined()
      expect(wrapper.findAll('.comment-thread')).toHaveLength(2)
      expect(wrapper.text()).toContain('Al opgelost')

      await toggleResolved(wrapper, false)
      expect(filterButton(wrapper).attributes('selected')).toBeUndefined()
      expect(wrapper.findAll('.comment-thread')).toHaveLength(1)
    })

    it('ignores a change that carries no state', async () => {
      const { wrapper } = mountCard({
        threads: [thread({ id: 'a' }), thread({ id: 'b', resolvedAt: RESOLVED })],
      })
      await toggleResolved(wrapper, true)

      filterButton(wrapper).element.dispatchEvent(new CustomEvent('change'))
      await nextTick()
      expect(filterButton(wrapper).attributes('selected')).toBeDefined()
    })

    it('opens on the resolved comments when the question has nothing else', () => {
      const { wrapper } = mountCard({
        threads: [thread({ id: 'a', resolvedAt: RESOLVED }), thread({ id: 'b', resolvedAt: RESOLVED })],
      })

      expect(filterButton(wrapper).attributes('selected')).toBeDefined()
      expect(wrapper.findAll('.comment-thread')).toHaveLength(2)
    })

    it('does not show a resolved-while-writing notice on a thread with nothing open', () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a', resolvedAt: RESOLVED })] })
      expect(wrapper.find('.comment-thread__resolved-label').exists()).toBe(false)
    })
  })

  describe('empty state', () => {
    it('tells a reader there are no open comments', () => {
      const { wrapper } = mountCard({ role: 'viewer' })

      expect(wrapper.get('.comment-card__empty').text()).toBe('Geen open opmerkingen bij deze vraag.')
      expect(wrapper.find('.comment-card__filter').exists()).toBe(false)
    })

    it('tells a reader so too once the resolved comments are switched off', async () => {
      const { wrapper } = mountCard({
        role: 'viewer',
        threads: [thread({ id: 'a', resolvedAt: RESOLVED })],
      })
      expect(wrapper.find('.comment-card__empty').exists()).toBe(false)

      await toggleResolved(wrapper, false)

      expect(wrapper.find('.comment-card__empty').exists()).toBe(true)
      expect(wrapper.find('.comment-thread').exists()).toBe(false)
      expect(bodyLayout(wrapper)).toEqual(['comment-card__filter', 'comment-card__empty'])
    })

    it('leaves it out for a reader who has a thread to read', () => {
      const { wrapper } = mountCard({ role: 'viewer', threads: [thread({ id: 'a' })] })
      expect(wrapper.find('.comment-card__empty').exists()).toBe(false)
    })

    it('leaves it out for someone who can comment: the form says enough', () => {
      const { wrapper } = mountCard({ role: 'commenter' })
      expect(wrapper.find('.comment-card__empty').exists()).toBe(false)
    })
  })

  describe('canComment / canResolve role branches', () => {
    it.each([
      ['commenter', true, ['Reageren']],
      ['editor', true, ['Reageren', 'Los op']],
      ['owner', true, ['Reageren', 'Los op']],
      ['viewer', false, []],
    ])('role %s → form=%s, footer=%j', (role, canComment, footer) => {
      const { wrapper } = mountCard({
        role,
        threads: [thread({ id: 'root', authorId: 'someone-else' })],
      })
      expect(wrapper.find('.comment-inline-form').exists()).toBe(canComment)
      expect(footerTexts(wrapper)).toEqual(footer)
    })
  })

  describe('a colleague resolves the thread while you are typing', () => {
    async function cardWithOpenReply() {
      const { wrapper, store } = mountCard({ threads: [thread({ id: 'root' })] })
      const replyForm = await openReply(wrapper)
      await setFieldValue(replyForm.get('nldd-multi-line-text-field'), 'Half getypte reactie')
      return { wrapper, store }
    }

    it('keeps the thread and the draft when the thread is resolved elsewhere', async () => {
      const { wrapper, store } = await cardWithOpenReply()

      // What the poll does when a colleague resolves it.
      store.threads[0].resolvedAt = '2026-04-12T15:00:00Z'
      store.threads[0].resolvedByName = 'Noor Dijkstra'
      await nextTick()

      expect(wrapper.find('.comment-thread').exists()).toBe(true)
      expect(wrapper.get('.comment-reply-form nldd-multi-line-text-field').attributes('value'))
        .toBe('Half getypte reactie')
      // The toggle that appears with the first resolved comment stays off.
      expect(filterButton(wrapper).attributes('selected')).toBeUndefined()
    })

    it('says who resolved it', async () => {
      const { wrapper, store } = await cardWithOpenReply()

      store.threads[0].resolvedAt = '2026-04-12T15:00:00Z'
      store.threads[0].resolvedByName = 'Noor Dijkstra'
      await nextTick()

      const label = wrapper.get('.comment-thread__resolved-label')
      expect(label.text()).toContain('Noor Dijkstra')
      expect(label.attributes('role')).toBe('status')
    })

    it('falls back to a colleague when the name is unknown', async () => {
      const { wrapper, store } = await cardWithOpenReply()

      store.threads[0].resolvedAt = '2026-04-12T15:00:00Z'
      store.threads[0].resolvedByName = null
      await nextTick()

      expect(wrapper.get('.comment-thread__resolved-label').text()).toContain('een collega')
    })

    it('lets the thread go once the reply form is closed', async () => {
      const { wrapper, store } = await cardWithOpenReply()

      store.threads[0].resolvedAt = '2026-04-12T15:00:00Z'
      await nextTick()
      expect(wrapper.find('.comment-thread').exists()).toBe(true)

      await wrapper.get('.comment-reply-form nldd-button[text="Annuleer"]').trigger('click')
      await nextTick()

      expect(wrapper.find('.comment-thread').exists()).toBe(false)
    })

    it('keeps a thread whose comment is being edited', async () => {
      const { wrapper, store } = mountCard({ threads: [thread({ id: 'root' })] })

      await selectMenuItem(wrapper, 'Bewerk')
      store.threads[0].resolvedAt = '2026-04-12T15:00:00Z'
      await nextTick()

      expect(wrapper.find('.comment-item__edit').exists()).toBe(true)
      expect(wrapper.find('.comment-thread__resolved-label').exists()).toBe(true)
    })

    it('keeps a thread whose reply is being edited', async () => {
      const { wrapper, store } = mountCard({
        threads: [thread({ id: 'root', replies: [reply('r1', 'user-1', 'Sam')] })],
      })

      await selectMenuItem(wrapper.get('.comment-item--reply'), 'Bewerk')
      expect(wrapper.find('.comment-item__edit').exists()).toBe(true)

      store.threads[0].resolvedAt = '2026-04-12T15:00:00Z'
      await nextTick()

      expect(wrapper.find('.comment-item__edit').exists()).toBe(true)
    })

    it('hides a resolved thread that has nothing open in it', async () => {
      const { wrapper, store } = mountCard({
        threads: [thread({ id: 'root', replies: [reply('r1')] })],
      })

      store.threads[0].resolvedAt = '2026-04-12T15:00:00Z'
      await nextTick()

      expect(wrapper.find('.comment-thread').exists()).toBe(false)
    })
  })

  describe('footer actions: reply, delete, resolve, reopen', () => {
    it('renders reply and resolve in the footer and delete in the menu for an owner on an unresolved own thread', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a' })] })

      const footerButtons = wrapper
        .findAll('.comment-item__footer nldd-button')
        .map((b) => [b.attributes('text'), b.attributes('start-icon'), b.attributes('appearance'), b.attributes('size')])
      expect(footerButtons).toEqual([
        ['Reageren', 'comment', 'accent-transparent', 'xs'],
        ['Los op', 'check-mark', 'accent-transparent', 'xs'],
      ])
      // "Los op" sits at the far end, after the spacer.
      expect(Array.from(wrapper.get('.comment-item__footer').element.children).map((c) => c.localName))
        .toEqual(['nldd-button', 'nldd-spacer', 'nldd-button'])

      // Deleting cannot be undone, so it sits behind the menu of the comment.
      const menuButton = wrapper.get('.comment-item nldd-icon-button')
      expect(menuButton.attributes('icon')).toBe('ellipsis')
      expect(menuButton.attributes('accessible-label')).toBe('Meer acties voor de opmerking van Sam')
      expect(menuButton.find('nldd-menu[slot="popup"]').exists()).toBe(true)
      expect(menuButton.findAll('nldd-menu-item').map((i) => i.attributes('text')))
        .toEqual(['Bewerk', 'Verwijder'])
      expect(menuItem(wrapper, 'Verwijder')!.attributes('destructive')).toBeDefined()
      expect(menuItem(wrapper, 'Bewerk')!.attributes('destructive')).toBeUndefined()

      await confirmDelete(wrapper, wrapper)
      expect(spies.deleteComment).toHaveBeenCalledWith('a')

      await wrapper.get('.comment-item__footer nldd-button[text="Los op"]').trigger('click')
      expect(spies.resolveThread).toHaveBeenCalledWith('a')
    })

    it('shows the reopen button for a resolved thread when the user can resolve', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a', resolvedAt: RESOLVED })] })

      const footerButtons = wrapper.findAll('.comment-item__footer nldd-button')
      expect(footerButtons.map((b) => b.attributes('text'))).toEqual(['Heropen'])

      const reopenBtn = footerButtons[0]
      expect(reopenBtn.attributes('start-icon')).toBe('undo')
      expect(reopenBtn.attributes('appearance')).toBe('accent-transparent')
      await reopenBtn.trigger('click')
      expect(spies.reopenThread).toHaveBeenCalledWith('a')
    })

    it('gives a commenter nothing to do on a resolved thread', () => {
      const { wrapper } = mountCard({
        role: 'commenter',
        threads: [thread({ id: 'a', authorId: 'someone-else', resolvedAt: RESOLVED })],
      })

      expect(footerTexts(wrapper)).toEqual([])
    })

    it('does not render delete for someone else\'s comment when not owner', () => {
      const { wrapper } = mountCard({
        role: 'editor',
        threads: [thread({ id: 'a', authorId: 'someone-else' })],
      })

      // Nothing to edit and nothing to delete: no menu at all.
      expect(menuItem(wrapper, 'Verwijder')).toBeUndefined()
      expect(wrapper.find('.comment-item nldd-icon-button').exists()).toBe(false)
      expect(footerTexts(wrapper)).toEqual(['Reageren', 'Los op'])
    })

    it.each([
      ['deleting', 'deleteComment', (w: Card) => confirmDelete(w, w)],
      ['resolving', 'resolveThread', (w: Card) =>
        w.get('.comment-item__footer nldd-button[text="Los op"]').trigger('click')],
    ] as const)('leaves the thread in place when %s fails', async (_name, action, act) => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a' })] })
      spies[action].mockRejectedValueOnce(new Error('netwerkfout'))

      await act(wrapper)
      await nextTick()

      expect(spies[action]).toHaveBeenCalledWith('a')
      expect(wrapper.findAll('.comment-thread')).toHaveLength(1)
    })

    it('leaves the thread in place when reopening fails', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a', resolvedAt: RESOLVED })] })
      spies.reopenThread.mockRejectedValueOnce(new Error('netwerkfout'))

      await wrapper.get('.comment-item__footer nldd-button[text="Heropen"]').trigger('click')
      await nextTick()

      expect(spies.reopenThread).toHaveBeenCalledWith('a')
      expect(footerTexts(wrapper)).toEqual(['Heropen'])
    })
  })

  describe('reply flow', () => {
    it('opens the reply form, submits a reply, then closes it', async () => {
      const { wrapper, spies } = mountCard({ role: 'editor', threads: [thread({ id: 'a' })] })

      const replyForm = await openReply(wrapper)
      const field = replyForm.get('nldd-multi-line-text-field')
      expect(field.attributes('accessible-label')).toBe('Reactie schrijven')
      await setFieldValue(field, 'Mijn reactie')

      await replyForm.get('nldd-button[appearance="primary"]').trigger('click')
      expect(spies.createReply).toHaveBeenCalledWith('a', '1.1', 'Mijn reactie')
      await nextTick()
      expect(wrapper.find('.comment-reply-form').exists()).toBe(false)
    })

    it('does not submit a reply when the body is empty (only whitespace)', async () => {
      const { wrapper, spies } = mountCard({ role: 'editor', threads: [thread({ id: 'a' })] })

      const replyForm = await openReply(wrapper)
      await setFieldValue(replyForm.get('nldd-multi-line-text-field'), '   ')
      await replyForm.get('nldd-button[appearance="primary"]').trigger('click')
      expect(spies.createReply).not.toHaveBeenCalled()
    })

    it('keeps the reply text when posting the reply fails', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'root' })] })
      spies.createReply.mockRejectedValueOnce(new Error('netwerkfout'))

      const replyForm = await openReply(wrapper)
      await setFieldValue(replyForm.get('nldd-multi-line-text-field'), 'Mijn reactie')
      await replyForm.get('nldd-button[appearance="primary"]').trigger('click')
      await nextTick()

      expect(wrapper.find('.comment-reply-form').exists()).toBe(true)
      expect(wrapper.get('.comment-reply-form nldd-multi-line-text-field').attributes('value'))
        .toBe('Mijn reactie')
    })

    it('cancels the reply form via the cancel button', async () => {
      const { wrapper } = mountCard({ role: 'editor', threads: [thread({ id: 'a' })] })

      await openReply(wrapper)
      const cancel = wrapper.get('.comment-reply-form nldd-button[text="Annuleer"]')
      // The way out at the far end of the row, away from "Reageer".
      expect(cancel.attributes('appearance')).toBe('accent-transparent')
      const row = cancel.element.parentElement!
      expect(row.localName).toBe('nldd-container')
      expect(row.getAttribute('layout')).toBe('row')
      expect(Array.from(row.children).map((c) => c.getAttribute('text') ?? c.localName))
        .toEqual(['Reageer', 'nldd-spacer', 'Annuleer'])
      await cancel.trigger('click')
      await nextTick()
      expect(wrapper.find('.comment-reply-form').exists()).toBe(false)
    })

    it('submits a reply via meta+enter keydown', async () => {
      const { wrapper, spies } = mountCard({ role: 'editor', threads: [thread({ id: 'a' })] })

      const field = (await openReply(wrapper)).get('nldd-multi-line-text-field')
      await setFieldValue(field, 'Via toetsenbord')
      await field.trigger('keydown.enter.meta')
      expect(spies.createReply).toHaveBeenCalledWith('a', '1.1', 'Via toetsenbord')
    })

    it('cancels the reply form via the escape key, without closing the card', async () => {
      const { wrapper } = mountCard({ role: 'editor', threads: [thread({ id: 'a' })] })

      const field = (await openReply(wrapper)).get('nldd-multi-line-text-field')
      await field.trigger('keydown.escape')
      await nextTick()
      expect(wrapper.find('.comment-reply-form').exists()).toBe(false)
      expect(wrapper.emitted('close')).toBeUndefined()
    })

    it('starts each reply with an empty field', async () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a' }), thread({ id: 'b' })] })

      const first = await openReply(wrapper)
      await setFieldValue(first.get('nldd-multi-line-text-field'), 'Voor de eerste')

      // The first thread's footer makes way for its reply form.
      await wrapper.get('.comment-item__footer nldd-button[text="Reageren"]').trigger('click')
      await nextTick()

      const forms = wrapper.findAll('.comment-reply-form')
      expect(forms).toHaveLength(1)
      expect(forms[0].get('nldd-multi-line-text-field').attributes('value')).toBe('')
    })
  })

  describe('new comment flow', () => {
    it('submits a new comment via the Plaats button', async () => {
      const { wrapper, spies } = mountCard({ fieldId: '2.3' })

      const inline = wrapper.get('.comment-inline-form')
      expect(inline.element.localName).toBe('nldd-container')
      const field = inline.get('nldd-multi-line-text-field')
      expect(field.attributes('accessible-label')).toBe('Nieuwe opmerking schrijven')
      await setFieldValue(field, '  Een nieuwe opmerking ')

      const submit = inline.get('nldd-button[appearance="primary"]')
      expect(submit.attributes('text')).toBe('Plaats')
      expect(submit.attributes('disabled')).toBeUndefined()
      await submit.trigger('click')
      expect(spies.createComment).toHaveBeenCalledWith('2.3', 'Een nieuwe opmerking')
      await nextTick()
      expect(field.attributes('value')).toBe('')
    })

    it('keeps what you typed when placing the comment fails', async () => {
      const { wrapper, spies } = mountCard()
      spies.createComment.mockRejectedValueOnce(new Error('netwerkfout'))

      const inline = wrapper.get('.comment-inline-form')
      const field = inline.get('nldd-multi-line-text-field')
      await setFieldValue(field, 'Kostbare tekst')
      await inline.get('nldd-button[appearance="primary"]').trigger('click')
      await nextTick()

      expect(field.attributes('value')).toBe('Kostbare tekst')
    })

    it('disables the Plaats button while the body is empty', async () => {
      const { wrapper, spies } = mountCard()

      const submit = wrapper.get('.comment-inline-form nldd-button[appearance="primary"]')
      expect(submit.attributes('disabled')).toBeDefined()

      await submit.trigger('click')
      expect(spies.createComment).not.toHaveBeenCalled()
    })

    it('submits a new comment via meta+enter keydown', async () => {
      const { wrapper, spies } = mountCard()

      const field = wrapper.get('.comment-inline-form nldd-multi-line-text-field')
      await setFieldValue(field, 'Toetsenbord opmerking')
      await field.trigger('keydown.enter.meta')
      expect(spies.createComment).toHaveBeenCalledWith('1.1', 'Toetsenbord opmerking')
    })

    it('offers no "Annuleer": Escape in the field closes the card', async () => {
      const { wrapper } = mountCard()

      const inline = wrapper.get('.comment-inline-form')
      expect(inline.findAll('nldd-button').map((b) => b.attributes('text'))).toEqual(['Plaats'])
      expect(inline.find('nldd-spacer').exists()).toBe(false)

      const field = inline.get('nldd-multi-line-text-field')
      await setFieldValue(field, 'iets')
      await field.trigger('keydown.escape')
      expect(wrapper.emitted('close')).toHaveLength(1)
    })

    it('falls back to the host value when the input event carries no detail', async () => {
      const { wrapper, spies } = mountCard()

      const field = wrapper.get('.comment-inline-form nldd-multi-line-text-field')
      const host = field.element as HTMLElement & { value?: string }
      host.value = 'Zonder detail'
      host.dispatchEvent(new Event('input'))
      await nextTick()

      await wrapper.get('.comment-inline-form nldd-button[appearance="primary"]').trigger('click')
      expect(spies.createComment).toHaveBeenCalledWith('1.1', 'Zonder detail')
    })
  })

  describe('edit flow (own comment)', () => {
    it('starts editing from the menu and submits the edit', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a', body: 'origineel' })] })
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      // The body is plain text: editing starts from the menu, not from a click on it.
      const body = wrapper.get('.comment-item__body')
      expect(body.attributes('role')).toBeUndefined()
      expect(body.attributes('tabindex')).toBeUndefined()
      await body.trigger('click')
      await nextTick()
      expect(wrapper.find('.comment-item__edit').exists()).toBe(false)

      await selectMenuItem(wrapper, 'Bewerk')

      const editBox = wrapper.get('nldd-container.comment-item__edit')
      const field = editBox.get('nldd-multi-line-text-field')
      expect(field.attributes('value')).toBe('origineel')
      expect(field.attributes('accessible-label')).toBe('Opmerking bewerken')
      expect(focus.mock.contexts).toContain(field.element)
      // The form replaces the body, the menu and the thread footer.
      expect(wrapper.find('.comment-item__body').exists()).toBe(false)
      expect(wrapper.find('.comment-item nldd-icon-button').exists()).toBe(false)
      expect(wrapper.find('.comment-item__footer').exists()).toBe(false)
      await setFieldValue(field, ' aangepast ')

      const save = editBox.get('nldd-button[appearance="primary"]')
      expect(save.attributes('text')).toBe('Opslaan')
      await save.trigger('click')
      expect(spies.updateComment).toHaveBeenCalledWith('a', 'aangepast')
      await nextTick()
      expect(wrapper.find('.comment-item__edit').exists()).toBe(false)
    })

    it('stays in edit mode with your text when saving the edit fails', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a', body: 'origineel' })] })

      await selectMenuItem(wrapper, 'Bewerk')
      spies.updateComment.mockRejectedValueOnce(new Error('netwerkfout'))

      const editBox = wrapper.get('.comment-item__edit')
      await setFieldValue(editBox.get('nldd-multi-line-text-field'), 'aangepast')
      await editBox.get('nldd-button[appearance="primary"]').trigger('click')
      await nextTick()

      expect(wrapper.find('.comment-item__edit').exists()).toBe(true)
      expect(wrapper.get('.comment-item__edit nldd-multi-line-text-field').attributes('value'))
        .toBe('aangepast')
    })

    it('does not submit the edit when the body is empty', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a', body: 'origineel' })] })

      await selectMenuItem(wrapper, 'Bewerk')

      const editBox = wrapper.get('.comment-item__edit')
      await setFieldValue(editBox.get('nldd-multi-line-text-field'), '   ')
      await editBox.get('nldd-button[appearance="primary"]').trigger('click')
      expect(spies.updateComment).not.toHaveBeenCalled()
    })

    it('cancels editing via the Annuleer button', async () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a' })] })

      await selectMenuItem(wrapper, 'Bewerk')

      const cancel = wrapper.get('.comment-item__edit nldd-button[text="Annuleer"]')
      expect(cancel.attributes('appearance')).toBe('accent-transparent')
      expect(cancel.element.parentElement!.getAttribute('layout')).toBe('row')
      expect(cancel.element.previousElementSibling?.localName).toBe('nldd-spacer')
      await cancel.trigger('click')
      await nextTick()
      expect(wrapper.find('.comment-item__edit').exists()).toBe(false)
    })

    it('submits the edit via meta+enter and cancels via escape', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a', body: 'origineel' })] })

      await selectMenuItem(wrapper, 'Bewerk')

      const field = wrapper.get('.comment-item__edit nldd-multi-line-text-field')
      await setFieldValue(field, 'via meta enter')
      await field.trigger('keydown.enter.meta')
      expect(spies.updateComment).toHaveBeenCalledWith('a', 'via meta enter')

      await nextTick()
      await selectMenuItem(wrapper, 'Bewerk')
      await wrapper.get('.comment-item__edit nldd-multi-line-text-field').trigger('keydown.escape')
      await nextTick()
      expect(wrapper.find('.comment-item__edit').exists()).toBe(false)
      // Escape cancels the edit; it does not travel on to close the card.
      expect(wrapper.emitted('close')).toBeUndefined()
    })

    it('does not allow editing a foreign comment (no "Bewerk" in its menu)', () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a', authorId: 'someone-else' })] })

      // An owner may still delete it, so the menu is there with that one item.
      expect(wrapper.findAll('.comment-item nldd-menu-item').map((i) => i.attributes('text')))
        .toEqual(['Verwijder'])
    })

    it('has nothing to save while no comment is being edited', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a' })] })
      const setup = (wrapper.vm.$ as unknown as { setupState: { submitEdit: () => Promise<void> } }).setupState

      await setup.submitEdit()

      expect(spies.updateComment).not.toHaveBeenCalled()
    })
  })

  describe('replies rendering & deletion', () => {
    it('renders replies and allows deleting an own reply', async () => {
      const { wrapper, spies } = mountCard({
        role: 'editor',
        threads: [thread({ id: 'root', replies: [reply('r1', 'user-1', 'Sam')] })],
      })

      const replies = wrapper.findAll('.comment-item--reply')
      expect(replies).toHaveLength(1)
      expect(replies[0].text()).toContain('reactie r1')

      // A reply has no footer; its actions are in its own menu.
      expect(replies[0].find('.comment-item__footer').exists()).toBe(false)
      expect(replies[0].get('nldd-icon-button').attributes('accessible-label'))
        .toBe('Meer acties voor de reactie van Sam')
      expect(replies[0].findAll('nldd-menu-item').map((i) => i.attributes('text')))
        .toEqual(['Bewerk', 'Verwijder'])

      await confirmDelete(replies[0], wrapper)
      expect(spies.deleteComment).toHaveBeenCalledWith('r1')
    })

    it('edits a reply from its menu', async () => {
      const { wrapper, spies } = mountCard({
        role: 'editor',
        threads: [thread({ id: 'root', replies: [reply('r1', 'user-1', 'Sam')] })],
      })

      await selectMenuItem(wrapper.get('.comment-item--reply'), 'Bewerk')

      const editBox = wrapper.get('.comment-item--reply .comment-item__edit')
      expect(editBox.get('nldd-multi-line-text-field').attributes('accessible-label'))
        .toBe('Reactie bewerken')
      // Editing a reply leaves the footer of its thread in place.
      expect(wrapper.find('.comment-item__footer').exists()).toBe(true)
      await setFieldValue(editBox.get('nldd-multi-line-text-field'), 'reactie aangepast')
      await editBox.get('nldd-button[appearance="primary"]').trigger('click')
      expect(spies.updateComment).toHaveBeenCalledWith('r1', 'reactie aangepast')
    })

    it('lets someone who can no longer comment delete, not edit, their own reply', () => {
      const { wrapper } = mountCard({
        role: 'viewer',
        threads: [thread({ id: 'root', replies: [
          reply('r1', 'user-1', 'Sam'), reply('r2', 'other-user', 'Iemand'),
        ], resolvedAt: RESOLVED })],
      })

      const [own, foreign] = wrapper.findAll('.comment-item--reply')
      expect(own.find('.comment-item__footer').exists()).toBe(false)
      // The same as for their own comment: taking back what you said stays possible.
      expect(own.findAll('nldd-menu-item').map(i => i.attributes('text'))).toEqual(['Verwijder'])
      expect(foreign.find('nldd-icon-button').exists()).toBe(false)
    })

    it('does not allow editing a foreign reply', () => {
      const { wrapper } = mountCard({
        role: 'editor',
        threads: [thread({ id: 'root', replies: [reply('r1', 'other-user', 'Iemand')] })],
      })

      const replyItem = wrapper.get('.comment-item--reply')
      expect(menuItem(replyItem, 'Bewerk')).toBeUndefined()
      expect(replyItem.find('nldd-icon-button').exists()).toBe(false)
    })

    it('lets an owner delete a foreign reply but not edit it', async () => {
      const { wrapper, spies } = mountCard({
        threads: [thread({ id: 'root', replies: [reply('r1', 'other-user', 'Iemand')] })],
      })

      const replyItem = wrapper.get('.comment-item--reply')
      expect(replyItem.findAll('nldd-menu-item').map((i) => i.attributes('text')))
        .toEqual(['Verwijder'])

      await confirmDelete(replyItem, wrapper)
      expect(spies.deleteComment).toHaveBeenCalledWith('r1')
    })
  })

  describe('quotes', () => {
    const anchor = { start: 4, end: 16, quote: 'bewaartermijn' }

    async function place(wrapper: Card, body: string) {
      const inline = wrapper.get('.comment-inline-form')
      await setFieldValue(inline.get('nldd-multi-line-text-field'), body)
      await inline.get('nldd-button[appearance="primary"]').trigger('click')
      await nextTick()
    }

    it('shows the text a comment points at above it', () => {
      commentAnchors.value = { a: anchor }
      const { wrapper } = mountCard({ threads: [thread({ id: 'a' }), thread({ id: 'b' })] })

      const quotes = wrapper.findAll('.comment-thread__quote')
      expect(quotes).toHaveLength(1)
      expect(quotes[0].text()).toBe('“bewaartermijn”')
      expect(wrapper.findAll('.comment-thread')[0].find('.comment-thread__quote').exists()).toBe(true)
    })

    it('shows the selection a new comment will point at in its form', () => {
      pendingAnchor.value = { fieldId: '1.1', anchor }
      const { wrapper } = mountCard()

      expect(wrapper.get('.comment-inline-form nldd-text').text()).toBe('“bewaartermijn”')
    })

    it('leaves a selection in another field out of the form', () => {
      pendingAnchor.value = { fieldId: '1.2', anchor }
      const { wrapper } = mountCard()

      expect(wrapper.find('.comment-inline-form nldd-text').exists()).toBe(false)
    })

    it('stores the pending selection under the id of the created comment', async () => {
      pendingAnchor.value = { fieldId: '1.1', anchor }
      const { wrapper, spies } = mountCard()
      spies.createComment.mockResolvedValueOnce(thread({ id: 'nieuw' }))

      await place(wrapper, 'Hoe lang is dat?')

      expect(commentAnchors.value).toEqual({ nieuw: anchor })
      expect(JSON.parse(localStorage.getItem('comment-anchors')!)).toEqual({ nieuw: anchor })
      expect(pendingAnchor.value).toBeNull()
      expect(wrapper.get('.comment-inline-form nldd-multi-line-text-field').attributes('value')).toBe('')
    })

    it('stores nothing for a comment placed without a selection', async () => {
      const { wrapper, spies } = mountCard()
      spies.createComment.mockResolvedValueOnce(thread({ id: 'nieuw' }))

      await place(wrapper, 'Zonder citaat')

      expect(commentAnchors.value).toEqual({})
    })

    it('does not tie a selection in another field to this comment', async () => {
      pendingAnchor.value = { fieldId: '1.2', anchor }
      const { wrapper, spies } = mountCard()
      spies.createComment.mockResolvedValueOnce(thread({ id: 'nieuw' }))

      await place(wrapper, 'Bij een andere vraag')

      expect(commentAnchors.value).toEqual({})
    })

    it('stores nothing when the store hands back no comment', async () => {
      pendingAnchor.value = { fieldId: '1.1', anchor }
      const { wrapper } = mountCard()

      await place(wrapper, 'Geen antwoord terug')

      expect(commentAnchors.value).toEqual({})
      expect(pendingAnchor.value).toBeNull()
    })

    it('keeps the selection when placing the comment fails', async () => {
      pendingAnchor.value = { fieldId: '1.1', anchor }
      const { wrapper, spies } = mountCard()
      spies.createComment.mockRejectedValueOnce(new Error('netwerkfout'))

      await place(wrapper, 'Kostbare tekst')

      expect(commentAnchors.value).toEqual({})
      expect(pendingAnchor.value).toEqual({ fieldId: '1.1', anchor })
      expect(wrapper.get('.comment-inline-form nldd-text').text()).toBe('“bewaartermijn”')
    })
  })

  describe('a draft outlives the card', () => {
    it('brings back a half-written comment and the text it points at', async () => {
      const anchor = { start: 0, end: 5, quote: 'tekst' }
      pendingAnchor.value = { fieldId: '1.1', anchor }
      const first = mountCard()
      await setFieldValue(first.wrapper.get('.comment-inline-form nldd-multi-line-text-field'), 'Half af')
      first.wrapper.unmount()
      pendingAnchor.value = null

      const { wrapper } = mountCard()

      expect(wrapper.get('.comment-inline-form nldd-multi-line-text-field').attributes('value')).toBe('Half af')
      expect(wrapper.get('.comment-inline-form nldd-text').text()).toBe('“tekst”')
    })

    it('takes a fresh selection over the one the draft was started on', async () => {
      pendingAnchor.value = { fieldId: '1.1', anchor: { start: 0, end: 3, quote: 'oud' } }
      const first = mountCard()
      await setFieldValue(first.wrapper.get('.comment-inline-form nldd-multi-line-text-field'), 'Half af')
      first.wrapper.unmount()
      pendingAnchor.value = { fieldId: '1.1', anchor: { start: 4, end: 8, quote: 'nieuw' } }

      const { wrapper } = mountCard()

      expect(wrapper.get('.comment-inline-form nldd-text').text()).toBe('“nieuw”')
    })

    it('brings back an open reply and an open edit', async () => {
      const threads = [thread({ id: 'a' }), thread({ id: 'b' })]
      const first = mountCard({ threads })
      const replyForm = await openReply(first.wrapper)
      await setFieldValue(replyForm.get('nldd-multi-line-text-field'), 'Mijn reactie')
      first.wrapper.unmount()
      expect(mountCard({ threads }).wrapper.get('.comment-reply-form nldd-multi-line-text-field')
        .attributes('value')).toBe('Mijn reactie')

      const third = mountCard({ threads })
      await selectMenuItem(third.wrapper.findAll('.comment-thread')[1], 'Bewerk')
      third.wrapper.unmount()
      expect(mountCard({ threads }).wrapper.find('.comment-item__edit').exists()).toBe(true)
    })

    it('keeps nothing of a card that was left empty, or of another question', async () => {
      const first = mountCard()
      await setFieldValue(first.wrapper.get('.comment-inline-form nldd-multi-line-text-field'), '   ')
      first.wrapper.unmount()
      const other = mountCard({ fieldId: '1.2' })
      await setFieldValue(other.wrapper.get('.comment-inline-form nldd-multi-line-text-field'), 'Elders')
      other.wrapper.unmount()

      expect(mountCard().wrapper.get('.comment-inline-form nldd-multi-line-text-field').attributes('value')).toBe('')
    })
  })

  describe('deleting asks first', () => {
    function stubDialog(wrapper: Card) {
      const host = deleteDialog(wrapper).element as HTMLElement & { show?: () => void; hide?: () => void }
      host.show = vi.fn()
      host.hide = vi.fn()
      return host
    }

    it('opens an alert dialog with the safe way out first and deletes nothing yet', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a' })] })
      const dialog = stubDialog(wrapper)

      await selectMenuItem(wrapper, 'Verwijder')

      expect(dialog.show).toHaveBeenCalled()
      expect(spies.deleteComment).not.toHaveBeenCalled()
      const modal = deleteDialog(wrapper)
      expect(modal.attributes('variant')).toBe('alert')
      expect(modal.attributes('text')).toBe('Weet je zeker dat je deze opmerking wilt verwijderen?')
      expect(modal.attributes('supporting-text')).toBe('Dit kun je niet ongedaan maken.')
      expect(modal.findAll('nldd-button').map((b) => [b.attributes('text'), b.attributes('appearance')]))
        .toEqual([['Annuleer', 'primary'], ['Verwijder opmerking', 'destructive']])
    })

    it('says that the replies go too', async () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a', replies: [reply('r1')] })] })

      await selectMenuItem(wrapper.get('.comment-item:not(.comment-item--reply)'), 'Verwijder')

      expect(deleteDialog(wrapper).attributes('supporting-text'))
        .toBe('De reacties eronder worden ook verwijderd. Dit kun je niet ongedaan maken.')
    })

    it('names a reply as a reply', async () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a', replies: [reply('r1', 'user-1', 'Sam')] })] })

      await selectMenuItem(wrapper.get('.comment-item--reply'), 'Verwijder')

      expect(deleteDialog(wrapper).attributes('text')).toBe('Weet je zeker dat je deze reactie wilt verwijderen?')
      expect(deleteDialog(wrapper).get('nldd-button[appearance="destructive"]').attributes('text'))
        .toBe('Verwijder reactie')
    })

    it('keeps the comment on "Annuleer" and returns focus to its menu once the dialog has closed', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a' })] })
      const dialog = stubDialog(wrapper)
      await selectMenuItem(wrapper, 'Verwijder')
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await deleteDialog(wrapper).get('nldd-button[text="Annuleer"]').trigger('click')
      expect(dialog.hide).toHaveBeenCalled()
      expect(focus).not.toHaveBeenCalled()
      dialog.dispatchEvent(new Event('close'))
      await flushPromises()

      expect(spies.deleteComment).not.toHaveBeenCalled()
      expect(focus.mock.contexts).toContain(wrapper.get('.comment-item nldd-icon-button').element)
    })

    it('takes Escape for "Annuleer" while the dialog is open, so the card stays', async () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a' })] })
      const dialog = stubDialog(wrapper)
      await selectMenuItem(wrapper, 'Verwijder')

      const other = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
      window.dispatchEvent(other)
      expect(other.defaultPrevented).toBe(false)

      const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
      window.dispatchEvent(escape)
      expect(escape.defaultPrevented).toBe(true)
      expect(dialog.hide).toHaveBeenCalledTimes(1)

      dialog.dispatchEvent(new Event('close'))
      const after = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
      window.dispatchEvent(after)
      expect(after.defaultPrevented).toBe(false)
    })

    it('keeps Tab from the card while the dialog is open, so the card stays', async () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a' })] })
      const dialog = stubDialog(wrapper)
      await selectMenuItem(wrapper, 'Verwijder')
      const cardHears = vi.fn()
      wrapper.element.parentElement!.addEventListener('keydown', cardHears)

      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      deleteDialog(wrapper).element.dispatchEvent(tab)
      // The browser still moves the focus: inside a modal dialog it stays there.
      expect(tab.defaultPrevented).toBe(false)
      expect(cardHears).not.toHaveBeenCalled()
      expect(dialog.hide).not.toHaveBeenCalled()

      dialog.dispatchEvent(new Event('close'))
      deleteDialog(wrapper).element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
      expect(cardHears).toHaveBeenCalledTimes(1)
    })

    it('forgets the text a deleted comment pointed at', async () => {
      const anchor = { start: 0, end: 5, quote: 'tekst' }
      commentAnchors.value = { a: anchor, b: anchor }
      const { wrapper, store, spies } = mountCard({ threads: [thread({ id: 'a' }), thread({ id: 'b' })] })
      removeOnDelete(store, spies.deleteComment)

      await confirmDelete(wrapper.get('.comment-thread'), wrapper)

      expect(commentAnchors.value).toEqual({ b: anchor })
    })

    it('reports a second deletion as well, though the message is the same', async () => {
      const { wrapper, store, spies } = mountCard({ threads: [thread({ id: 'a' }), thread({ id: 'b' })] })
      removeOnDelete(store, spies.deleteComment)
      await confirmDelete(wrapper.get('.comment-thread'), wrapper)
      const texts: string[] = []
      new MutationObserver(() => texts.push(statusLine(wrapper).text()))
        .observe(statusLine(wrapper).element, { childList: true, subtree: true, characterData: true })

      await confirmDelete(wrapper.get('.comment-thread'), wrapper)

      expect(texts).toEqual(['', 'Opmerking verwijderd'])
    })

    it('deletes once, however often the button is pressed', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a' })] })
      await selectMenuItem(wrapper, 'Verwijder')
      const destructive = deleteDialog(wrapper).get('nldd-button[appearance="destructive"]')

      await destructive.trigger('click')
      await destructive.trigger('click')
      await flushPromises()

      expect(spies.deleteComment).toHaveBeenCalledTimes(1)
    })

    it('does nothing when there is nothing to delete', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a' })] })
      await deleteDialog(wrapper).get('nldd-button[appearance="destructive"]').trigger('click')
      deleteDialog(wrapper).element.dispatchEvent(new Event('close'))
      expect(spies.deleteComment).not.toHaveBeenCalled()
    })

    // The store takes a deleted comment out of its list; the spies stand in for that.
    function removeOnDelete(store: ReturnType<typeof useCollaborationStore>, spy: ReturnType<typeof vi.fn>) {
      spy.mockImplementation(async (id: string) => {
        store.threads = store.threads
          .filter((t) => t.id !== id)
          .map((t) => ({ ...t, replies: t.replies.filter((r) => r.id !== id) }))
      })
    }

    it('moves focus to the next thread and reports the deletion', async () => {
      const { wrapper, store, spies } = mountCard({ threads: [thread({ id: 'a' }), thread({ id: 'b' })] })
      removeOnDelete(store, spies.deleteComment)
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await confirmDelete(wrapper.get('.comment-thread'), wrapper)

      const next = wrapper.get('.comment-thread[data-thread-id="b"] nldd-icon-button').element
      expect(focus.mock.contexts).toContain(next)
      expect(statusLine(wrapper).attributes('role')).toBe('status')
      expect(statusLine(wrapper).text()).toBe('Opmerking verwijderd')
    })

    it('moves focus to the thread above when the last one goes', async () => {
      const { wrapper, store, spies } = mountCard({ threads: [thread({ id: 'a' }), thread({ id: 'b' })] })
      removeOnDelete(store, spies.deleteComment)
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await confirmDelete(wrapper.findAll('.comment-thread')[1], wrapper)

      expect(focus.mock.contexts)
        .toContain(wrapper.get('.comment-thread[data-thread-id="a"] nldd-icon-button').element)
    })

    it('moves focus to the new-comment field when no thread is left', async () => {
      const { wrapper, store, spies } = mountCard({ threads: [thread({ id: 'a' })] })
      removeOnDelete(store, spies.deleteComment)
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await confirmDelete(wrapper, wrapper)

      expect(focus.mock.contexts)
        .toContain(wrapper.get('.comment-inline-form nldd-multi-line-text-field').element)
    })

    it('waits for the dialog to close when the deletion is quicker', async () => {
      const { wrapper, store, spies } = mountCard({ threads: [thread({ id: 'a', replies: [reply('r1', 'user-1', 'Sam')] })] })
      removeOnDelete(store, spies.deleteComment)
      await selectMenuItem(wrapper.get('.comment-item--reply'), 'Verwijder')
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await deleteDialog(wrapper).get('nldd-button[appearance="destructive"]').trigger('click')
      await flushPromises()
      expect(focus).not.toHaveBeenCalled()
      expect(statusLine(wrapper).text()).toBe('Reactie verwijderd')

      deleteDialog(wrapper).element.dispatchEvent(new Event('close'))
      await flushPromises()
      // A deleted reply leaves its thread: focus stays in that thread.
      expect(focus.mock.contexts)
        .toContain(wrapper.get('.comment-thread[data-thread-id="a"] nldd-icon-button').element)
    })

    it('returns focus to the menu when deleting fails', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a' })] })
      spies.deleteComment.mockRejectedValueOnce(new Error('netwerkfout'))
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await confirmDelete(wrapper, wrapper)

      expect(focus.mock.contexts).toContain(wrapper.get('.comment-item nldd-icon-button').element)
      expect(statusLine(wrapper).text()).toBe('')
    })
  })

  describe('focus follows what you do', () => {
    it('moves into the reply field and back to "Reageren" on cancel', async () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a' })] })
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      const form = await openReply(wrapper)
      expect(focus.mock.contexts).toContain(form.get('nldd-multi-line-text-field').element)

      await form.get('nldd-button[text="Annuleer"]').trigger('click')
      await nextTick()
      expect(focus.mock.contexts).toContain(wrapper.get('.comment-thread__reply').element)
    })

    it('returns to "Reageren" after a reply is placed', async () => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a' })] })
      const form = await openReply(wrapper)
      await setFieldValue(form.get('nldd-multi-line-text-field'), 'Eens')
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await form.get('nldd-button[text="Reageer"]').trigger('click')
      await flushPromises()

      expect(focus.mock.contexts).toContain(wrapper.get('.comment-thread__reply').element)
    })

    it('falls back to the new-comment field when the thread is gone after the reply', async () => {
      const { wrapper, store } = mountCard({ threads: [thread({ id: 'a' })] })
      const form = await openReply(wrapper)
      // A colleague resolves the thread while the reply is being written.
      store.threads = [thread({ id: 'a', resolvedAt: RESOLVED })]
      await nextTick()
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await form.get('nldd-multi-line-text-field').trigger('keydown.escape')
      await flushPromises()

      expect(wrapper.find('.comment-thread').exists()).toBe(false)
      expect(focus.mock.contexts)
        .toContain(wrapper.get('.comment-inline-form nldd-multi-line-text-field').element)
    })

    it('falls back to the new-comment field when the thread is left with no control', async () => {
      const { wrapper, store } = mountCard({
        role: 'commenter',
        threads: [thread({ id: 'a', authorId: 'someone-else' }), thread({ id: 'b', resolvedAt: RESOLVED })],
      })
      await toggleResolved(wrapper, true)
      const form = await openReply(wrapper)
      store.threads = [thread({ id: 'a', authorId: 'someone-else', resolvedAt: RESOLVED }), store.threads[1]]
      await nextTick()
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await form.get('nldd-multi-line-text-field').trigger('keydown.escape')
      await flushPromises()

      // Still in view, but a commenter can neither reopen nor act on someone else's comment.
      expect(wrapper.find('.comment-thread[data-thread-id="a"] nldd-button').exists()).toBe(false)
      expect(focus.mock.contexts)
        .toContain(wrapper.get('.comment-inline-form nldd-multi-line-text-field').element)
    })

    it.each([
      ['saving', 'Opslaan'],
      ['cancelling', 'Annuleer'],
    ])('returns to the message menu after %s an edit', async (_name, buttonText) => {
      const { wrapper } = mountCard({ threads: [thread({ id: 'a', body: 'origineel' })] })
      await selectMenuItem(wrapper, 'Bewerk')
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await wrapper.get(`.comment-item__edit nldd-button[text="${buttonText}"]`).trigger('click')
      await flushPromises()

      expect(focus.mock.contexts).toContain(wrapper.get('.comment-item nldd-icon-button').element)
    })

    it('resolving moves focus to the thread that takes its place and says so', async () => {
      const { wrapper, store, spies } = mountCard({ threads: [thread({ id: 'a' }), thread({ id: 'b' })] })
      spies.resolveThread.mockImplementation(async (id: string) => {
        store.threads = store.threads.map((t) => t.id === id ? { ...t, resolvedAt: RESOLVED } : t)
      })
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await wrapper.get('.comment-thread__resolve').trigger('click')
      await flushPromises()

      expect(wrapper.find('.comment-thread[data-thread-id="a"]').exists()).toBe(false)
      expect(focus.mock.contexts)
        .toContain(wrapper.get('.comment-thread[data-thread-id="b"] nldd-icon-button').element)
      expect(statusLine(wrapper).text()).toBe('Opmerking opgelost')
    })

    it('resolving with resolved comments in view moves focus to "Heropen"', async () => {
      const { wrapper, store, spies } = mountCard({
        threads: [thread({ id: 'a' }), thread({ id: 'b', resolvedAt: RESOLVED })],
      })
      await toggleResolved(wrapper, true)
      spies.resolveThread.mockImplementation(async (id: string) => {
        store.threads = store.threads.map((t) => t.id === id ? { ...t, resolvedAt: RESOLVED } : t)
      })
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await wrapper.get('.comment-thread[data-thread-id="a"] .comment-thread__resolve').trigger('click')
      await flushPromises()

      expect(focus.mock.contexts)
        .toContain(wrapper.get('.comment-thread[data-thread-id="a"] .comment-thread__reopen').element)
    })

    it('moves no focus when the card has closed before the action finished', async () => {
      const { wrapper, spies } = mountCard({ threads: [thread({ id: 'a' })] })
      let finish!: () => void
      spies.resolveThread.mockReturnValueOnce(new Promise<void>((r) => { finish = r }) as never)
      await wrapper.get('.comment-thread__resolve').trigger('click')
      wrapper.unmount()
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      finish()
      await flushPromises()

      expect(focus).not.toHaveBeenCalled()
    })

    it('reopening moves focus to "Los op" and says so', async () => {
      const { wrapper, store, spies } = mountCard({ threads: [thread({ id: 'a', resolvedAt: RESOLVED })] })
      spies.reopenThread.mockImplementation(async (id: string) => {
        store.threads = store.threads.map((t) => t.id === id ? { ...t, resolvedAt: null } : t)
      })
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')

      await wrapper.get('.comment-thread__reopen').trigger('click')
      await flushPromises()

      expect(focus.mock.contexts).toContain(wrapper.get('.comment-thread__resolve').element)
      expect(statusLine(wrapper).text()).toBe('Opmerking heropend')
    })
  })
})
