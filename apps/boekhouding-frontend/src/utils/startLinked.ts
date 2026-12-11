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
  await assessmentsApi.setLinks(form.id, [...group])
  return form
}
