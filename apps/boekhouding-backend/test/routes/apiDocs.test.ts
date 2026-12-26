// /api/docs + /api/openapi.json must be gated so they aren't anonymously reachable in production.
import { describe, it, expect, afterEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../../src/app.js'

let app: FastifyInstance | undefined

afterEach(async () => {
  await app?.close()
  app = undefined
})

describe('API docs exposure', () => {
  it('serves the spec and UI when exposeApiDocs is true', async () => {
    app = await buildApp({ logger: false, exposeApiDocs: true })
    await app.ready()

    const spec = await app.inject({ method: 'GET', url: '/api/openapi.json' })
    const ui = await app.inject({ method: 'GET', url: '/api/docs' })

    expect(spec.statusCode).toBe(200)
    expect(ui.statusCode).not.toBe(404) // 200 or 302 to /api/docs/
  })

  it('tells the revision counter and the version number apart', async () => {
    app = await buildApp({ logger: false, exposeApiDocs: true })
    await app.ready()

    const spec = (await app.inject({ method: 'GET', url: '/api/openapi.json' })).json()
    const assessment = spec.paths['/api/v1/assessments/{assessmentId}']
    const sync = spec.paths['/api/v1/assessments/{assessmentId}/sync'].get.responses['200'].content['application/json'].schema

    for (const description of [
      assessment.get.description,
      assessment.put.description,
      spec.paths['/api/v1/projects/{projectId}/assessments'].get.description,
    ]) {
      expect(description).toContain('`currentVersion` is een revisieteller')
      expect(description).toContain('`latestVersion` is het nummer van de nieuwste versie')
    }
    expect(assessment.put.requestBody.content['application/json'].schema.properties.expectedVersion.description)
      .toContain('geen versienummer')
    expect(sync.properties.version.description).toContain('not a version number')
    expect(sync.properties.latestVersion).toMatchObject({ type: 'integer', nullable: true })
    expect(spec.paths['/api/v1/assessments/{assessmentId}/versions'].get.description).toContain('`previousVersion`')
  })

  it('says where the authors of a version and of a change are named, and keeps the sync signal anonymous', async () => {
    app = await buildApp({ logger: false, exposeApiDocs: true })
    await app.ready()

    const spec = (await app.inject({ method: 'GET', url: '/api/openapi.json' })).json()
    const sync = spec.paths['/api/v1/assessments/{assessmentId}/sync'].get.responses['200'].content['application/json'].schema

    expect(spec.paths['/api/v1/assessments/{assessmentId}/versions'].get.description).toContain('`authorNames`')
    expect(spec.paths['/api/v1/assessments/{assessmentId}/versions/{version}/edits'].get.description).toContain('`editedByName`')
    expect(spec.paths['/api/v1/assessments/{assessmentId}/versions/{version}/edits'].get.description).toContain('`authors`')
    expect(sync.properties.lastModifiedBySelf.description).toContain('last save that changed content')
    expect(Object.keys(sync.properties).sort()).toEqual(['commentCount', 'lastModifiedBySelf', 'latestVersion', 'updatedAt', 'version'])
  })

  it('says what closing a version means and what its hash covers', async () => {
    app = await buildApp({ logger: false, exposeApiDocs: true })
    await app.ready()

    const spec = (await app.inject({ method: 'GET', url: '/api/openapi.json' })).json()
    const versions = spec.paths['/api/v1/assessments/{assessmentId}/versions'].get.description
    const describe = spec.paths['/api/v1/assessments/{assessmentId}/versions/{version}'].patch.description

    for (const description of [versions, describe]) {
      expect(description).toContain('`closedAt` is het moment waarop het afsluiten van de versie is vastgelegd')
      expect(description).toContain('`contentHash` is de SHA-256 van de inhoud')
    }
    expect(describe).toContain('opent de versie niet opnieuw')
    expect(versions).toContain('`running` is true bij de versie waar een gewone opslag van dit moment nog in terecht zou komen')
  })

  it('describes the call that closes the running version for an export', async () => {
    app = await buildApp({ logger: false, exposeApiDocs: true })
    await app.ready()

    const spec = (await app.inject({ method: 'GET', url: '/api/openapi.json' })).json()
    const close = spec.paths['/api/v1/assessments/{assessmentId}/versions/_close'].post

    expect(close.description).toContain('Legt het afsluiten van de lopende versie vast')
    expect(close.description).toContain('er ontstaat nooit een nieuwe versie')
    expect(close.description).toContain('`contentHash` is de SHA-256 van de inhoud')
    expect(close.description).toContain('revisieteller')
    expect(close.description).toContain('Van de body wordt niets opgeslagen')
    expect(Object.keys(close.requestBody.content['application/json'].schema.properties)).toEqual(['state'])
    expect(close.requestBody.description).toContain('Mag ontbreken')
    expect(Object.keys(close.responses['200'].content['application/json'].schema.properties)).toEqual([
      'version', 'contentHash', 'closedAt', 'urn', 'currentVersion', 'stateMatches',
    ])
  })

  it('returns 404 for the spec and UI when exposeApiDocs is false', async () => {
    app = await buildApp({ logger: false, exposeApiDocs: false })
    await app.ready()

    const spec = await app.inject({ method: 'GET', url: '/api/openapi.json' })
    const ui = await app.inject({ method: 'GET', url: '/api/docs' })

    expect(spec.statusCode).toBe(404)
    expect(ui.statusCode).toBe(404)
  })

  it('still serves protected routes with auth enforced when docs are disabled', async () => {
    app = await buildApp({ logger: false, exposeApiDocs: false })
    await app.ready()

    // Gating swagger must not break the data routes — auth still applies.
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects' })
    expect(res.statusCode).toBe(401)
  })
})
