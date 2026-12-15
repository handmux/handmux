import { normalizeModelControlSnapshot, SessionControlContractError } from '../agent-runtime/sessionControl.js';
import type { AgentRunLease } from '../agent-runtime/run.js';
import type {
  AgentModelControlPatch,
  AgentModelControlReadOptions,
  AgentModelControlSnapshot,
  AgentModelEffortOption,
  AgentModelOption,
  AgentServiceTierOption,
  AgentSessionControlAdapterV1,
} from '../agent-runtime/sessionControl.js';
import { captureCodexRunBinding, codexBindingArgs, codexRunBinding } from '../codexAppServer.js';
import type { CodexRunBinding, CodexRunBindingSource } from '../codexAppServer.js';

type JsonRecord = Record<string, unknown>;

const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

interface Catalog {
  provider: string | undefined;
  value?: { models: AgentModelOption[]; aliases: Map<string, string | null>; expiresAt: number };
  pending?: Promise<JsonRecord>;
}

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

function isFastTierId(id: string): boolean {
  return /^(priority|fast)$/i.test(id);
}

function fastTierId(tiers: AgentServiceTierOption[] = []): string | null {
  return tiers.find((tier) => tier.id.toLowerCase() === 'priority')?.id
    ?? tiers.find((tier) => tier.label?.toLowerCase() === 'fast' && tier.id.toLowerCase() !== 'fast')?.id
    ?? tiers.find((tier) => tier.id.toLowerCase() === 'fast')?.id
    ?? null;
}

function tierOptions(model: JsonRecord): AgentServiceTierOption[] | undefined {
  const explicit = Array.isArray(model.serviceTiers)
    ? model.serviceTiers.flatMap((candidate) => {
      const item = record(candidate);
      const id = text(item?.id);
      if (!id) return [];
      const label = text(item?.name) ?? (isFastTierId(id) ? 'Fast' : undefined);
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
      return id ? [{ id, label: isFastTierId(id) ? 'Fast' : id }] : [];
    }) : [];
  return fallback.length ? fallback : undefined;
}

function modelOptions(value: unknown) {
  const aliases = new Map<string, string | null>();
  const models = (Array.isArray(value) ? value : []).flatMap((candidate) => {
    const item = record(candidate);
    if (!item) return [];
    const alias = text(item.id);
    const id = text(item.model) ?? alias;
    if (!id) return [];
    if (alias && alias !== id) aliases.set(alias, aliases.has(alias) ? null : id);
    const label = text(item.displayName) ?? id;
    const description = text(item.description);
    const efforts = effortOptions(item.supportedReasoningEfforts);
    const defaultEffort = text(item.defaultReasoningEffort);
    const serviceTiers = tierOptions(item);
    const toggle = fastTierId(serviceTiers);
    const toggleTier = serviceTiers?.find(tier => tier.id === toggle);
    if (toggleTier) toggleTier.fast = true;
    return [{
      id,
      label,
      ...(description === undefined ? {} : { description }),
      efforts,
      ...(defaultEffort === undefined || !efforts.some((effort) => effort.id === defaultEffort)
        ? {} : { defaultEffort }),
      serviceTierToggleId: toggle,
      ...(serviceTiers === undefined ? {} : { serviceTiers }),
    }];
  });
  // Native IDs always win. Duplicate aliases remain unresolved rather than picking a model by order.
  for (const model of models) aliases.delete(model.id);
  return { models, aliases };
}

function settingsFrom(value: unknown): JsonRecord {
  const root = record(value);
  return record(root?.settings) ?? root ?? {};
}

function snapshot(catalog: Catalog['value'], settings: JsonRecord): AgentModelControlSnapshot {
  const models = catalog?.models.slice() ?? [];
  const reported = text(settings.model);
  const model = reported ? catalog?.aliases.get(reported) ?? reported : null;
  const effort = model ? text(settings.effort) ?? null : null;
  let serviceTier = model ? text(settings.serviceTier) ?? null : null;
  const currentOnly = !models.length;
  // Native settings can be newer than the last manual catalog, including custom models.
  // Extend only this snapshot so moving away from a custom value doesn't advertise it.
  if (model) {
    const index = models.findIndex((item) => item.id === model);
    const selected: AgentModelOption = index < 0
      ? { id: model, label: model, efforts: [], serviceTierToggleId: null } : { ...models[index]! };
    if (effort && !selected.efforts.some((item) => item.id === effort)) {
      selected.efforts = [...selected.efforts, { id: effort }];
    }
    // Some Codex versions report the Fast alias in settings but require the catalog ID on writes.
    if (serviceTier && isFastTierId(serviceTier)) {
      selected.serviceTierToggleId ??= serviceTier;
      serviceTier = selected.serviceTierToggleId;
    }
    if (serviceTier && !selected.serviceTiers?.some((item) => item.id === serviceTier)) {
      const tier: AgentServiceTierOption = { id: serviceTier, ...(isFastTierId(serviceTier) ? { label: 'Fast', fast: true } : {}) };
      selected.serviceTiers = [...(selected.serviceTiers ?? []), tier];
    }
    models[index < 0 ? models.length : index] = selected;
  }
  const result = {
    catalogOnOpen: true,
    ...(currentOnly ? { currentOnly: true } : {}),
    models, selected: { model, effort, serviceTier },
  };
  // Extending a full catalog with a newly selected model, effort or tier may exceed contract limits.
  return currentOnly || normalizeModelControlSnapshot(result) ? result : snapshot(undefined, settings);
}

export function createCodexSessionControlAdapter(
  app: CodexSessionControlApp,
): AgentSessionControlAdapterV1 {
  if (!app || typeof app.models !== 'function' || typeof app.status !== 'function'
    || typeof app.updateSettings !== 'function') {
    throw new TypeError('Codex Session Control adapter requires App Server model/settings APIs');
  }
  const catalogs = new WeakMap<AgentRunLease, Catalog>();
  const read = async (
    run: AgentRunLease,
    threadId: string,
    binding?: CodexRunBinding,
    options: AgentModelControlReadOptions = {},
  ): Promise<AgentModelControlSnapshot> => {
    const args = codexBindingArgs(binding);
    const pane = run.ref.paneId;
    const settings = async () => {
      if (run.signal.aborted) throw new Error('Codex run is unavailable');
      const status = await app.status(pane, threadId, ...args);
      if (run.signal.aborted) throw new Error('Codex run is unavailable');
      return settingsFrom(status);
    };
    const current = await settings();
    const provider = text(current.modelProvider);
    if (catalogs.get(run)?.provider !== provider) catalogs.delete(run);
    // Keeping even an empty entry records the one prefetch attempt for this run and provider.
    const cached = catalogs.get(run);
    const entry: Catalog = cached ?? { provider };
    if (!cached) catalogs.set(run, entry);
    const load = async () => {
      const models = await app.models(pane, threadId, ...args);
      const latest = await settings();
      if (text(latest.modelProvider) !== provider) {
        if (catalogs.get(run) === entry) catalogs.delete(run);
        return latest;
      }
      const options = modelOptions(models);
      const catalog = normalizeModelControlSnapshot({
        models: options.models, selected: { model: null, effort: null },
      });
      if (!catalog) throw new SessionControlContractError('Invalid Codex model catalog', 'contract_violation');
      if (catalog.models.length) {
        entry.value = { models: catalog.models, aliases: options.aliases, expiresAt: Date.now() + CATALOG_TTL_MS };
      }
      return latest;
    };
    const fetchCatalog = () => entry.pending ??= load().finally(() => { delete entry.pending; });
    if (options.refresh || (options.catalog && (!entry.value || Date.now() >= entry.value.expiresAt))) {
      const latest = await fetchCatalog();
      return snapshot(catalogs.get(run) === entry ? entry.value : undefined, latest);
    }
    const result = snapshot(entry.value, current);
    if (!cached) void fetchCatalog().catch(() => { /* Retry only when the picker opens. */ });
    return result;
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
      return read(run, threadId, codexRunBinding(run), options);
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
