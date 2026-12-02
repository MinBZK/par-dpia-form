import { onUnmounted, ref, watch, type Ref } from 'vue'
import { useCollaborationStore } from '../stores/collaboration'

/**
 * Try-out: a comment on an open-text answer can point at a stretch of that
 * text. nldd-text-editor draws the mark and keeps the range in step with edits;
 * the comment itself is an ordinary thread on the field.
 *
 * The range is not part of the comment in the backend yet, so it is kept in
 * this browser (localStorage), by comment id.
 */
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

const STORAGE_KEY = 'comment-anchors'
const EDITOR_SELECTOR = 'assessment-text-editor, nldd-text-editor'

function load(): Record<string, CommentAnchor> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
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
    localStorage.setItem(STORAGE_KEY, JSON.stringify(commentAnchors.value))
  } catch {
    // Private window or blocked storage: the ranges last as long as the page.
  }
}

export function setCommentAnchor(commentId: string, anchor: CommentAnchor) {
  commentAnchors.value = { ...commentAnchors.value, [commentId]: anchor }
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
