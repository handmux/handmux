import { expect, it } from 'vitest';
import { parsePendingAgentInteraction } from '../src/agentInteractionApi.js';

it('preserves explicit approval scopes without guessing unknown options from labels', () => {
  const scopes = ['once','deny','turn','session','policy','future'];
  const pending = parsePendingAgentInteraction({id:'1',runId:'r',resolutionToken:'t',type:'approval',prompt:'test',
    options:scopes.map((approvalScope,i) => ({id:String(i),label:'Allow once',approvalScope}))});
  expect(pending?.options?.map(option => option.approvalScope)).toEqual([...scopes.slice(0,-1),undefined]);
});
