<script setup lang="ts">
/* The comments on one question, shown as a card at that question. */
import { computed, nextTick, ref } from 'vue'
import { useCollaborationStore } from '../stores/collaboration'
import type { CommentThread } from '../api'
import CommentMessage from './CommentMessage.vue'
import { commentAnchors, pendingAnchor, setCommentAnchor } from '../composables/useCommentAnchors'
import '@nldd/design-system/button'
import '@nldd/design-system/container'
import '@nldd/design-system/divider'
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

const newCommentBody = ref('')

const replyingTo = ref<string | null>(null)
const replyBody = ref('')

const editingId = ref<string | null>(null)
const editBody = ref('')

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

  const pending = pendingAnchor.value?.fieldId === props.fieldId ? pendingAnchor.value.anchor : null
  let created: CommentThread | undefined
  if (await succeeded(async () => { created = await commentStore.createComment(props.fieldId, body) })) {
    if (created && pending) setCommentAnchor(created.id, pending)
    pendingAnchor.value = null
    newCommentBody.value = ''
  }
}

async function submitReply(parentId: string) {
  const body = replyBody.value.trim()
  if (!body) return

  if (await succeeded(() => commentStore.createReply(parentId, props.fieldId, body))) {
    replyBody.value = ''
    replyingTo.value = null
  }
}

function startReply(threadId: string) {
  replyingTo.value = threadId
  replyBody.value = ''
}

function cancelReply() {
  replyingTo.value = null
  replyBody.value = ''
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
  bodyRef.value
    ?.querySelector<HTMLElement>('.comment-item__edit nldd-multi-line-text-field')
    ?.focus()
}

function cancelEdit() {
  editingId.value = null
  editBody.value = ''
}

async function submitEdit() {
  if (!editingId.value || !editBody.value.trim()) return
  if (await succeeded(() => commentStore.updateComment(editingId.value!, editBody.value.trim()))) {
    editingId.value = null
    editBody.value = ''
  }
}

async function handleDelete(commentId: string) {
  await succeeded(() => commentStore.deleteComment(commentId))
}

async function handleResolve(commentId: string) {
  await succeeded(() => commentStore.resolveThread(commentId))
}

async function handleReopen(commentId: string) {
  await succeeded(() => commentStore.reopenThread(commentId))
}
</script>

<template>
  <!-- The popover shows the bar on a small screen only, where it opens as a
       bottom sheet and needs a way to close. -->
  <nldd-top-title-bar text="Opmerkingen" :supporting-text="question || undefined"
    dismiss-text="Sluit" @dismiss="emit('close')"></nldd-top-title-bar>

  <nldd-container ref="bodyRef" class="comment-card__body" padding-inline="12">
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
        <nldd-container class="comment-thread" padding-block="12" gap="8">
          <nldd-text v-if="thread.resolvedAt && hasOpenInput(thread)"
            class="comment-thread__resolved-label" size="sm" color="secondary" role="status">
            <p>Opgelost door {{ thread.resolvedByName || 'een collega' }} terwijl je hier aan het schrijven was.</p>
          </nldd-text>

          <nldd-text v-if="commentAnchors[thread.id]" class="comment-thread__quote"
            size="sm" color="secondary"><p>“{{ commentAnchors[thread.id].quote }}”</p></nldd-text>

          <CommentMessage kind="opmerking"
            :author-name="thread.authorName" :created-at="thread.createdAt" :body="thread.body"
            :can-edit="isOwnComment(thread.authorId) && canComment"
            :can-delete="canDeleteComment(thread.authorId)"
            :editing="editingId === thread.id" v-model:edit-body="editBody"
            @edit="startEdit(thread.id, thread.body)" @delete="handleDelete(thread.id)"
            @save="submitEdit" @cancel="cancelEdit" />

          <nldd-container v-if="thread.replies.length > 0" class="comment-replies"
            padding-left="12" gap="8">
            <CommentMessage v-for="reply in thread.replies" :key="reply.id" kind="reactie"
              :author-name="reply.authorName" :created-at="reply.createdAt" :body="reply.body"
              :can-edit="isOwnComment(reply.authorId) && canComment"
              :can-delete="canComment && canDeleteComment(reply.authorId)"
              :editing="editingId === reply.id" v-model:edit-body="editBody"
              @edit="startEdit(reply.id, reply.body)" @delete="handleDelete(reply.id)"
              @save="submitEdit" @cancel="cancelEdit" />
          </nldd-container>

          <!-- Under the last reply, where the next one lands: beside the first
               comment "Los op" read as resolving that comment alone. -->
          <nldd-container v-if="editingId !== thread.id && replyingTo !== thread.id"
            class="comment-item__footer"
            layout="row" gap="4" vertical-alignment="center">
            <nldd-button
              v-if="canComment && !thread.resolvedAt"
              size="xs"
              appearance="neutral-transparent"
              start-icon="comment"
              text="Reageren"
              @click="startReply(thread.id)"
            ></nldd-button>
            <nldd-spacer size="flexible" direction="horizontal"></nldd-spacer>
            <nldd-button
              v-if="canResolve && !thread.resolvedAt"
              size="xs"
              appearance="accent-transparent"
              start-icon="check-mark"
              text="Los op"
              @click="handleResolve(thread.id)"
            ></nldd-button>
            <nldd-button
              v-if="canResolve && thread.resolvedAt"
              size="xs"
              appearance="neutral-transparent"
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
              @keydown.escape.stop="cancelReply"
            ></nldd-multi-line-text-field>
            <!-- The way out at the far end: next to "Reageer" a misclick
                 would cost what was typed. -->
            <nldd-container layout="row" gap="8">
              <nldd-button appearance="primary" size="sm" text="Reageer"
                @click="submitReply(thread.id)"></nldd-button>
              <nldd-spacer size="flexible" direction="horizontal"></nldd-spacer>
              <nldd-button appearance="neutral-transparent" size="sm" text="Annuleer"
                @click="cancelReply"></nldd-button>
            </nldd-container>
          </nldd-container>
        </nldd-container>
      </template>

      <template v-if="canComment">
        <nldd-divider v-if="visibleThreads.length > 0"></nldd-divider>
        <nldd-container class="comment-inline-form" padding-block="12" gap="8">
          <nldd-text v-if="pendingAnchor?.fieldId === fieldId" size="sm" color="secondary">
            <p>“{{ pendingAnchor.anchor.quote }}”</p>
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
</template>
