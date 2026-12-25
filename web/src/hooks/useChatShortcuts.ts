import {useEffect, useState} from 'react';
import {loadFavs} from '../favStore.js';
import {applyShortcutLayout, loadShortcutLayout} from '../shortcutLayout.js';
import {mergeShortcuts, type ServerShortcuts} from '../shortcutMerge.js';

// A localStorage write doesn't fire a storage event in the same document.
// All mounted terminal and conversation editors share the same direct-send flags.
const listeners = new Set<() => void>();
export function refreshChatShortcuts() {
  for (const update of listeners) update();
}

const read = () => ({favs:loadFavs('agent'), layout:loadShortcutLayout('chat')});

export function useChatShortcuts(presets:ServerShortcuts['chat'], editing:boolean) {
  const [local,setLocal] = useState(read);
  useEffect(() => {
    const update = () => setLocal(read());
    listeners.add(update);
    if (!editing) update();
    return () => { listeners.delete(update); };
  }, [editing]);
  return applyShortcutLayout(mergeShortcuts(presets,local.favs,'chat'),local.layout);
}
