import { onUnmounted, ref, watch, type Ref } from 'vue'
import { useCollaborationStore } from '../stores/collaboration'
import { COMMENT_ANCHORS_STORAGE_KEY } from '../storageKeys'

/**
 * Try-out: a comment on an open-text answer can point at a stretch of that
 * text. nldd-rich-text-editor draws the mark and keeps the range in step with edits;
 * the comment itself is an ordinary thread on the field.
 *
 * The range is not part of the comment in the backend yet, so it is kept in
 * this browser (localStorage), by comment id. Colleagues would not see it,
 * which is why it is off unless the build sets VITE_COMMENT_ANCHORS=true.
 */
export const commentAnchorsEnabled = import.meta.env.VITE_COMMENT_ANCHORS === 'true'

export interface CommentAnchor {
  start: number
  end: number
  quote: string
}

interface Annotation extends CommentAnchor {
  id: string
}

type TextEditorElement = HTMLElement & {
  annotations?: Annotation[]
  getAnnotations?: () => Annotation[]
  getSelection?: () => { start: number; end: number; quote: string; empty: boolean }
}

const EDITOR_SELECTOR = 'nldd-rich-text-editor'

// Switched off, quotes a test build left behind are assessment text that has
// no business staying on this machine.
function load(): Record<string, CommentAnchor> {
  try {
    if (!commentAnchorsEnabled) {
      localStorage.removeItem(COMMENT_ANCHORS_STORAGE_KEY)
      return {}
    }
    return JSON.parse(localStorage.getItem(COMMENT_ANCHORS_STORAGE_KEY) ?? '{}')
  } catch {
    return {}
  }
}

/** The range each comment points at, by comment id. */
export const commentAnchors = ref<Record<string, CommentAnchor>>(load())

/** The selection a comment that is being written will point at. */
export const pendingAnchor = ref<{ fieldId: string; anchor: CommentAnchor } | null>(null)

function save() {
  try {
    localStorage.setItem(COMMENT_ANCHORS_STORAGE_KEY, JSON.stringify(commentAnchors.value))
  } catch {
    // Private window or blocked storage: the ranges last as long as the page.
  }
}

export function setCommentAnchor(commentId: string, anchor: CommentAnchor) {
  commentAnchors.value = { ...commentAnchors.value, [commentId]: anchor }
  save()
}

export function removeCommentAnchor(commentId: string) {
  if (!(commentId in commentAnchors.value)) return
  const { [commentId]: _removed, ...rest } = commentAnchors.value
  commentAnchors.value = rest
  save()
}

// The editor's input-id and the label id share one convention:
// `<prefix>-<taskId>-<fieldId>`.
function fieldIdOf(editor: Element): string | null {
  const parts = (editor.getAttribute('input-id') ?? '').replace('field-', '').split('-')
  return parts.length < 2 ? null : parts.slice(1).join('-')
}

export function useCommentAnchors(
  containerRef: Ref<HTMLElement | null>,
  onAnnotationClick: (fieldId: string) => void,
) {
  if (!commentAnchorsEnabled) return { selectionIn: (_fieldId: string): CommentAnchor | null => null }
  const commentStore = useCollaborationStore()
  const wired = new WeakSet<Element>()
  let observer: MutationObserver | null = null
  let frame = 0

  function editors(): TextEditorElement[] {
    return [...(containerRef.value?.querySelectorAll<TextEditorElement>(EDITOR_SELECTOR) ?? [])]
  }

  function editorOf(fieldId: string): TextEditorElement | undefined {
    return editors().find((editor) => fieldIdOf(editor) === fieldId)
  }

  // Typing moves the ranges inside the editor; read them back so a reload puts
  // each mark where the text now is.
  function pull(editor: TextEditorElement) {
    const next = { ...commentAnchors.value }
    for (const { id, start, end, quote } of editor.getAnnotations?.() ?? []) {
      next[id] = { start, end, quote: quote ?? '' }
    }
    commentAnchors.value = next
    save()
  }

  function wire(editor: TextEditorElement, fieldId: string) {
    if (wired.has(editor)) return
    wired.add(editor)
    editor.setAttribute('annotatable', '')
    editor.addEventListener('input', () => pull(editor))
    editor.addEventListener('annotation-click', () => onAnnotationClick(fieldId))
  }

  // Open threads only: a resolved comment no longer marks the text.
  function sync() {
    for (const editor of editors()) {
      const fieldId = fieldIdOf(editor)
      if (!fieldId) continue
      wire(editor, fieldId)
      const next = (commentStore.threadsByField.get(fieldId) ?? [])
        .filter((thread) => !thread.resolvedAt && commentAnchors.value[thread.id])
        .map((thread) => ({ id: thread.id, ...commentAnchors.value[thread.id] }))
      const current = editor.annotations ?? []
      const same = current.length === next.length
        && next.every((a, i) => a.id === current[i].id)
      // The editor compares by identity, and a new array resets its ranges, so
      // only hand one over when the set of comments changed.
      if (!same) editor.annotations = next
    }
  }

  function scheduleSync() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(sync)
  }

  /** The text selected in a field's editor, if any. */
  function selectionIn(fieldId: string): CommentAnchor | null {
    const selection = editorOf(fieldId)?.getSelection?.()
    if (!selection || selection.empty) return null
    return { start: selection.start, end: selection.end, quote: selection.quote }
  }

  watch(containerRef, (container) => {
    observer?.disconnect()
    observer = null
    if (!container) return
    observer = new MutationObserver(scheduleSync)
    observer.observe(container, { childList: true, subtree: true })
    scheduleSync()
  }, { immediate: true })

  watch([() => commentStore.threadsByField, commentAnchors], scheduleSync)

  onUnmounted(() => {
    observer?.disconnect()
    cancelAnimationFrame(frame)
  })

  return { selectionIn }
}
