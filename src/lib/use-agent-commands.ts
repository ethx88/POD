import {useCallback, useEffect, useState} from 'react';
import type {AgentCommand} from '../../shared/types';
import {api} from './api';

export type AgentCommandsState = {status: 'idle' | 'loading' | 'ready' | 'error'; commands: AgentCommand[]; error?: string};

const IDLE: AgentCommandsState = {status: 'idle', commands: []};
// Coming back to a connection shows its last list at once while the server is asked again.
const known = new Map<string, AgentCommand[]>();

// Loads what the agent behind a connection can run. The server starts the adapter without a prompt, so asking is free.
export function useAgentCommands(connectionId: string, enabled: boolean) {
  const [state, setState] = useState<AgentCommandsState>(IDLE);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !connectionId) {
      setState(IDLE);
      return;
    }
    const controller = new AbortController();
    const cached = known.get(connectionId);
    setState(cached ? {status: 'ready', commands: cached} : {status: 'loading', commands: []});
    api<{commands: AgentCommand[]}>(`/api/ai/commands/${encodeURIComponent(connectionId)}${attempt ? '?refresh=1' : ''}`, undefined, undefined, controller.signal)
      .then(({commands}) => {
        known.set(connectionId, commands);
        setState({status: 'ready', commands});
      })
      .catch((cause) => {
        if (!controller.signal.aborted && !cached) setState({status: 'error', commands: [], error: (cause as Error).message});
      });
    return () => controller.abort();
  }, [connectionId, enabled, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return {...state, retry};
}
