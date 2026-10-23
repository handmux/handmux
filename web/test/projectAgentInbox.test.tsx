import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import Inbox from '../src/components/Inbox.js';
import {inboxRows} from '../src/inbox.js';
afterEach(cleanup);
it('renders project and role labels without exposing carrier hierarchy, retaining the role navigation identity',()=>{
 const role={projectId:'project',roleId:'role',projectName:'Product',roleName:'Builder'};
 const rows=inboxRows({'%1':{kind:'working',session:'hm-a-private',window:'@1',windowName:'private',agent:'codex',projectAgent:role}});
 const select=vi.fn();const {container}=render(<Inbox rows={rows} top="working" open onToggle={()=>{}} onClose={()=>{}} onSelectRow={select} onMarkAllRead={()=>{}} hooksStatus="installed"/>);
 expect(screen.getByText('Product')).toBeTruthy();expect(screen.getByText('Builder')).toBeTruthy();expect(container.textContent).not.toContain('hm-a-private');expect(container.textContent).not.toContain('@1');
 fireEvent.click(container.querySelector('.inbox-row')!);expect(select).toHaveBeenCalledWith(expect.objectContaining({pane:'%1',projectAgent:role}));
});

it('groups two roles by stable project identity while keeping same-name projects and terminal sessions separate',()=>{
 const projectAgent={projectId:'p1',roleId:'r1',projectName:'Same name',roleName:'Builder'};
 const rows=inboxRows({
  '%1':{kind:'working',session:'random-z',projectAgent},
  '%2':{kind:'working',session:'random-a',projectAgent:{...projectAgent,roleId:'r2',roleName:'Reviewer'}},
  '%3':{kind:'working',session:'random-b',projectAgent:{...projectAgent,projectId:'p2',roleId:'r3',roleName:'Other builder'}},
  '%4':{kind:'working',session:'Same name',windowName:'Terminal'},
 });
 const {container}=render(<Inbox rows={rows} top="working" open onToggle={()=>{}} onClose={()=>{}} onSelectRow={()=>{}} onMarkAllRead={()=>{}} hooksStatus="installed"/>);
 const groups=Array.from(container.querySelectorAll('.inbox-group'));expect(groups).toHaveLength(3);
 const builders=groups.find(group=>group.textContent?.includes('Reviewer'))!;expect(builders.textContent).toContain('Builder');expect(builders.querySelectorAll('.inbox-row')).toHaveLength(2);
 expect(groups.find(group=>group.textContent?.includes('Other builder'))?.querySelectorAll('.inbox-row')).toHaveLength(1);
 expect(groups.find(group=>group.textContent?.includes('Terminal'))?.querySelectorAll('.inbox-row')).toHaveLength(1);
});
