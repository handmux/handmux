import {afterEach,expect,it,vi} from 'vitest';
import {inboxRows} from '../src/inbox.js';
import {pendingCount, syncBadge} from '../src/features/inbox/appBadge.js';

afterEach(() => vi.unstubAllGlobals());

it('counts pending items once regardless of push volume and clears the badge after reading', async () => {
  const setAppBadge = vi.fn(), clearAppBadge = vi.fn();
  vi.stubGlobal('navigator',{setAppBadge,clearAppBadge});
  const states = {
    a:{kind:'permission',ts:1}, b:{kind:'done',ts:2,terminalUnread:true,terminalNotificationId:'n'},
    c:{kind:'working',ts:3}, d:{kind:'done',ts:2,terminalUnread:true,terminalNotificationId:'n'},
  };
  const n = pendingCount(inboxRows(states,{a:1}));
  expect(n).toBe(2);
  await syncBadge(n);
  expect(setAppBadge).toHaveBeenCalledWith(2);
  await syncBadge(pendingCount(inboxRows({b:{...states.b,terminalUnread:false}})));
  expect(clearAppBadge).toHaveBeenCalledOnce();
});
