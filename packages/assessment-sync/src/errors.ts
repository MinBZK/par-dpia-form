import type { DocProblem } from './types.js'

export class InvalidAddressError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidAddressError'
  }
}

export class InvalidStateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidStateError'
  }
}

export class MalformedDocError extends Error {
  readonly problems: readonly DocProblem[]

  constructor(problems: readonly DocProblem[]) {
    super(
      `the document does not follow the layout: ${problems.map((problem) => `${problem.kind} at ${problem.where}`).join(', ')}`,
    )
    this.name = 'MalformedDocError'
    this.problems = problems
  }
}
