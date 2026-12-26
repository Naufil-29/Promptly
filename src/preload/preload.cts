import { contextBridge, ipcRenderer } from 'electron';

// Each function just passes the request to the main process and returns its answer
const api: PromptlyAPI = {
  getChatInfo: () => ipcRenderer.invoke('chat:info'),
  selectChat: (id) => ipcRenderer.invoke('chat:select', id),
  listProjects: () => ipcRenderer.invoke('projects:list'),
  selectProject: (dir) => ipcRenderer.invoke('project:select', dir),
  search: (query, options) => ipcRenderer.invoke('search', query, options),
  getHitDetail: (searchId, index) => ipcRenderer.invoke('search:detail', searchId, index),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  installHook: () => ipcRenderer.invoke('hook:install'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  setRecordingHotkey: (recording) => ipcRenderer.send('hotkey:recording', recording),
  hideWindow: () => ipcRenderer.send('window:hide'),

  // Main tells the page "you were just shown" (hotkey, tray, second launch)
  onLoading: (callback) => ipcRenderer.on('chat:loading', () => callback()),
  onWindowShown: (callback) => {
    ipcRenderer.on('window:shown', () => callback());
  },

  // Main tells the page "the chat changed" (new messages, or a different chat)
  onChatUpdated: (callback) => {
    ipcRenderer.on('chat:updated', () => callback());
  },

  // Tray menu → Settings…
  onOpenSettings: (callback) => {
    ipcRenderer.on('settings:open', () => callback());
  },

  // Updates (Part 9)
  getUpdateStatus: () => ipcRenderer.invoke('update:get'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.send('update:install'),
  onUpdateStatus: (callback) => {
  ipcRenderer.on('update:status', (_event, status) => callback(status));
  },
};

contextBridge.exposeInMainWorld('promptly', api);
