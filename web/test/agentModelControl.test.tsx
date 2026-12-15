import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AgentModelControl from '../src/components/AgentModelControl.js';
import { readAgentModelControl, updateAgentModelControl, type AgentModelControlSnapshot } from '../src/agentSessionControlApi.js';
import { useAgentSessionControl, type AgentSessionControlController } from '../src/hooks/useAgentSessionControl.js';

vi.mock('../src/agentSessionControlApi.js', () => ({
  readAgentModelControl: vi.fn(),
  updateAgentModelControl: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function controller(overrides: Partial<AgentSessionControlController> = {}): AgentSessionControlController {
  return {
    status: 'ready', error: null, saving: false,
    modelControl: {
      canUpdate: true,
      models: [{
        id: 'provider/reasoner', label: 'Reasoner',
        efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low',
        serviceTiers: [{ id: 'priority', label: 'Fast', fast: true as const, description: 'Lower latency' }],
      }],
      selected: { model: 'provider/reasoner', effort: 'low', serviceTier: null },
    },
    refresh: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    ...overrides,
  };
}

describe('AgentModelControl', () => {
  const run = { agentId: 'test-agent', paneId: '%1', runId: 'r1', sessionId: 's1' };
  function Menu({ openRequest = 0 }: { openRequest?: number }) {
    const control = useAgentSessionControl(run);
    return <AgentModelControl control={control} runId={run.runId} busy={false} openRequest={openRequest} />;
  }
  const full = { ...controller().modelControl!, catalogOnOpen: true };
  const current = {
    ...full, currentOnly: true,
    selected: { ...full.selected, serviceTier: 'priority' },
  };

  it.each(['button', 'command'])('loads on %s open even before the initial read, then retains the full menu', async entry => {
    let resolveInitial!: (snapshot: AgentModelControlSnapshot) => void;
    let resolveCatalog!: (snapshot: AgentModelControlSnapshot) => void;
    const read = vi.mocked(readAgentModelControl)
      .mockReturnValueOnce(new Promise(resolve => { resolveInitial = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { resolveCatalog = resolve; }))
      .mockResolvedValue(full);
    const { container } = render(<Menu openRequest={entry === 'command' ? 1 : 0} />);
    const trigger = screen.getByRole('button', { name: '设置模型、服务等级和思考强度' });
    if (entry === 'button') fireEvent.click(trigger);
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenLastCalledWith(run, { refresh: false });
    await act(async () => resolveInitial(current));
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(run, { catalog: true });
    expect(screen.getByText('Reasoner · low · Fast')).toBeTruthy();
    expect(container.querySelector('.cc-tier-indicator.fast svg')).toBeTruthy();
    expect(screen.getByText('正在获取可用模型…')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    await act(async () => resolveCatalog(full));
    expect(screen.getByRole('slider')).toBeTruthy();
    expect(screen.getByRole('checkbox')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.click(container.querySelector('.agent-model-backdrop')!);
    await act(async () => { fireEvent.click(trigger); });
    expect(screen.getByRole('slider')).toBeTruthy();
    expect(screen.queryByText('正在获取可用模型…')).toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith(run, { catalog: true });
  });

  it('preserves current settings after a catalog failure and forces a refresh on retry', async () => {
    const read = vi.mocked(readAgentModelControl).mockResolvedValueOnce(current)
      .mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValue(full);
    render(<Menu />);
    await waitFor(() => expect(screen.getByText('Reasoner')).toBeTruthy());
    expect(read).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
    expect(await screen.findByText('无法获取模型列表')).toBeTruthy();
    expect(screen.getByText('Reasoner · low · Fast')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' }));
    expect(await screen.findByRole('slider')).toBeTruthy();
    expect(read).toHaveBeenLastCalledWith(run, { refresh: true });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('replaces the previous list with new current settings when the provider changed during loading', async () => {
    const read = vi.mocked(readAgentModelControl).mockResolvedValueOnce(current)
      .mockResolvedValue({ ...current, models: [{ ...current.models[0]!, label: 'New provider' }] });
    render(<Menu openRequest={1} />);
    expect(await screen.findByText('New provider · low · Fast')).toBeTruthy();
    expect(screen.getByText('无法获取模型列表')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByText('Reasoner')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('asks the server on each open, never on a live change, and keeps options when a request fails', async () => {
    const read = vi.mocked(readAgentModelControl).mockResolvedValueOnce(full)
      .mockResolvedValueOnce(full).mockResolvedValueOnce(current)
      .mockResolvedValueOnce(full).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(full);
    let changed!: () => void;
    function LiveMenu() {
      const control = useAgentSessionControl(run);
      changed = () => control.onModelChanged(run);
      return <AgentModelControl control={control} busy={false} />;
    }
    const { container } = render(<LiveMenu />);
    await screen.findByText('Reasoner');
    const trigger = screen.getByRole('button', { name: '设置模型、服务等级和思考强度' });
    expect(read).toHaveBeenCalledOnce();
    await act(async () => { fireEvent.click(trigger); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(run, { catalog: true });
    await act(async () => changed());
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith(run, { refresh: false });
    expect(screen.getByText('Reasoner · low · Fast')).toBeTruthy();
    await act(async () => changed());
    expect(read).toHaveBeenCalledTimes(4);
    expect(read).toHaveBeenLastCalledWith(run, { refresh: false });
    fireEvent.click(container.querySelector('.agent-model-backdrop')!);
    fireEvent.click(trigger);
    expect(screen.getByRole('slider')).toBeTruthy();
    expect(screen.queryByText('正在获取可用模型…')).toBeNull();
    expect(read).toHaveBeenLastCalledWith(run, { catalog: true });
    expect(await screen.findByText('无法获取模型列表')).toBeTruthy();
    expect(screen.getByRole('slider')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(5);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' })); });
    expect(read).toHaveBeenLastCalledWith(run, { refresh: true });
    expect(read).toHaveBeenCalledTimes(6);
    expect(screen.queryByText('无法获取模型列表')).toBeNull();
  });

  it('does not treat reconnecting with the same open menu as a new catalog request', async () => {
    const read = vi.mocked(readAgentModelControl).mockResolvedValue(full);
    function ReconnectingMenu({ online }: { online: boolean }) {
      const control = useAgentSessionControl(online ? run : null, undefined, run);
      return <AgentModelControl control={control} runId={online ? run.runId : undefined} busy={false} openRequest={1} />;
    }
    const view = render(<ReconnectingMenu online />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read).toHaveBeenLastCalledWith(run, { catalog: true });
    const dialog = screen.getByRole('dialog');
    view.rerender(<ReconnectingMenu online={false} />);
    await act(async () => view.rerender(<ReconnectingMenu online />));
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith(run, { refresh: false });
    fireEvent.click(view.container.querySelector('.agent-model-backdrop')!);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' })); });
    expect(read).toHaveBeenCalledTimes(4);
    expect(read).toHaveBeenLastCalledWith(run, { catalog: true });
  });

  it('does not requery providers that already supply a complete snapshot', async () => {
    const read = vi.mocked(readAgentModelControl).mockResolvedValue(controller().modelControl);
    render(<Menu openRequest={1} />);
    expect(await screen.findByRole('slider')).toBeTruthy();
    expect(read).toHaveBeenCalledOnce();
  });

  it('has one provider-neutral JSX contract and keeps the existing model/effort interaction', async () => {
    const control = controller();
    const { container } = render(<AgentModelControl control={control} busy={false} />);
    expect(container.querySelector('[class*="codex"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
    expect(screen.getByRole('dialog', { name: '模型设置' })).toBeTruthy();
    expect(container.querySelector('.agent-model-menu')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /Fast/ })).toBeTruthy();
    expect(container.querySelector('.agent-model-tier-title.fast path')?.getAttribute('d'))
      .toBe('m13 2-9 12h8l-1 8 9-12h-8z');
    fireEvent.click(screen.getByRole('checkbox', { name: /Fast/ }));
    await waitFor(() => expect(control.update).toHaveBeenCalledWith({ serviceTier: 'priority' }));
  });

  it('keeps the trigger and Fast switch in sync after saving, live changes and reopening', async () => {
    const settings = (serviceTier: string | null) => ({
      ...full,
      models: [{ ...full.models[0]!, serviceTierToggleId: 'priority',
        serviceTiers: [{ id: 'priority', label: 'Fast', fast: true as const }, { id: 'default' }, { id: 'ultrafast' }] }],
      selected: { ...full.selected, serviceTier },
    });
    let active = settings('priority');
    vi.mocked(readAgentModelControl).mockImplementation(async () => active);
    vi.mocked(updateAgentModelControl).mockImplementation(async (_, patch) => {
      active = settings(patch.serviceTier ?? null);
      return active;
    });
    let changed!: () => void;
    function LiveMenu() {
      const control = useAgentSessionControl(run);
      changed = () => control.onModelChanged(run);
      return <AgentModelControl control={control} busy={false} openRequest={1} />;
    }
    const { container } = render(<LiveMenu />);
    const toggle = await screen.findByRole('checkbox', { name: /Fast/ }) as HTMLInputElement;
    const trigger = screen.getByRole('button', { name: '设置模型、Fast 和思考强度' });
    const check = (enabled: boolean) => {
      expect(toggle.checked).toBe(enabled);
      expect(trigger.querySelectorAll('.cc-tier-indicator')).toHaveLength(enabled ? 1 : 0);
      expect(Boolean(trigger.querySelector('.cc-tier-indicator.fast'))).toBe(enabled);
    };
    check(true);
    await act(async () => { fireEvent.click(toggle); });
    expect(updateAgentModelControl).toHaveBeenCalledWith(run, { serviceTier: null });
    check(false);
    for (const id of ['default', 'priority', 'ultrafast', null]) {
      active = settings(id);
      await act(async () => changed());
      check(id === 'priority');
    }
    fireEvent.click(container.querySelector('.agent-model-backdrop')!);
    expect(trigger.querySelector('.cc-tier-indicator')).toBeNull();
    await act(async () => { fireEvent.click(trigger); });
    expect(trigger.querySelector('.cc-tier-indicator')).toBeNull();
    expect(screen.getByText('使用当前模型提供的快速服务')).toBeTruthy();
  });

  it.each([null, 'priority', 'ultrafast'])('shows only the requested Fast switch when %s is active', (selected) => {
    const control = controller();
    const snapshot = control.modelControl!;
    snapshot.selected.serviceTier = selected;
    const model = snapshot.models[0]!;
    model.serviceTiers!.push({ id: 'ultrafast', label: 'Ultrafast' });
    model.serviceTierToggleId = 'priority';
    render(<AgentModelControl control={control} busy={false} openRequest={1} />);
    expect(screen.queryByRole('radio')).toBeNull();
    const toggle = screen.getByRole('checkbox', { name: /Fast/ }) as HTMLInputElement;
    expect(toggle.checked).toBe(selected === 'priority');
    expect(control.update).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(control.update).toHaveBeenCalledWith({ serviceTier: selected === 'priority' ? null : 'priority' });
  });

  it.each([['fast', 'priority'], ['priority', 'fast'], ['quick', 'priority']] as const)(
    'keeps Fast on when changing models from %s to %s', (from, to) => {
      const control = controller();
      const snapshot = control.modelControl!;
      const model = snapshot.models[0]!;
      model.serviceTierToggleId = from;
      model.serviceTiers = [{ id: from, label: 'Fast', fast: true as const }];
      snapshot.selected.serviceTier = from;
      snapshot.models.push({
        id: 'next', label: 'Next', efforts: model.efforts,
        serviceTierToggleId: to, serviceTiers: [{ id: to, label: 'Fast', fast: true as const }],
      });
      const { container } = render(<AgentModelControl control={control} busy={false} openRequest={1} />);
      expect(container.querySelector('.cc-tier-indicator.fast')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(control.update).toHaveBeenCalledWith({ model: 'next', serviceTier: to });
    },
  );

  it('hides tier controls when the adapter explicitly offers no toggle', () => {
    const control = controller();
    const model = control.modelControl!.models[0]!;
    model.serviceTiers = [{ id: 'ultrafast' }];
    model.serviceTierToggleId = null;
    control.modelControl!.selected.serviceTier = 'ultrafast';
    const { container } = render(<AgentModelControl control={control} busy={false} openRequest={1} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(container.querySelector('.cc-tier-indicator')).toBeNull();
  });

  it('does not infer speed from a provider tier name', () => {
    const control = controller();
    control.modelControl!.models[0]!.serviceTiers = [{ id: 'priority', label: 'Fast' }];
    control.modelControl!.selected.serviceTier = 'priority';
    const { container } = render(<AgentModelControl control={control} busy={false} />);
    expect(container.querySelector('.cc-tier-indicator.standard')).toBeTruthy();
  });

  it.each(['fast', 'priority'])('restores the Bolt indicator for selected %s tiers', (tierId) => {
    const control = controller({
      modelControl: {
        canUpdate: true,
        models: [{
          id: 'p/m', label: 'A very long provider-neutral model label', efforts: [{ id: 'high' }],
          serviceTiers: [{ id: tierId, label: 'Fast', fast: true as const }],
        }],
        selected: { model: 'p/m', effort: 'high', serviceTier: tierId },
      },
    });
    const { container } = render(<AgentModelControl control={control} busy={false} />);
    const indicator = container.querySelector('.cc-tier-indicator.fast');
    expect(indicator?.querySelector('path')?.getAttribute('d'))
      .toBe('m13 2-9 12h8l-1 8 9-12h-8z');
    expect(container.querySelector('.cc-tier-indicator.standard')).toBeNull();
  });

  it('uses the same trigger and menu for any adapter snapshot because it accepts no provider id', () => {
    const first = render(<AgentModelControl control={controller()} busy />);
    const markup = first.container.innerHTML;
    first.unmount();
    const second = render(<AgentModelControl control={controller()} busy />);
    expect(second.container.innerHTML).toBe(markup);
  });

  it('shows a read-only snapshot while disabling every write control', () => {
    const control = controller({
      modelControl: {
        canUpdate: false,
        models: [{
          id: 'provider/reasoner', label: 'Reasoner',
          efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low',
          serviceTiers: [{ id: 'priority', label: 'Fast', fast: true as const }],
        }],
        selected: { model: 'provider/reasoner', effort: 'low', serviceTier: 'priority' },
      },
    });
    render(<AgentModelControl control={control} busy={false} />);
    fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
    expect(screen.getByRole('button', { name: 'Reasoner' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('slider', { name: '思考强度' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('checkbox', { name: /Fast/ }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Reasoner' }));
    expect(control.update).not.toHaveBeenCalled();
  });

  it('keeps the model menu open and shows inline feedback when the displayed run is missing', () => {
    const live = controller();
    const view = render(<AgentModelControl control={live} busy={false} />);
    fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
    const dialog = screen.getByRole('dialog', { name: '模型设置' });
    const disconnected = controller({
      status: 'idle', canRequestUpdate: true,
      modelControl: { ...live.modelControl!, canUpdate: false },
    });
    view.rerender(<AgentModelControl control={disconnected} busy={false} />);
    expect(screen.getByRole('dialog', { name: '模型设置' })).toBe(dialog);
    fireEvent.click(screen.getByRole('button', { name: 'Reasoner' }));
    expect(screen.getByRole('status').textContent).toBe('模型设置暂时不可用，请重试。');
    expect(disconnected.update).not.toHaveBeenCalled();

    view.rerender(<AgentModelControl control={live} busy={false} />);
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reasoner' }));
    expect(live.update).toHaveBeenCalledOnce();
  });

  it('discards unfinished effort changes when the same conversation gets a new run', () => {
    const first = controller();
    const replacement = controller();
    const view = render(<AgentModelControl control={first} busy={false} runId="old" />);
    fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
    fireEvent.keyDown(screen.getByRole('slider', { name: '思考强度' }), { key: 'End' });
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('high');

    view.rerender(<AgentModelControl control={replacement} busy={false} runId="new" />);
    fireEvent.keyUp(screen.getByRole('slider'), { key: 'End' });
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('low');
    expect(replacement.update).not.toHaveBeenCalled();
  });

  it('uses a single non-fast tier own label and can return to the default tier', async () => {
    const control = controller({
      modelControl: {
        canUpdate: true,
        models: [{ id: 'p/m', label: 'M', efforts: [], serviceTiers: [
          { id: 'economy', label: 'Economy', description: 'Lower cost' },
        ] }],
        selected: { model: 'p/m', effort: null, serviceTier: 'economy' },
      },
    });
    const { container } = render(<AgentModelControl control={control} busy={false} />);
    fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
    const tier = screen.getByRole('checkbox', { name: /Economy/ });
    expect((tier as HTMLInputElement).checked).toBe(true);
    expect(container.querySelector('.agent-model-fast-row')).toBeNull();
    expect(container.querySelector('.agent-model-tier-row')).toBeTruthy();
    expect(container.querySelector('.cc-tier-indicator.standard svg')).toBeTruthy();
    expect(container.querySelectorAll('.cc-tier-indicator.standard path')).toHaveLength(2);
    expect(container.querySelector('.agent-model-tier-title.standard svg')).toBeTruthy();
    expect(container.querySelectorAll('.agent-model-tier-title.standard path')).toHaveLength(2);
    expect(container.querySelector('.agent-model-tier-title')?.textContent).toBe('Economy');
    fireEvent.click(tier);
    await waitFor(() => expect(control.update).toHaveBeenCalledWith({ serviceTier: null }));
  });

  it('renders every tier plus Default when an Adapter offers multiple tiers', async () => {
    const control = controller({
      modelControl: {
        canUpdate: true,
        models: [{ id: 'p/m', label: 'M', efforts: [], serviceTiers: [
          { id: 'economy', label: 'Economy' }, { id: 'burst', label: 'Burst' },
        ] }],
        selected: { model: 'p/m', effort: null, serviceTier: null },
      },
    });
    render(<AgentModelControl control={control} busy={false} />);
    fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
    expect(screen.getByRole('radio', { name: '默认' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Economy' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Burst' }));
    await waitFor(() => expect(control.update).toHaveBeenCalledWith({ serviceTier: 'burst' }));
  });

  it('keeps one stable trigger while loading or failed and hides only explicit unavailable', () => {
    const loading = render(<AgentModelControl control={controller({
      status: 'loading', modelControl: null,
    })} busy={false} />);
    expect(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
    expect(screen.getByText('正在获取可用模型…')).toBeTruthy();
    loading.unmount();

    const failed = render(<AgentModelControl control={controller({
      status: 'error', modelControl: null, error: 'temporary failure',
    })} busy={false} />);
    fireEvent.click(screen.getByRole('button', { name: '设置模型、服务等级和思考强度' }));
    expect(screen.getByText('模型设置暂时不可用，请重试。')).toBeTruthy();
    failed.unmount();

    const unavailable = render(<AgentModelControl control={controller({
      status: 'unavailable', modelControl: null,
    })} busy={false} />);
    expect(unavailable.container.childElementCount).toBe(0);
  });
});
