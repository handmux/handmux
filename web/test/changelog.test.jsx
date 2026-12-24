import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Changelog from '../src/components/Changelog.jsx';
import { LATEST_RELEASE as badgeVersion } from '../src/serverVersion.js';
import { CHANGELOG, LATEST_RELEASE, entryId } from '../src/changelog.js';
import { getChangelogSeen, setChangelogSeen } from '../src/storage.js';

let container; let root;
beforeEach(() => { localStorage.clear(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

describe('changelog data', () => {
  it('LATEST_RELEASE is the newest entry id (its version)', () => {
    expect(badgeVersion).toBe(LATEST_RELEASE);
    expect(LATEST_RELEASE).toBe(entryId(CHANGELOG[0]));
    expect(LATEST_RELEASE).toBe(CHANGELOG[0].version);
  });
  it('every entry id (version or date) is unique', () => {
    const ids = CHANGELOG.map(entryId);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('every public (versioned) entry carries a bilingual highlight for the update prompt', () => {
    for (const r of CHANGELOG.filter((e) => e.version)) {
      expect(r.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(r.highlight?.zh?.length).toBeGreaterThan(0);
      expect(r.highlight?.en?.length).toBeGreaterThan(0);
    }
  });
  it('does not interrupt reading when the browser cannot save the badge', () => {
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError');
    });
    try {
      expect(() => setChangelogSeen(LATEST_RELEASE)).not.toThrow();
      expect(write).toHaveBeenCalledOnce();
    } finally { write.mockRestore(); }
  });
  it('seen getter/setter round-trips', () => {
    expect(getChangelogSeen()).toBeNull();
    setChangelogSeen(LATEST_RELEASE);
    expect(getChangelogSeen()).toBe(LATEST_RELEASE);
  });
});

describe('Changelog page', () => {
  it('renders nothing when closed', () => {
    act(() => root.render(<Changelog open={false} onClose={() => {}} />));
    expect(container.querySelector('.changelog-page')).toBeNull();
  });
  it('opens as a full-screen settings-style page and lists every release', async () => {
    const onRead = vi.fn();
    await act(async () => { root.render(<Changelog open onClose={() => {}} onRead={onRead} />); });
    expect(onRead).toHaveBeenCalledOnce();
    expect(container.querySelector('.changelog-page.settings-page')).toBeTruthy();
    expect(container.querySelector('.cmd-backdrop')).toBeNull();
    expect(container.querySelector('.changelog-panel')).toBeNull();
    expect(container.querySelectorAll('.rel')).toHaveLength(CHANGELOG.length);
    expect(container.querySelector('.rel-ver').textContent).toBe(`v${CHANGELOG[0].version}`);
    // items is bilingual { zh, en }; the suite renders in zh (see test/setup.js).
    expect(container.querySelectorAll('.rel-items li')).toHaveLength(
      CHANGELOG.reduce((n, r) => n + r.items.zh.length, 0),
    );
  });
});
