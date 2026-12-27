<script setup lang="ts">
import { useTaskDependencies } from '../../composables/useTaskDependencies'
import { type Option, TaskTypeValue } from '../../models/dpia'
import { type AnswerValue, useAnswerStore } from '../../stores/answers'
import { type FlatTask } from '../../stores/tasks'
import { useTaskStore } from '../../stores/tasks'
import { usePrefixQuestionIds } from '../../composables/usePrefixQuestionIds'
import { useReferences } from '../../composables/useReferences'
import ReferenceSuggestions from '../ReferenceSuggestions.vue'
import ImageField from './ImageField.vue'
import OpenTextToolbar from './OpenTextToolbar.vue'
import { caretAfterChange } from '../../utils/caret'
import { getPlainTextWithoutDefinitions } from '../../utils/stripHtml'
import { ANSWER_QUESTION_KEY, CONTENT_READONLY_KEY, FIELD_PRESENCE_KEY, HOST_WRITES_KEY, type PresentPerson } from '../../injectionKeys'
import type { NLDDTextEditor } from '@nldd/design-system/text-editor'
import { computed, inject, nextTick, ref, watch } from 'vue'
import '@nldd/design-system/container'
import '@nldd/design-system/text'
import '@nldd/design-system/text-field'
import '@nldd/design-system/text-editor'
import '@nldd/design-system/dropdown'
import '@nldd/design-system/date-field'
import '@nldd/design-system/validation-list'
import '@nldd/design-system/icon'
import '@nldd/design-system/inline-dialog'
import '@nldd/design-system/radio-button-group'
import '@nldd/design-system/radio-button-field'
import '@nldd/design-system/checkbox-field'
import '@nldd/design-system/checkbox'
import '@nldd/design-system/radio-button'

const props = defineProps<{
  task: FlatTask
  instanceId: string
  label?: string
  description?: string
}>()

// Read-only role: text stays focusable and selectable (`readonly`), choices
// stay announced (`disabled`); `inert` would hide the answer from assistive tech.
const readonly = inject(CONTENT_READONLY_KEY, ref(false))
const readonlyAttr = computed(() => readonly.value || undefined)

// Absent in a host without live presence: then nothing is shown or reported.
const presence = inject(FIELD_PRESENCE_KEY, null)
const focused = ref(false)
// focusin and focusout, not focus and blur: those two do not bubble out of the
// inputs to the element that wraps them.
const focusListeners = presence
  ? {
      focusin: () => {
        focused.value = true
        presence.fieldFocused(props.instanceId)
      },
      focusout: (event: FocusEvent) => {
        // A focus that moves within the field comes as a focusout and then a
        // focusin, and the page renders in between.
        const stays = (event.currentTarget as Element).contains(event.relatedTarget as Node | null)
        if (!stays) focused.value = false
        presence.fieldBlurred(props.instanceId)
      },
    }
  : {}

const answerStore = useAnswerStore()
const answerQuestion = inject(ANSWER_QUESTION_KEY, answerStore.setAnswer)
const { bindText, prefill = answerStore.setAnswer } = inject(HOST_WRITES_KEY, {})
const taskStore = useTaskStore()
const { getSourceOptions, getDependencySourceTaskId } = useTaskDependencies()
const { getPrefillValueForTask } = useReferences()

const prefixQuestionIds = usePrefixQuestionIds()

const labelId = computed(() =>
  props.label ? `label-${props.task.id}-${props.instanceId}` : undefined,
)

// A set of checkboxes is only a group to assistive tech when it has a name.
const groupRole = computed(() => (labelId.value ? 'group' : undefined))

// The description is rendered inside the label block, so it needs both.
const descriptionId = computed(() =>
  props.label && props.description
    ? `description-${props.task.id}-${props.instanceId}`
    : undefined,
)

// The element that describes the input to a screen reader: who else works in
// this field, everyone by name. Apart from what is drawn, which shows names
// for one colleague only.
const presenceId = computed(() =>
  presence && props.label ? `presence-${props.task.id}-${props.instanceId}` : undefined,
)

// The host finds this element by the id of the label, with `actions` for
// `label`.
const actionsId = computed(() => `actions-${props.task.id}-${props.instanceId}`)

const colleagues = computed<PresentPerson[]>(() => presence?.peopleAt(props.instanceId) ?? [])

const COLLEAGUES_LABEL = "Collega's die hier ook aan werken"
const nameList = new Intl.ListFormat('nl')

function describePresence(people: PresentPerson[]): string {
  if (people.length === 0) return ''
  if (people.length === 1) return `${people[0].name} werkt hier ook aan`
  return `${COLLEAGUES_LABEL}: ${nameList.format(people.map((person) => person.name))}`
}

// A screen reader reads the description of the input it is in again when that
// description changes. So it keeps the text it had when the focus came in, and
// follows the colleagues again once the focus is out.
const presenceDescription = ref('')
watch([() => describePresence(colleagues.value), focused], ([text]) => {
  if (!focused.value) presenceDescription.value = text
}, { immediate: true })

const describedBy = computed(() =>
  [descriptionId.value, presenceId.value].filter(Boolean).join(' ') || undefined,
)

const displayLabel = computed(() => {
  if (!props.label) return props.label
  if (prefixQuestionIds.value && props.task.is_official_id !== false) {
    return `${props.task.id} ${props.label}`
  }
  return props.label
})

// Shadow-DOM inputs cannot reference the light-DOM label via aria-labelledby;
// they get the plain label text as accessible-label instead.
const accessibleLabel = computed(() =>
  props.label ? getPlainTextWithoutDefinitions(displayLabel.value) : undefined,
)

// The nldd-text-editor element, handed to the formatting toolbar: its commands
// are methods on the element itself.
const textEditor = ref<HTMLElement | null>(null)

// The same component can go on to another question, as between two steps of one
// question each.
if (bindText) {
  watch([textEditor, () => props.instanceId], ([editor, instanceId], _previous, onCleanup) => {
    if (editor) onCleanup(bindText(editor as NLDDTextEditor, instanceId))
  }, { flush: 'post' })
}

// A field without a label still needs the toolbar named for assistive tech.
const toolbarLabel = computed(() =>
  accessibleLabel.value ? `Opmaak voor ${accessibleLabel.value}` : 'Opmaak',
)

function getSourceTaskId(task: FlatTask): string {
  const sourceIdWithPath = getDependencySourceTaskId.value(task);
  return sourceIdWithPath?.split('.')[0] || '';
}

const dependencyTaskName = computed(() => {
  const sourceId = getSourceTaskId(props.task);
  if (!sourceId) return '';

  try {
    const sourceTask = taskStore.taskById(sourceId);
    return sourceTask.task;
  } catch (error) {
    return '';
  }
});

// Sections 0 and 18-20 carry no number the reader would recognise, so those
// are named without one.
const dependencyMessage = computed(() => {
  const id = getSourceTaskId(props.task)
  return ['0', '18', '19', '20'].includes(id)
    ? `Vul eerst sectie "${dependencyTaskName.value}" in.`
    : `Vul eerst sectie ${id} "${dependencyTaskName.value}" in.`
})



function convertStringValue(value: string | null, typeSpec: string): null | string | boolean {
  if (value === null) return null

  const types = typeSpec.split('|')

  if (value === 'null' && types.includes('null')) return null
  if (value.toLowerCase() === 'true') return true
  if (value.toLowerCase() === 'false') return false
  return String(value)
}

const currentValue = computed(() => {
  const storedAnswer = answerStore.getAnswer(props.instanceId)

  // If there is no stored answer but a default value exists, use the default value.
  if (storedAnswer === null && props.task.defaultValue !== undefined) {
    if (props.task.valueType && ['boolean', 'boolean|null'].includes(props.task.valueType)) {
      if (typeof props.task.defaultValue === 'string') {
        return convertStringValue(props.task.defaultValue, props.task.valueType)
      } else {
        return props.task.defaultValue
      }
    } else if (typeof props.task.defaultValue === 'string') {
      return props.task.defaultValue
    }
  }

  // If necessary convert booleans string arrays to correct type.
  if (props.task.valueType && ['boolean', 'boolean|null'].includes(props.task.valueType)) {
    return convertStringValue(storedAnswer as string | null, props.task.valueType)
  } else if (props.task.valueType === 'string[]') {
    if (Array.isArray(storedAnswer)) {
      return storedAnswer
    } else if (storedAnswer) {
      return [storedAnswer]
    } else {
      return []
    }
  }
  return storedAnswer
})

// Every edit goes through here: a read-only role must not write, whatever
// event still reaches a handler.
function setAnswer(value: AnswerValue) {
  if (!readonly.value) answerQuestion(props.instanceId, value)
}

function safeString(value: string | boolean | null): string {
  return value !== null ? String(value) : ''
}

// The label carries the definition markup; the value stays the stored answer.
function optionLabel(option: Option): string {
  return option.label ?? safeString(option.value)
}

const hasType = (typeToCheck: TaskTypeValue): boolean => {
  return props.task.type?.includes(typeToCheck) || false
}

// The answer of a question that refers to this one, as long as this one has none.
// An answer the user emptied is still in the store, without a value. In the store
// before the render that shows it. An image is no text.
watch(
  () => hasType('image') || answerStore.answers[answerStore.activeNamespace][props.instanceId]
    ? null
    : getPrefillValueForTask(props.task),
  (value) => { if (value !== null) prefill(props.instanceId, String(value)) },
  { immediate: true },
)

// The design system puts the caret at the end when a text is replaced, and has
// no way to tell where it was.
const textField = ref<HTMLElement & { updateComplete?: Promise<unknown> } | null>(null)
watch(currentValue, async (value) => {
  const input = textField.value?.shadowRoot?.activeElement as HTMLInputElement | null | undefined
  if (typeof input?.selectionStart !== 'number' || input.value === value) return
  const { value: before, selectionStart, selectionEnd } = input
  await nextTick()
  await textField.value?.updateComplete
  const [start, end] = [selectionStart, selectionEnd].map((at) => caretAfterChange(before, input.value, at!))
  input.setSelectionRange(start, end)
})

// Text input and textarea handler (NLDD fields deliver the value in
// event.detail; fall back to target.value for native inputs)
const handleTextInput = (event: Event) => {
  const detail = (event as CustomEvent<{ value?: string }>).detail
  const target = event.target as HTMLInputElement | HTMLTextAreaElement
  setAnswer(detail?.value ?? target.value)
}

// Vue writes a `value` it knows of on every render, also one that did not
// change. So an editor that a host binds has none at all.
const textBinding = computed(() => bindText
  ? {}
  : { value: safeString(currentValue.value as string | boolean | null), onInput: handleTextInput })

// nldd-date-field reports text that is no date as value '', the same value as
// an emptied field. Saving that would replace the answer with nothing while the
// text stays on screen, so a bad date marks the field and leaves the answer as
// it was. Marked on the element, not through reactive state: a re-render would
// put the saved date back over the text the user is correcting.
const handleDateChange = (event: Event) => {
  const field = event.target as HTMLElement & { validity?: ValidityState; value?: string }
  const invalid = field.validity ? !field.validity.valid : false
  field.toggleAttribute('invalid', invalid)
  if (!invalid) setAnswer((event as CustomEvent<{ value?: string }>).detail?.value ?? field.value ?? '')
}
const dateTranslations = { 'components.validation-list.invalid-text': 'Een geldige datum zoals 31-12-2026.' }

// Select handler
const handleSelectInput = (event: Event) => {
  const target = event.target as HTMLSelectElement
  setAnswer(target.value)
}

// Radio handler
// The bare radio reports its own state; only the newly checked one matters.
const handleRadioButtonChange = (event: Event, value: unknown) => {
  const checked = (event as CustomEvent<{ checked?: boolean }>).detail?.checked
  if (checked) setAnswer(value as string)
}

// nldd-checkbox-field reports the new state in the change detail; the inner
// nldd-checkbox re-emits through the shadow boundary, so setting the state from
// the payload (rather than toggling) keeps the duplicate harmless.
// A click on the label text reaches nldd-checkbox as a click on the host, which
// it does not act on (nldd-radio-button does). A click on the box itself comes
// from inside its shadow root and is already handled there.
const forwardLabelClick = (event: MouseEvent) => {
  const checkbox = event.currentTarget as HTMLElement & { toggle?: () => void }
  if (!readonly.value && event.composedPath()[0] === checkbox) checkbox.toggle?.()
}

const handleCheckboxFieldChange = (event: Event, value: string) => {
  const checked = (event as CustomEvent<{ checked?: boolean }>).detail?.checked
  if (checked === undefined) return
  const current = Array.isArray(currentValue.value) ? [...(currentValue.value as string[])] : []
  const next = checked
    ? (current.includes(value) ? current : [...current, value])
    : current.filter((v) => v !== value)
  setAnswer(next)
}

// A definition tooltip in a choice label is markup, and markup cannot cross the
// shadow-DOM boundary of nldd-radio-button-field, which takes plain text only.
// Options without it -- every yes/no question -- get the design system's group,
// which brings arrow-key navigation and mutual exclusion of its own.
const plainRadioOptions = computed(() =>
  (props.task.options ?? []).every((option) => !optionLabel(option).includes('<')),
)

// The group re-emits the field's change, so one click arrives twice; reading
// the value (rather than toggling) makes the duplicate harmless.
const handleRadioGroupChange = (event: Event) => {
  const value = (event as CustomEvent<{ value?: string }>).detail?.value
  if (value !== undefined) setAnswer(value)
}

</script>

<template>
  <div v-if="label" class="form-field__label">
    <label :id="labelId">
      <span v-html="displayLabel"></span>
    </label>
    <!-- FRIA tag is a link (interactive content) so it must NOT live inside the
         <label> (invalid HTML + pollutes the field's accessible name). Kept as a
         sibling within the same form-field__label wrapper for visual adjacency. -->
    <a v-if="task.in_fria" class="form-field__fria-tag"
      href="https://eur-lex.europa.eu/legal-content/NL/TXT/HTML/?uri=OJ:L_202401689#art_27"
      target="_blank" rel="noopener noreferrer"
      title="Dit correspondeert met een vereiste uit art. 27 van de AI Verordening">
      art. 27 AI-verordening
      <nldd-icon icon="square-arrow-right-top" size="16" role="img" aria-hidden="false" aria-label="Opent in nieuw tabblad"></nldd-icon>
    </a>
    <div v-if="description" class="form-field__description" :id="descriptionId">
      <span v-html="description"></span>
    </div>
  </div>

  <!-- Suggestions from other tasks in the same form that reference this one.
       Renders nothing for forms without intra-form references. -->
  <ReferenceSuggestions :task="task" />

  <!-- Text input field -->
  <div v-if="hasType('text_input')" class="field-group" v-on="focusListeners">
    <nldd-text-field ref="textField" :input-id="`field-${task.id}-${instanceId}`" dir="auto"
      :accessible-label="accessibleLabel" :accessible-described-by="describedBy"
      :readonly="readonlyAttr" :value="currentValue"
      @input="handleTextInput"></nldd-text-field>
  </div>

  <!-- Markdown editor with toolbar -->
  <div v-if="hasType('open_text')" class="open-text-field field-group" v-on="focusListeners">
    <!-- Editor and toolbar share one frame, so they read as a single control
         rather than a field with something loose beneath it. That means the
         editor runs bare (`embedded`) and the wrapper draws the border,
         radius, background and focus ring — in the design system's own
         input-field tokens, so it stays in step with every other field and with
         both themes. -->
    <!-- nldd-text-editor shows the markdown formatted while you type — bold
         reads as bold, a heading is larger — and hides the syntax markers away
         from the caret. That leaves nothing to preview, so there is no
         read/edit switch and no second rendering of the same text: the value
         stays plain markdown, which is what the PDF export reads. -->
    <nldd-text-editor ref="textEditor" embedded
      :readonly="readonlyAttr"
      :input-id="`field-${task.id}-${instanceId}`" dir="auto"
      :accessible-label="accessibleLabel" :accessible-described-by="describedBy" rows="5" resize="auto"
      v-bind="textBinding"></nldd-text-editor>
    <!-- Inside the frame, under the text: the buttons act on what you are
         looking at. Not while read-only — there is nothing to format. -->
    <OpenTextToolbar v-if="!readonly" :editor="textEditor"
      :accessible-label="toolbarLabel" />
  </div>

  <!-- Select radio -->
  <div v-else-if="hasType('radio_option')" class="field-group" v-on="focusListeners">
    <div>
      <nldd-radio-button-group v-if="plainRadioOptions" :name="`group-${task.id}-${instanceId}`"
        :accessible-labeled-by="labelId" :aria-describedby="describedBy"
        :disabled="readonlyAttr" @change="handleRadioGroupChange">
        <nldd-radio-button-field v-for="option in task.options!" :key="String(option.value || '')"
          :value="safeString(option.value)" :label="optionLabel(option)"
          :checked="currentValue === option.value || undefined"></nldd-radio-button-field>
      </nldd-radio-button-group>
      <div v-else class="form-field__choices" role="radiogroup" :aria-labelledby="labelId"
        :aria-describedby="describedBy">
        <!-- Same split as the checkboxes: the design system draws the control,
             the label stays in light DOM because it carries definition markup. -->
        <label v-for="option in task.options!" :key="String(option.value || '')" class="form-field__choice">
          <nldd-radio-button :value="safeString(option.value)"
            :name="`group-${task.id}-${instanceId}`"
            :accessible-label="getPlainTextWithoutDefinitions(optionLabel(option))"
            :checked="currentValue === option.value || undefined"
            :disabled="readonlyAttr"
            @change="handleRadioButtonChange($event, option.value)"></nldd-radio-button>
          <span v-html="optionLabel(option)"></span>
        </label>
      </div>
    </div>
  </div>

  <!-- Select dropdown -->
  <div v-else-if="hasType('select_option')" class="field-group" v-on="focusListeners">
    <!-- The description goes through the dropdown: it takes over what
         describes its select and clears an aria-describedby set there. -->
    <nldd-dropdown :disabled="readonlyAttr" :accessible-described-by="describedBy">
      <select :id="`field-${task.id}-${instanceId}`"
        :aria-labelledby="labelId" :value="currentValue"
        @input="handleSelectInput">
        <option value="" disabled selected>Selecteer een optie</option>
        <option v-for="option in task.options" :key="String(option.value || '')" :value="option.value"
          v-html="option.value">
        </option>
      </select>
    </nldd-dropdown>
  </div>

  <!-- Multi-select checkboxes in scrollable container -->
  <div v-else-if="hasType('multiselect_scrollable')" class="field-group" v-on="focusListeners">
    <div class="multiselect-scrollable">
      <div class="form-field__choices" :role="groupRole" :aria-labelledby="labelId"
        :aria-describedby="describedBy">
        <nldd-checkbox-field v-for="option in task.options!" :key="safeString(option.value)"
          class="multiselect-scrollable__option" :label="safeString(option.value)"
          :value="safeString(option.value)" :name="`group-${task.id}-${instanceId}`"
          :checked="Array.isArray(currentValue) && (currentValue as string[]).includes(safeString(option.value)) || undefined"
          :disabled="readonlyAttr"
          @change="handleCheckboxFieldChange($event, safeString(option.value))"></nldd-checkbox-field>
      </div>
    </div>
  </div>

  <!-- Select checkbox -->
  <!-- TODO: this now always assumes the options come from a source via a dependency. We need to
  refactor.-->
  <div v-else-if="hasType('checkbox_option')" class="field-group" v-on="focusListeners">
    <div v-if="getSourceOptions(task).length > 0">
      <div class="form-field__choices" :role="groupRole" :aria-labelledby="labelId"
        :aria-describedby="describedBy">
        <!-- option is a user free-text answer (getSourceOptions), so it is plain
             text and the design system's field can carry it. -->
        <nldd-checkbox-field v-for="option in getSourceOptions(task)" :key="option"
          :label="option" :value="option" :name="`group-${task.id}-${instanceId}`"
          :checked="Array.isArray(currentValue) && (currentValue as string[]).includes(option) || undefined"
          :disabled="readonlyAttr"
          @change="handleCheckboxFieldChange($event, option)"></nldd-checkbox-field>
      </div>
    </div>
    <div v-else-if="task.options && task.options.length > 0">
      <div class="form-field__choices" :role="groupRole" :aria-labelledby="labelId"
        :aria-describedby="describedBy">
        <!-- The box is the design system's; the label stays in light DOM because
             it carries definition markup, which cannot cross the shadow-DOM
             boundary. accessible-label gives the control the plain text. -->
        <label v-for="option in task.options!" :key="safeString(option.value)"
          class="form-field__choice">
          <nldd-checkbox :value="safeString(option.value)"
            :name="`group-${task.id}-${instanceId}`"
            :accessible-label="getPlainTextWithoutDefinitions(optionLabel(option))"
            :checked="Array.isArray(currentValue) && (currentValue as string[]).includes(safeString(option.value)) || undefined"
            :disabled="readonlyAttr"
            @click="forwardLabelClick"
            @change="handleCheckboxFieldChange($event, safeString(option.value))"></nldd-checkbox>
          <span v-html="optionLabel(option)"></span>
        </label>
      </div>
    </div>
    <!-- Not an error the reader made: this field simply has nothing to show
         until another section is filled in. An inline dialog says that as a
         status, with the icon and the announcement that plain red text lacks. -->
    <nldd-inline-dialog v-else class="form-field__dependency"
      icon="arrow-up" icon-color="secondary"
      text="Deze vraag wacht op een eerdere sectie"
      :supporting-text="dependencyMessage"></nldd-inline-dialog>
  </div>



  <!-- Date input: value is ISO yyyy-mm-dd both ways. Bound to change, not
       input: the calendar picker only emits change, and input would write ''
       to the store on every partial keystroke. So a date that is half typed is
       only in the field, and a render would put the stored one in its place. -->
  <div v-else-if="hasType('date')" class="field-group" v-on="focusListeners">
    <nldd-date-field v-memo="[currentValue, readonlyAttr, accessibleLabel, describedBy, instanceId]"
      :id="`date-${task.id}-${instanceId}`" :input-id="`field-${task.id}-${instanceId}`"
      :accessible-label="accessibleLabel" :accessible-described-by="describedBy"
      :readonly="readonlyAttr" :value="currentValue"
      @change="handleDateChange"></nldd-date-field>
    <nldd-validation-list :for="`date-${task.id}-${instanceId}`" :translations="dateTranslations"></nldd-validation-list>
  </div>

  <!-- Image upload -->
  <ImageField v-else-if="hasType('image')" v-on="focusListeners" :task="task" :instanceId="instanceId" :label="label" :description="description" />

  <!-- Under the field: who else works in it, and at the end a place for what
       the host adds to a question. The row is there before anyone is in it and
       keeps its height: a colleague arriving moves what is below only where
       the text does not fit beside the button. Only in a host that provides
       presence: the standalone form has no such row. -->
  <nldd-container v-if="presence && presenceId" class="form-field__footer" layout="wrap" gap="8"
    vertical-alignment="center">
    <div class="form-field__colleagues">
      <!-- Out of the accessibility tree: the group after it carries the same
           words as its name, and they would be read twice. -->
      <nldd-text v-if="colleagues.length > 1" aria-hidden="true"><span>{{ COLLEAGUES_LABEL }}:</span></nldd-text>
      <!-- One group for one colleague and for more, between the two texts: it
           stays the same element when a second colleague comes or goes, so a
           focus inside it stays where it is. The host that provides presence
           registers the two avatar elements: the standalone form does not
           carry them. `name` as an attribute: the group reads it from there
           for the list behind its "+N" button. One colleague has their name
           beside the avatar, so that avatar says nothing itself. With more,
           the tooltip is where a mouse finds the names, so it does not wait. -->
      <nldd-avatar-group v-if="colleagues.length" size="24" :max="3"
        :accessible-label="colleagues.length > 1 ? COLLEAGUES_LABEL : undefined">
        <nldd-avatar v-for="person in colleagues" :key="person.id"
          :name.attr="person.name" :decorative="colleagues.length === 1 || undefined"
          tooltip-timing="instant"></nldd-avatar>
      </nldd-avatar-group>
      <nldd-text v-if="colleagues.length === 1"><span>{{ colleagues[0].name }} werkt hier ook aan</span></nldd-text>
      <span :id="presenceId" hidden>{{ presenceDescription }}</span>
    </div>
    <!-- Stays empty here. What the host puts in it survives a re-render. -->
    <div :id="actionsId" class="form-field__actions"></div>
  </nldd-container>
</template>
