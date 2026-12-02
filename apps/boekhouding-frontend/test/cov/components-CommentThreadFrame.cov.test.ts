/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import CommentThreadFrame from '../../src/components/CommentThreadFrame.vue'

function mountFrame(props: { flat?: boolean; background?: 'base' | 'tinted' } = {}) {
  return mount(CommentThreadFrame, {
    props,
    attrs: { class: 'comment-thread' },
    slots: { default: '<p class="inhoud">Een opmerking</p>' },
  })
}

describe('CommentThreadFrame', () => {
  it('frames a thread as a card with the given background', () => {
    const wrapper = mountFrame({ background: 'tinted' })

    expect(wrapper.element.localName).toBe('nldd-card')
    expect(wrapper.attributes('background')).toBe('tinted')
    // The class of the caller lands on the card itself.
    expect(wrapper.classes()).toContain('comment-thread')
    const inner = wrapper.get('nldd-container')
    expect(inner.attributes('padding')).toBe('12')
    expect(inner.get('.inhoud').text()).toBe('Een opmerking')
  })

  it('leaves the background to the card when none is given', () => {
    const wrapper = mountFrame()

    expect(wrapper.element.localName).toBe('nldd-card')
    expect(wrapper.attributes('background')).toBeUndefined()
  })

  it('lays the thread flat, without a card, inside another frame', () => {
    const wrapper = mountFrame({ flat: true, background: 'tinted' })

    expect(wrapper.element.localName).toBe('nldd-container')
    expect(wrapper.find('nldd-card').exists()).toBe(false)
    expect(wrapper.attributes('padding-block')).toBe('12')
    expect(wrapper.attributes('background')).toBeUndefined()
    expect(wrapper.classes()).toContain('comment-thread')
    expect(wrapper.get('.inhoud').text()).toBe('Een opmerking')
  })
})
