<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { members as membersApi, projects as projectsApi, type Member } from '../api'
import { usePaginatedList } from '../composables/usePaginatedList'
import { useBackLink } from '../composables/useBackLink'
import KebabMenu from '../components/KebabMenu.vue'
import { usePageTitle } from '../composables/usePageTitle'
import '@nldd/design-system/banner'
import '@nldd/design-system/simple-section'
import '@nldd/design-system/button'
import '@nldd/design-system/cell'
import '@nldd/design-system/container'
import '@nldd/design-system/dropdown'
import '@nldd/design-system/form'
import '@nldd/design-system/form-actions'
import '@nldd/design-system/form-field'
import '@nldd/design-system/list'
import '@nldd/design-system/list-item'
import '@nldd/design-system/menu'
import '@nldd/design-system/modal-dialog'
import '@nldd/design-system/spacer-cell'
import '@nldd/design-system/text-cell'
import '@nldd/design-system/text-field'
import '@nldd/design-system/validation-list'
import '@nldd/design-system/title'

const props = defineProps<{ projectId: string }>()
const router = useRouter()

useBackLink().set({ text: 'Project', to: `/project/${props.projectId}` })

const {
  items: memberList, loadingMore, loadError, loadStatus, statusRef,
  hasMore, nextBatchSize, loadFirst, loadMore,
} = usePaginatedList<Member>((page, pageSize) => membersApi.list(props.projectId, page, pageSize), (m) => m.userId)
const loading = ref(true)
const inviteEmail = ref('')
const inviteEmailError = ref('')
const inviteRole = ref<'owner' | 'editor' | 'commenter' | 'viewer'>('editor')
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const listRef = ref<HTMLElement | null>(null)
// Every member may see who else is in the project; only owners manage it. The
// API enforces the same split, this only decides what the page offers.
const canManage = ref(false)
// The tab says what the heading says. The route's own "Leden" stands until the
// role is known.
const pageName = computed(() => (canManage.value ? 'Leden beheren' : 'Leden'))
usePageTitle(() => (loading.value ? null : pageName.value))

const ROLE_LABELS: Record<string, string> = {
  owner: 'Project eigenaar',
  editor: 'Bewerker',
  commenter: 'Commentator',
  viewer: 'Lezer',
}
const ROLES = Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }))

// A closed select on Windows fires `change` on every arrow key, so the choice is
// only held here until it is saved with the button.
const pendingRoles = ref<Record<string, string>>({})
const pendingRole = (member: Member) => pendingRoles.value[member.userId]
const hasPendingRole = (member: Member) => {
  const pending = pendingRole(member)
  return pending !== undefined && pending !== member.role
}
const onRoleInput = (member: Member, event: Event) => {
  pendingRoles.value = { ...pendingRoles.value, [member.userId]: (event.target as HTMLSelectElement).value }
}

// The select already shows the new role, so leaving would lose it unnoticed.
const hasUnsavedRoles = () => memberList.value.some(hasPendingRole)
const UNSAVED_ROLES = 'Je hebt een rol gewijzigd maar nog niet opgeslagen. Wil je deze pagina verlaten?'

onBeforeRouteLeave(() => !hasUnsavedRoles() || window.confirm(UNSAVED_ROLES))

function handleBeforeUnload(event: BeforeUnloadEvent) {
  if (!hasUnsavedRoles()) return
  event.preventDefault()
  // Some browsers still only honour the legacy returnValue.
  event.returnValue = ''
}
window.addEventListener('beforeunload', handleBeforeUnload)

const ownerCount = computed(() => memberList.value.filter(m => m.role === 'owner').length)

const isOnlyOwner = (member: Member) => member.role === 'owner' && ownerCount.value <= 1

const loadMembers = async () => {
  try {
    await loadFirst()
  } catch {
    error.value = 'Kan leden niet laden. Probeer het later opnieuw.'
  }
}

// Read again after a role change: an owner who makes themselves editor loses
// the controls, rather than keep them and run into a refusal on every action.
const loadRole = async () => {
  try {
    canManage.value = (await projectsApi.get(props.projectId)).role === 'owner'
  } catch {
    canManage.value = false
    error.value ??= 'Kan niet nagaan of je leden mag beheren. Probeer het later opnieuw.'
  }
}

onMounted(async () => {
  await Promise.all([loadMembers(), loadRole()])
  loading.value = false
})

// NLDD fields deliver their value in event.detail; plain inputs on the target.
function fieldValue(event: Event): string {
  return (event as CustomEvent).detail?.value ?? (event.target as HTMLInputElement).value
}

// Own rules, DS presentation: nldd-form carries novalidate so the browser does
// not intercept with its own bubble before this runs.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const handleInvite = async () => {
  error.value = null
  notice.value = null
  const address = inviteEmail.value.trim()
  if (!address) {
    inviteEmailError.value = 'Vul een e-mailadres in.'
    return
  }
  if (!EMAIL_SHAPE.test(address)) {
    inviteEmailError.value = 'Vul een geldig e-mailadres in, bijvoorbeeld naam@organisatie.nl.'
    return
  }
  inviteEmailError.value = ''

  try {
    await membersApi.add(props.projectId, address, inviteRole.value)
    await loadFirst()
    inviteEmail.value = ''
  } catch (e: any) {
    error.value = e.message
  }
}

const saveRole = async (member: Member, newRole: string) => {
  error.value = null
  notice.value = null
  if (newRole === member.role) return
  try {
    await membersApi.update(props.projectId, member.userId, newRole)
    const rest = { ...pendingRoles.value }
    delete rest[member.userId]
    pendingRoles.value = rest
    await Promise.all([loadFirst(), loadRole()])
    notice.value = `De rol van ${whoLabel(member)} is nu ${ROLE_LABELS[newRole]}.`
  } catch (e: any) {
    error.value = e.message
    return
  }
  // An owner who made themselves editor loses the control they used, so focus
  // goes to the list instead of falling back to the top of the page.
  if (!canManage.value) {
    await nextTick()
    listRef.value?.focus()
  }
}

// The save button goes once the role is saved; focus goes back to the select.
const savePendingRole = async (member: Member) => {
  await saveRole(member, pendingRole(member)!)
  await nextTick()
  listRef.value?.querySelector<HTMLSelectElement>(`select[data-member="${member.userId}"]`)?.focus()
}

// Delete confirmation modal. show/hide are optional: they only exist once the
// custom element is upgraded (not in jsdom unit tests).
type ModalDialogElement = HTMLElement & { show?: () => void; hide?: () => void }

const deleteDialogRef = ref<ModalDialogElement | null>(null)
const deleteModalOpen = ref(false)
const memberToDelete = ref<Member | null>(null)

watch(deleteModalOpen, (open) => {
  if (!deleteDialogRef.value) return
  if (open) deleteDialogRef.value.show?.()
  else deleteDialogRef.value.hide?.()
})

const openDeleteModal = (member: Member) => {
  memberToDelete.value = member
  deleteModalOpen.value = true
}

const closeDeleteModal = () => {
  deleteModalOpen.value = false
  memberToDelete.value = null
}

// The modal closes itself on Esc and fires `close`; route that through the
// shared open-state so the watch performs the single hide() (no hide loop).
const onDialogClose = () => {
  if (deleteModalOpen.value) closeDeleteModal()
}

onBeforeUnmount(() => {
  deleteDialogRef.value?.hide?.()
  window.removeEventListener('beforeunload', handleBeforeUnload)
})

const confirmRemove = async () => {
  if (!memberToDelete.value) return

  const removed = memberToDelete.value
  error.value = null
  notice.value = null
  try {
    await membersApi.remove(props.projectId, removed.userId)
    // Removing yourself (allowed while another owner remains) ends your access.
    await Promise.all([loadFirst(), loadRole()])
    notice.value = `${whoLabel(removed)} is verwijderd uit dit project.`
  } catch (e: any) {
    error.value = e.message
    return
  } finally {
    closeDeleteModal()
  }
  // The row and its button are gone; the list is where the reader was.
  await nextTick()
  listRef.value?.focus()
}

// An invited member has no display name until they first sign in; the API fills
// it with the email, so name and email would otherwise read twice.
const isPlaceholderName = (member: Member) => member.displayName === member.email

const whoLabel = (member: Member) =>
  isPlaceholderName(member) ? member.email : `${member.displayName} (${member.email})`

const SOLE_OWNER_NOTE = 'Enige eigenaar. Maak eerst iemand anders eigenaar om deze rol te wijzigen of dit lid te verwijderen.'

const supportingText = (member: Member) => {
  const lines = [isPlaceholderName(member) ? '' : member.email, canManage.value && isOnlyOwner(member) ? SOLE_OWNER_NOTE : '']
  return lines.filter(Boolean).join(' · ') || undefined
}
</script>

<template>
  <div>
  <nldd-simple-section width="52rem" padding-top="24">
    <nldd-title size="display-3"><h1>{{ pageName }}</h1></nldd-title>

    <div v-if="loading" role="status"><p>Laden...</p></div>

    <template v-else>
      <nldd-banner v-if="error" variant="critical" :text="error"></nldd-banner>
      <nldd-banner v-if="notice" variant="success" :text="notice"></nldd-banner>

      <!-- type="form": the rows are not actions, the controls in them are, so
           Tab reaches every row's controls instead of one stop for the list.
           tabindex: focus lands here after a member is removed. -->
      <!-- Without controls the rows are plain list items. -->
      <nldd-list ref="listRef" :type="canManage ? 'form' : 'list'" tabindex="-1" class="member-list" accessible-label="Projectleden">
        <nldd-list-item v-for="member in memberList" :key="member.userId" class="member-row">
          <nldd-text-cell
            class="member-col--who"
            :text="isPlaceholderName(member) ? member.email : member.displayName"
            :supporting-text="supportingText(member)"
          ></nldd-text-cell>
          <!-- From md up the role and remove controls sit in the row; below that
               they do not fit beside a name and move into one menu. -->
          <!-- Fixed width so the dropdowns line up: "Project eigenaar" is wider
               than "Bewerker". A pending change puts "Opslaan" under it. -->
          <nldd-text-cell
            v-if="!canManage"
            class="member-col--role"
            width="12.5rem"
            :text="ROLE_LABELS[member.role]"
          ></nldd-text-cell>
          <template v-else>
          <nldd-cell class="member-col--role" width="12.5rem" hide-below="md">
            <nldd-container gap="8">
              <nldd-dropdown :disabled="isOnlyOwner(member) || undefined">
                <select
                  :value="pendingRole(member) ?? member.role"
                  :disabled="isOnlyOwner(member)"
                  :aria-label="`Rol van ${whoLabel(member)}`"
                  class="member-select"
                  :data-member="member.userId"
                  @change="onRoleInput(member, $event)"
                >
                  <option v-for="role in ROLES" :key="role.value" :value="role.value">{{ role.label }}</option>
                </select>
              </nldd-dropdown>
              <nldd-button
                v-if="hasPendingRole(member)"
                appearance="primary"
                size="sm"
                text="Opslaan"
                class="member-role-save"
                :accessible-label="`Rol van ${whoLabel(member)} opslaan`"
                @click="savePendingRole(member)"
              ></nldd-button>
            </nldd-container>
          </nldd-cell>
          <nldd-spacer-cell size="8" hide-below="md"></nldd-spacer-cell>
          <!-- The sole owner cannot be removed: the button is disabled rather than
               hidden, the same way their role select is; the row says why. -->
          <nldd-cell class="member-col--action" width="8.5rem" horizontal-alignment="right" hide-below="md">
            <nldd-button
              appearance="destructive"
              text="Verwijderen"
              class="member-delete"
              :disabled="isOnlyOwner(member) || undefined"
              :accessible-label="`${whoLabel(member)} verwijderen uit dit project`"
              @click="openDeleteModal(member)"
            ></nldd-button>
          </nldd-cell>
          <nldd-cell class="member-col--menu" hide-above="sm">
            <KebabMenu :label="`Acties voor ${whoLabel(member)}`">
              <nldd-menu-group text="Rol">
                <nldd-menu-item
                  v-for="role in ROLES"
                  :key="role.value"
                  type="radio"
                  :text="role.label"
                  :selected="member.role === role.value || undefined"
                  :disabled="isOnlyOwner(member) || undefined"
                  @select="saveRole(member, role.value)"
                ></nldd-menu-item>
              </nldd-menu-group>
              <nldd-menu-item
                text="Verwijder"
                icon="trash"
                destructive
                :disabled="isOnlyOwner(member) || undefined"
                @select="openDeleteModal(member)"
              ></nldd-menu-item>
            </KebabMenu>
          </nldd-cell>
          </template>
        </nldd-list-item>
      </nldd-list>

      <div v-if="hasMore" class="version-list__more">
        <nldd-button
          appearance="neutral-tinted"
          size="sm"
          :disabled="loadingMore || undefined"
          :text="`Laad de volgende ${nextBatchSize} leden`"
          @click="loadMore"
        ></nldd-button>
      </div>
      <p v-if="loadError" class="version-list__error" role="alert">{{ loadError }}</p>
      <p ref="statusRef" tabindex="-1" role="status" aria-live="polite" class="sr-only">{{ loadStatus }}</p>

      <template v-if="canManage">
      <h2>Lid toevoegen</h2>

      <nldd-container max-width="32rem">
      <nldd-form novalidate>
        <!-- Own <form> as direct child: that is the framework-friendly mode, so
             the component mirrors attributes instead of migrating Vue's nodes. -->
        <!-- novalidate: the browser would stop an empty or malformed address
             without a message; handleInvite says what is wrong. -->
        <form novalidate @submit.prevent="handleInvite">
        <nldd-form-field label="E-mailadres">
          <nldd-text-field
            input-id="inviteEmail"
            type="email"
            required
            :value="inviteEmail"
            :invalid="inviteEmailError ? true : undefined"
            :unmet="inviteEmailError ? 'invite-email-error' : undefined"
            @input="inviteEmail = fieldValue($event); inviteEmailError = ''"
          ></nldd-text-field>
          <!-- An item without a rule only shows once the field names its id in
               `unmet`. Inside an nldd-form-field the list needs no `for`. -->
          <nldd-validation-list v-if="inviteEmailError">
            <nldd-validation-item id="invite-email-error">{{ inviteEmailError }}</nldd-validation-item>
          </nldd-validation-list>
        </nldd-form-field>
        <nldd-form-field label="Rol">
          <nldd-dropdown>
            <select id="inviteRole" v-model="inviteRole" aria-label="Rol">
              <option value="owner">Project eigenaar</option>
              <option value="editor">Bewerker</option>
              <option value="viewer">Lezer</option>
            </select>
          </nldd-dropdown>
        </nldd-form-field>
        <nldd-form-actions>
          <nldd-button appearance="primary" size="md" type="submit" text="Toevoegen"></nldd-button>
        </nldd-form-actions>
        </form>
      </nldd-form>
      </nldd-container>
      </template>
    </template>
  </nldd-simple-section>

  <!-- Delete member confirmation modal -->
  <nldd-modal-dialog
    ref="deleteDialogRef"
    variant="alert"
    text="Lid verwijderen"
    @close="onDialogClose"
  >
    <p>Weet je zeker dat je <strong>{{ memberToDelete ? whoLabel(memberToDelete) : '' }}</strong> wilt verwijderen uit dit project?</p>
    <!-- The safe way out is the primary action; the destructive action is the
         secondary one (NLDD design guideline). -->
    <nldd-button slot="actions" appearance="primary" text="Annuleer" @click="closeDeleteModal"></nldd-button>
    <nldd-button slot="actions" appearance="destructive" text="Verwijderen" @click="confirmRemove"></nldd-button>
  </nldd-modal-dialog>
  </div>
</template>
