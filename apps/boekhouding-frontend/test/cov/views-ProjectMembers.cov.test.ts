/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import type { Member } from '../../src/api'

// ProjectMembers calls useRouter() at setup time even though it never navigates, so a push spy is required for mount() to succeed.
const routerPush = vi.fn()
const routeLeaveGuards: Array<() => boolean> = []
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPush }),
  onBeforeRouteLeave: (guard: () => boolean) => { routeLeaveGuards.push(guard) },
}))

const backLinkSet = vi.fn()
vi.mock('../../src/composables/useBackLink', () => ({
  useBackLink: () => ({ set: backLinkSet }),
}))

const membersList = vi.fn()
const membersAdd = vi.fn()
const membersUpdate = vi.fn()
const membersRemove = vi.fn()
const projectsGet = vi.fn()
vi.mock('../../src/api', () => ({
  members: {
    list: async (...args: unknown[]) => {
      const r = await membersList(...args)
      return Array.isArray(r) ? { items: r, total: r.length } : r
    },
    add: (...args: unknown[]) => membersAdd(...args),
    update: (...args: unknown[]) => membersUpdate(...args),
    remove: (...args: unknown[]) => membersRemove(...args),
  },
  projects: {
    get: (...args: unknown[]) => projectsGet(...args),
  },
}))

import ProjectMembers from '../../src/views/ProjectMembers.vue'

const makeMember = (overrides: Partial<Member> = {}): Member => ({
  userId: 'u1',
  email: 'sam@example.com',
  displayName: 'Sam van der Berg',
  role: 'editor',
  invitedAt: '2026-01-01T00:00:00Z',
  acceptedAt: null,
  ...overrides,
})

const owner = makeMember({ userId: 'owner1', email: 'owner@example.com', displayName: 'Owner One', role: 'owner' })
const owner2 = makeMember({ userId: 'owner2', email: 'owner2@example.com', displayName: 'Owner Two', role: 'owner' })
const editor = makeMember({ userId: 'ed1', email: 'ed@example.com', displayName: 'Editor One', role: 'editor' })

const mountPage = async (projectId = 'p1') => {
  const wrapper = mount(ProjectMembers, {
    props: { projectId },
  })
  await flushPromises()
  return wrapper
}

type MountedPage = Awaited<ReturnType<typeof mountPage>>

const SOLE_OWNER = 'owner@example.com · Enige eigenaar. Maak eerst iemand anders eigenaar om deze rol te wijzigen of dit lid te verwijderen.'

// The nldd-modal-dialog custom element is not registered in jsdom; its
// imperative show()/hide() API is stubbed per test on the host element.
function stubModal(wrapper: MountedPage) {
  const host = wrapper.find('nldd-modal-dialog').element as HTMLElement & {
    show?: () => void
    hide?: () => void
  }
  host.show = vi.fn()
  host.hide = vi.fn()
  return host
}

// The who column is an nldd-text-cell: name on top, email underneath. Its
// content lives in attributes, so it never shows up in wrapper.text().
const whoCells = (wrapper: MountedPage) =>
  wrapper.findAll('.member-col--who').map((c) => [c.attributes('text'), c.attributes('supporting-text')])

// Every row carries a delete button; it is disabled, not hidden, when the
// member is the last owner.
const deleteAction = (wrapper: MountedPage, row = 0) =>
  wrapper.findAll('nldd-button.member-delete')[row]

const modalButton = (wrapper: MountedPage, text: string) =>
  wrapper.find(`nldd-modal-dialog nldd-button[text="${text}"]`)

beforeEach(() => {
  routeLeaveGuards.length = 0
  routerPush.mockReset()
  backLinkSet.mockReset()
  membersList.mockReset()
  membersAdd.mockReset()
  membersUpdate.mockReset()
  membersRemove.mockReset()
  membersList.mockResolvedValue([owner, editor])
  membersAdd.mockResolvedValue({ userId: 'new', role: 'editor' })
  membersUpdate.mockResolvedValue(editor)
  membersRemove.mockResolvedValue(undefined)
  projectsGet.mockReset()
  projectsGet.mockResolvedValue({ id: 'p1', role: 'owner' })
})

describe('ProjectMembers', () => {
  describe('onMounted loading', () => {
    it('shows the loading state before the list resolves, then renders rows', async () => {
      let resolveList: (v: Member[]) => void = () => {}
      membersList.mockReturnValue(new Promise<Member[]>((r) => { resolveList = r }))

      const wrapper = mount(ProjectMembers, {
        props: { projectId: 'p1' },
      })
      expect(wrapper.text()).toContain('Laden...')
      expect(wrapper.find('.member-list').exists()).toBe(false)

      resolveList([owner, editor])
      await flushPromises()

      expect(wrapper.text()).not.toContain('Laden...')
      expect(wrapper.find('.member-list').exists()).toBe(true)
      expect(membersList).toHaveBeenCalledWith('p1', 1, 100)
    })

    it('loads members and renders one row per member', async () => {
      const wrapper = await mountPage()
      expect(wrapper.findAll('.member-row')).toHaveLength(2)
      expect(whoCells(wrapper)).toContainEqual(['Owner One', SOLE_OWNER])
    })

    it('marks the loading text as a status message', () => {
      membersList.mockReturnValue(new Promise(() => {}))
      const wrapper = mount(ProjectMembers, { props: { projectId: 'p1' } })
      expect(wrapper.find('[role="status"]').text()).toBe('Laden...')
    })

    it('declares the back link to the project in the top bar', async () => {
      await mountPage('p42')
      expect(backLinkSet).toHaveBeenCalledWith({ text: 'Project', to: '/project/p42' })
    })

    it('shows a critical banner when list() rejects (catch branch)', async () => {
      membersList.mockRejectedValueOnce(new Error('boom'))
      const wrapper = await mountPage()
      const banner = wrapper.find('nldd-banner')
      expect(banner.exists()).toBe(true)
      expect(banner.attributes('variant')).toBe('critical')
      expect(banner.attributes('text')).toBe('Kan leden niet laden. Probeer het later opnieuw.')
      expect(wrapper.findAll('.member-row')).toHaveLength(0)
    })
  })

  describe('whoLabel()', () => {
    it('returns just the email when displayName equals email (placeholder branch)', async () => {
      const placeholder = makeMember({
        userId: 'ph1',
        email: 'pending@example.com',
        displayName: 'pending@example.com',
        role: 'editor',
      })
      membersList.mockResolvedValue([owner, placeholder])
      const wrapper = await mountPage()
      // No display name yet, so the email carries the row and there is no
      // supporting line repeating it.
      expect(whoCells(wrapper)).toContainEqual(['pending@example.com', undefined])
      const roleSelect = wrapper.findAll('select.member-select')[1]
      expect(roleSelect.attributes('aria-label')).toBe('Rol van pending@example.com')
    })

    it('returns "name (email)" when displayName differs from email', async () => {
      const wrapper = await mountPage()
      expect(whoCells(wrapper)).toContainEqual(['Editor One', 'ed@example.com'])
      const roleSelect = wrapper.findAll('select.member-select')[1]
      expect(roleSelect.attributes('aria-label')).toBe('Rol van Editor One (ed@example.com)')
    })
  })

  describe('isOnlyOwner() / ownerCount', () => {
    it('disables the role select and hides delete for the sole owner', async () => {
      membersList.mockResolvedValue([owner, editor])
      const wrapper = await mountPage()

      const selects = wrapper.findAll('select.member-select')
      expect((selects[0].element as HTMLSelectElement).disabled).toBe(true)
      expect((selects[1].element as HTMLSelectElement).disabled).toBe(false)

      const dropdowns = wrapper.findAll('.member-col--role nldd-dropdown')
      expect(dropdowns[0].attributes('disabled')).toBeDefined()
      expect(dropdowns[1].attributes('disabled')).toBeUndefined()

      const deleteButtons = wrapper.findAll('nldd-button.member-delete')
      expect(deleteButtons).toHaveLength(2)
      expect(deleteButtons[0].attributes('appearance')).toBe('destructive')
      expect(deleteButtons[0].attributes('text')).toBe('Verwijderen')
      // The sole owner keeps the button but cannot use it.
      expect(deleteButtons[0].attributes('disabled')).toBeDefined()
      expect(deleteButtons[0].attributes('accessible-label')).toBe('Owner One (owner@example.com) verwijderen uit dit project')
      expect(deleteButtons[1].attributes('disabled')).toBeUndefined()

      // The reason is on the row for everyone, not only in a label of a
      // control nobody can reach.
      expect(whoCells(wrapper)).toEqual([['Owner One', SOLE_OWNER], ['Editor One', 'ed@example.com']])

      // The narrow-screen menu holds the same controls, switched off the same way.
      const menus = wrapper.findAll('.member-col--menu')
      expect(menus[0].findAll('nldd-menu-item').every((i) => i.attributes('disabled') !== undefined)).toBe(true)
      expect(menus[1].findAll('nldd-menu-item').every((i) => i.attributes('disabled') === undefined)).toBe(true)
    })

    it('enables owner controls when there is more than one owner', async () => {
      membersList.mockResolvedValue([owner, owner2])
      const wrapper = await mountPage()

      const selects = wrapper.findAll('select.member-select')
      expect((selects[0].element as HTMLSelectElement).disabled).toBe(false)
      expect((selects[1].element as HTMLSelectElement).disabled).toBe(false)

      const buttons = wrapper.findAll('nldd-button.member-delete')
      expect(buttons).toHaveLength(2)
      expect(buttons.every((b) => b.attributes('disabled') === undefined)).toBe(true)
      expect(whoCells(wrapper)).toEqual([['Owner One', 'owner@example.com'], ['Owner Two', 'owner2@example.com']])
    })

    it('treats a non-owner with a single owner present as not the only owner', async () => {
      membersList.mockResolvedValue([owner, editor])
      const wrapper = await mountPage()
      const selects = wrapper.findAll('select.member-select')
      expect((selects[1].element as HTMLSelectElement).disabled).toBe(false)
    })
  })

  describe('handleInvite()', () => {
    it('returns early without calling add() when the email is empty', async () => {
      const wrapper = await mountPage()
      await wrapper.find('form').trigger('submit.prevent')
      await flushPromises()
      expect(membersAdd).not.toHaveBeenCalled()
      const field = wrapper.find('[input-id="inviteEmail"]')
      expect(field.attributes('invalid')).toBe('true')
      expect(field.attributes('unmet')).toBe('invite-email-error')
      expect(wrapper.find('form').attributes('novalidate')).toBeDefined()
      expect(wrapper.find('nldd-validation-item#invite-email-error').text()).toBe('Vul een e-mailadres in.')
    })

    it('rejects an address that is not shaped like an email', async () => {
      const wrapper = await mountPage()
      wrapper.find('[input-id="inviteEmail"]').element
        .dispatchEvent(new CustomEvent('input', { detail: { value: 'geen-adres' } }))
      await wrapper.find('form').trigger('submit.prevent')
      await flushPromises()
      expect(membersAdd).not.toHaveBeenCalled()
      expect(wrapper.find('nldd-validation-item').text())
        .toBe('Vul een geldig e-mailadres in, bijvoorbeeld naam@organisatie.nl.')
    })

    it('clears the error as soon as the field is edited again', async () => {
      const wrapper = await mountPage()
      await wrapper.find('form').trigger('submit.prevent')
      await flushPromises()
      expect(wrapper.find('nldd-validation-item').text()).not.toBe('')

      wrapper.find('[input-id="inviteEmail"]').element
        .dispatchEvent(new CustomEvent('input', { detail: { value: 'a@b.nl' } }))
      await flushPromises()
      // The list is only rendered while there is something to say, so editing
      // the field takes it away rather than leaving an empty one behind.
      expect(wrapper.find('nldd-validation-item').exists()).toBe(false)
      expect(wrapper.find('[input-id="inviteEmail"]').attributes('invalid')).toBeUndefined()
      expect(wrapper.find('[input-id="inviteEmail"]').attributes('unmet')).toBeUndefined()
    })

    it('trims surrounding whitespace before validating and sending', async () => {
      const wrapper = await mountPage()
      wrapper.find('[input-id="inviteEmail"]').element
        .dispatchEvent(new CustomEvent('input', { detail: { value: '  ruimte@example.com  ' } }))
      await wrapper.find('form').trigger('submit.prevent')
      await flushPromises()
      expect(membersAdd).toHaveBeenCalledWith('p1', 'ruimte@example.com', 'editor')
    })

    it('adds the member, refreshes the list and clears the email on success', async () => {
      const wrapper = await mountPage()
      membersList.mockClear()
      membersList.mockResolvedValue([owner, editor, makeMember({ userId: 'inv', email: 'new@example.com', displayName: 'New', role: 'editor' })])

      const emailField = wrapper.find('[input-id="inviteEmail"]')
      emailField.element.dispatchEvent(new CustomEvent('input', { detail: { value: 'new@example.com' } }))
      await wrapper.find('form').trigger('submit.prevent')
      await flushPromises()

      expect(membersAdd).toHaveBeenCalledWith('p1', 'new@example.com', 'editor')
      expect(membersList).toHaveBeenCalledWith('p1', 1, 100)
      expect(emailField.attributes('value')).toBe('')
    })

    it('falls back to target.value when the input event carries no detail', async () => {
      const wrapper = await mountPage()
      const host = wrapper.find('[input-id="inviteEmail"]').element as HTMLElement & { value?: string }
      host.value = 'fallback@example.com'
      host.dispatchEvent(new CustomEvent('input'))
      await wrapper.find('form').trigger('submit.prevent')
      await flushPromises()
      expect(membersAdd).toHaveBeenCalledWith('p1', 'fallback@example.com', 'editor')
    })

    it('uses the selected role when inviting', async () => {
      const wrapper = await mountPage()
      wrapper.find('[input-id="inviteEmail"]').element.dispatchEvent(
        new CustomEvent('input', { detail: { value: 'viewer@example.com' } }),
      )
      await wrapper.find('#inviteRole').setValue('viewer')
      await wrapper.find('form').trigger('submit.prevent')
      await flushPromises()
      expect(membersAdd).toHaveBeenCalledWith('p1', 'viewer@example.com', 'viewer')
    })

    it('shows the error message from the thrown error (catch branch)', async () => {
      const wrapper = await mountPage()
      membersAdd.mockRejectedValueOnce(new Error('E-mailadres al uitgenodigd'))
      wrapper.find('[input-id="inviteEmail"]').element.dispatchEvent(
        new CustomEvent('input', { detail: { value: 'dup@example.com' } }),
      )
      await wrapper.find('form').trigger('submit.prevent')
      await flushPromises()
      expect(wrapper.find('nldd-banner').attributes('text')).toBe('E-mailadres al uitgenodigd')
    })

    it('clears a previous error on a subsequent successful invite', async () => {
      const wrapper = await mountPage()
      membersAdd.mockRejectedValueOnce(new Error('Eerdere fout'))
      wrapper.find('[input-id="inviteEmail"]').element.dispatchEvent(
        new CustomEvent('input', { detail: { value: 'a@example.com' } }),
      )
      await wrapper.find('form').trigger('submit.prevent')
      await flushPromises()
      expect(wrapper.find('nldd-banner').exists()).toBe(true)

      wrapper.find('[input-id="inviteEmail"]').element.dispatchEvent(
        new CustomEvent('input', { detail: { value: 'b@example.com' } }),
      )
      await wrapper.find('form').trigger('submit.prevent')
      await flushPromises()
      expect(wrapper.find('nldd-banner').exists()).toBe(false)
    })
  })

  describe('role change', () => {
    const saveButton = (wrapper: MountedPage) => wrapper.find('nldd-button.member-role-save')

    it('holds a chosen role until it is saved with the button', async () => {
      const wrapper = await mountPage()
      expect(saveButton(wrapper).exists()).toBe(false)

      const select = wrapper.findAll('select.member-select')[1]
      await select.setValue('owner')
      await select.setValue('viewer')
      await flushPromises()
      expect(membersUpdate).not.toHaveBeenCalled()
      expect(saveButton(wrapper).attributes('accessible-label')).toBe('Rol van Editor One (ed@example.com) opslaan')

      // Back to the current role: nothing to save.
      await select.setValue('editor')
      expect(saveButton(wrapper).exists()).toBe(false)
    })

    it('asks before leaving with a role chosen but not saved', async () => {
      const wrapper = await mountPage()
      const leave = routeLeaveGuards.at(-1)!
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
      const unload = () => {
        const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent
        window.dispatchEvent(event)
        return event.defaultPrevented
      }
      expect(leave()).toBe(true)
      expect(unload()).toBe(false)
      expect(confirm).not.toHaveBeenCalled()

      await wrapper.findAll('select.member-select')[1].setValue('viewer')

      expect(leave()).toBe(false)
      expect(confirm).toHaveBeenCalledWith(
        'Je hebt een rol gewijzigd maar nog niet opgeslagen. Wil je deze pagina verlaten?')
      confirm.mockReturnValue(true)
      expect(leave()).toBe(true)
      expect(unload()).toBe(true)

      wrapper.unmount()
      expect(unload()).toBe(false)
      confirm.mockRestore()
    })

    it('saves, refreshes, confirms in a status banner and returns focus to the select', async () => {
      const wrapper = mount(ProjectMembers, { props: { projectId: 'p1' }, attachTo: document.body })
      await flushPromises()
      membersList.mockClear()
      membersList.mockResolvedValue([owner, { ...editor, role: 'viewer' }])
      const select = wrapper.findAll('select.member-select')[1]
      await select.setValue('viewer')
      await saveButton(wrapper).trigger('click')
      await flushPromises()

      expect(membersUpdate).toHaveBeenCalledWith('p1', 'ed1', 'viewer')
      expect(membersList).toHaveBeenCalledWith('p1', 1, 100)
      expect(wrapper.find('nldd-banner[variant="success"]').attributes('text'))
        .toBe('De rol van Editor One (ed@example.com) is nu Lezer.')
      expect(saveButton(wrapper).exists()).toBe(false)
      expect(document.activeElement).toBe(wrapper.findAll('select.member-select')[1].element)
      wrapper.unmount()
    })

    it('shows the error message and keeps the choice when update() rejects', async () => {
      const wrapper = await mountPage()
      membersUpdate.mockRejectedValueOnce(new Error('Rol kan niet gewijzigd'))
      await wrapper.findAll('select.member-select')[1].setValue('commenter')
      await saveButton(wrapper).trigger('click')
      await flushPromises()
      expect(wrapper.find('nldd-banner').attributes('text')).toBe('Rol kan niet gewijzigd')
      expect(wrapper.find('nldd-banner[variant="success"]').exists()).toBe(false)
      expect(saveButton(wrapper).exists()).toBe(true)
    })

    it('saves a role chosen in the narrow-screen menu', async () => {
      const wrapper = await mountPage()
      const menu = wrapper.findAll('.member-col--menu')[1]
      expect(menu.attributes('hide-above')).toBe('sm')
      expect(menu.find('nldd-icon-button').attributes('text')).toBe('Acties voor Editor One (ed@example.com)')
      expect(menu.find('nldd-menu-group').attributes('text')).toBe('Rol')

      const items = menu.findAll('nldd-menu-group nldd-menu-item')
      expect(items.map((i) => i.attributes('text'))).toEqual(['Project eigenaar', 'Bewerker', 'Commentator', 'Lezer'])
      expect(items.every((i) => i.attributes('type') === 'radio')).toBe(true)
      expect(items.map((i) => i.attributes('selected') !== undefined)).toEqual([false, true, false, false])

      await items[2].trigger('select')
      await flushPromises()
      expect(membersUpdate).toHaveBeenCalledWith('p1', 'ed1', 'commenter')
    })

    it('does not save the role the member already has', async () => {
      const wrapper = await mountPage()
      await wrapper.findAll('.member-col--menu')[1].findAll('nldd-menu-group nldd-menu-item')[1].trigger('select')
      await flushPromises()
      expect(membersUpdate).not.toHaveBeenCalled()
    })

    it('hides the in-row controls on a narrow list and the menu on a wide one', async () => {
      const wrapper = await mountPage()
      const row = wrapper.findAll('.member-row')[0]
      expect(row.find('.member-col--role').attributes('hide-below')).toBe('md')
      expect(row.find('nldd-spacer-cell').attributes('hide-below')).toBe('md')
      expect(row.find('.member-col--action').attributes('hide-below')).toBe('md')
      expect(row.find('.member-col--menu').attributes('hide-above')).toBe('sm')
    })
  })

  describe('delete modal (watch + open/close + confirmRemove)', () => {
    it('opens the dialog from the narrow-screen menu too', async () => {
      const wrapper = await mountPage()
      const host = stubModal(wrapper)
      const remove = wrapper.findAll('.member-col--menu')[1].find('nldd-menu-item[text="Verwijder"]')
      expect(remove.attributes('destructive')).toBeDefined()
      await remove.trigger('select')
      await flushPromises()
      expect(host.show).toHaveBeenCalledTimes(1)
      expect(wrapper.find('nldd-modal-dialog strong').text()).toBe('Editor One (ed@example.com)')
    })

    it('opens the dialog via show() when the delete button is clicked', async () => {
      const wrapper = await mountPage()
      const host = stubModal(wrapper)

      await deleteAction(wrapper, 1).trigger('click')
      await flushPromises()

      expect(host.show).toHaveBeenCalledTimes(1)
      expect(host.hide).not.toHaveBeenCalled()
      expect(wrapper.find('nldd-modal-dialog').attributes('text')).toBe('Lid verwijderen')
      expect(wrapper.find('nldd-modal-dialog strong').text()).toBe('Editor One (ed@example.com)')
    })

    it('opens and closes without crashing while the element is not upgraded (no show/hide)', async () => {
      const wrapper = await mountPage()

      await deleteAction(wrapper, 1).trigger('click')
      await flushPromises()
      expect(wrapper.find('nldd-modal-dialog strong').text()).toBe('Editor One (ed@example.com)')

      await modalButton(wrapper, 'Annuleer').trigger('click')
      await flushPromises()
      expect(wrapper.find('nldd-modal-dialog strong').text()).toBe('')
    })

    it('returns early in the open-state watch when the dialog ref is null (defensive guard)', async () => {
      const wrapper = await mountPage()
      ;(wrapper.vm as unknown as { deleteDialogRef: HTMLElement | null }).deleteDialogRef = null

      await deleteAction(wrapper, 1).trigger('click')
      await flushPromises()
      expect(wrapper.find('nldd-modal-dialog strong').text()).toBe('Editor One (ed@example.com)')
    })

    it('closes the dialog via hide() and clears memberToDelete on cancel', async () => {
      const wrapper = await mountPage()
      const host = stubModal(wrapper)

      await deleteAction(wrapper, 1).trigger('click')
      await flushPromises()

      await modalButton(wrapper, 'Annuleer').trigger('click')
      await flushPromises()

      expect(host.hide).toHaveBeenCalledTimes(1)
      expect(wrapper.find('nldd-modal-dialog strong').text()).toBe('')
    })

    it('routes the modal close event (Esc) through the shared open-state', async () => {
      const wrapper = await mountPage()
      stubModal(wrapper)

      await deleteAction(wrapper, 1).trigger('click')
      await flushPromises()

      wrapper.find('nldd-modal-dialog').element.dispatchEvent(new CustomEvent('close'))
      await flushPromises()

      expect(wrapper.find('nldd-modal-dialog strong').text()).toBe('')
    })

    it('ignores a close event when the modal is already closed (own hide())', async () => {
      const wrapper = await mountPage()
      const host = stubModal(wrapper)

      wrapper.find('nldd-modal-dialog').element.dispatchEvent(new CustomEvent('close'))
      await flushPromises()

      expect(host.hide).not.toHaveBeenCalled()
    })

    it('removes the member from the list on confirm (success branch)', async () => {
      const wrapper = await mountPage()
      stubModal(wrapper)
      // After the remove the list is re-fetched; the server now returns only the owner.
      membersList.mockResolvedValueOnce([owner])

      await deleteAction(wrapper, 1).trigger('click')
      await flushPromises()

      await modalButton(wrapper, 'Verwijderen').trigger('click')
      await flushPromises()

      expect(membersRemove).toHaveBeenCalledWith('p1', 'ed1')
      expect(whoCells(wrapper)).not.toContainEqual(['Editor One', 'ed@example.com'])
      expect(whoCells(wrapper)).toContainEqual(['Owner One', SOLE_OWNER])
      expect(wrapper.find('nldd-banner[variant="success"]').attributes('text'))
        .toBe('Editor One (ed@example.com) is verwijderd uit dit project.')
    })

    it('moves focus to the list once the removed row is gone', async () => {
      const wrapper = mount(ProjectMembers, { props: { projectId: 'p1' }, attachTo: document.body })
      await flushPromises()
      stubModal(wrapper)
      membersList.mockResolvedValueOnce([owner])
      const list = wrapper.find('nldd-list').element as HTMLElement
      expect(list.getAttribute('type')).toBe('form')
      expect(list.getAttribute('tabindex')).toBe('-1')

      await deleteAction(wrapper, 1).trigger('click')
      await modalButton(wrapper, 'Verwijderen').trigger('click')
      await flushPromises()

      expect(document.activeElement).toBe(list)
      wrapper.unmount()
    })

    it('shows the error message and still closes when remove() rejects (catch + finally)', async () => {
      const wrapper = await mountPage()
      const host = stubModal(wrapper)
      membersRemove.mockRejectedValueOnce(new Error('Verwijderen mislukt'))

      await deleteAction(wrapper, 1).trigger('click')
      await flushPromises()

      await modalButton(wrapper, 'Verwijderen').trigger('click')
      await flushPromises()

      expect(wrapper.find('nldd-banner').attributes('text')).toBe('Verwijderen mislukt')
      expect(host.hide).toHaveBeenCalledTimes(1)
      expect(whoCells(wrapper)).toContainEqual(['Editor One', 'ed@example.com'])
    })

    it('returns early in confirmRemove when there is no member to delete', async () => {
      const wrapper = await mountPage()
      stubModal(wrapper)

      await deleteAction(wrapper, 1).trigger('click')
      await flushPromises()
      await modalButton(wrapper, 'Annuleer').trigger('click')
      await flushPromises()

      await modalButton(wrapper, 'Verwijderen').trigger('click')
      await flushPromises()

      expect(membersRemove).not.toHaveBeenCalled()
    })

    it('calls hide() on unmount', async () => {
      const wrapper = await mountPage()
      const host = stubModal(wrapper)

      wrapper.unmount()
      expect(host.hide).toHaveBeenCalledTimes(1)
    })

    it('unmounts without crashing while the element is not upgraded (no hide)', async () => {
      const wrapper = await mountPage()
      wrapper.unmount()
    })

    it('skips the unmount hide when the dialog ref is null', async () => {
      const wrapper = await mountPage()
      ;(wrapper.vm as unknown as { deleteDialogRef: HTMLElement | null }).deleteDialogRef = null
      wrapper.unmount()
    })
  })
})

describe('ProjectMembers — load more', () => {
  it('shows a load-more button and appends the next page', async () => {
    membersList
      .mockResolvedValueOnce({ items: [owner, editor], total: 3 })
      .mockResolvedValueOnce({ items: [owner2], total: 3 })
    const wrapper = await mountPage()
    const more = wrapper.find('.version-list__more nldd-button')
    expect(more.exists()).toBe(true)
    expect(more.attributes('text')).toContain('leden')
    await more.trigger('click')
    await flushPromises()
    expect(wrapper.find('.version-list__more').exists()).toBe(false)
  })

  it('shows an error when loading more fails', async () => {
    membersList
      .mockResolvedValueOnce({ items: [owner, editor], total: 3 })
      .mockRejectedValueOnce(new Error('netwerk'))
    const wrapper = await mountPage()
    await wrapper.find('.version-list__more nldd-button').trigger('click')
    await flushPromises()
    expect(wrapper.find('.version-list__error').text()).toContain('mislukt')
  })

  describe('read-only for a member who is not an owner', () => {
    it('lists the members and their roles without anything to manage', async () => {
      projectsGet.mockResolvedValue({ id: 'p1', role: 'editor' })
      const wrapper = await mountPage()

      expect(projectsGet).toHaveBeenCalledWith('p1')
      expect(wrapper.find('h1').text()).toBe('Leden')
      expect(document.title).toBe('Leden - Invulhulpen')
      expect(wrapper.find('nldd-list').attributes('type')).toBe('list')
      expect(wrapper.findAll('.member-row .member-col--role').map((cell) => cell.attributes('text')))
        .toEqual(['Project eigenaar', 'Bewerker'])
      // How to hand over the last owner role is only news to whoever can do it.
      expect(whoCells(wrapper).flat().join(' ')).not.toContain('Enige eigenaar')
      expect(wrapper.find('select').exists()).toBe(false)
      expect(wrapper.find('.member-col--action').exists()).toBe(false)
      expect(wrapper.find('.member-col--menu').exists()).toBe(false)
      expect(wrapper.find('form').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Lid toevoegen')
    })

    it('shows the management controls to an owner', async () => {
      const wrapper = await mountPage()

      expect(wrapper.find('h1').text()).toBe('Leden beheren')
      expect(document.title).toBe('Leden beheren - Invulhulpen')
      expect(wrapper.find('nldd-list').attributes('type')).toBe('form')
      expect(wrapper.find('select').exists()).toBe(true)
      expect(wrapper.find('form').exists()).toBe(true)
    })

    it('still lists the members, read-only, when the role cannot be read', async () => {
      projectsGet.mockRejectedValue(new Error('netwerk'))
      const wrapper = await mountPage()

      expect(wrapper.find('nldd-banner').attributes('text'))
        .toBe('Kan niet nagaan of je leden mag beheren. Probeer het later opnieuw.')
      expect(wrapper.findAll('.member-row')).toHaveLength(2)
      expect(wrapper.find('form').exists()).toBe(false)
    })

    it('reports the member list, not the role, when both fail', async () => {
      membersList.mockRejectedValue(new Error('netwerk'))
      projectsGet.mockRejectedValue(new Error('netwerk'))
      const wrapper = await mountPage()

      expect(wrapper.find('nldd-banner').attributes('text')).toBe('Kan leden niet laden. Probeer het later opnieuw.')
    })

    it('drops the management controls once an owner removes themselves', async () => {
      membersList.mockResolvedValue([owner, owner2])
      const wrapper = await mountPage()
      stubModal(wrapper)

      membersList.mockRejectedValue(new Error('Geen lid van dit project'))
      projectsGet.mockRejectedValue(new Error('Geen lid van dit project'))
      await deleteAction(wrapper, 0).trigger('click')
      await flushPromises()
      await modalButton(wrapper, 'Verwijderen').trigger('click')
      await flushPromises()

      expect(membersRemove).toHaveBeenCalledWith('p1', 'owner1')
      expect(wrapper.find('form').exists()).toBe(false)
      expect(wrapper.find('select').exists()).toBe(false)
    })

    it('drops the management controls once an owner makes themselves editor, and keeps focus on the list', async () => {
      membersList.mockResolvedValue([owner, owner2])
      const wrapper = mount(ProjectMembers, { props: { projectId: 'p1' }, attachTo: document.body })
      await flushPromises()
      expect(wrapper.find('form').exists()).toBe(true)

      projectsGet.mockResolvedValue({ id: 'p1', role: 'editor' })
      await wrapper.findAll('select.member-select')[0].setValue('editor')
      await wrapper.find('nldd-button.member-role-save').trigger('click')
      await flushPromises()

      expect(membersUpdate).toHaveBeenCalledWith('p1', 'owner1', 'editor')
      expect(wrapper.find('h1').text()).toBe('Leden')
      expect(wrapper.find('form').exists()).toBe(false)
      expect(document.activeElement).toBe(wrapper.find('nldd-list').element)
      wrapper.unmount()
    })
  })
})
