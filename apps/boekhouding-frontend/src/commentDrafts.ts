import type { CommentAnchor } from './composables/useCommentAnchors'

/**
 * What was typed in a comment card, per question. The card is a popover that
 * closes on any click outside it, and it unmounts when it closes; this keeps
 * the writing for when the same question's card opens again.
 */
export interface CommentDraft {
  newComment: string
  anchor: CommentAnchor | null
  replyingTo: string | null
  replyBody: string
  editingId: string | null
  editBody: string
}

const drafts = new Map<string, CommentDraft>()

export function takeCommentDraft(fieldId: string): CommentDraft | undefined {
  const draft = drafts.get(fieldId)
  drafts.delete(fieldId)
  return draft
}

export function keepCommentDraft(fieldId: string, draft: CommentDraft) {
  if (draft.newComment.trim() || draft.replyingTo || draft.editingId) drafts.set(fieldId, draft)
}

/** Drafts belong to one assessment: field ids repeat across assessments of a type. */
export function clearCommentDrafts() {
  drafts.clear()
}
