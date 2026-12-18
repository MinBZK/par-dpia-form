<script setup lang="ts">
/* The comments on one question, shown as a card at that question. */
import { computed, nextTick, onBeforeUnmount, ref, type ComponentPublicInstance } from 'vue'
import { useCollaborationStore } from '../stores/collaboration'
import type { CommentThread } from '../api'
import { focusWhenReady } from '@overheid-assessment/core'
import CommentMessage from './CommentMessage.vue'
import { commentAnchors, pendingAnchor, removeCommentAnchor, setCommentAnchor } from '../composables/useCommentAnchors'
import { keepCommentDraft, takeCommentDraft } from '../commentDrafts'
import '@nldd/design-system/button'
import '@nldd/design-system/container'
import '@nldd/design-system/divider'
import '@nldd/design-system/modal-dialog'
import '@nldd/design-system/multi-line-text-field'
import '@nldd/design-system/spacer'
import '@nldd/design-system/text'
import '@nldd/design-system/toggle-button'
import '@nldd/design-system/top-title-bar'

const props = defineProps<{
  role: string
  fieldId: string
  question?: string
}>()

const emit = defineEmits<{ close: [] }>()

const commentStore = useCollaborationStore()

const bodyRef = ref<HTMLElement | null>(null)

const draft = takeCommentDraft(props.fieldId)

const newCommentBody = ref(draft?.newComment ?? '')
// A fresh selection wins over the one a draft was started on.
const anchor = ref(pendingAnchor.value?.fieldId === props.fieldId
  ? pendingAnchor.value.anchor
  : draft?.anchor ?? null)

const replyingTo = ref<string | null>(draft?.replyingTo ?? null)
const replyBody = ref(draft?.replyBody ?? '')

const editingId = ref<string | null>(draft?.editingId ?? null)
const editBody = ref(draft?.editBody ?? '')

onBeforeUnmount(() => keepCommentDraft(props.fieldId, {
  newComment: newCommentBody.value,
  anchor: anchor.value,
  replyingTo: replyingTo.value,
  replyBody: replyBody.value,
  editingId: editingId.value,
  editBody: editBody.value,
}))

// Shown as well as announced: what a screen reader is told, anyone may need to see.
const statusMessage = ref('')

// Emptied first: the same message twice in a row changes nothing in the DOM,
// and a screen reader only speaks a change.
async function announce(message: string) {
  statusMessage.value = ''
  await nextTick()
  statusMessage.value = message
}

type MessageHandle = { focusActions: () => void }
const messages = new Map<string, MessageHandle>()

function trackMessage(id: string) {
  return (el: Element | ComponentPublicInstance | null) => {
    if (el) messages.set(id, el as unknown as MessageHandle)
    else messages.delete(id)
  }
}

const canComment = computed(() =>
  props.role === 'commenter' || props.role === 'editor' || props.role === 'owner',
)

const canResolve = computed(() =>
  props.role === 'editor' || props.role === 'owner',
)

const threads = computed(() => commentStore.threadsByField.get(props.fieldId) ?? [])
const hasResolved = computed(() => threads.value.some(t => t.resolvedAt))

// A question with only resolved comments opens on those: its button says there
// are some, and an empty card would contradict it.
const showResolved = ref(threads.value.length > 0 && threads.value.every(t => t.resolvedAt))

// nldd-toggle-button reports the new state in the change detail.
const handleResolvedToggle = (event: Event) => {
  const selected = (event as CustomEvent<{ selected?: boolean }>).detail?.selected
  if (selected !== undefined) showResolved.value = selected
}

// A thread you are writing in must not vanish when a colleague resolves it mid-sentence: that
// would take the draft with it. It stays until you close what you had open.
function hasOpenInput(thread: CommentThread): boolean {
  return replyingTo.value === thread.id
    || editingId.value === thread.id
    || thread.replies.some(r => r.id === editingId.value)
}

const visibleThreads = computed(() => showResolved.value
  ? threads.value
  : threads.value.filter(t => !t.resolvedAt || hasOpenInput(t)))

function isOwnComment(authorId: string): boolean {
  return commentStore.currentUserId === authorId
}

function canDeleteComment(authorId: string): boolean {
  return isOwnComment(authorId) || props.role === 'owner'
}

// The store records a failed action and the editor reports it; catching here keeps the
// failure from surfacing as an unhandled rejection, and leaves what the user typed in place.
async function succeeded(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action()
    return true
  } catch {
    return false
  }
}

async function submitComment() {
  const body = newCommentBody.value.trim()
  if (!body) return

  const pending = anchor.value
  let created: CommentThread | undefined
  if (await succeeded(async () => { created = await commentStore.createComment(props.fieldId, body) })) {
    if (created && pending) setCommentAnchor(created.id, pending)
    anchor.value = null
    pendingAnchor.value = null
    newCommentBody.value = ''
  }
}

function threadElement(threadId: string): HTMLElement | undefined {
  return [...(bodyRef.value?.querySelectorAll<HTMLElement>('[data-thread-id]') ?? [])]
    .find((el) => el.dataset.threadId === threadId)
}

function focusNewComment() {
  void focusWhenReady(
    bodyRef.value?.querySelector<HTMLElement>('.comment-inline-form nldd-multi-line-text-field'))
}

// The control a thread offers for what comes next, else its first control, and
// the field for a new comment once the thread has nothing left to focus.
function focusInThread(threadId: string, selector = 'nldd-icon-button, nldd-button') {
  const el = threadElement(threadId)
  const target = el?.querySelector<HTMLElement>(selector)
    ?? el?.querySelector<HTMLElement>('nldd-icon-button, nldd-button')
  if (target) void focusWhenReady(target)
  else focusNewComment()
}

// The thread that moved up into the place of one that left, or the one above it.
function focusThreadAt(index: number) {
  const thread = visibleThreads.value[index] ?? visibleThreads.value[index - 1]
  if (thread) focusInThread(thread.id)
  else focusNewComment()
}

async function submitReply(parentId: string) {
  const body = replyBody.value.trim()
  if (!body) return

  if (await succeeded(() => commentStore.createReply(parentId, props.fieldId, body))) {
    await closeReply(parentId)
  }
}

// "Reageren" makes way for the field, so focus goes in, and back out to it after.
async function startReply(threadId: string) {
  replyingTo.value = threadId
  replyBody.value = ''
  await nextTick()
  await focusWhenReady(
    bodyRef.value?.querySelector<HTMLElement>('.comment-reply-form nldd-multi-line-text-field'))
}

async function closeReply(threadId: string) {
  replyingTo.value = null
  replyBody.value = ''
  await nextTick()
  focusInThread(threadId, '.comment-thread__reply')
}

// NLDD fields carry their value in event.detail; a plain input event falls back
// to the host's own value.
function readFieldValue(event: Event): string {
  return (event as CustomEvent).detail?.value ?? (event.target as HTMLTextAreaElement).value
}

async function startEdit(id: string, currentBody: string) {
  editingId.value = id
  editBody.value = currentBody
  await nextTick()
  await focusWhenReady(
    bodyRef.value?.querySelector<HTMLElement>('.comment-item__edit nldd-multi-line-text-field'))
}

// The menu that started the edit is hidden while the form is open.
async function cancelEdit() {
  const id = editingId.value!
  editingId.value = null
  editBody.value = ''
  await nextTick()
  messages.get(id)?.focusActions()
}

async function submitEdit() {
  if (!editingId.value || !editBody.value.trim()) return
  if (await succeeded(() => commentStore.updateComment(editingId.value!, editBody.value.trim()))) {
    await cancelEdit()
  }
}

// Deleting cannot be undone, so it is asked first.
type ModalDialogElement = HTMLElement & { show?: () => void; hide?: () => void }

interface DeleteTarget {
  id: string
  threadId: string
  kind: 'opmerking' | 'reactie'
  withReplies: boolean
}

const deleteDialog = ref<ModalDialogElement | null>(null)
const deleteTarget = ref<DeleteTarget | null>(null)
const deleteKind = computed(() => deleteTarget.value?.kind ?? 'opmerking')
let deleteDialogOpen = false
let deleteConfirmed = false
// Focus can only land in the card once the dialog has closed: until then
// everything outside it is inert.
let afterDeleteDialog: (() => void) | null = null

function requestDelete(target: DeleteTarget) {
  deleteTarget.value = target
  deleteConfirmed = false
  deleteDialogOpen = true
  window.addEventListener('keydown', onDeleteDialogKeydown, true)
  deleteDialog.value?.show?.()
}

// The card the dialog sits in also hears its keys: Escape and Tab past the
// last button would close the card, dialog and all, and drop the focus.
// While the dialog is open, Escape means "Annuleer" and Tab stays the
// browser's, which keeps it inside the modal dialog.
function onDeleteDialogKeydown(event: KeyboardEvent) {
  if (event.key === 'Tab') {
    event.stopPropagation()
    return
  }
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  cancelDelete()
}

onBeforeUnmount(() => window.removeEventListener('keydown', onDeleteDialogKeydown, true))

function cancelDelete() {
  deleteDialog.value?.hide?.()
}

function whenDeleteDialogClosed(next: () => void) {
  if (deleteDialogOpen) afterDeleteDialog = next
  else next()
}

function onDeleteDialogClose() {
  deleteDialogOpen = false
  window.removeEventListener('keydown', onDeleteDialogKeydown, true)
  const target = deleteTarget.value
  // Escape and "Annuleer" leave the comment in place, and focus with it.
  const next = afterDeleteDialog
    ?? (target && !deleteConfirmed ? () => messages.get(target.id)?.focusActions() : null)
  afterDeleteDialog = null
  deleteTarget.value = null
  next?.()
}

async function confirmDelete() {
  const target = deleteTarget.value
  if (!target || deleteConfirmed) return
  deleteConfirmed = true
  deleteDialog.value?.hide?.()
  const index = visibleThreads.value.findIndex((t) => t.id === target.threadId)
  if (!(await succeeded(() => commentStore.deleteComment(target.id)))) {
    whenDeleteDialogClosed(() => messages.get(target.id)?.focusActions())
    return
  }
  removeCommentAnchor(target.id)
  await announce(target.kind === 'opmerking' ? 'Opmerking verwijderd' : 'Reactie verwijderd')
  await nextTick()
  whenDeleteDialogClosed(() => target.id === target.threadId
    ? focusThreadAt(index)
    : focusInThread(target.threadId))
}

// A resolved thread leaves the list unless resolved ones are shown, taking its
// buttons along; focus goes to the thread that takes its place.
async function handleResolve(threadId: string) {
  const index = visibleThreads.value.findIndex((t) => t.id === threadId)
  if (!(await succeeded(() => commentStore.resolveThread(threadId)))) return
  await announce('Opmerking opgelost')
  await nextTick()
  if (threadElement(threadId)) focusInThread(threadId, '.comment-thread__reopen')
  else focusThreadAt(index)
}

async function handleReopen(threadId: string) {
  if (!(await succeeded(() => commentStore.reopenThread(threadId)))) return
  await announce('Opmerking heropend')
  await nextTick()
  focusInThread(threadId, '.comment-thread__resolve')
}
</script>

<template>
  <!-- The popover shows the bar on a small screen only, where it opens as a
       bottom sheet and needs a way to close. -->
  <nldd-top-title-bar text="Opmerkingen" :supporting-text="question || undefined"
    dismiss-text="Sluit" @dismiss="emit('close')"></nldd-top-title-bar>

  <nldd-container ref="bodyRef" class="comment-card__body" padding-inline="12">
    <nldd-text class="comment-card__status" role="status" size="sm" color="secondary">
      <p v-if="statusMessage">{{ statusMessage }}</p>
    </nldd-text>
    <nldd-text v-if="commentStore.loading" color="secondary" role="status"><p>Laden...</p></nldd-text>
    <template v-else>
      <!-- Only where there is something behind it: resolved comments are out
           of the way until someone asks for them. -->
      <nldd-container v-if="hasResolved" class="comment-card__filter" padding-top="12">
        <nldd-toggle-button type="checkbox" size="sm" icon="check-mark-circle"
          text="Opgeloste opmerkingen" :selected="showResolved || undefined"
          @change="handleResolvedToggle"></nldd-toggle-button>
      </nldd-container>

      <nldd-container v-if="visibleThreads.length === 0 && !canComment"
        class="comment-card__empty" padding-block="12">
        <nldd-text color="secondary"><p>Geen open opmerkingen bij deze vraag.</p></nldd-text>
      </nldd-container>

      <template v-for="(thread, index) in visibleThreads" :key="thread.id">
        <nldd-divider v-if="index > 0"></nldd-divider>
        <nldd-container class="comment-thread" :data-thread-id="thread.id" padding-block="12" gap="8">
          <nldd-text v-if="thread.resolvedAt && hasOpenInput(thread)"
            class="comment-thread__resolved-label" size="sm" color="secondary" role="status">
            <p>Opgelost door {{ thread.resolvedByName || 'een collega' }} terwijl je hier aan het schrijven was.</p>
          </nldd-text>

          <nldd-text v-if="commentAnchors[thread.id]" class="comment-thread__quote"
            size="sm" color="secondary"><p>“{{ commentAnchors[thread.id].quote }}”</p></nldd-text>

          <CommentMessage :ref="trackMessage(thread.id)" kind="opmerking"
            :author-name="thread.authorName" :created-at="thread.createdAt" :body="thread.body"
            :can-edit="isOwnComment(thread.authorId) && canComment"
            :can-delete="canDeleteComment(thread.authorId)"
            :editing="editingId === thread.id" v-model:edit-body="editBody"
            @edit="startEdit(thread.id, thread.body)"
            @delete="requestDelete({ id: thread.id, threadId: thread.id, kind: 'opmerking', withReplies: thread.replies.length > 0 })"
            @save="submitEdit" @cancel="cancelEdit" />

          <nldd-container v-if="thread.replies.length > 0" class="comment-replies"
            padding-left="12" gap="8">
            <CommentMessage v-for="reply in thread.replies" :key="reply.id" :ref="trackMessage(reply.id)" kind="reactie"
              :author-name="reply.authorName" :created-at="reply.createdAt" :body="reply.body"
              :can-edit="isOwnComment(reply.authorId) && canComment"
              :can-delete="canDeleteComment(reply.authorId)"
              :editing="editingId === reply.id" v-model:edit-body="editBody"
              @edit="startEdit(reply.id, reply.body)"
              @delete="requestDelete({ id: reply.id, threadId: thread.id, kind: 'reactie', withReplies: false })"
              @save="submitEdit" @cancel="cancelEdit" />
          </nldd-container>

          <!-- Under the last reply, where the next one lands: beside the first
               comment "Los op" read as resolving that comment alone. -->
          <nldd-container v-if="editingId !== thread.id && replyingTo !== thread.id"
            class="comment-item__footer"
            layout="row" gap="4" vertical-alignment="center">
            <nldd-button
              v-if="canComment && !thread.resolvedAt"
              class="comment-thread__reply"
              size="xs"
              appearance="accent-transparent"
              start-icon="comment"
              text="Reageren"
              @click="startReply(thread.id)"
            ></nldd-button>
            <nldd-spacer size="flexible" direction="horizontal"></nldd-spacer>
            <nldd-button
              v-if="canResolve && !thread.resolvedAt"
              class="comment-thread__resolve"
              size="xs"
              appearance="accent-transparent"
              start-icon="check-mark"
              text="Los op"
              @click="handleResolve(thread.id)"
            ></nldd-button>
            <nldd-button
              v-if="canResolve && thread.resolvedAt"
              class="comment-thread__reopen"
              size="xs"
              appearance="accent-transparent"
              start-icon="undo"
              text="Heropen"
              @click="handleReopen(thread.id)"
            ></nldd-button>
          </nldd-container>

          <nldd-container v-if="replyingTo === thread.id" class="comment-reply-form"
            padding-left="12" gap="8">
            <nldd-multi-line-text-field
              accessible-label="Reactie schrijven"
              rows="2"
              resize="auto"
              placeholder="Schrijf een reactie..."
              :value="replyBody"
              @input="replyBody = readFieldValue($event)"
              @keydown.enter.meta="submitReply(thread.id)"
              @keydown.escape.stop="closeReply(thread.id)"
            ></nldd-multi-line-text-field>
            <!-- The way out at the far end: next to "Reageer" a misclick
                 would cost what was typed. -->
            <nldd-container layout="row" gap="8">
              <nldd-button appearance="primary" size="sm" text="Reageer"
                @click="submitReply(thread.id)"></nldd-button>
              <nldd-spacer size="flexible" direction="horizontal"></nldd-spacer>
              <nldd-button appearance="accent-transparent" size="sm" text="Annuleer"
                @click="closeReply(thread.id)"></nldd-button>
            </nldd-container>
          </nldd-container>
        </nldd-container>
      </template>

      <template v-if="canComment">
        <nldd-divider v-if="visibleThreads.length > 0"></nldd-divider>
        <nldd-container class="comment-inline-form" padding-block="12" gap="8">
          <nldd-text v-if="anchor" size="sm" color="secondary">
            <p>“{{ anchor.quote }}”</p>
          </nldd-text>
          <nldd-multi-line-text-field
            accessible-label="Nieuwe opmerking schrijven"
            rows="2"
            resize="auto"
            placeholder="Schrijf een opmerking..."
            :value="newCommentBody"
            @input="newCommentBody = readFieldValue($event)"
            @keydown.enter.meta="submitComment"
            @keydown.escape.stop="emit('close')"
          ></nldd-multi-line-text-field>
          <nldd-container layout="row">
            <nldd-button
              appearance="primary"
              size="sm"
              text="Plaats"
              :disabled="!newCommentBody.trim() || undefined"
              @click="submitComment"
            ></nldd-button>
          </nldd-container>
        </nldd-container>
      </template>
    </template>
  </nldd-container>

  <!-- The safe way out is the primary action (NLDD design guideline). -->
  <nldd-modal-dialog
    ref="deleteDialog"
    variant="alert"
    :text="`Weet je zeker dat je deze ${deleteKind} wilt verwijderen?`"
    :supporting-text="deleteTarget?.withReplies
      ? 'De reacties eronder worden ook verwijderd. Dit kun je niet ongedaan maken.'
      : 'Dit kun je niet ongedaan maken.'"
    @close="onDeleteDialogClose"
  >
    <nldd-button slot="actions" appearance="primary" text="Annuleer" @click="cancelDelete"></nldd-button>
    <nldd-button slot="actions" appearance="destructive" :text="`Verwijder ${deleteKind}`"
      @click="confirmDelete"></nldd-button>
  </nldd-modal-dialog>
</template>
