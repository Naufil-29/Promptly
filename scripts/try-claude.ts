import { listChats, readChat } from '../src/adapters/claude.js';

// Which project? The path given on the command line, or the current folder.
const projectPath = process.argv[2] ?? process.cwd();
console.log(`Project: ${projectPath}\n`);

const chats = await listChats(projectPath);
if (chats.length === 0) {
  console.log('No Claude Code chats found for this project.');
  process.exit(0);
}

console.log('Chats (newest first):');
for (const chat of chats) {
  console.log(`  • ${chat.title}  (${chat.updatedAt.toLocaleString()})`);
}

const newest = chats[0];
const messages = await readChat(newest.filePath);

console.log(`\nNewest chat: "${newest.title}", ${messages.length} messages\n`);
for (const msg of messages.slice(0, 6)) {
  const who = msg.role === 'user' ? '🧑 You' : '🤖 AI ';
  const preview = msg.text.replace(/\s+/g, ' ').slice(0, 80);
  console.log(`${who} · ${new Date(msg.time).toLocaleTimeString()} · ${preview}`);
}