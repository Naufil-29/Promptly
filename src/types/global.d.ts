
export {};

declare global {
  // The shape of everything the preload hands to the page
  interface SearcherAPI {
    versions: {
      node: string;
      chrome: string;
      electron: string;
    };
  }

  // Tell TypeScript: window now has a `searcher` property
  interface Window {
    searcher: SearcherAPI;
  }
}