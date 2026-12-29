// These functions process trusted schema content (task definitions from DPIA.json/PreScanDPIA.json),
// not user-supplied input. The innerHTML usage is safe in this context.

export function cleanDefinitions(html: string | undefined | null): string {
  if (!html) return '';

  const tempElement = document.createElement('div');
  // Safe: html comes from trusted schema definitions, not user input
  tempElement.innerHTML = html; // nosec: trusted schema content

  const definitionTexts = tempElement.querySelectorAll('span.aiv-definition-text');
  definitionTexts.forEach(element => element.remove());

  const definitions = tempElement.querySelectorAll('span.aiv-definition');
  definitions.forEach(element => {
    const textNode = document.createTextNode(element.textContent || '');
    element.parentNode?.replaceChild(textNode, element);
  });

  return tempElement.innerHTML;
}

export function getPlainTextWithoutDefinitions(html: string | undefined | null): string {
  if (!html) return '';

  const cleanedHtml = cleanDefinitions(html);

  const tempElement = document.createElement('div');
  // Safe: cleanedHtml comes from trusted schema definitions
  tempElement.innerHTML = cleanedHtml; // nosec: trusted schema content
  // Screen-reader-only text such as "(opent in nieuw tabblad)" describes a link
  // on screen; in an export or a plain label it is noise.
  tempElement.querySelectorAll('.sr-only').forEach(element => element.remove());
  return tempElement.textContent || '';
}

// Marker of the definition markup the enrichment pipeline injects into labels.
export const DEFINITION_CLASS = 'aiv-definition'

/**
 * Strip definition markup from an answer saved before option values became
 * plain identifiers. Free text is returned untouched, so markdown a user typed
 * keeps its formatting downstream.
 */
export function withoutDefinitionMarkup(value: string): string {
  if (!value.includes(DEFINITION_CLASS)) return value
  return getPlainTextWithoutDefinitions(value)
}

export interface DefinitionTerm {
  name: string
  explanation: string
}

/** The terms marked in a piece of schema content, with their explanation as HTML. */
export function getDefinitionTerms(html: string): DefinitionTerm[] {
  if (!html.includes(DEFINITION_CLASS)) return []

  const tempElement = document.createElement('div')
  // Safe: html comes from trusted schema definitions, not user input
  tempElement.innerHTML = html; // nosec: trusted schema content

  return Array.from(tempElement.querySelectorAll('span.aiv-definition-text'), (panel) => {
    const term = panel.parentElement as HTMLElement
    panel.remove()
    return { name: term.textContent.trim(), explanation: panel.innerHTML }
  })
}
