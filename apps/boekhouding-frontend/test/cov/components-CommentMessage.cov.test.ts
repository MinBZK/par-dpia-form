/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import CommentMessage from '../../src/components/CommentMessage.vue'

function mountMessage(overrides: Record<string, unknown> = {}) {
  return mount(CommentMessage, {
    props: {
      kind: 'opmerking',
      authorName: 'Sam',
      createdAt: '2026-04-12T10:00:00Z',
      body: 'Een opmerking',
      canEdit: true,
      canDelete: true,
      editing: false,
      editBody: '',
      ...overrides,
    },
  })
}

function menuTexts(wrapper: VueWrapper): Array<string | undefined> {
  return wrapper.findAll('nldd-menu-item').map((i) => i.attributes('text'))
}

// A menu item reports its activation as `select`.
function select(wrapper: VueWrapper, text: string) {
  wrapper.findAll('nldd-menu-item').find((i) => i.attributes('text') === text)!
    .element.dispatchEvent(new CustomEvent('select'))
}

describe('CommentMessage', () => {
  describe('focusActions', () => {
    it('puts focus on the menu button, and does nothing while it is hidden', async () => {
      const wrapper = mountMessage()
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')
      const vm = wrapper.vm as unknown as { focusActions: () => void }

      vm.focusActions()
      await flushPromises()
      expect(focus.mock.contexts).toEqual([wrapper.get('nldd-icon-button').element])

      await wrapper.setProps({ editing: true })
      vm.focusActions()
      await flushPromises()
      expect(focus).toHaveBeenCalledTimes(1)
      focus.mockRestore()
    })
  })

  describe('who, when, what', () => {
    it('renders a comment with its author, time and body', () => {
      const wrapper = mountMessage()

      expect(wrapper.element.localName).toBe('nldd-container')
      expect(wrapper.classes()).toContain('comment-item')
      expect(wrapper.classes()).not.toContain('comment-item--reply')
      expect(wrapper.get('nldd-text[weight="bold"]').text()).toBe('Sam')

      const time = wrapper.get('nldd-text.comment-item__time p time')
      expect(time.attributes('datetime')).toBe('2026-04-12T10:00:00Z')
      expect(time.text()).toBe(new Date('2026-04-12T10:00:00Z').toLocaleDateString('nl-NL', {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
      }))

      const body = wrapper.get('nldd-text.comment-item__body')
      expect(body.get('p').text()).toBe('Een opmerking')
      expect(body.find('br').exists()).toBe(false)
      // Plain text: nothing on the body itself starts an edit.
      expect(body.attributes('role')).toBeUndefined()
      expect(body.attributes('tabindex')).toBeUndefined()
    })

    it('marks a reply as one', () => {
      const wrapper = mountMessage({ kind: 'reactie' })

      expect(wrapper.classes()).toContain('comment-item')
      expect(wrapper.classes()).toContain('comment-item--reply')
    })

    it('keeps the line breaks of the body', () => {
      const wrapper = mountMessage({ body: 'Eerste regel\nTweede regel\nDerde regel' })

      const paragraph = wrapper.get('.comment-item__body p')
      expect(paragraph.findAll('br')).toHaveLength(2)
      // Each <br> sits before the line it starts.
      expect(Array.from(paragraph.element.childNodes)
        .filter((n) => n.nodeType !== Node.COMMENT_NODE)
        .map((n) => (n.nodeName === 'BR' ? '<br>' : n.textContent))
        .filter(Boolean))
        .toEqual(['Eerste regel', '<br>', 'Tweede regel', '<br>', 'Derde regel'])
    })
  })

  describe('menu', () => {
    it('offers edit and delete behind an ellipsis menu that names the comment', () => {
      const wrapper = mountMessage()

      const button = wrapper.get('nldd-icon-button')
      expect(button.attributes('icon')).toBe('ellipsis')
      expect(button.attributes('popup-type')).toBe('menu')
      expect(button.attributes('accessible-label')).toBe('Meer acties voor de opmerking van Sam')
      expect(button.find('nldd-menu[slot="popup"]').exists()).toBe(true)

      const items = wrapper.findAll('nldd-menu-item')
      expect(items.map((i) => [i.attributes('text'), i.attributes('icon')]))
        .toEqual([['Bewerk', 'pencil'], ['Verwijder', 'trash']])
      expect(items[0].attributes('destructive')).toBeUndefined()
      expect(items[1].attributes('destructive')).toBeDefined()
    })

    it('names a reply in the label of its menu', () => {
      const wrapper = mountMessage({ kind: 'reactie', authorName: 'Noor' })

      expect(wrapper.get('nldd-icon-button').attributes('accessible-label'))
        .toBe('Meer acties voor de reactie van Noor')
    })

    it('emits edit and delete when their items are selected', () => {
      const wrapper = mountMessage()

      select(wrapper, 'Bewerk')
      expect(wrapper.emitted('edit')).toHaveLength(1)
      expect(wrapper.emitted('delete')).toBeUndefined()

      select(wrapper, 'Verwijder')
      expect(wrapper.emitted('delete')).toHaveLength(1)
    })

    it('leaves out "Bewerk" when the user may only delete', () => {
      expect(menuTexts(mountMessage({ canEdit: false }))).toEqual(['Verwijder'])
    })

    it('leaves out "Verwijder" when the user may only edit', () => {
      expect(menuTexts(mountMessage({ canDelete: false }))).toEqual(['Bewerk'])
    })

    it('shows no menu when the user may do neither', () => {
      const wrapper = mountMessage({ canEdit: false, canDelete: false })

      expect(wrapper.find('nldd-icon-button').exists()).toBe(false)
    })

    it('hides the menu while the message is being edited', () => {
      const wrapper = mountMessage({ editing: true })

      expect(wrapper.find('nldd-icon-button').exists()).toBe(false)
    })
  })

  describe('edit form', () => {
    function mountEditing(overrides: Record<string, unknown> = {}) {
      return mountMessage({ editing: true, editBody: 'origineel', ...overrides })
    }

    it('replaces the body with the field and a row of "Opslaan" and "Annuleer"', () => {
      const wrapper = mountEditing()

      expect(wrapper.find('.comment-item__body').exists()).toBe(false)
      const form = wrapper.get('nldd-container.comment-item__edit')
      const field = form.get('nldd-multi-line-text-field')
      expect(field.attributes('value')).toBe('origineel')
      expect(field.attributes('accessible-label')).toBe('Opmerking bewerken')

      const row = form.get('nldd-container[layout="row"]')
      expect(Array.from(row.element.children).map((c) =>
        [c.localName, c.getAttribute('text'), c.getAttribute('appearance')]))
        .toEqual([
          ['nldd-button', 'Opslaan', 'primary'],
          ['nldd-spacer', null, null],
          ['nldd-button', 'Annuleer', 'accent-transparent'],
        ])
    })

    it('labels the field for a reply', () => {
      const wrapper = mountEditing({ kind: 'reactie' })

      expect(wrapper.get('.comment-item__edit nldd-multi-line-text-field')
        .attributes('accessible-label')).toBe('Reactie bewerken')
    })

    it('passes on what is typed, from the event detail', () => {
      const wrapper = mountEditing()

      wrapper.get('nldd-multi-line-text-field').element
        .dispatchEvent(new CustomEvent('input', { detail: { value: 'aangepast' } }))

      expect(wrapper.emitted('update:editBody')).toEqual([['aangepast']])
    })

    it('falls back to the host value when the input event carries no detail', () => {
      const wrapper = mountEditing()

      const host = wrapper.get('nldd-multi-line-text-field').element as HTMLElement & { value?: string }
      host.value = 'Zonder detail'
      host.dispatchEvent(new Event('input'))

      expect(wrapper.emitted('update:editBody')).toEqual([['Zonder detail']])
    })

    it('emits save from the button and from meta+enter', async () => {
      const wrapper = mountEditing()

      await wrapper.get('nldd-button[text="Opslaan"]').trigger('click')
      await wrapper.get('nldd-multi-line-text-field').trigger('keydown.enter.meta')

      expect(wrapper.emitted('save')).toHaveLength(2)
    })

    it('does not save on a plain enter: that is a new line', async () => {
      const wrapper = mountEditing()

      await wrapper.get('nldd-multi-line-text-field').trigger('keydown.enter')

      expect(wrapper.emitted('save')).toBeUndefined()
    })

    it('emits cancel from the button and from escape, which goes no further', async () => {
      const wrapper = mountEditing()

      await wrapper.get('nldd-button[text="Annuleer"]').trigger('click')

      const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      let bubbled = false
      wrapper.element.addEventListener('keydown', () => { bubbled = true })
      wrapper.get('nldd-multi-line-text-field').element.dispatchEvent(escape)

      expect(wrapper.emitted('cancel')).toHaveLength(2)
      expect(bubbled).toBe(false)
    })
  })
})
