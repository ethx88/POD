// Folds the server-sent events of one AI job into the ordered thinking and text blocks the chat renders.
// Mirrors the block rules of server/ai.mjs: a switch between thinking and text closes the block and opens the next,
// and any chunk ends the tool label that was showing.

export const EMPTY_STREAM = Object.freeze({ blocks: Object.freeze([]), progress: undefined, job: undefined });

function closeLast(blocks, now) {
  const last = blocks.at(-1);
  if (last?.type !== 'thinking' || last.durationMs != null) return blocks;
  return [...blocks.slice(0, -1), { ...last, durationMs: Math.max(0, now - (last.startedAt ?? now)) }];
}

export function applyStreamEvent(state, event, now = Date.now()) {
  if (event.type === 'snapshot') return { ...state, blocks: event.blocks ?? [], progress: event.progress };
  if (event.type === 'progress') return { ...state, progress: event.text };
  if (event.type === 'done') return { blocks: event.job?.blocks ?? closeLast(state.blocks, now), progress: undefined, job: event.job };
  if ((event.type !== 'thinking' && event.type !== 'text') || !event.text) return state;
  const last = state.blocks.at(-1);
  if (last?.type === event.type) return { ...state, progress: undefined, blocks: [...state.blocks.slice(0, -1), { ...last, text: last.text + event.text }] };
  const opened = { type: event.type, text: event.text, ...(event.type === 'thinking' ? { startedAt: now } : {}) };
  return { ...state, progress: undefined, blocks: [...closeLast(state.blocks, now), opened] };
}

// A settled job without blocks (API providers, records saved before streaming) still has its plain output.
export function jobBlocks(job) {
  if (job.blocks?.length) return job.blocks;
  return job.output ? [{ type: 'text', text: job.output }] : [];
}
