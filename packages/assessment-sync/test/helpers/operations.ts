import type * as Y from 'yjs'
import { readAnswer } from '../../src/layout.js'
import { addInstance, removeAnswer, removeInstance, setCompleted, setText, setValue } from '../../src/write.js'
import type { Operation } from './arbitraries.js'

/** Carry out one generated operation with the writers of the package. */
export function run(doc: Y.Doc, step: Operation): void {
  switch (step.type) {
    case 'value':
      setValue(doc, step.address, step.value)
      break
    case 'text': {
      const read = readAnswer(doc, step.address)
      const units = [...(read?.kind === 'text' ? read.value : '')]
      const from = Math.min(step.at, units.length)
      setText(doc, step.address, units.slice(0, from).join('') + step.insert + units.slice(from + step.remove).join(''))
      break
    }
    case 'remove':
      removeAnswer(doc, step.address)
      break
    case 'add-row':
      addInstance(doc, step.group, step.index)
      break
    case 'remove-row':
      removeInstance(doc, step.group, step.index)
      break
    case 'completed':
      setCompleted(doc, step.taskId, step.completed)
  }
}
