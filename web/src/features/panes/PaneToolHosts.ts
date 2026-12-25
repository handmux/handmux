import {createContext} from 'react';

// Each desktop pane owns its toolbar slots. The terminal and draft keep
// ownership of connection state and editing state respectively.
export const PaneToolHosts = createContext<{
  status: HTMLDivElement | null;
  draft: HTMLDivElement | null;
}>({status:null, draft:null});
