import {createContext} from 'react';

// Only the desktop toolbar provides a slot. The terminal keeps ownership of
// connection telemetry and history/selection status, including in split panes.
export const PaneStatusHost = createContext<HTMLDivElement | null>(null);
