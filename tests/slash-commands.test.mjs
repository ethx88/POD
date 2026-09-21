import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCommand, commandTriggers, filterCommands, matchTrigger } from '../src/lib/slash-commands.mjs';

const COMMANDS = [
  { name: 'review', prefix: '/', description: 'Review uncommitted changes', hint: 'optional review instructions' },
  { name: 'frontend-design', prefix: '/', description: 'Create distinctive interfaces' },
  { name: 'design-review', prefix: '/', description: 'Audit a page' },
  { name: 'brainstorming', prefix: '$', description: 'Turn an idea into a design' },
];

test('only ACP providers open the command list, and only Codex listens for the skill sigil', () => {
  assert.deepEqual(commandTriggers('claude-acp'), ['/']);
  assert.deepEqual(commandTriggers('codex-acp'), ['/', '$']);
  assert.deepEqual(commandTriggers('openai'), []);
  assert.deepEqual(commandTriggers(undefined), []);
});

test('a slash opens the list only as the first word of the prompt', () => {
  assert.deepEqual(matchTrigger('/fro', 4, ['/']), { trigger: '/', start: 0, end: 4, query: 'fro' });
  assert.deepEqual(matchTrigger('  /', 3, ['/']), { trigger: '/', start: 2, end: 3, query: '' });
  assert.equal(matchTrigger('see a/b', 7, ['/']), null);
  assert.equal(matchTrigger('compare /fro', 12, ['/']), null);
  assert.equal(matchTrigger('/review now', 11, ['/']), null);
});

test('the match covers the whole word under the cursor, not just the part before it', () => {
  assert.deepEqual(matchTrigger('/front rest', 3, ['/']), { trigger: '/', start: 0, end: 6, query: 'fr' });
});

test('a skill sigil opens the list after any whitespace', () => {
  assert.deepEqual(matchTrigger('use $bra', 8, ['/', '$']), { trigger: '$', start: 4, end: 8, query: 'bra' });
  assert.deepEqual(matchTrigger('line\n$', 6, ['/', '$']), { trigger: '$', start: 5, end: 6, query: '' });
  assert.equal(matchTrigger('costs US$5', 10, ['/', '$']), null);
  assert.equal(matchTrigger('use $bra', 8, ['/']), null);
});

test('a slash lists every command while the skill sigil lists only skills', () => {
  const names = (match) => filterCommands(COMMANDS, match).map((command) => command.name);
  assert.deepEqual(names({ trigger: '/', query: '' }), ['design-review', 'frontend-design', 'review', 'brainstorming']);
  assert.deepEqual(names({ trigger: '$', query: '' }), ['brainstorming']);
});

test('names that start with the query come first, then names and descriptions that contain it', () => {
  const names = (query) => filterCommands(COMMANDS, { trigger: '/', query }).map((command) => command.name);
  assert.deepEqual(names('REV'), ['review', 'design-review']);
  assert.deepEqual(names('design'), ['design-review', 'frontend-design', 'brainstorming']);
  assert.deepEqual(filterCommands([{ name: 'review-agent', prefix: '$' }, { name: 'review-branch', prefix: '/' }], { trigger: '/', query: 'rev' }).map((command) => command.name), ['review-branch', 'review-agent']);
  assert.deepEqual(names('zzz'), []);
  assert.equal(filterCommands(COMMANDS, { trigger: '/', query: '' }, 2).length, 2);
});

test('picking a command replaces the typed word with its own prefix and leaves one space after it', () => {
  assert.deepEqual(applyCommand('/fro', { start: 0, end: 4 }, COMMANDS[1]), { text: '/frontend-design ', cursor: 17 });
  assert.deepEqual(applyCommand('/bra', { start: 0, end: 4 }, COMMANDS[3]), { text: '$brainstorming ', cursor: 15 });
  assert.deepEqual(applyCommand('use $bra for mugs', { start: 4, end: 8 }, COMMANDS[3]), { text: 'use $brainstorming for mugs', cursor: 19 });
});
