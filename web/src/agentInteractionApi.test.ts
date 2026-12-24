import { describe, expect, it, vi } from 'vitest';
import { parsePendingAgentInteraction, streamAgentInteractions } from './agentInteractionApi.js';

function form() {
  return {
    id: 'interaction-1', runId: 'run-1', resolutionToken: 'resolution-1',
    type: 'form', intent: 'input_request', prompt: 'native prompt',
    details: [{ kind: 'context', type: 'text', text: 'Context' }],
    fields: [{ id: 'field:0', type: 'secret', prompt: 'Password' }, {
      id: 'field:1', type: 'select', prompt: 'Color', allowOther: true,
      options: [{ id: 'blue', label: 'Blue', description: 'Calm' }],
    }],
  };
}

describe('parsePendingAgentInteraction', () => {
  it('accepts normalized semantic details and multi-field forms', () => {
    expect(parsePendingAgentInteraction(form())).toEqual(form());
  });

  it('projects only boolean Other and Cancel capabilities on input-request selects', () => {
    const question = {
      id: 'interaction-2', runId: 'run-1', resolutionToken: 'resolution-2',
      type: 'select', intent: 'input_request', prompt: 'Which color?',
      options: [{ id: 'blue', label: 'Blue' }],
      allowOther: true, canCancel: false,
    };

    expect(parsePendingAgentInteraction(question)).toEqual(question);
    expect(parsePendingAgentInteraction({ ...question, canCancel: 'yes' })).toBeNull();
    expect(parsePendingAgentInteraction({ ...question, intent: undefined })).toBeNull();
    expect(parsePendingAgentInteraction({ ...form(), canCancel: true })).toBeNull();
  });

  it('fails closed when form fields or detail semantics are malformed', () => {
    expect(parsePendingAgentInteraction({ ...form(), fields: undefined })).toBeNull();
    expect(parsePendingAgentInteraction({
      ...form(), details: [{ kind: 'provider-secret', type: 'text', text: 'Context' }],
    })).toBeNull();
    expect(parsePendingAgentInteraction({
      ...form(), fields: [{ id: 'field:0', type: 'select', prompt: 'Color' }],
    })).toBeNull();
  });
});

it('uses interaction heartbeats to detect a silently stalled stream', async () => {
  vi.useFakeTimers();
  try {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
    vi.stubGlobal('fetch', async () => new Response(body));
    const onReady = vi.fn();
    const stream = streamAgentInteractions({agentId:'any',paneId:'%1',runId:'r'}, {
      signal:new AbortController().signal, onReady, onEvent:vi.fn(),
    });
    const encoder = new TextEncoder();
    source.enqueue(encoder.encode('data: {"type":"ready","checkpoint":{"epoch":"a","revision":1,"pending":[]}}\n\n'));
    await vi.advanceTimersByTimeAsync(20000);
    expect(onReady).toHaveBeenCalledOnce();
    source.enqueue(encoder.encode(': keepalive\n\n'));
    await vi.advanceTimersByTimeAsync(59999);
    const check = expect(stream).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(1);
    await check;
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it('releases the background interaction stream immediately after its checkpoint',async()=>{
  const cancel=vi.fn();
  const body=new ReadableStream({
    start(controller){controller.enqueue(new TextEncoder().encode('data: {"type":"ready","checkpoint":{"epoch":"a","revision":1,"pending":[]}}\n\n'));},
    cancel,
  });
  vi.stubGlobal('fetch',async()=>new Response(body));
  try {
    const onReady=vi.fn();
    await streamAgentInteractions({agentId:'any',paneId:'%1',runId:'r'},{
      signal:new AbortController().signal,checkpointOnly:true,onReady,onEvent:vi.fn(),
    });
    expect(onReady).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  } finally {vi.unstubAllGlobals();}
});
