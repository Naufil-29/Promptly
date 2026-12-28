# Promptly

A Quick search tool for your AI chats. Promptly is a small Windows app that searches your Claude Code chats & opens up with keyboard global shortcut.

Long chats are hard to scroll back through. Promptly reads & searches the chat file that Claude Code already saves on your PC and finds the message you are looking for. It's smart search-engine does not use AI and doesn't spend single token, It runs locally your, so chats never leave your computer.

## Features

- Opens from anywhere with **Ctrl+Alt+F** (you can change the shortcut).
- Search options like an editor: match case, whole word and regular expressions.
- Type a sentence of three or more words to also get similar messages, not only exact ones.
- Messages are shown like the chat itself, with code boxes, tables and lists.
- Follows the chat you are working in, or pick any project and chat yourself.
- Dark and light themes, and an option to start with Windows.

## Install

1. Download `Promptly-Setup-x.y.z.exe` from the Releases page of this repository.
2. Run it. The app is not code-signed, so Windows shows a "Windows protected your PC" box. Click **More info**, then **Run anyway**.
3. Promptly starts in the system tray. Press **Ctrl+Alt+F** to open it.

Promptly checks for new versions by itself and asks before it downloads one.

## How to use

| Key | What it does |
|---|---|
| Ctrl+Alt+F | Show or hide Promptly |
| Type | Search the current chat |
| Enter / Shift+Enter, or ↓ / ↑ | Next / previous match |
| Esc | Hide the window |

Use the two dropdowns at the top to change the project or the chat.

### Following the active chat

Promptly can switch to the chat you are typing in. For this it adds a small hook to your Claude Code settings (`~/.claude/settings.json`). You turn it on with **Connect** in the app or in Settings, and you can turn it off there at any time. This needs [Node.js](https://nodejs.org) to be installed. The first time, a backup of your settings file is saved next to it.

## Privacy

Promptly only reads the chat files in `~/.claude/projects`. It sends nothing anywhere. The only network use is the update check against GitHub Releases.

## Build from source

You need Node.js 22.12 or newer.

```
npm install
npm start              run the app
npm test               run the tests
npm run dist           build the installer into release/
```

## Project structure

```
assets/      images used by the running app
build/       files only the installer needs
scripts/     developer try-out scripts
src/
  adapters/  reads the chat files of each AI tool
  core/      the search engine
  hooks/     the script Claude Code runs
  main/      the background process: window, tray, settings, updates
  preload/   the bridge between the background process and the page
  renderer/  the page you see
  types/     shared types
tests/       tests, in the same folders as src/
```

## Troubleshooting

Right-click the tray icon and choose **Open log file**. Problems are written there.

## License

[MIT](LICENSE)
