import { describe, expect, it, vi } from 'vitest';
import { requestJson } from './apiRequest.js';
import { parseAgentModelControl, readAgentModelControl } from './agentSessionControlApi.js';

vi.mock('./apiRequest.js', () => ({ requestJson: vi.fn() }));

const snapshot = () => ({
  canUpdate: true,
  models: [{
    id: 'model-a', label: 'Model A', defaultEffort: 'medium',
    efforts: [{ id: 'low' }, { id: 'medium' }],
    serviceTiers: [{ id: 'fast' }],
  }],
  selected: { model: 'model-a', effort: 'medium', serviceTier: 'fast' },
});

describe('parseAgentModelControl', () => {
  it('accepts one bounded internally consistent snapshot', () => {
    expect(parseAgentModelControl(snapshot())).toMatchObject(snapshot());
  });

  it('accepts only an explicit true for the Fast indicator', () => {
    const parse = (fast: unknown) => parseAgentModelControl({
      ...snapshot(), models: [{ ...snapshot().models[0], serviceTiers: [{ id: 'fast', fast }] }],
    })?.models[0]?.serviceTiers?.[0];
    expect(parse(true)?.fast).toBe(true);
    expect(parse('true')?.fast).toBeUndefined();
  });

  it('keeps a tier switch only when it references an advertised option', () => {
    const withToggle = (serviceTierToggleId: unknown) => parseAgentModelControl({
      ...snapshot(), models: [{ ...snapshot().models[0], serviceTierToggleId }],
    });
    expect(withToggle('fast')?.models[0]?.serviceTierToggleId).toBe('fast');
    expect(withToggle(null)?.models[0]?.serviceTierToggleId).toBeNull();
    expect(withToggle('unknown')).toBeNull();
  });

  it('preserves an explicit current-only snapshot', () => {
    expect(parseAgentModelControl({ ...snapshot(), currentOnly: true })).toMatchObject({ currentOnly: true });
    expect(parseAgentModelControl(snapshot())).not.toHaveProperty('currentOnly');
  });

  it('accepts only the explicit catalog-on-open flag', () => {
    expect(parseAgentModelControl({ ...snapshot(), catalogOnOpen: true })?.catalogOnOpen).toBe(true);
    expect(parseAgentModelControl({ ...snapshot(), catalogOnOpen: 'true' })?.catalogOnOpen).toBeUndefined();
    expect(parseAgentModelControl(snapshot())?.catalogOnOpen).toBeUndefined();
  });

  it('distinguishes ordinary reads, opening a catalog and forcing a refresh', async () => {
    const run = { agentId: 'test', paneId: '%1', runId: 'r1', sessionId: 's1' };
    const request = vi.mocked(requestJson).mockResolvedValue({ control: snapshot() });
    expect(await readAgentModelControl(run)).toMatchObject(snapshot());
    await readAgentModelControl(run, { catalog: true });
    await readAgentModelControl(run, { refresh: true });
    const base = '/api/agents/session-control/model?agentId=test&paneId=%251&runId=r1&sessionId=s1';
    expect(request.mock.calls.map(([path]) => path)).toEqual([base + '&catalog=false', base + '&catalog=true', base + '&refresh=true']);
  });

  it('fails closed for duplicate identities and foreign defaults', () => {
    const duplicateModels = snapshot();
    duplicateModels.models.push(structuredClone(duplicateModels.models[0]!));
    expect(parseAgentModelControl(duplicateModels)).toBeNull();

    const duplicateEfforts = snapshot();
    duplicateEfforts.models[0]!.efforts.push({ id: 'low' });
    expect(parseAgentModelControl(duplicateEfforts)).toBeNull();

    const duplicateTiers = snapshot();
    duplicateTiers.models[0]!.serviceTiers.push({ id: 'fast' });
    expect(parseAgentModelControl(duplicateTiers)).toBeNull();

    const foreignDefault = snapshot();
    foreignDefault.models[0]!.defaultEffort = 'high';
    expect(parseAgentModelControl(foreignDefault)).toBeNull();
  });

  it('bounds collection counts and text fields', () => {
    const tooManyModels = snapshot();
    tooManyModels.models = Array.from({ length: 1_001 }, (_, index) => ({
      ...structuredClone(tooManyModels.models[0]!), id: `model-${index}`,
    }));
    tooManyModels.selected.model = 'model-0';
    expect(parseAgentModelControl(tooManyModels)).toBeNull();
    tooManyModels.models.pop();
    expect(parseAgentModelControl(tooManyModels)?.models).toHaveLength(1_000);

    const tooManyEfforts = snapshot();
    tooManyEfforts.models[0]!.efforts = Array.from({ length: 33 }, (_, index) => ({
      id: `effort-${index}`,
    }));
    expect(parseAgentModelControl(tooManyEfforts)).toBeNull();

    const oversized = snapshot();
    oversized.models[0]!.label = 'x'.repeat(513);
    expect(parseAgentModelControl(oversized)).toBeNull();
  });
});
