import { onScopeDispose, watch, type Ref } from 'vue'
import { useCollaborationStore } from '../stores/collaboration'
import type { LiveConnection } from './connection'

// Lets the live connection drive the poll: a signal brings the next one
// forward, and while the connection is up the poll is only the safety net.
export function useLiveRefresh(
  live: Pick<LiveConnection, 'state' | 'onSignal' | 'retryAfterForbidden'>,
  heldRevision: Ref<number | undefined>,
  saveSettled: () => Promise<void>,
): void {
  const collaboration = useCollaborationStore()
  let left = false
  onScopeDispose(() => { left = true })

  live.onSignal('changed', async ({ revision }) => {
    if (typeof revision === 'number') {
      // The signal of this tab's own save is usually here before the answer
      // to that save, which is what tells the tab the revision it holds.
      await saveSettled()
      if (left) return
      // A revision this tab holds is its own save, or one it has fetched since.
      const held = heldRevision.value
      if (held !== undefined && revision <= held) return
    }
    collaboration.pollSoon()
  })

  watch(live.state, (state) => collaboration.setLiveConnected(state === 'connected'))

  // An answered poll says the reader may see this assessment, which is what a
  // connection refused as `forbidden` waits for: someone who was taken out of
  // the project and put back.
  watch(() => collaboration.polledAt, () => live.retryAfterForbidden())
}
