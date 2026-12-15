import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { useBackButton } from '../hooks/useBackButton.js';
import type { AgentSessionControlController } from '../hooks/useAgentSessionControl.js';
import type { AgentModelControlPatch, AgentModelOption } from '../agentSessionControlApi.js';
import { BoltIcon, ChevronDownIcon, GaugeIcon, RefreshIcon } from './icons.jsx';
import DiscreteSlider from './DiscreteSlider.jsx';

function isFastTier(tier: { id: string; label?: string } | null | undefined): boolean {
  const id = tier?.id.toLowerCase();
  return id === 'fast' || id === 'priority' || tier?.label?.toLowerCase() === 'fast';
}

export default function AgentModelControl({
  control,
  busy,
  runId,
  openRequest = 0,
  onOpenRequestConsumed,
}: {
  control: AgentSessionControlController;
  busy: boolean;
  runId?: string | undefined;
  openRequest?: number;
  onOpenRequestConsumed?: (requestId: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  useBackButton(open, () => setOpen(false));
  const snapshot = control.modelControl;
  const canRequestUpdate = control.canRequestUpdate ?? snapshot?.canUpdate ?? false;
  const selectedModel = snapshot?.models.find((model) => model.id === snapshot.selected.model);
  const availableTiers = selectedModel?.serviceTiers ?? [];
  const toggleId = selectedModel?.serviceTierToggleId;
  const tiers = toggleId === undefined ? availableTiers : availableTiers.filter(tier => tier.id === toggleId);
  // The trigger and switch both reflect only the tiers exposed by this control.
  const selectedTier = tiers.find((tier) => tier.id === snapshot?.selected.serviceTier);
  const toggle = tiers.length === 1 ? tiers[0] : undefined;
  const fastToggle = toggleId && isFastTier(toggle);
  const hint = toggle?.description || (fastToggle ? t('chat.config.fastHint') : undefined);
  useEffect(() => {
    if (control.status === 'unavailable') setOpen(false);
  }, [control.status]);
  useEffect(() => {
    if (!open || control.status === 'ready' || !snapshot) setUnavailable(false);
  }, [open, control.status, snapshot]);
  useEffect(() => {
    if (openRequest <= 0) return;
    setOpen(true);
    onOpenRequestConsumed?.(openRequest);
  }, [openRequest, onOpenRequestConsumed]);
  // Wait for initial settings, then consume this opening once even across reconnects.
  const requestedForOpen = useRef(false);
  useLayoutEffect(() => {
    if (!open) requestedForOpen.current = false;
    else if (!requestedForOpen.current && control.loadCatalog) {
      requestedForOpen.current = true;
      void control.loadCatalog();
    }
  }, [open, control.loadCatalog]);
  if (control.status === 'unavailable') return null;

  const save = (patch: AgentModelControlPatch): void => {
    if (!snapshot?.canUpdate) { setUnavailable(true); return; }
    void control.update(patch).catch(() => {});
  };
  const pickModel = (model: AgentModelOption): void => {
    const efforts = model.efforts.map((effort) => effort.id);
    const tiers = model.serviceTiers?.map((item) => item.id) ?? [];
    const patch: AgentModelControlPatch = { model: model.id };
    if (!snapshot || !snapshot.selected.effort || !efforts.includes(snapshot.selected.effort)) {
      const effort = model.defaultEffort ?? efforts[0];
      if (effort) patch.effort = effort;
    }
    const activeTier = snapshot?.selected.serviceTier;
    if (activeTier && !tiers.includes(activeTier)) {
      patch.serviceTier = activeTier === toggleId ? model.serviceTierToggleId ?? null : null;
    }
    save(patch);
  };

  return (
    <>
      <button type="button" className="cc-ctx cc-config-trigger"
        aria-label={t(fastToggle ? 'chat.config.openFast' : 'chat.config.open')} onClick={() => setOpen(true)}>
        <span className="cc-ctx-model">{selectedModel?.label || t('chat.config.model')}</span>
        <span className="cc-ctx-pct">{snapshot?.selected.effort || t('chat.config.effort')}</span>
        {selectedTier && <span
          className={`cc-tier-indicator ${isFastTier(selectedTier) ? 'fast' : 'standard'}`}
          aria-hidden="true">
          {isFastTier(selectedTier) ? <BoltIcon /> : <GaugeIcon />}
        </span>}
        <ChevronDownIcon />
      </button>
      {open && (
        <>
          <div className="agent-model-backdrop" data-conversation-overlay
            onClick={() => setOpen(false)} />
          <section className="agent-model-menu" data-conversation-overlay role="dialog" aria-modal="true"
            aria-label={t('chat.config.title')}>
            <header className="agent-model-head">
              <strong>{t('chat.config.title')}</strong>
              <button type="button" className={control.status === 'loading' ? 'is-refreshing' : ''}
                aria-label={t('chat.config.refresh')} disabled={control.saving || control.status === 'loading' || (control.status === 'idle' && !snapshot)}
                onClick={() => {
                  if (control.status === 'idle') setUnavailable(true);
                  else { setUnavailable(false); void control.refresh(); }
                }}><RefreshIcon /></button>
            </header>
            <div className="agent-model-body">
              {snapshot?.currentOnly ? (
                <div className="agent-model-section">
                  <strong>{[selectedModel?.label, snapshot.selected.effort, selectedTier?.label ?? selectedTier?.id]
                    .filter(Boolean).join(' · ')}</strong>
                  {!control.error && !unavailable && <div className="agent-model-state" role="status">
                    {t(control.status === 'loading' ? 'chat.config.loading'
                      : control.status === 'idle' ? 'chat.config.unavailable' : 'chat.config.loadFailed')}
                  </div>}
                </div>
              ) : <div className="agent-model-section">
                <div className="agent-model-label">{t('chat.config.model')}</div>
                {!snapshot && (control.status === 'idle' || control.status === 'loading')
                  && <div className="agent-model-state">{t('chat.config.loading')}</div>}
                {control.status === 'ready' && snapshot?.models.length === 0 && !control.error
                  && <div className="agent-model-state">{t('chat.config.empty')}</div>}
                <div className="agent-model-list">
                  {snapshot?.models.map((model) => (
                    <button type="button" key={model.id}
                      className={model.id === snapshot?.selected.model ? 'selected' : ''}
                      disabled={control.saving || !canRequestUpdate}
                      aria-pressed={model.id === snapshot?.selected.model}
                      onClick={() => pickModel(model)}>
                      <span><strong>{model.label}</strong>
                        {model.description && <small>{model.description}</small>}</span>
                    </button>
                  ))}
                </div>
              </div>}
              {(control.error || unavailable) && <div className="agent-model-error" role="status">
                {t(control.error === 'catalog_unavailable' ? 'chat.config.loadFailed' : 'chat.config.unavailable')}
              </div>}
            </div>
            {snapshot && !snapshot.currentOnly && <footer className="agent-model-footer">
              <div className="agent-model-section">
                <div className="agent-model-label">{t('chat.config.effort')}</div>
                <div className="agent-model-effort-list">
                  <DiscreteSlider
                    key={runId}
                    options={(selectedModel?.efforts ?? []).map((effort) => ({
                      value: effort.id,
                      label: effort.label ?? effort.id,
                      ...(effort.description === undefined ? {} : { description: effort.description }),
                    }))}
                    value={snapshot.selected.effort}
                    disabled={control.saving || !canRequestUpdate}
                    ariaLabel={t('chat.config.effort')}
                    onCommit={(effort: string) => save({ effort })}
                  />
                  {selectedModel?.efforts.length === 0
                    && <div className="agent-model-state">{t('chat.config.chooseModel')}</div>}
                </div>
              </div>
              {toggle && (
                <label className="agent-model-tier-row">
                  <span>
                    <strong className={`agent-model-tier-title ${
                      isFastTier(toggle) ? 'fast' : 'standard'
                    }`}>
                      {toggle.label || toggle.id}
                      {isFastTier(toggle) ? <BoltIcon /> : <GaugeIcon />}
                    </strong>
                    {hint && <small>{hint}</small>}
                  </span>
                  <span className="cmd-switch">
                    <input type="checkbox" checked={selectedTier === toggle}
                      disabled={control.saving || !canRequestUpdate}
                      onChange={(event) => save({
                        serviceTier: event.target.checked ? toggle.id : null,
                      })} />
                    <span className="cmd-switch-track" aria-hidden="true" />
                    <span className="cmd-switch-knob" aria-hidden="true" />
                  </span>
                </label>
              )}
              {tiers.length > 1 && <div className="agent-model-section agent-model-tier-section">
                <div className="agent-model-label">{t('chat.config.serviceTier')}</div>
                <div className="agent-model-tier-list" role="radiogroup"
                  aria-label={t('chat.config.serviceTier')}>
                  {[{ id: null, label: t('chat.config.serviceTierDefault') }, ...tiers].map((option) => (
                    <button type="button" role="radio" key={option.id ?? 'default'}
                      aria-checked={snapshot.selected.serviceTier === option.id}
                      className={snapshot.selected.serviceTier === option.id ? 'selected' : ''}
                      disabled={control.saving || !canRequestUpdate}
                      onClick={() => save({ serviceTier: option.id })}>
                      {option.label || option.id}
                    </button>
                  ))}
                </div>
              </div>}
              {busy && <div className="agent-model-next-turn">{t('chat.config.nextTurn')}</div>}
            </footer>}
          </section>
        </>
      )}
    </>
  );
}
