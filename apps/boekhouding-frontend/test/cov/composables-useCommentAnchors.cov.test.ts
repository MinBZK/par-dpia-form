/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { defineComponent, h, ref, nextTick, type Ref } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'

// The try-out is off by default; these tests are about what it does when on.
vi.hoisted(() => { vi.stubEnv('VITE_COMMENT_ANCHORS', 'true') })

// Stub the API module so importing the collaboration store never makes real requests.
vi.mock('../../src/api', () => ({
  commentsApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), resolve: vi.fn(), reopen: vi.fn() },
  syncApi: { get: vi.fn() },
  SessionExpiredError: class SessionExpiredError extends Error {},
}))

import {
  commentAnchors,
  pendingAnchor,
  removeCommentAnchor,
  setCommentAnchor,
  useCommentAnchors,
  type CommentAnchor,
} from '../../src/composables/useCommentAnchors'
import { useCollaborationStore } from '../../src/stores/collaboration'
import type { CommentThread } from '../../src/api'

const STORAGE_KEY = 'comment-anchors'

type Annotation = CommentAnchor & { id: string }

type EditorElement = HTMLElement & {
  annotations?: Annotation[]
  getAnnotations?: () => Array<Partial<Annotation>>
  getSelection?: () => { start: number; end: number; quote: string; empty: boolean }
}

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

function anchor(quote: string, start = 0): CommentAnchor {
  return { start, end: start + quote.length, quote }
}

// An editor as FormField renders it: the input-id follows the convention of
// the label id, `field-<taskId>-<fieldId>`.
function makeEditor(inputId: string | null): EditorElement {
  const editor = document.createElement('nldd-rich-text-editor') as EditorElement
  if (inputId !== null) editor.setAttribute('input-id', inputId)
  return editor
}

function makeContainer(...editors: HTMLElement[]): HTMLElement {
  const container = document.createElement('div')
  container.append(...editors)
  document.body.appendChild(container)
  return container
}

// Runs the composable inside a real component setup so onUnmounted and watchers fire.
function mountHarness(container: HTMLElement | null) {
  const containerRef = ref<HTMLElement | null>(container) as Ref<HTMLElement | null>
  const onAnnotationClick = vi.fn()
  let api: ReturnType<typeof useCommentAnchors> | undefined

  const Host = defineComponent({
    setup() {
      api = useCommentAnchors(containerRef, onAnnotationClick)
      return () => h('div')
    },
  })

  const wrapper: VueWrapper = mount(Host)
  mounted.push(wrapper)
  return { wrapper, containerRef, onAnnotationClick, api: api! }
}

// Watchers run after a tick, a MutationObserver in a microtask, and the sync
// they schedule in the next animation frame.
async function settle(): Promise<void> {
  await nextTick()
  await Promise.resolve()
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
}

const mounted: VueWrapper[] = []

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  commentAnchors.value = {}
  pendingAnchor.value = null
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('useCommentAnchors', () => {
  describe('stored ranges', () => {
    async function freshModule() {
      vi.resetModules()
      return import('../../src/composables/useCommentAnchors')
    }

    it('starts empty when nothing is stored', async () => {
      const fresh = await freshModule()
      expect(fresh.commentAnchors.value).toEqual({})
      expect(fresh.pendingAnchor.value).toBeNull()
    })

    it('starts with the ranges stored in this browser', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ c1: anchor('bewaartermijn', 4) }))
      const fresh = await freshModule()
      expect(fresh.commentAnchors.value).toEqual({ c1: anchor('bewaartermijn', 4) })
    })

    it('starts empty when what is stored cannot be read', async () => {
      localStorage.setItem(STORAGE_KEY, '{geen json')
      const fresh = await freshModule()
      expect(fresh.commentAnchors.value).toEqual({})
    })

    it('switched off, starts empty and clears what a test build stored', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ c1: anchor('bewaartermijn', 4) }))
      vi.stubEnv('VITE_COMMENT_ANCHORS', 'false')
      try {
        const fresh = await freshModule()
        expect(fresh.commentAnchorsEnabled).toBe(false)
        expect(fresh.commentAnchors.value).toEqual({})
        expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
        expect(fresh.useCommentAnchors(ref(null), vi.fn()).selectionIn('1.1')).toBeNull()
      } finally {
        vi.stubEnv('VITE_COMMENT_ANCHORS', 'true')
      }
    })

    it('forgets the range of a removed comment, and leaves the rest', () => {
      commentAnchors.value = { c1: anchor('een'), c2: anchor('twee', 10) }

      removeCommentAnchor('c1')
      removeCommentAnchor('onbekend')

      expect(commentAnchors.value).toEqual({ c2: anchor('twee', 10) })
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual(commentAnchors.value)
    })

    it('adds a range under its comment id and stores it', () => {
      commentAnchors.value = { c1: anchor('een') }

      setCommentAnchor('c2', anchor('twee', 10))

      expect(commentAnchors.value).toEqual({ c1: anchor('een'), c2: anchor('twee', 10) })
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual(commentAnchors.value)
    })

    it('keeps the range for this page when storage is blocked', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('geblokkeerd')
      })

      expect(() => setCommentAnchor('c1', anchor('een'))).not.toThrow()
      expect(commentAnchors.value).toEqual({ c1: anchor('een') })
    })
  })

  describe('marking the text', () => {
    it('hands each editor the ranges of the open comments on its field', async () => {
      const editor = makeEditor('field-dpia-1.1')
      const other = makeEditor('field-dpia-1.2')
      const container = makeContainer(editor, other)
      const store = useCollaborationStore()
      store.threads = [
        thread({ id: 'c1', fieldId: '1.1' }),
        // No range: an ordinary comment on the field.
        thread({ id: 'c2', fieldId: '1.1' }),
        // Resolved: no longer marks the text.
        thread({ id: 'c3', fieldId: '1.1', resolvedAt: '2026-01-02T00:00:00Z' }),
        thread({ id: 'c4', fieldId: '1.2' }),
      ]
      commentAnchors.value = {
        c1: anchor('bewaartermijn', 4),
        c3: anchor('opgelost', 30),
        c4: anchor('elders', 2),
      }

      mountHarness(container)
      await settle()

      expect(editor.hasAttribute('annotatable')).toBe(true)
      expect(editor.annotations).toEqual([{ id: 'c1', ...anchor('bewaartermijn', 4) }])
      expect(other.hasAttribute('annotatable')).toBe(true)
      expect(other.annotations).toEqual([{ id: 'c4', ...anchor('elders', 2) }])
    })

    it('joins a multi-segment field id back together', async () => {
      const editor = makeEditor('field-dpia-2-1-3')
      const container = makeContainer(editor)
      const store = useCollaborationStore()
      store.threads = [thread({ id: 'c1', fieldId: '2-1-3' })]
      commentAnchors.value = { c1: anchor('tekst') }

      mountHarness(container)
      await settle()

      expect(editor.annotations).toEqual([{ id: 'c1', ...anchor('tekst') }])
    })

    it('skips an editor whose input-id carries no field id', async () => {
      const unnamed = makeEditor(null)
      const short = makeEditor('field-los')
      const container = makeContainer(unnamed, short)

      mountHarness(container)
      await settle()

      for (const editor of [unnamed, short]) {
        expect(editor.hasAttribute('annotatable')).toBe(false)
        expect(editor.annotations).toBeUndefined()
      }
    })

    it('leaves an editor without comments untouched, apart from making it annotatable', async () => {
      const editor = makeEditor('field-dpia-1.1')
      const container = makeContainer(editor)

      mountHarness(container)
      await settle()

      expect(editor.hasAttribute('annotatable')).toBe(true)
      expect(editor.annotations).toBeUndefined()
    })

    // The editor compares by identity, and a new array resets its ranges.
    it('hands over a new array only when the set of comments changed', async () => {
      const editor = makeEditor('field-dpia-1.1')
      const container = makeContainer(editor)
      const store = useCollaborationStore()
      store.threads = [thread({ id: 'c1' })]
      commentAnchors.value = { c1: anchor('een') }

      mountHarness(container)
      await settle()
      const first = editor.annotations
      expect(first).toHaveLength(1)

      // Same comment, moved range: the editor already knows where it is.
      commentAnchors.value = { c1: anchor('een', 12) }
      await settle()
      expect(editor.annotations).toBe(first)

      // A different comment in the same number: a new set.
      store.threads = [thread({ id: 'c2' })]
      commentAnchors.value = { c2: anchor('twee') }
      await settle()
      expect(editor.annotations).not.toBe(first)
      expect(editor.annotations).toEqual([{ id: 'c2', ...anchor('twee') }])

      // Resolved: the mark goes.
      store.threads = [thread({ id: 'c2', resolvedAt: '2026-01-02T00:00:00Z' })]
      await settle()
      expect(editor.annotations).toEqual([])
    })

    it('marks the text again when the comments change', async () => {
      const editor = makeEditor('field-dpia-1.1')
      const container = makeContainer(editor)
      const store = useCollaborationStore()
      commentAnchors.value = { c1: anchor('een') }

      mountHarness(container)
      await settle()
      expect(editor.annotations).toBeUndefined()

      store.threads = [thread({ id: 'c1' })]
      await settle()
      expect(editor.annotations).toEqual([{ id: 'c1', ...anchor('een') }])
    })

    it('picks up an editor that appears after mount', async () => {
      const container = makeContainer()
      const store = useCollaborationStore()
      store.threads = [thread({ id: 'c1' })]
      commentAnchors.value = { c1: anchor('een') }

      mountHarness(container)
      await settle()

      const editor = makeEditor('field-dpia-1.1')
      container.appendChild(editor)
      await settle()

      expect(editor.hasAttribute('annotatable')).toBe(true)
      expect(editor.annotations).toEqual([{ id: 'c1', ...anchor('een') }])
    })
  })

  describe('editor events', () => {
    it('reads the ranges back after typing, so a reload puts each mark where the text is', async () => {
      const editor = makeEditor('field-dpia-1.1')
      editor.getAnnotations = () => [
        { id: 'c1', start: 9, end: 12, quote: 'een' },
        // An editor that reports no quote.
        { id: 'c2', start: 20, end: 24 },
      ]
      const container = makeContainer(editor)
      commentAnchors.value = { c1: anchor('een'), c9: anchor('elders') }

      mountHarness(container)
      await settle()
      editor.dispatchEvent(new Event('input'))

      const expected = {
        c1: { start: 9, end: 12, quote: 'een' },
        c2: { start: 20, end: 24, quote: '' },
        c9: anchor('elders'),
      }
      expect(commentAnchors.value).toEqual(expected)
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual(expected)
    })

    it('keeps the ranges as they are for an editor that cannot report them', async () => {
      const editor = makeEditor('field-dpia-1.1')
      const container = makeContainer(editor)
      commentAnchors.value = { c1: anchor('een') }

      mountHarness(container)
      await settle()
      editor.dispatchEvent(new Event('input'))

      expect(commentAnchors.value).toEqual({ c1: anchor('een') })
    })

    it('reports a click on a mark with the field it is in', async () => {
      const editor = makeEditor('field-dpia-1.1')
      const container = makeContainer(editor)

      const { onAnnotationClick } = mountHarness(container)
      await settle()
      editor.dispatchEvent(new CustomEvent('annotation-click'))

      expect(onAnnotationClick).toHaveBeenCalledTimes(1)
      expect(onAnnotationClick).toHaveBeenCalledWith('1.1')
    })

    it('wires an editor once, however often the text is marked', async () => {
      const editor = makeEditor('field-dpia-1.1')
      const container = makeContainer(editor)

      const { onAnnotationClick } = mountHarness(container)
      await settle()
      container.appendChild(document.createElement('span'))
      await settle()
      editor.dispatchEvent(new CustomEvent('annotation-click'))

      expect(onAnnotationClick).toHaveBeenCalledTimes(1)
    })
  })

  describe('selectionIn', () => {
    it('returns the selected text of the editor of a field', () => {
      const editor = makeEditor('field-dpia-1.1')
      editor.getSelection = () => ({ start: 4, end: 17, quote: 'bewaartermijn', empty: false })
      const { api } = mountHarness(makeContainer(makeEditor('field-dpia-1.2'), editor))

      expect(api.selectionIn('1.1')).toEqual({ start: 4, end: 17, quote: 'bewaartermijn' })
    })

    it('returns nothing for a caret without a selection', () => {
      const editor = makeEditor('field-dpia-1.1')
      editor.getSelection = () => ({ start: 4, end: 4, quote: '', empty: true })
      const { api } = mountHarness(makeContainer(editor))

      expect(api.selectionIn('1.1')).toBeNull()
    })

    it('returns nothing for an editor that cannot report a selection', () => {
      const { api } = mountHarness(makeContainer(makeEditor('field-dpia-1.1')))

      expect(api.selectionIn('1.1')).toBeNull()
    })

    it('returns nothing for a field without an editor', () => {
      const { api } = mountHarness(makeContainer(makeEditor('field-dpia-1.1')))

      expect(api.selectionIn('9.9')).toBeNull()
    })

    it('returns nothing while there is no container', () => {
      const { api } = mountHarness(null)

      expect(api.selectionIn('1.1')).toBeNull()
    })
  })

  describe('container ref watcher', () => {
    it('starts observing when the container ref becomes non-null', async () => {
      const { containerRef } = mountHarness(null)
      await settle()

      const editor = makeEditor('field-dpia-1.1')
      containerRef.value = makeContainer(editor)
      await settle()

      expect(editor.hasAttribute('annotatable')).toBe(true)
    })

    it('stops observing the previous container when the ref changes', async () => {
      const first = makeContainer()
      const { containerRef } = mountHarness(first)
      await settle()

      containerRef.value = null
      await settle()

      const editor = makeEditor('field-dpia-1.1')
      first.appendChild(editor)
      await settle()

      expect(editor.hasAttribute('annotatable')).toBe(false)
    })
  })

  describe('onUnmounted cleanup', () => {
    it('stops observing and drops a scheduled sync when the component unmounts', async () => {
      const container = makeContainer()
      const { wrapper } = mountHarness(container)
      await settle()

      const editor = makeEditor('field-dpia-1.1')
      container.appendChild(editor)
      // The observer has fired and scheduled a sync; unmounting cancels it.
      await Promise.resolve()
      wrapper.unmount()
      await settle()

      expect(editor.hasAttribute('annotatable')).toBe(false)

      container.appendChild(makeEditor('field-dpia-1.2'))
      await settle()
      expect(container.querySelector('[annotatable]')).toBeNull()
    })

    it('unmounts cleanly when there was never a container', () => {
      const { wrapper } = mountHarness(null)

      expect(() => wrapper.unmount()).not.toThrow()
    })
  })
})
