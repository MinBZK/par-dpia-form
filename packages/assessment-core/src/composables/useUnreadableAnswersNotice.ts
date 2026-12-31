import type { FormType } from '../models/dpia'
import { generateFilename } from '../utils/fileName'
import { downloadJsonFile } from '../utils/jsonExport'
import { useNotification } from './useNotification'

const MAX_NAMED = 5

/**
 * Says which stored answers the form could not load. It looks complete without
 * them, and the next save can leave them out for good. Hence the download of
 * what is stored now, for whoever can save.
 */
export function useUnreadableAnswersNotice() {
  const { show, dismiss } = useNotification()

  const report = (ids: string[], stored: unknown, type: FormType, isReadonly: boolean) => {
    if (ids.length === 0) return
    const rest = ids.length > MAX_NAMED ? ` en nog ${ids.length - MAX_NAMED}` : ''
    const missing = `De invulhulp kan deze velden niet laden: ${ids.slice(0, MAX_NAMED).join(', ')}${rest}.`
    show({
      text: 'Niet alle opgeslagen antwoorden zijn geladen',
      supportingText: isReadonly
        ? missing
        : `${missing} Download een reservekopie voordat je verdergaat, anders kunnen ze verloren gaan. Dat bestand is om te bewaren, niet om te importeren.`,
      variant: 'warning',
      duration: 0,
      actions: isReadonly
        ? undefined
        : [{
            text: 'Download reservekopie',
            onClick: () => downloadJsonFile(stored, `reservekopie_${generateFilename(type, 'json')}`),
          }],
    })
  }

  return { report, dismiss }
}
