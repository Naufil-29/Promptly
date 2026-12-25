import { contextBridge, ipcRenderer } from 'electron';

// Each function just passes the request to the main process and returns its answer
const api: SearcherAPI = {
  getChatInfo: () => ipcRenderer.invoke('chat:info'),
  selectChat: (id) => ipcRenderer.invoke('chat:select', id),
  search: (query, options) => ipcRenderer.invoke('search', query, options),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  installHook: () => ipcRenderer.invoke('hook:install'),
  hideWindow: () => ipcRenderer.send('window:hide'),

  // Main tells the page "you were just shown" (hotkey, tray, second launch)
  onWindowShown: (callback) => {
    ipcRenderer.on('window:shown', () => callback());
  },

  // Main tells the page "the chat changed" (new messages, or a different chat)
  onChatUpdated: (callback) => {
    ipcRenderer.on('chat:updated', () => callback());
  },
};

contextBridge.exposeInMainWorld('searcher', api);
