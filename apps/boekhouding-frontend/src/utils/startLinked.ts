import { assessments as assessmentsApi, type AssessmentInstance } from '../api'

type AssessmentType = AssessmentInstance['assessmentType']

/**
 * Start an assessment that joins the group of an existing one: it is linked to
 * that assessment and to everything linked to it (in either direction), so a
 * pre-scan, a DPIA and an IAMA about the same subject all show each other's
 * answers. Links to the new assessment's own type are left out: a form never
 * uses its own type as a source.
 */
export const startLinked = async (
  projectId: string,
  assessmentType: AssessmentType,
  fromId: string,
): Promise<AssessmentInstance> => {
  const { links } = await assessmentsApi.links(fromId)
  const group = new Set([fromId])
  for (const link of links) {
    if (link.assessmentType !== assessmentType) group.add(link.assessmentId)
  }
  const form = await assessmentsApi.create(projectId, assessmentType)
  try {
    await assessmentsApi.setLinks(form.id, [...group])
  } catch (error) {
    // An unlinked assessment would only be a stray copy, and every retry would
    // add one. Removing it takes the owner role; without it, it stays.
    await assessmentsApi.delete(form.id).catch((cleanup) => {
      console.warn('Unlinked assessment not removed:', cleanup)
    })
    throw error
  }
  return form
}
