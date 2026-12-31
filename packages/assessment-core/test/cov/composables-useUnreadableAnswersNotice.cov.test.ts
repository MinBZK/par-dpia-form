import { afterEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'

const downloadJsonFile = vi.fn()
vi.mock('../../src/utils/jsonExport', () => ({
  downloadJsonFile: (...args: unknown[]) => downloadJsonFile(...args),
}))

import { useUnreadableAnswersNotice } from '../../src/composables/useUnreadableAnswersNotice'
import { FormType } from '../../src/models/dpia'

function mountNotice() {
  let notice!: ReturnType<typeof useUnreadableAnswersNotice>
  const wrapper = mount(defineComponent({
    setup() {
      notice = useUnreadableAnswersNotice()
      return () => h('div')
    },
  }))
  return { wrapper, notice }
}

const shown = () => new DOMWrapper(document.body).find('nldd-notification')
const ids = (count: number) => Array.from({ length: count }, (_, i) => `x_${i + 1}`)

afterEach(() => {
  document.body.innerHTML = ''
  downloadJsonFile.mockReset()
})

describe('useUnreadableAnswersNotice', () => {
  it('stays quiet when nothing is missing', () => {
    mountNotice().notice.report([], {}, FormType.DPIA, false)
    expect(shown().exists()).toBe(false)
  })

  it('stays until it is closed and offers a copy of what is stored', async () => {
    const stored = { answers: { x_1: { value: 'a' } } }
    mountNotice().notice.report(['x_1'], stored, FormType.DPIA, false)

    expect(shown().attributes('variant')).toBe('warning')
    expect(shown().attributes('duration')).toBe('0')
    expect(shown().attributes('supporting-text')).toContain('niet om te importeren')
    await shown().find('nldd-button').trigger('click')
    expect(downloadJsonFile).toHaveBeenCalledWith(stored, expect.stringMatching(/^reservekopie_dpia_.*\.json$/))
  })

  it.each([
    [5, 'x_1, x_2, x_3, x_4, x_5.'],
    [7, 'x_1, x_2, x_3, x_4, x_5 en nog 2.'],
  ])('names at most five of %i fields', (count, text) => {
    mountNotice().notice.report(ids(count), {}, FormType.DPIA, false)
    expect(shown().attributes('supporting-text')).toContain(text)
  })

  it('only names the fields to a reader, who cannot lose them by saving', () => {
    mountNotice().notice.report(['x_1'], {}, FormType.DPIA, true)

    expect(shown().attributes('supporting-text')).toBe('De invulhulp kan deze velden niet laden: x_1.')
    expect(shown().find('nldd-button').exists()).toBe(false)
  })

  it('goes away with dismiss and with the component', () => {
    const { wrapper, notice } = mountNotice()
    notice.report(['x_1'], {}, FormType.DPIA, false)
    notice.dismiss()
    expect(shown().exists()).toBe(false)

    notice.report(['x_1'], {}, FormType.DPIA, false)
    wrapper.unmount()
    expect(shown().exists()).toBe(false)
  })
})
