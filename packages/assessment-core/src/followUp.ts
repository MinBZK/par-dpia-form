import type { InjectionKey, Ref } from 'vue'
import type { FormType } from './models/dpia'

/** A form the outcome of the pre-scan can lead to, with the label of its button. */
export interface FollowUpAction {
  type: FormType.DPIA | FormType.IAMA
  label: string
}

/**
 * Lets an app offer the next assessments from the outcome of the pre-scan. The
 * app decides what a button does (start a linked assessment, or open the one
 * that is already linked) and what it is called; without a provider the outcome
 * shows no buttons.
 */
export interface FollowUpProvider {
  actions: Ref<FollowUpAction[]>
  busy: Ref<boolean>
  error: Ref<string | null>
  go(type: FollowUpAction['type']): void | Promise<void>
}

export const FOLLOW_UP_KEY = Symbol('followUp') as InjectionKey<FollowUpProvider>
