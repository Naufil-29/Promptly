import { contextBridge, ipcRenderer } from 'electron';

// Each function just passes the request to the main process and returns its answer
const api: SearcherAPI = {
  getChatInfo: () => ipcRenderer.invoke('chat:info'),
  search: (query, options) => ipcRenderer.invoke('search', query, options),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  closeWindow: () => ipcRenderer.send('window:close'),
};

contextBridge.exposeInMainWorld('searcher', api);
