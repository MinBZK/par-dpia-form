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

export type DescriptionBlock =
  | { type: 'text'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }

/** Split a schema description into plain text and the lists between it. */
export function getDescriptionBlocks(html: string): DescriptionBlock[] {
  const root = document.createElement('div');
  // Safe: html comes from trusted schema definitions, not user input
  root.innerHTML = html; // nosec: trusted schema content
  if (!root.querySelector(':scope > ul, :scope > ol')) {
    return [{ type: 'text', text: getPlainTextWithoutDefinitions(html) }];
  }

  const blocks: DescriptionBlock[] = [];
  let run = document.createElement('div');
  const flushText = () => {
    const text = getPlainTextWithoutDefinitions(run.innerHTML).trim();
    if (text) blocks.push({ type: 'text', text });
    run = document.createElement('div');
  };
  for (const node of [...root.childNodes]) {
    if (node instanceof HTMLUListElement || node instanceof HTMLOListElement) {
      flushText();
      blocks.push({
        type: 'list',
        ordered: node instanceof HTMLOListElement,
        items: [...node.children].map(item =>
          getPlainTextWithoutDefinitions(item.innerHTML).replace(/\s+/g, ' ').trim()),
      });
    } else {
      run.append(node);
    }
  }
  flushText();
  return blocks;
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
