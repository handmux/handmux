import fs from 'node:fs';
import path from 'node:path';

// Watch a name in its parent so atomic replacement works. A missing directory initially
// watches its nearest existing ancestor. The owner's existing discovery cycle retries
// failed watches and reconciles missed notifications, without a separate polling timer.
export function watchPath(target: string, wake: () => void, directory = false) {
  const watchers = new Map<string, fs.FSWatcher>();
  let closed = false;

  function remove(dir: string): void {
    const watcher = watchers.get(dir);
    watchers.delete(dir);
    watcher?.close();
  }

  function watch(dir: string, name?: string): 'watching' | 'missing' | 'failed' {
    if (watchers.has(dir)) return 'watching';
    try {
      const watcher = fs.watch(dir, { persistent: false }, (event, changed) => {
        if (watchers.get(dir) !== watcher) return;
        if (changed && name && changed !== name) {
          // Some platforms report a watched directory's own name when it is moved.
          if (event !== 'rename' || changed !== path.basename(dir)) return;
          remove(dir);
        }
        if (directory && name && event === 'rename') remove(target);
        refresh();
        wake();
      });
      watchers.set(dir, watcher);
      const lost = () => {
        if (watchers.get(dir) !== watcher) return;
        // Let the next discovery heartbeat rearm. A wake may itself call refresh(),
        // which would spin indefinitely on persistent asynchronous failures (EMFILE).
        remove(dir);
      };
      watcher.on('error', lost);
      watcher.on('close', lost);
      return 'watching';
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'failed';
    }
  }

  function refresh(): void {
    if (closed) return;
    let child = target;
    let parent = path.dirname(child);
    while (watch(parent, path.basename(child)) === 'missing' && parent !== child) {
      child = parent;
      parent = path.dirname(child);
    }
    for (const dir of watchers.keys()) {
      if (dir !== parent && dir !== target) remove(dir);
    }
    if (directory) watch(target);
  }

  refresh();
  return {
    refresh,
    close() {
      closed = true;
      for (const dir of watchers.keys()) remove(dir);
    },
  };
}
