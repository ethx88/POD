import type {Job, JobBlock} from '../../shared/types';

export type StreamEvent =
  | {type: 'snapshot'; blocks: JobBlock[]; progress?: string}
  | {type: 'thinking' | 'text' | 'progress'; text: string}
  | {type: 'done'; job: Job};
export type StreamState = {readonly blocks: readonly JobBlock[]; readonly progress?: string; readonly job?: Job};

export const EMPTY_STREAM: StreamState;
export function applyStreamEvent(state: StreamState, event: StreamEvent, now?: number): StreamState;
export function jobBlocks(job: Job): readonly JobBlock[];
