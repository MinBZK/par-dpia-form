import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, ref } from 'vue'
import { useAnswerStore, type ImageValue } from '../../src/stores/answers'
import { type FlatTask, useTaskStore } from '../../src/stores/tasks'
import { FormType, type Task } from '../../src/models/dpia'
import ImageField from '../../src/components/task/ImageField.vue'
import { CONTENT_READONLY_KEY, FIELD_PRESENCE_KEY } from '../../src/injectionKeys'

// resizeImageToDataUri touches canvas/Image APIs that jsdom does not implement; mock it.
const resizeMock = vi.fn<(file: File) => Promise<string>>()
vi.mock('../../src/utils/imageResize', () => ({
  resizeImageToDataUri: (file: File) => resizeMock(file),
}))

const RASTER_DATA_URI = 'data:image/webp;base64,UklGRiQAAABXRUJQ'

const task: FlatTask = {
  id: '2.1.3',
  task: 'Voeg een afbeelding toe',
  type: ['image'],
  parentId: null,
  childrenIds: [],
}

function mountField(props: Partial<{ instanceId: string; label: string; description: string }> = {}, readonly = false) {
  return mount(ImageField, {
    global: { provide: { [CONTENT_READONLY_KEY as symbol]: ref(readonly) } },
    props: {
      task,
      instanceId: props.instanceId ?? 'img-1',
      ...(props.label !== undefined ? { label: props.label } : {}),
      ...(props.description !== undefined ? { description: props.description } : {}),
    },
  })
}

function makeFile(): File {
  return new File(['x'], 'pic.png', { type: 'image/png' })
}

function setImageAnswer(store: ReturnType<typeof useAnswerStore>, instanceId: string, value: ImageValue) {
  store.setAnswer(instanceId, value)
}

// NLDD fields commit their value via a change CustomEvent carrying event.detail.value.
function dispatchNlddChange(el: Element, value: string) {
  el.dispatchEvent(new CustomEvent('change', { detail: { value } }))
}

describe('ImageField.vue', () => {
  let store: ReturnType<typeof useAnswerStore>

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useAnswerStore()
    resizeMock.mockReset()
    resizeMock.mockResolvedValue(RASTER_DATA_URI)
  })

  describe('empty state (no answer)', () => {
    it('shows the dropzone and hides preview/legacy/error/processing', () => {
      const wrapper = mountField()
      expect(wrapper.find('.image-dropzone').exists()).toBe(true)
      expect(wrapper.text()).toContain('Sleep een afbeelding hierheen of klik om te uploaden')
      expect(wrapper.find('.image-preview').exists()).toBe(false)
      expect(wrapper.find('nldd-banner').exists()).toBe(false)
      expect(wrapper.find('[role="status"]').exists()).toBe(false)
    })

    it('sets the file input aria-label when no label prop is given', () => {
      const wrapper = mountField()
      const input = wrapper.find('input[type="file"]')
      expect(input.attributes('aria-label')).toBe('Afbeelding uploaden')
      expect(input.attributes('aria-labelledby')).toBeUndefined()
      expect(wrapper.find('.image-dropzone').attributes('aria-describedby')).toBeUndefined()
    })

    it('sets aria-labelledby on the file input and aria-describedby on dropzone when a label is given', () => {
      const wrapper = mountField({ label: 'Mijn afbeelding' })
      const input = wrapper.find('input[type="file"]')
      expect(input.attributes('aria-labelledby')).toBe(`label-${task.id}-img-1`)
      expect(input.attributes('aria-label')).toBeUndefined()
      expect(wrapper.find('.image-dropzone').attributes('aria-describedby')).toBe(`label-${task.id}-img-1`)
    })

    it('adds the question description to the dropzone description', () => {
      const wrapper = mountField({ label: 'Mijn afbeelding', description: 'Uitleg' })
      expect(wrapper.find('.image-dropzone').attributes('aria-describedby'))
        .toBe(`label-${task.id}-img-1 description-${task.id}-img-1`)
    })
  })

  describe('a host that follows presence', () => {
    it('adds the text that names the colleagues in the field to the dropzone description', () => {
      const wrapper = mount(ImageField, {
        global: { provide: { [FIELD_PRESENCE_KEY as symbol]: { peopleAt: () => [], fieldFocused: () => {}, fieldBlurred: () => {} } } },
        props: { task, instanceId: 'img-1', label: 'Mijn afbeelding', description: 'Uitleg' },
      })
      expect(wrapper.find('.image-dropzone').attributes('aria-describedby'))
        .toBe(`label-${task.id}-img-1 description-${task.id}-img-1 presence-${task.id}-img-1`)
    })
  })

  describe('legacy string value', () => {
    it('renders a plain-text legacy reference (non-URL) inside a span', () => {
      store.setAnswer('img-1', 'Projectplan v3 in SharePoint')
      const wrapper = mountField()
      const banner = wrapper.find('nldd-banner[variant="warning"]')
      expect(banner.exists()).toBe(true)
      expect(banner.text()).toContain('Bestaande referentie:')
      expect(banner.text()).toContain('Projectplan v3 in SharePoint')
      expect(banner.text()).toContain('Upload een afbeelding om deze referentie te vervangen.')
      expect(banner.find('a').exists()).toBe(false)
      expect(banner.find('span').text()).toBe('Projectplan v3 in SharePoint')
    })

    it('renders a legacy URL reference as a link', () => {
      store.setAnswer('img-1', 'https://example.com/diagram.png')
      const wrapper = mountField()
      const link = wrapper.find('nldd-banner[variant="warning"] a')
      expect(link.exists()).toBe(true)
      expect(link.attributes('href')).toBe('https://example.com/diagram.png')
      expect(link.attributes('target')).toBe('_blank')
    })

    it('treats an invalid URL string as a non-URL (catch branch in legacyIsUrl)', () => {
      store.setAnswer('img-1', 'not a url::::')
      const wrapper = mountField()
      const banner = wrapper.find('nldd-banner[variant="warning"]')
      expect(banner.exists()).toBe(true)
      expect(banner.find('a').exists()).toBe(false)
    })

    it('treats a non-http protocol URL as a non-URL', () => {
      store.setAnswer('img-1', 'ftp://example.com/file')
      const wrapper = mountField()
      const banner = wrapper.find('nldd-banner[variant="warning"]')
      expect(banner.exists()).toBe(true)
      expect(banner.find('a').exists()).toBe(false)
    })

    it('does not treat a data:image/ string as a legacy value', () => {
      store.setAnswer('img-1', 'data:image/png;base64,AAAA')
      const wrapper = mountField()
      expect(wrapper.find('nldd-banner[variant="warning"]').exists()).toBe(false)
    })
  })

  describe('image preview and metadata', () => {
    it('renders the preview image with the title as alt text when a title is set', () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, title: 'Diagram' })
      const wrapper = mountField()
      const img = wrapper.find('img.image-preview')
      expect(img.exists()).toBe(true)
      expect(img.attributes('src')).toBe(RASTER_DATA_URI)
      expect(img.attributes('alt')).toBe('Diagram')
    })

    it('falls back to the task text as alt when no title is set', () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI })
      const wrapper = mountField()
      const img = wrapper.find('img.image-preview')
      expect(img.attributes('alt')).toBe(task.task)
      expect(wrapper.find('nldd-text-field[input-id="image-title-img-1"]').attributes('value')).toBe('')
      expect(wrapper.find('nldd-multi-line-text-field[input-id="image-description-img-1"]').attributes('value')).toBe('')
      expect(wrapper.find('nldd-text-field[input-id="image-source-img-1"]').attributes('value')).toBe('')
    })

    it('prefills metadata fields from the stored image value', () => {
      setImageAnswer(store, 'img-1', {
        data: RASTER_DATA_URI,
        title: 'T',
        description: 'D',
        source: 'S',
      })
      const wrapper = mountField()
      const labels = wrapper.findAll('nldd-form-field').map((f) => f.attributes('label'))
      expect(labels).toEqual(['Titel', 'Omschrijving', 'Bron'])
      expect(wrapper.find('nldd-text-field[input-id="image-title-img-1"]').attributes('value')).toBe('T')
      expect(wrapper.find('nldd-multi-line-text-field[input-id="image-description-img-1"]').attributes('value')).toBe('D')
      expect(wrapper.find('nldd-text-field[input-id="image-source-img-1"]').attributes('value')).toBe('S')
    })
  })

  describe('while somebody types in one of the texts', () => {
    const FIELDS = [
      ['title', 'nldd-text-field'],
      ['description', 'nldd-multi-line-text-field'],
      ['source', 'nldd-text-field'],
    ] as const

    it.each(FIELDS)('keeps the %s when something else about the image changes', async (name, tag) => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, [name]: 'Oud' })
      const wrapper = mountField()
      const field = wrapper.find(`${tag}[input-id="image-${name}-img-1"]`)
      field.element.dispatchEvent(new CustomEvent('input', { detail: { value: 'Nieuw, nog bez' } }))
      const [other] = FIELDS.map(([each]) => each).filter((each) => each !== name)
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, [name]: 'Van een ander', [other]: 'Ook van een ander' })
      await nextTick()
      expect(field.attributes('value')).toBe('Nieuw, nog bez')
      expect(store.getAnswer('img-1')).toMatchObject({ [name]: 'Van een ander' })

      dispatchNlddChange(field.element, 'Nieuw ')
      await nextTick()
      expect(field.attributes('value')).toBe('Nieuw')
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI, [name]: 'Nieuw', [other]: 'Ook van een ander' })
    })

    // A browser sends no `change` for a text that is back to what it was.
    it.each(FIELDS)('follows the %s again once its field is left, also without a change', async (name, tag) => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, [name]: 'Oud' })
      const wrapper = mountField()
      const field = wrapper.find(`${tag}[input-id="image-${name}-img-1"]`)
      field.element.dispatchEvent(new CustomEvent('input', { detail: { value: 'Oud!' } }))
      field.element.dispatchEvent(new CustomEvent('input', { detail: { value: 'Oud' } }))
      await field.trigger('focusout')
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, [name]: 'Van een ander' })
      await nextTick()
      expect(field.attributes('value')).toBe('Van een ander')
    })

    it('takes nothing along to another question', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI })
      setImageAnswer(store, 'img-2', { data: RASTER_DATA_URI, title: 'Tweede' })
      const wrapper = mountField()
      wrapper.find('[input-id="image-title-img-1"]').element.dispatchEvent(new CustomEvent('input', { detail: { value: 'Eerste' } }))
      await wrapper.setProps({ instanceId: 'img-2' })
      expect(wrapper.find('[input-id="image-title-img-2"]').attributes('value')).toBe('Tweede')
    })
  })

  describe('updateMetadata via @change handlers', () => {
    it('sets a trimmed title and persists it', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI })
      const wrapper = mountField()
      const field = wrapper.find('nldd-text-field[input-id="image-title-img-1"]')
      dispatchNlddChange(field.element, '  Nieuwe titel  ')
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI, title: 'Nieuwe titel' })
    })

    it('removes the field when the trimmed value is empty', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, source: 'oude bron' })
      const wrapper = mountField()
      const field = wrapper.find('nldd-text-field[input-id="image-source-img-1"]')
      dispatchNlddChange(field.element, '   ')
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI })
    })

    it('updates the description from the change event detail', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI })
      const wrapper = mountField()
      const field = wrapper.find('nldd-multi-line-text-field[input-id="image-description-img-1"]')
      dispatchNlddChange(field.element, 'Beschrijving')
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI, description: 'Beschrijving' })
    })

    it('falls back to target.value when the change event carries no detail', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI })
      const wrapper = mountField()
      const field = wrapper.find('nldd-text-field[input-id="image-title-img-1"]')
      ;(field.element as HTMLInputElement).value = 'Native titel'
      field.element.dispatchEvent(new Event('change'))
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI, title: 'Native titel' })
    })
  })

  describe('processFile success and error paths', () => {
    it('processes a selected file and stores the resulting data URI', async () => {
      const wrapper = mountField()
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      await nextTick()
      expect(resizeMock).toHaveBeenCalledTimes(1)
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI })
      expect(el.value).toBe('')
      expect(wrapper.find('img.image-preview').exists()).toBe(true)
    })

    it('shows the processing indicator while the resize promise is pending', async () => {
      let resolve!: (uri: string) => void
      resizeMock.mockReturnValue(new Promise<string>((r) => { resolve = r }))
      const wrapper = mountField()
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await nextTick()
      expect(wrapper.find('[role="status"]').text()).toBe('Bezig met verwerken...')
      // The dropzone stays, so keyboard focus is not dropped while processing.
      const dropzone = wrapper.find('.image-dropzone')
      expect(dropzone.attributes('aria-disabled')).toBe('true')
      const clickSpy = vi.spyOn(el, 'click').mockImplementation(() => {})
      await dropzone.trigger('click')
      expect(clickSpy).not.toHaveBeenCalled()
      await dropzone.trigger('drop', { dataTransfer: { files: [makeFile()] } })
      expect(resizeMock).toHaveBeenCalledTimes(1)
      resolve(RASTER_DATA_URI)
      await flushPromises()
      await nextTick()
      expect(wrapper.find('[role="status"]').exists()).toBe(false)
    })

    it('shows the Error message when resize throws an Error', async () => {
      resizeMock.mockRejectedValue(new Error('Bestand te groot'))
      const wrapper = mountField()
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      await nextTick()
      const banner = wrapper.find('nldd-banner[variant="critical"]')
      expect(banner.exists()).toBe(true)
      expect(banner.attributes('text')).toBe('Bestand te groot')
    })

    it('shows a generic message when resize rejects with a non-Error', async () => {
      resizeMock.mockRejectedValue('boom')
      const wrapper = mountField()
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      await nextTick()
      expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text')).toBe('Er is een fout opgetreden.')
    })

    it('does nothing when no file is selected (handleFileSelect early return)', async () => {
      const wrapper = mountField()
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      expect(resizeMock).not.toHaveBeenCalled()
    })
  })

  describe('processFile source carry-over', () => {
    it('keeps the existing image source when replacing the image', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, source: 'bestaande bron' })
      const wrapper = mountField()
      const replaceBtn = wrapper.findAll('nldd-button').find((b) => b.attributes('text') === 'Vervang afbeelding')
      expect(replaceBtn).toBeDefined()
      await replaceBtn!.trigger('click')
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI, source: 'bestaande bron' })
    })

    it('adopts a legacy URL as the source when uploading the first image', async () => {
      store.setAnswer('img-1', 'https://example.com/old.png')
      const wrapper = mountField()
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({
        data: RASTER_DATA_URI,
        source: 'https://example.com/old.png',
      })
    })
  })

  describe('saveImageValue merge branches', () => {
    it('merges all metadata fields from the existing value when only data changes', async () => {
      setImageAnswer(store, 'img-1', {
        data: 'data:image/png;base64,OLD',
        title: 'Titel',
        description: 'Omschrijving',
        source: 'Bron',
      })
      const wrapper = mountField()
      const replaceBtn = wrapper.findAll('nldd-button').find((b) => b.attributes('text') === 'Vervang afbeelding')!
      await replaceBtn.trigger('click')
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({
        data: RASTER_DATA_URI,
        title: 'Titel',
        description: 'Omschrijving',
        source: 'Bron',
      })
    })

    it('evaluates current?.source when replacing an image that has no source', async () => {
      setImageAnswer(store, 'img-1', { data: 'data:image/png;base64,OLD', title: 'Alleen titel' })
      const wrapper = mountField()
      const replaceBtn = wrapper.findAll('nldd-button').find((b) => b.attributes('text') === 'Vervang afbeelding')!
      await replaceBtn.trigger('click')
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI, title: 'Alleen titel' })
    })

    it('falls back to current.data when the resize dependency yields a nullish data URI', async () => {
      setImageAnswer(store, 'img-1', { data: 'data:image/png;base64,OLD', title: 'Behoud' })
      const wrapper = mountField()
      resizeMock.mockResolvedValue(undefined as unknown as string)
      const replaceBtn = wrapper.findAll('nldd-button').find((b) => b.attributes('text') === 'Vervang afbeelding')!
      await replaceBtn.trigger('click')
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({ data: 'data:image/png;base64,OLD', title: 'Behoud' })
    })

    it('falls back to an empty data string when no current image exists and resize yields nullish', async () => {
      const wrapper = mountField()
      resizeMock.mockResolvedValue(undefined as unknown as string)
      const fileInput = wrapper.find('input[type="file"]')
      const el = fileInput.element as HTMLInputElement
      Object.defineProperty(el, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({ data: '' })
    })
  })

  describe('imageData becoming null at handler time', () => {
    it('returns early from updateMetadata when the image was removed (no current)', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, title: 'Titel' })
      const wrapper = mountField()
      const field = wrapper.find('nldd-text-field[input-id="image-title-img-1"]')
      // Remove the answer (imageData -> null) without awaiting re-render: the DOM
      // field still exists and its @change fires updateMetadata while imageData is null.
      store.removeAnswer('img-1')
      dispatchNlddChange(field.element, 'genegeerd')
      await nextTick()
      expect(store.getAnswer('img-1')).toBeNull()
    })
  })

  describe('drag and drop', () => {
    it('toggles the active class on dragover/dragleave on the dropzone', async () => {
      const wrapper = mountField()
      const dropzone = wrapper.find('.image-dropzone')
      await dropzone.trigger('dragover')
      expect(wrapper.find('.image-dropzone--active').exists()).toBe(true)
      await dropzone.trigger('dragleave')
      expect(wrapper.find('.image-dropzone--active').exists()).toBe(false)
    })

    it('processes a dropped file on the empty dropzone', async () => {
      const wrapper = mountField()
      const dropzone = wrapper.find('.image-dropzone')
      await dropzone.trigger('drop', { dataTransfer: { files: [makeFile()] } })
      await flushPromises()
      await nextTick()
      expect(resizeMock).toHaveBeenCalledTimes(1)
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI })
    })

    it('ignores a drop with no file (handleDrop false branch)', async () => {
      const wrapper = mountField()
      const dropzone = wrapper.find('.image-dropzone')
      await dropzone.trigger('drop', { dataTransfer: { files: [] } })
      await flushPromises()
      expect(resizeMock).not.toHaveBeenCalled()
      expect(wrapper.find('.image-dropzone--active').exists()).toBe(false)
    })

    it('shows the replace overlay when dragging over an existing preview', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI })
      const wrapper = mountField()
      const dragDiv = wrapper
        .findAll('div')
        .find((d) => d.element.firstElementChild?.classList.contains('image-replace-target'))!
      await dragDiv.trigger('dragover')
      expect(wrapper.find('.image-replace-overlay').exists()).toBe(true)
      expect(wrapper.find('.image-replace-overlay').text()).toContain(
        'Sleep een afbeelding hierheen om de huidige afbeelding te vervangen',
      )
      await dragDiv.trigger('dragleave')
      expect(wrapper.find('.image-replace-overlay').exists()).toBe(false)
    })

    it('replaces the image by dropping onto an existing preview', async () => {
      setImageAnswer(store, 'img-1', { data: 'data:image/png;base64,OLD' })
      const wrapper = mountField()
      const dragDiv = wrapper
        .findAll('div')
        .find((d) => d.element.firstElementChild?.classList.contains('image-replace-target'))!
      await dragDiv.trigger('drop', { dataTransfer: { files: [makeFile()] } })
      await flushPromises()
      await nextTick()
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI })
    })
  })

  describe('triggerFileSelect via dropzone interactions', () => {
    it('clicks the hidden file input when the dropzone is clicked', async () => {
      const wrapper = mountField()
      const fileInput = wrapper.find('input[type="file"]').element as HTMLInputElement
      const clickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => {})
      await wrapper.find('.image-dropzone').trigger('click')
      expect(clickSpy).toHaveBeenCalledTimes(1)
    })

    it('clicks the hidden file input on Enter and Space keydown', async () => {
      const wrapper = mountField()
      const fileInput = wrapper.find('input[type="file"]').element as HTMLInputElement
      const clickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => {})
      const dropzone = wrapper.find('.image-dropzone')
      await dropzone.trigger('keydown.enter')
      await dropzone.trigger('keydown.space')
      expect(clickSpy).toHaveBeenCalledTimes(2)
    })
  })

  describe('read-only role', () => {
    it('keeps the image and its texts readable, without the controls', () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, title: 'Procesplaat', description: 'Stappen', source: 'Intranet' })
      const wrapper = mountField({}, true)
      expect(wrapper.find('.field-group').attributes('inert')).toBeUndefined()
      expect(wrapper.find('img.image-preview').attributes('alt')).toBe('Procesplaat')
      expect(wrapper.find('input[type="file"]').exists()).toBe(false)
      expect(wrapper.find('nldd-button').exists()).toBe(false)
      const fields = wrapper.findAll('nldd-text-field, nldd-multi-line-text-field')
      expect(fields).toHaveLength(3)
      for (const field of fields) expect(field.attributes('readonly')).toBeDefined()
      for (const formField of wrapper.findAll('nldd-form-field')) {
        expect(formField.attributes('optional')).toBeUndefined()
      }
    })

    it('leaves out the texts that were never filled in', () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, title: 'Procesplaat' })
      const wrapper = mountField({}, true)
      expect(wrapper.findAll('nldd-form-field').map((f) => f.attributes('label'))).toEqual(['Titel'])
    })

    it('says so when there is no image, instead of offering an upload', () => {
      const wrapper = mountField({}, true)
      expect(wrapper.find('.image-dropzone').exists()).toBe(false)
      expect(wrapper.text()).toContain('Geen afbeelding toegevoegd.')
    })

    it('shows a legacy reference without the call to upload', () => {
      store.setAnswer('img-1', 'Zie bijlage 3')
      const wrapper = mountField({}, true)
      expect(wrapper.text()).toContain('Zie bijlage 3')
      expect(wrapper.text()).not.toContain('Upload een afbeelding')
      expect(wrapper.text()).not.toContain('Geen afbeelding toegevoegd.')
    })

    it('ignores a dropped file and a metadata change', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, title: 'Procesplaat' })
      const wrapper = mountField({}, true)
      const preview = wrapper.find('.image-field__block')
      await preview.trigger('dragover')
      expect(wrapper.find('.image-replace-overlay').exists()).toBe(false)
      await preview.trigger('drop', { dataTransfer: { files: [makeFile()] } })
      dispatchNlddChange(wrapper.find('nldd-text-field').element, 'Anders')
      await flushPromises()
      expect(resizeMock).not.toHaveBeenCalled()
      expect(store.getAnswer('img-1')).toEqual({ data: RASTER_DATA_URI, title: 'Procesplaat' })
    })

    it('leaves the fields editable for an editor', () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI })
      const wrapper = mountField()
      expect(wrapper.findAll('nldd-form-field')).toHaveLength(3)
      expect(wrapper.find('nldd-text-field').attributes('readonly')).toBeUndefined()
      expect(wrapper.find('nldd-form-field').attributes('optional')).toBeDefined()
      expect(wrapper.text()).not.toContain('Geen afbeelding toegevoegd.')
    })
  })

  describe('focus after the used control disappears', () => {
    function mountAttached() {
      const wrapper = mount(ImageField, { props: { task, instanceId: 'img-1' }, attachTo: document.body })
      return wrapper
    }

    it('moves focus to the dropzone after the image is removed', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI })
      const wrapper = mountAttached()
      const button = wrapper.findAll('nldd-button').find((b) => b.attributes('text') === 'Verwijder afbeelding')
      await button!.trigger('click')
      await flushPromises()
      expect(document.activeElement).toBe(wrapper.find('.image-dropzone').element)
      wrapper.unmount()
    })

    it('moves focus to the replace button after an upload from the focused dropzone', async () => {
      const wrapper = mountAttached()
      const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus')
      ;(wrapper.find('.image-dropzone').element as HTMLElement).focus()
      focusSpy.mockClear()
      const fileInput = wrapper.find('input[type="file"]')
      Object.defineProperty(fileInput.element, 'files', { value: [makeFile()], configurable: true })
      await fileInput.trigger('change')
      await flushPromises()
      expect(focusSpy.mock.contexts).toEqual([wrapper.find('nldd-button[text="Vervang afbeelding"]').element])
      focusSpy.mockRestore()
      wrapper.unmount()
    })

    it('leaves focus alone when the upload did not start from the dropzone', async () => {
      const wrapper = mountAttached()
      const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus')
      await wrapper.find('.image-dropzone').trigger('drop', { dataTransfer: { files: [makeFile()] } })
      await flushPromises()
      expect(wrapper.find('img.image-preview').exists()).toBe(true)
      expect(focusSpy).not.toHaveBeenCalled()
      focusSpy.mockRestore()
      wrapper.unmount()
    })
  })

  describe('remove image', () => {
    it('removes the image with its title, description and source', async () => {
      setImageAnswer(store, 'img-1', { data: RASTER_DATA_URI, title: 'Procesplaat', description: 'Stappen', source: 'Intranet' })
      const wrapper = mountField()
      const button = wrapper.findAll('nldd-button').find((b) => b.attributes('text') === 'Verwijder afbeelding')
      expect(button).toBeDefined()
      await button!.trigger('click')
      expect(store.getAnswer('img-1')).toBeNull()
      expect(wrapper.find('.image-preview').exists()).toBe(false)
      expect(wrapper.find('.image-dropzone').exists()).toBe(true)
    })

    it('has no remove button while the field is empty', () => {
      const wrapper = mountField()
      expect(wrapper.findAll('nldd-button').some((b) => b.attributes('text') === 'Verwijder afbeelding')).toBe(false)
    })

    describe('inside a repeatable group', () => {
      function setupGroup(instances: number) {
        const taskStore = useTaskStore()
        taskStore.setActiveNamespace(FormType.DPIA)
        store.setActiveNamespace(FormType.DPIA)
        taskStore.init([
          {
            task: 'Voorstel', id: '1', type: ['task_group'], repeatable: false,
            tasks: [
              {
                task: 'Afbeeldingen', id: '1.2', type: ['task_group'], repeatable: true,
                tasks: [{ task: 'Afbeelding', id: '1.2.1', type: ['image'], repeatable: false }],
              },
            ],
          },
        ] as unknown as Task[], true)
        const sectionId = taskStore.getInstanceIdsForTask('1')[0]
        for (let i = 1; i < instances; i++) taskStore.addRepeatableTaskInstance('1.2', sectionId)
        const groupId = taskStore.getInstanceIdsForTask('1.2', sectionId)[0]
        const imageId = taskStore.getInstanceIdsForTask('1.2.1', groupId)[0]
        store.setAnswer(imageId, { data: RASTER_DATA_URI })
        return mount(ImageField, { props: { task: taskStore.taskById('1.2.1'), instanceId: imageId } })
      }

      it('shows the remove button when the group has one item', () => {
        const wrapper = setupGroup(1)
        expect(wrapper.findAll('nldd-button').some((b) => b.attributes('text') === 'Verwijder afbeelding')).toBe(true)
      })

      it('also counts items of a repeatable group at the top level', () => {
        const taskStore = useTaskStore()
        taskStore.setActiveNamespace(FormType.DPIA)
        store.setActiveNamespace(FormType.DPIA)
        taskStore.init([
          {
            task: 'Afbeeldingen', id: '1', type: ['task_group'], repeatable: true,
            tasks: [{ task: 'Afbeelding', id: '1.1', type: ['image'], repeatable: false }],
          },
        ] as unknown as Task[], true)
        taskStore.addRepeatableTaskInstance('1')
        const groupId = taskStore.getInstanceIdsForTask('1')[0]
        const imageId = taskStore.getInstanceIdsForTask('1.1', groupId)[0]
        store.setAnswer(imageId, { data: RASTER_DATA_URI })
        const wrapper = mount(ImageField, { props: { task: taskStore.taskById('1.1'), instanceId: imageId } })
        expect(taskStore.getInstanceIdsForTask('1')).toHaveLength(2)
        expect(wrapper.findAll('nldd-button').some((b) => b.attributes('text') === 'Verwijder afbeelding')).toBe(false)
      })

      it('leaves removing to the group button when the group has more items', () => {
        const wrapper = setupGroup(2)
        expect(wrapper.findAll('nldd-button').some((b) => b.attributes('text') === 'Verwijder afbeelding')).toBe(false)
      })
    })
  })
})
