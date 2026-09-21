import assert from 'node:assert/strict';
import test from 'node:test';
import { EMPTY_STREAM, applyStreamEvent, jobBlocks } from '../src/lib/ai-stream.mjs';

function fold(events, start = EMPTY_STREAM) {
  let now = 1000;
  return events.reduce((state, event) => applyStreamEvent(state, event, now += 500), start);
}

test('stream events fold into ordered thinking and text blocks', () => {
  const state = fold([
    { type: 'snapshot', blocks: [] },
    { type: 'thinking', text: 'Weigh ' }, { type: 'thinking', text: 'options' },
    { type: 'text', text: '# Xin ' }, { type: 'text', text: 'chào' },
    { type: 'thinking', text: 'Recheck' }
  ]);
  assert.deepEqual(state.blocks.map(block => [block.type, block.text]), [['thinking', 'Weigh options'], ['text', '# Xin chào'], ['thinking', 'Recheck']]);
  assert.equal(state.blocks[0].durationMs, 1000);
  assert.equal(state.blocks[2].durationMs, undefined);
});

test('a snapshot replaces what a dropped connection had gathered and done adopts the stored job', () => {
  const reconnected = fold([{ type: 'text', text: 'stale' }, { type: 'snapshot', blocks: [{ type: 'text', text: 'fresh answer' }], progress: 'Agent tool: render' }]);
  assert.deepEqual(reconnected.blocks, [{ type: 'text', text: 'fresh answer' }]);
  assert.equal(reconnected.progress, 'Agent tool: render');

  const job = { id: 'job', status: 'succeeded', blocks: [{ type: 'text', text: 'final' }] };
  const done = applyStreamEvent(reconnected, { type: 'done', job });
  assert.deepEqual(done.blocks, job.blocks);
  assert.equal(done.job, job);
  assert.equal(done.progress, undefined);
});

test('events never mutate the previous state and empty chunks change nothing', () => {
  const first = fold([{ type: 'text', text: 'a' }]);
  const second = applyStreamEvent(first, { type: 'text', text: 'b' });
  assert.equal(first.blocks[0].text, 'a');
  assert.equal(second.blocks[0].text, 'ab');
  assert.equal(applyStreamEvent(second, { type: 'text', text: '' }), second);
});

test('a job without blocks falls back to its plain output', () => {
  assert.deepEqual(jobBlocks({ output: 'plain' }), [{ type: 'text', text: 'plain' }]);
  assert.deepEqual(jobBlocks({}), []);
  const blocks = [{ type: 'thinking', text: 't', durationMs: 1 }];
  assert.equal(jobBlocks({ output: 'plain', blocks }), blocks);
});

test('a tool label ends as soon as the agent thinks or writes again', () => {
  const working = fold([{ type: 'text', text: 'a' }, { type: 'progress', text: 'Agent tool: render' }]);
  assert.equal(working.progress, 'Agent tool: render');
  assert.equal(applyStreamEvent(working, { type: 'text', text: 'b' }).progress, undefined);
  assert.equal(applyStreamEvent(working, { type: 'thinking', text: 'c' }).progress, undefined);
});
