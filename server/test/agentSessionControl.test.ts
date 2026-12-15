import { describe, expect, it, vi } from 'vitest';
import { AgentSessionControlService } from '../src/agent-runtime/sessionControl.js';
import type { AgentModelControlSnapshot } from '../src/agent-runtime/sessionControl.js';
import { createCodexSessionControlAdapter } from '../src/agents/codexSessionControl.js';
import { createPiSessionControlAdapter } from '../src/agents/piSessionControl.js';

function lease(implementationVersion?: number) {
  return {
    ref: {
      agentId: 'pi', paneId: '%1', runId: 'run-1', sessionId: 'session-1',
      ...(implementationVersion === undefined ? {} : { implementationVersion }),
    },
    signal: new AbortController().signal,
  };
}

const snapshot: AgentModelControlSnapshot = {
  models: [{
    id: 'provider/model', label: 'Model',
    efforts: [{ id: 'off' }, { id: 'high', description: 'Deep' }],
    serviceTiers: [{ id: 'priority', label: 'Fast' }],
  }],
  selected: { model: 'provider/model', effort: 'high', serviceTier: 'priority' },
};

describe('Agent Session Control', () => {
  it('normalizes a provider snapshot and fails closed on foreign effort/tier selections', async () => {
    const readModelControl = vi.fn(async () => snapshot);
    const updateModelControl = vi.fn(async () => snapshot);
    const service = new AgentSessionControlService({
      pi: { apiVersion: 1, readModelControl, updateModelControl },
    });
    await expect(service.readModelControl(lease(3))).resolves.toEqual({ ...snapshot, canUpdate: true });
    await expect(service.updateModelControl(lease(3), { effort: 'off' }))
      .resolves.toEqual({ ...snapshot, canUpdate: true });

    readModelControl.mockResolvedValueOnce({
      ...snapshot, selected: { ...snapshot.selected, effort: 'not-supported' },
    });
    await expect(service.readModelControl(lease(3))).rejects.toMatchObject({
      code: 'contract_violation',
    });
    updateModelControl.mockResolvedValueOnce({
      ...snapshot, selected: { ...snapshot.selected, serviceTier: 'foreign' },
    });
    await expect(service.updateModelControl(lease(3), { serviceTier: null })).rejects.toMatchObject({
      code: 'contract_violation',
    });
  });

  it('publishes a read-only model snapshot without requiring an update method', async () => {
    const service = new AgentSessionControlService({
      pi: { apiVersion: 1, readModelControl: vi.fn(async () => snapshot) },
    });
    await expect(service.readModelControl(lease(3))).resolves.toEqual({
      ...snapshot, canUpdate: false,
    });
    await expect(service.updateModelControl(lease(3), { effort: 'off' }))
      .rejects.toMatchObject({ code: 'unsupported' });
  });

  it('keeps Pi v2 chat-compatible by not probing the optional v3 Bridge handler', async () => {
    const request = vi.fn(async () => snapshot);
    const adapter = createPiSessionControlAdapter({
      host: { request } as unknown as Parameters<typeof createPiSessionControlAdapter>[0]['host'],
    });
    await expect(adapter.readModelControl(lease(2))).resolves.toBeNull();
    expect(request).not.toHaveBeenCalled();

    await expect(adapter.readModelControl(lease(3), { refresh: true })).resolves.toEqual(snapshot);
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ ref: expect.objectContaining({ implementationVersion: 3 }) }),
      'session-control', 'read', { refresh: true },
      expect.objectContaining({ timeoutMs: 30_000 }),
    );
  });

  it('prefetches once without delaying the current settings and shares the load with menu opens', async () => {
    let finish!: (models: unknown[]) => void;
    const models = vi.fn(async () => new Promise<unknown[]>((resolve) => { finish = resolve; }));
    const adapter = createCodexSessionControlAdapter({
      models, status: async () => ({ model: 'active' }), updateSettings: async () => ({}),
    });
    const run = lease();
    const service = new AgentSessionControlService({ pi: adapter });
    const open = () => service.readModelControl(run, { catalog: true });
    await expect(service.readModelControl(run)).resolves.toMatchObject({ currentOnly: true });
    expect(models).toHaveBeenCalledOnce();
    const opening = Promise.all([open(), open()]);
    await expect(service.readModelControl(run)).resolves.toMatchObject({ currentOnly: true });
    finish([{ model: 'other' }]);
    const [first, second] = await opening;
    expect(first?.models).toHaveLength(2);
    expect(second?.models).toEqual(first?.models);
    expect(first?.currentOnly).toBeUndefined();
    await open();
    expect(models).toHaveBeenCalledOnce();
    models.mockResolvedValueOnce([{ model: 'refreshed' }]);
    const refreshed = await service.readModelControl(run, { refresh: true });
    expect(refreshed?.models[0]?.id).toBe('refreshed');
    expect(models).toHaveBeenCalledTimes(2);
  });

  it('ages a Codex catalog from successful completion and refreshes expired entries only on demand', async () => {
    const day = 24 * 60 * 60 * 1000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
    try {
      const models = vi.fn(async () => [{ model: 'cached' }]);
      models.mockImplementationOnce(async () => {
        clock.mockReturnValue(5000);
        return [{ model: 'cached' }];
      });
      const run = lease();
      const service = new AgentSessionControlService({ pi: createCodexSessionControlAdapter({
        models, status: async () => ({ model: 'active' }), updateSettings: async () => ({}),
      }) });
      const open = () => service.readModelControl(run, { catalog: true });
      await expect(service.readModelControl(run)).resolves.toMatchObject({ catalogOnOpen: true, currentOnly: true });
      expect((await open())?.catalogOnOpen).toBe(true);
      clock.mockReturnValue(5000 + day - 1);
      await open();
      clock.mockReturnValue(5000 + day);
      expect((await service.readModelControl(run))?.models[0]?.id).toBe('cached');
      expect(models).toHaveBeenCalledOnce();
      models.mockRejectedValueOnce(new Error('offline'));
      await expect(open()).rejects.toThrow('offline');
      models.mockResolvedValueOnce([]);
      const stale = await open();
      expect(stale?.models[0]?.id).toBe('cached');
      expect(stale?.catalogOnOpen).toBe(true);
      expect(models).toHaveBeenCalledTimes(3);
      models.mockResolvedValueOnce([{ model: 'renewed' }]);
      const refreshed = await Promise.all([open(), open()]);
      expect(refreshed.map((snapshot) => snapshot?.models[0]?.id)).toEqual(['renewed', 'renewed']);
      expect(models).toHaveBeenCalledTimes(4);
      clock.mockReturnValue(6000 + day);
      await service.readModelControl(run, { refresh: true });
      expect(models).toHaveBeenCalledTimes(5);
      clock.mockReturnValue(5000 + 2 * day);
      await open();
      expect(models).toHaveBeenCalledTimes(5);
      clock.mockReturnValue(6000 + 2 * day);
      await open();
      expect(models).toHaveBeenCalledTimes(6);
    } finally {
      clock.mockRestore();
    }
  });

  it.each(['empty', 'error'])('retries an %s prefetch only on menu open', async (outcome) => {
    const models = vi.fn(async () => [{ model: 'other' }]);
    if (outcome === 'empty') models.mockResolvedValueOnce([]);
    else models.mockRejectedValueOnce(new Error('offline'));
    const adapter = createCodexSessionControlAdapter({
      models, status: async () => ({ model: 'active' }), updateSettings: async () => ({}),
    });
    const run = lease();
    await expect(adapter.readModelControl(run)).resolves.toMatchObject({ currentOnly: true });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(adapter.readModelControl(run)).resolves.toMatchObject({ currentOnly: true });
    await adapter.updateModelControl!(run, { effort: 'medium' });
    expect(models).toHaveBeenCalledOnce();
    expect((await adapter.readModelControl(run, { catalog: true }))?.models).toHaveLength(2);
    expect(models).toHaveBeenCalledTimes(2);
  });

  it('reads live Codex settings and scopes prefetched results to the run', async () => {
    let settings = { model: 'external', effort: 'high', serviceTier: 'custom' };
    const models = vi.fn(async () => [{ model: 'known', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }]);
    const adapter = createCodexSessionControlAdapter({
      models, status: async () => ({ settings }), updateSettings: async () => ({}),
    });
    const run = lease();
    await expect(adapter.readModelControl(run)).resolves.toEqual({
      catalogOnOpen: true, currentOnly: true, selected: settings,
      models: [{
        id: 'external', label: 'external', efforts: [{ id: 'high' }],
        serviceTiers: [{ id: 'custom' }], serviceTierToggleId: null,
      }],
    });
    expect(models).toHaveBeenCalledOnce();
    await adapter.readModelControl(run, { catalog: true });
    const refreshed = adapter.readModelControl(run, { refresh: true });
    settings = { ...settings, model: 'known' };
    await expect(refreshed).resolves.toMatchObject({
      selected: settings, models: [{ id: 'known', efforts: [{ id: 'low' }, { id: 'high' }] }],
    });
    settings = { ...settings, model: 'outside-catalog' };
    await expect(adapter.readModelControl(run)).resolves.toMatchObject({
      selected: settings, models: [{ id: 'known', efforts: [{ id: 'low' }] }, { id: 'outside-catalog' }],
    });
    await expect(adapter.readModelControl(lease())).resolves.toMatchObject({ currentOnly: true });
    expect(models).toHaveBeenCalledTimes(3);
    models.mockRejectedValueOnce(new Error('offline'));
    await expect(adapter.readModelControl(run, { refresh: true })).rejects.toThrow('offline');
    expect((await adapter.readModelControl(run))?.models).toHaveLength(2);
  });

  it('keeps live settings readable after invalid catalogs or an out-of-catalog selection at capacity', async () => {
    const models = vi.fn(async () => [{ model: 'same' }, { model: 'same' }]);
    let model = 'm0';
    const adapter = createCodexSessionControlAdapter({
      models, status: async () => ({ model, effort: 'low' }), updateSettings: async () => ({}),
    });
    const run = lease();
    const service = new AgentSessionControlService({ pi: adapter });
    await expect(service.readModelControl(run, { refresh: true })).rejects.toMatchObject({
      code: 'contract_violation',
    });
    await expect(service.readModelControl(run)).resolves.toMatchObject({
      currentOnly: true, selected: { model: 'm0', effort: 'low' },
    });
    models.mockResolvedValueOnce(Array.from({ length: 1000 }, (_, index) => ({ model: 'm' + index })));
    expect((await service.readModelControl(run, { refresh: true }))?.models).toHaveLength(1000);
    model = 'external';
    await expect(service.readModelControl(run)).resolves.toMatchObject({
      currentOnly: true, selected: { model: 'external', effort: 'low' },
    });
    expect(models).toHaveBeenCalledTimes(2);
  });

  it('discards Codex catalogs when the native provider changes, including during refresh', async () => {
    let modelProvider = 'original';
    const models = vi.fn(async () => [{ model: 'known' }]);
    const adapter = createCodexSessionControlAdapter({
      models, status: async () => ({ modelProvider, model: 'active' }), updateSettings: async () => ({}),
    });
    const run = lease();
    await adapter.readModelControl(run, { refresh: true });
    modelProvider = 'second';
    await expect(adapter.readModelControl(run)).resolves.toMatchObject({ currentOnly: true });
    await adapter.readModelControl(run, { catalog: true });
    models.mockImplementationOnce(async () => {
      modelProvider = 'third';
      return [{ model: 'second-only' }];
    });
    await expect(adapter.readModelControl(run, { refresh: true })).resolves.toMatchObject({ currentOnly: true });
  });

  it('uses a single native Fast toggle while preserving other Codex tiers and selections', async () => {
    let settings = { model: 'one', serviceTier: 'fast' };
    const adapter = createCodexSessionControlAdapter({
      models: async () => [
        { model: 'one', serviceTiers: [{ id: 'flex' }, { id: 'priority' }] },
        { model: 'two', serviceTiers: [{ id: 'quick', name: 'FAST' }] },
        { model: 'three', additionalSpeedTiers: ['fast'] },
        { model: 'four', serviceTiers: [{ id: 'flex' }] },
        { model: 'five' },
        { model: 'six', serviceTiers: [{ id: 'fast' }, { id: 'priority' }] },
      ],
      status: async () => settings, updateSettings: async () => ({}),
    });
    const run = lease();
    await expect(adapter.readModelControl(run)).resolves.toMatchObject({
      models: [{ serviceTierToggleId: 'fast' }], selected: { serviceTier: 'fast' },
    });
    const listed = await adapter.readModelControl(run, { catalog: true });
    expect(listed?.models.map((model) => model.serviceTierToggleId))
      .toEqual(['priority', 'quick', 'fast', null, null, 'priority']);
    expect(listed?.models[0]?.serviceTiers?.map((tier) => tier.id)).toEqual(['flex', 'priority']);
    expect(listed?.selected.serviceTier).toBe('priority');
    settings = { model: 'two', serviceTier: 'fast' };
    expect((await adapter.readModelControl(run))?.selected.serviceTier).toBe('quick');
    settings = { model: 'three', serviceTier: 'priority' };
    expect((await adapter.readModelControl(run))?.selected.serviceTier).toBe('fast');
    settings = { model: 'one', serviceTier: 'flex' };
    expect((await adapter.readModelControl(run))?.selected.serviceTier).toBe('flex');
  });

  it('keeps Fast and reasoning options after disabling Fast on a Codex catalog alias', async () => {
    const settings = { model: 'catalog-id', effort: 'high', serviceTier: 'fast' };
    const adapter = createCodexSessionControlAdapter({
      models: async () => [{
        id: 'catalog-id', model: 'gpt-5.6', serviceTiers: [{ id: 'priority', name: 'Fast' }],
        supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
      }],
      status: async () => settings,
      updateSettings: async (_pane, _threadId, patch) => Object.assign(settings, patch),
    });
    const run = lease();
    const snapshot = await adapter.readModelControl(run, { catalog: true });
    expect(snapshot?.selected).toEqual({ model: 'gpt-5.6', effort: 'high', serviceTier: 'priority' });
    const updated = await adapter.updateModelControl!(run, { serviceTier: null });
    expect(updated.selected).toEqual({ model: 'gpt-5.6', effort: 'high', serviceTier: null });
    expect(updated.models).toMatchObject([{
      id: 'gpt-5.6', serviceTierToggleId: 'priority', efforts: [{ id: 'medium' }, { id: 'high' }],
    }]);
  });

  it('prefers exact native model IDs and never resolves an ambiguous Codex alias', async () => {
    let model = 'exact';
    const adapter = createCodexSessionControlAdapter({
      models: async () => [
        { id: 'exact', model: 'other' }, { id: 'catalog', model: 'exact' },
        { id: 'shared', model: 'one' }, { id: 'shared', model: 'two' },
      ],
      status: async () => ({ model }), updateSettings: async () => ({}),
    });
    const run = lease();
    expect((await adapter.readModelControl(run, { catalog: true }))?.selected.model).toBe('exact');
    model = 'shared';
    expect((await adapter.readModelControl(run))?.selected.model).toBe('shared');
  });

  it('labels Codex fast tiers without overriding explicit names', async () => {
    const adapter = createCodexSessionControlAdapter({
      models: async () => [
        { model: 'one', serviceTiers: [{ id: 'priority' }] },
        { model: 'two', additionalSpeedTiers: ['fast'] },
        { model: 'three', serviceTiers: [{ id: 'priority', name: 'Express' }] },
      ],
      status: async () => ({ model: 'one', serviceTier: 'priority' }),
      updateSettings: async () => ({}),
    });
    const run = lease();
    expect((await adapter.readModelControl(run))?.models[0]?.serviceTiers)
      .toEqual([{ id: 'priority', label: 'Fast', fast: true }]);
    expect((await adapter.readModelControl(run, { catalog: true }))?.models.map((m) => m.serviceTiers?.[0]?.label))
      .toEqual(['Fast', 'Fast', 'Express']);
  });

  it('maps Codex native model/settings APIs into the provider-neutral contract', async () => {
    const models = vi.fn(async () => [{
      id: 'catalog-id', model: 'gpt-5.6', displayName: 'GPT-5.6', description: 'Frontier',
      supportedReasoningEfforts: [
        { reasoningEffort: 'medium' }, { reasoningEffort: 'high', description: 'More reasoning' },
      ],
      defaultReasoningEffort: 'medium',
      serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Low latency' }],
    }]);
    const status = vi.fn(async () => ({
      settings: { model: 'gpt-5.6', effort: 'high', serviceTier: 'priority' },
    }));
    const updateSettings = vi.fn(async () => ({}));
    const adapter = createCodexSessionControlAdapter({ models, status, updateSettings });
    const run = { ...lease(), ref: { ...lease().ref, agentId: 'codex' } };

    await expect(adapter.readModelControl(run, { refresh: true })).resolves.toEqual({
      catalogOnOpen: true,
      models: [{
        id: 'gpt-5.6', label: 'GPT-5.6', description: 'Frontier',
        efforts: [{ id: 'medium', label: 'medium' }, {
          id: 'high', label: 'high', description: 'More reasoning',
        }],
        defaultEffort: 'medium', serviceTierToggleId: 'priority',
        serviceTiers: [{ id: 'priority', label: 'Fast', fast: true, description: 'Low latency' }],
      }],
      selected: { model: 'gpt-5.6', effort: 'high', serviceTier: 'priority' },
    });
    expect((await adapter.updateModelControl!(run, { effort: 'medium' })).catalogOnOpen).toBe(true);
    expect(models).toHaveBeenCalledTimes(1);
    expect(updateSettings).toHaveBeenCalledWith('%1', 'session-1', { effort: 'medium' });
  });
});
