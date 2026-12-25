import { contextBridge, ipcRenderer } from 'electron';

// Each function just passes the request to the main process and returns its answer
const api: SearcherAPI = {
  getChatInfo: () => ipcRenderer.invoke('chat:info'),
  search: (query, options) => ipcRenderer.invoke('search', query, options),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  hideWindow: () => ipcRenderer.send('window:hide'),

  // Main tells the page "you were just shown" (hotkey, tray, second launch)
  onWindowShown: (callback) => {
    ipcRenderer.on('window:shown', () => callback());
  },
};

contextBridge.exposeInMainWorld('searcher', api);
