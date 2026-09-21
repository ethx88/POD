// Command and skill autocomplete for the chat composer. An ACP agent advertises what it can run, the composer only
// inserts the chosen name; the prompt then travels as written and the adapter or the model resolves it.

const TRIGGERS = { 'claude-acp': ['/'], 'codex-acp': ['/', '$'] };

export function commandTriggers(provider) {
  return TRIGGERS[provider] ?? [];
}

// Adapters read a slash command only as the first word of the prompt, while Codex resolves a $skill anywhere.
export function matchTrigger(text, cursor, triggers) {
  let start = cursor - 1;
  while (start >= 0 && !/\s/.test(text[start]) && !triggers.includes(text[start])) start -= 1;
  if (start < 0 || !triggers.includes(text[start])) return null;
  const trigger = text[start];
  const before = text.slice(0, start);
  if (trigger === '/' ? before.trim() : before && !/\s$/.test(before)) return null;
  let end = cursor;
  while (end < text.length && !/\s/.test(text[end])) end += 1;
  return { trigger, start, end, query: text.slice(start + 1, cursor) };
}

// A slash also finds skills, but what the slash itself runs comes first within each rank.
export function filterCommands(commands, match, limit = 300) {
  const query = match.query.toLowerCase();
  const rank = (command) => {
    const name = command.name.toLowerCase();
    if (name.startsWith(query)) return 0;
    if (name.includes(query)) return 1;
    return command.description?.toLowerCase().includes(query) ? 2 : -1;
  };
  return commands
    .filter((command) => match.trigger === '/' || command.prefix === match.trigger)
    .map((command) => ({ command, rank: rank(command) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank || (b.command.prefix === match.trigger) - (a.command.prefix === match.trigger) || a.command.name.localeCompare(b.command.name))
    .slice(0, limit)
    .map((entry) => entry.command);
}

export function applyCommand(text, match, command) {
  const head = `${text.slice(0, match.start)}${command.prefix}${command.name} `;
  return { text: `${head}${text.slice(match.end).replace(/^[^\S\n]/, '')}`, cursor: head.length };
}
