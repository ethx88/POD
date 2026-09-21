import type {AgentCommand, Connection} from '../../shared/types';

export type CommandTrigger = '/' | '$';
export type TriggerMatch = {trigger: CommandTrigger; start: number; end: number; query: string};

export function commandTriggers(provider: Connection['provider'] | undefined): CommandTrigger[];
export function matchTrigger(text: string, cursor: number, triggers: readonly CommandTrigger[]): TriggerMatch | null;
export function filterCommands(commands: readonly AgentCommand[], match: Pick<TriggerMatch, 'trigger' | 'query'>, limit?: number): AgentCommand[];
export function applyCommand(text: string, match: Pick<TriggerMatch, 'start' | 'end'>, command: AgentCommand): {text: string; cursor: number};
