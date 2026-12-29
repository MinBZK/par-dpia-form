import type { Option } from '../models/dpia'

/** The options that cannot be combined with another, such as "Niet van toepassing". */
export function exclusiveValues(options: Option[] = []): string[] {
  return options.filter((option) => option.exclusive).map((option) => String(option.value))
}
