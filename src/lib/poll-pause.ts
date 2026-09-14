import {useEffect} from 'react';

// Lets the editor freeze the /api/state poll while a drag or an unsaved draft is in flight.
let holds = 0;
export function isPollingPaused() { return holds > 0; }
export function usePollPause(active: boolean) {
  useEffect(() => {
    if (!active) return;
    holds += 1;
    return () => { holds = Math.max(0, holds - 1); };
  }, [active]);
}
