import * as fc from 'fast-check'

const FIXED_SEED = 20261223
const FIXED_RUNS = 100
const EXPLORE_RUNS = 1000

export interface PropertySettings {
  seed: number
  numRuns: number
}

/**
 * The default run is the same on every machine, so a pull request cannot turn
 * red on a case nobody has seen before. To go looking for new cases:
 *
 *   SYNC_PROPERTY_SEED=random pnpm test          a new seed, ten times the cases
 *   SYNC_PROPERTY_SEED=1234 pnpm test            replay the seed a failure printed
 *   SYNC_PROPERTY_RUNS=5000 pnpm test            more cases with the same seed
 */
export function settingsFrom(env: Record<string, string | undefined>, now: () => number = Date.now): PropertySettings {
  const explore = env.SYNC_PROPERTY_SEED === 'random'
  const seed = explore ? now() % 2 ** 31 : Number(env.SYNC_PROPERTY_SEED ?? FIXED_SEED)
  const numRuns = Number(env.SYNC_PROPERTY_RUNS ?? (explore ? EXPLORE_RUNS : FIXED_RUNS))
  if (!Number.isInteger(seed) || !Number.isInteger(numRuns) || numRuns < 1) {
    throw new Error('SYNC_PROPERTY_SEED takes an integer or "random", SYNC_PROPERTY_RUNS a positive integer')
  }
  return { seed, numRuns }
}

/**
 * Run a property. RETURN OR AWAIT THE RESULT: since fast-check 5, `fc.assert`
 * gives a promise also for a synchronous property, so a test that drops it
 * passes before the property has failed.
 *
 * `scale` multiplies the number of cases, for a property that is cheap to run.
 */
export function holds<Ts>(
  property: fc.Property<Ts>,
  scale = 1,
  settings: PropertySettings = settingsFrom(process.env),
): Promise<void> {
  return fc.assert(property, { seed: settings.seed, numRuns: Math.ceil(settings.numRuns * scale) })
}
