import { listChats, readChat } from '../src/adapters/claude.js';
import { search, type SearchOptions } from '../src/core/search.js';

// Usage: npm run try:search -- <query> [--case] [--word] [--regex] [--role=user|assistant]
const args = process.argv.slice(2);
const query = args.find((a) => !a.startsWith('--')) ?? '';
const roleArg = args.find((a) => a.startsWith('--role='))?.split('=')[1];

const options: SearchOptions = {
  matchCase: args.includes('--case'),
  wholeWord: args.includes('--word'),
  useRegex: args.includes('--regex'),
  role: roleArg === 'user' || roleArg === 'assistant' ? roleArg : 'any',
};

const chats = await listChats(process.cwd());
if (chats.length === 0) {
  console.log('No chats found for this folder.');
  process.exit(0);
}

const messages = await readChat(chats[0].filePath);

const start = performance.now();
const result = search(messages, query, options);
const ms = (performance.now() - start).toFixed(1);

if (!result.ok) {
  console.log(`❌ ${result.error}`);
  process.exit(1);
}

console.log(`"${query}": ${result.totalMatches} matches in ${result.hits.length} messages (${ms} ms)\n`);

const YELLOW = '\x1b[30;43m'; // black text on yellow background
const RESET = '\x1b[0m';

for (const hit of result.hits.slice(0, 10)) {
  const { text, highlights } = hit.snippet;

  // Build the line piece by piece, wrapping each match in color codes
  let line = '';
  let last = 0;
  for (const h of highlights) {
    line += text.slice(last, h.start) + YELLOW + text.slice(h.start, h.end) + RESET;
    last = h.end;
  }
  line += text.slice(last);

  const who = hit.message.role === 'user' ? '🧑 You' : '🤖 AI ';
  console.log(`${who} · ${line.replace(/\s+/g, ' ')}`);
}