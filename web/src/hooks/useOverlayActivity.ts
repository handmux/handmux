import { useSyncExternalStore } from 'react';
import { overlayStackOwnsInput, subscribeOverlayStack } from '../overlays/overlayStack.js';

export function useOverlayActivity(): boolean {
  return useSyncExternalStore(subscribeOverlayStack, overlayStackOwnsInput, overlayStackOwnsInput);
}
