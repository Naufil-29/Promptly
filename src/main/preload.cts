import { contextBridge } from 'electron';

// Typed as SearcherAPI: if this doesn't match global.d.ts, TypeScript reports an error
const api: SearcherAPI = {
  versions: {
    node: process.versions.node,
    chrome: process.versions.chrome,
    electron: process.versions.electron,
  },
};

contextBridge.exposeInMainWorld('searcher', api);