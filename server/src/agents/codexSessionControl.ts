import { normalizeModelControlSnapshot, SessionControlContractError } from '../agent-runtime/sessionControl.js';
import type { AgentRunLease } from '../agent-runtime/run.js';
import type {
  AgentModelControlPatch,
  AgentModelControlSnapshot,
  AgentModelEffortOption,
  AgentModelOption,
  AgentServiceTierOption,
  AgentSessionControlAdapterV1,
} from '../agent-runtime/sessionControl.js';
import { captureCodexRunBinding, codexBindingArgs, codexRunBinding } from '../codexAppServer.js';
import type { CodexRunBinding, CodexRunBindingSource } from '../codexAppServer.js';

type JsonRecord = Record<string, unknown>;

export interface CodexSessionControlApp extends CodexRunBindingSource {
  subscribeModelChanges?(pane: string, threadId: string, notify: () => void): () => void;
  models(pane: string, threadId: string, binding?: CodexRunBinding): Promise<unknown>;
  status(pane: string, threadId: string, binding?: CodexRunBinding): Promise<unknown>;
  updateSettings(pane: string, threadId: string, updates: JsonRecord, binding?: CodexRunBinding): Promise<unknown>;
}

const record = (value: unknown): JsonRecord | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null
);
const text = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
);

function effortOptions(value: unknown): AgentModelEffortOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate) => {
    const item = record(candidate);
    const id = text(item?.reasoningEffort);
    if (!id) return [];
    const description = text(item?.description);
    return [{ id, label: id, ...(description === undefined ? {} : { description }) }];
  });
}

function tierOptions(model: JsonRecord): AgentServiceTierOption[] | undefined {
  const explicit = Array.isArray(model.serviceTiers)
    ? model.serviceTiers.flatMap((candidate) => {
      const item = record(candidate);
      const id = text(item?.id);
      if (!id) return [];
      const label = text(item?.name);
      const description = text(item?.description);
      return [{
        id,
        ...(label === undefined ? {} : { label }),
        ...(description === undefined ? {} : { description }),
      }];
    }) : [];
  const fallback = explicit.length ? explicit : Array.isArray(model.additionalSpeedTiers)
    ? model.additionalSpeedTiers.flatMap((candidate) => {
      const id = text(candidate);
      return id ? [{ id, label: id }] : [];
    }) : [];
  return fallback.length ? fallback : undefined;
}

function modelOptions(value: unknown): AgentModelOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate) => {
    const item = record(candidate);
    if (!item) return [];
    const id = text(item.model) ?? text(item.id);
    if (!id) return [];
    const label = text(item.displayName) ?? id;
    const description = text(item.description);
    const efforts = effortOptions(item.supportedReasoningEfforts);
    const defaultEffort = text(item.defaultReasoningEffort);
    const serviceTiers = tierOptions(item);
    return [{
      id,
      label,
      ...(description === undefined ? {} : { description }),
      efforts,
      ...(defaultEffort === undefined || !efforts.some((effort) => effort.id === defaultEffort)
        ? {} : { defaultEffort }),
      ...(serviceTiers === undefined ? {} : { serviceTiers }),
    }];
  });
}

function settingsFrom(value: unknown): JsonRecord {
  const root = record(value);
  return record(root?.settings) ?? root ?? {};
}

function snapshot(catalog: AgentModelOption[] | undefined, settings: JsonRecord): AgentModelControlSnapshot {
  const models = catalog?.slice() ?? [];
  const model = text(settings.model) ?? null;
  const effort = model ? text(settings.effort) ?? null : null;
  const serviceTier = model ? text(settings.serviceTier) ?? null : null;
  const currentOnly = !models.length;
  // Native settings can be newer than the last manual catalog, including custom models.
  // Extend only this snapshot so moving away from a custom value doesn't advertise it.
  if (model) {
    const index = models.findIndex((item) => item.id === model);
    const selected: AgentModelOption = index < 0
      ? { id: model, label: model, efforts: [] } : { ...models[index]! };
    if (effort && !selected.efforts.some((item) => item.id === effort)) {
      selected.efforts = [...selected.efforts, { id: effort }];
    }
    if (serviceTier && !selected.serviceTiers?.some((item) => item.id === serviceTier)) {
      selected.serviceTiers = [...(selected.serviceTiers ?? []), { id: serviceTier }];
    }
    models[index < 0 ? models.length : index] = selected;
  }
  return {
    ...(currentOnly ? { currentOnly: true } : {}),
    models, selected: { model, effort, serviceTier },
  };
}

export function createCodexSessionControlAdapter(
  app: CodexSessionControlApp,
): AgentSessionControlAdapterV1 {
  if (!app || typeof app.models !== 'function' || typeof app.status !== 'function'
    || typeof app.updateSettings !== 'function') {
    throw new TypeError('Codex Session Control adapter requires App Server model/settings APIs');
  }
  const catalogs = new WeakMap<AgentRunLease, { provider: string | undefined; models: AgentModelOption[] }>();
  const read = async (
    run: AgentRunLease,
    threadId: string,
    binding?: CodexRunBinding,
    refresh = false,
  ): Promise<AgentModelControlSnapshot> => {
    const args = codexBindingArgs(binding);
    const pane = run.ref.paneId;
    // A manual refresh can take seconds. Read the live selection last, even if it changed mid-flight.
    const settings = async () => {
      if (run.signal.aborted) throw new Error('Codex run is unavailable');
      const status = await app.status(pane, threadId, ...args);
      if (run.signal.aborted) throw new Error('Codex run is unavailable');
      return settingsFrom(status);
    };
    let current = await settings();
    if (refresh) {
      const provider = text(current.modelProvider);
      const models = await app.models(pane, threadId, ...args);
      current = await settings();
      if (provider === text(current.modelProvider)) {
        const catalog = normalizeModelControlSnapshot({
          models: modelOptions(models), selected: { model: null, effort: null },
        });
        if (!catalog) throw new SessionControlContractError('Invalid Codex model catalog', 'contract_violation');
        catalogs.set(run, { provider, models: catalog.models });
      }
    }
    if (catalogs.get(run)?.provider !== text(current.modelProvider)) catalogs.delete(run);
    // Extending a full catalog with a newly selected model, effort or tier may exceed contract limits.
    const result = snapshot(catalogs.get(run)?.models, current);
    return result.currentOnly || normalizeModelControlSnapshot(result) ? result : snapshot(undefined, current);
  };
  return {
    apiVersion: 1,
    subscribeModelChanges(run, notify) {
      const threadId = run.ref.sessionId;
      if (!threadId || run.signal.aborted || !app.subscribeModelChanges) return () => {};
      return app.subscribeModelChanges(run.ref.paneId, threadId, notify);
    },
    async readModelControl(run, options) {
      const threadId = run.ref.sessionId;
      if (!threadId || run.signal.aborted) return null;
      return read(run, threadId, codexRunBinding(run), options?.refresh);
    },
    async updateModelControl(run, patch: AgentModelControlPatch) {
      const threadId = run.ref.sessionId;
      if (!threadId || run.signal.aborted) throw new Error('Codex run is unavailable');
      const binding = captureCodexRunBinding(app, run);
      await app.updateSettings(run.ref.paneId, threadId, { ...patch }, ...codexBindingArgs(binding));
      if (run.signal.aborted) throw new Error('Codex run is unavailable');
      return read(run, threadId, binding);
    },
  };
}
