// What the API says of an edit that several people wrote.
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { sql } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEditAuthors, assessmentEdits, assessmentVersions } from '../../src/db/schema.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'

const jwks = getJwks()

let app: FastifyInstance
let sam: SeededUser
let noor: SeededUser
let daan: SeededUser
let otherNoor: SeededUser
let assessmentId: string

const at = (second: number) => sql`timestamptz '2026-01-01T10:00:00Z' + make_interval(secs => ${second})`

// Sam opens version 2 and begins two edits. Noor, Daan and another Noor go on
// in the first, Daan in the second.
beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam van der Berg' })
  noor = await createUser({ displayName: 'Noor Jansen' })
  daan = await createUser({ displayName: 'Daan de Vries' })
  otherNoor = await createUser({ displayName: 'Noor Jansen' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  assessmentId = (await createAssessment(project.id, sam.id)).id
  const [version] = await db
    .insert(assessmentVersions)
    .values({ assessmentInstanceId: assessmentId, version: 2, createdBy: sam.id, createdAt: at(0) })
    .returning()
  const [first, second] = await db
    .insert(assessmentEdits)
    .values([
      { assessmentVersionId: version.id, fieldId: 'dpia.2.3', editedBy: sam.id, editedAt: at(1) },
      { assessmentVersionId: version.id, fieldId: 'dpia.3.2', editedBy: sam.id, editedAt: at(2) },
      { assessmentVersionId: version.id, fieldId: 'dpia.4', editedBy: noor.id, editedAt: at(30) },
    ])
    .returning()
  await db.insert(assessmentEditAuthors).values([
    { assessmentEditId: first.id, userId: otherNoor.id, joinedAt: at(20) },
    { assessmentEditId: first.id, userId: noor.id, joinedAt: at(10) },
    { assessmentEditId: first.id, userId: daan.id, joinedAt: at(15) },
    { assessmentEditId: second.id, userId: daan.id, joinedAt: at(5) },
  ])
})

beforeAll(async () => {
  app = await buildApp({ logger: false })
  await app.ready()
})

afterAll(async () => {
  await app.close()
  await jwks.close()
})

async function get(path: string) {
  const token = await jwks.signToken({ sub: sam.oidcSub, email: sam.email, name: sam.displayName })
  const res = await app.inject({ method: 'GET', url: `/api/v1/assessments/${assessmentId}${path}`, headers: { authorization: `Bearer ${token}` } })
  expect(res.statusCode).toBe(200)
  return res.json()
}

const named = ({ id: userId, displayName }: SeededUser) => ({ userId, displayName })

it('the edits of a version name who began and then everyone who joined, in that order', async () => {
  const edits = await get('/versions/2/edits')

  expect(edits.map((edit: any) => [edit.fieldId, edit.editedByName, edit.authors])).toEqual([
    ['dpia.2.3', 'Sam van der Berg', [sam, noor, daan, otherNoor].map(named)],
    ['dpia.3.2', 'Sam van der Berg', [sam, daan].map(named)],
    ['dpia.4', 'Noor Jansen', [named(noor)]],
  ])
  expect(edits[0].editedBy).toBe(sam.id)
})

it('the log of all edits names them too', async () => {
  const log = await get('/edits')

  expect(log.map((row: any) => [row.assessment_edits.fieldId, row.assessment_edits.editedBy, row.assessment_versions.version, row.authors])).toEqual([
    ['dpia.4', noor.id, 2, [named(noor)]],
    ['dpia.3.2', sam.id, 2, [sam, daan].map(named)],
    ['dpia.2.3', sam.id, 2, [sam, noor, daan, otherNoor].map(named)],
  ])
})

it('the version names everyone once, in the order they first wrote in it', async () => {
  const [version] = await get('/versions')

  expect(version.authorNames).toEqual(['Sam van der Berg', 'Daan de Vries', 'Noor Jansen', 'Noor Jansen'])
})
