import { getLangCode, t } from '../../i18n';
import ColumnStepper, { SizeRestoreButton } from '../../components/ColumnStepper.jsx';
import ActionSheet from '../../components/ActionSheet.jsx';
import { SplitHIcon, SplitVIcon, ArrowUpIcon, PencilIcon, PaneMapIcon, XIcon } from '../../components/icons.jsx';
import { paneSizeAxes, rexGridSplit, rexPaneSizeOwners } from '../../workspace/paneGrid.js';
import { windowManageSubtitle, paneManageSubtitle } from '../../manageLabels.js';
import { hasGeometry, canResizePaneHeight, canResizePaneWidth } from '../../paneLayout.js';
import { isRexPaneAddress, isRexWindowAddress, terminalPaneLabel } from '../../terminalSessions.js';
import { moveTarget } from '../../windowOrder.js';
import type { CurrentWorkspace } from '../../workspace/types.js';
import type { ManagementState } from './useManagementState.js';
import type { useTerminalManagement } from './useTerminalManagement.js';
import { useTransferMenu } from './useTransferMenu.js';
import type { usePaneManagement } from './usePaneManagement.js';
import type { useGridResize } from './useGridResize.js';

interface Props {
  current: CurrentWorkspace | null;
  management: ManagementState;
  windows: ReturnType<typeof useTerminalManagement>['windowManagement'];
  panes: ReturnType<typeof usePaneManagement>;
  resize: ReturnType<typeof useGridResize>;
  setRenameTarget: (target: { kind: 'window'; id: string; name: string; sessionId?: string; sessionName?: string }) => void;
}

export function ManagementSheets({
  current, setRenameTarget,
  management: { manageWindow, setManageWindow, managePane, closePaneManagement, managedPaneWidth, managedPaneHeight,
    paneLayoutRestoreReady, paneResizePending, rexPaneResizeRef, paneSplitError },
  windows,
  panes: { splitWindowAction, splitPaneAction, closeManagedPane, manageSplit },
  resize: { windowSizeControls, resizeManagedRexGrid, resizeManagedPaneDimension, restoreManagedPaneLayout },
}: Props) {
  const managedPane = current?.panes?.find((pane) => pane.id === managePane);
  const managedRexPane = isRexPaneAddress(managePane);
  const restorePaneControl = {
    onRestore: restoreManagedPaneLayout,
    restoreLabel: t(managedRexPane ? 'resize.restoreGrid' : 'resize.restoreRatio'),
    restoreDisabled: !paneLayoutRestoreReady || paneResizePending > 0,
  };
  const paneSizeControls = paneSizeAxes.map(axis => {
    if (!managedPane || !managePane) return null;
    const width = axis === 'width';
    const label = t(width ? 'resize.paneWidth' : 'resize.paneHeight');
    if (managedRexPane) {
      const split = managedPane.splitRatios?.[axis];
      const size = managedPane[axis];
      const unit = width ? 'resize.columns' : 'resize.rows';
      if (typeof size !== 'number' || !Number.isFinite(size)) return null;
      if (!split) return <p key={axis} className="settings-hint">{label} · {t(unit, { n: size })}</p>;
      return <ColumnStepper key={axis} label={label} cols={size} unit={unit}
        onAdjust={delta => resizeManagedRexGrid({ axis, id: split.id, delta })} {...restorePaneControl} />;
    }
    const canResize = width ? canResizePaneWidth : canResizePaneHeight;
    if (!canResize(current?.panes, managePane)) {
      return hasGeometry(current?.panes) && <p key={axis} className="settings-hint">
        {t(width ? 'resize.paneWidthWindowHint' : 'resize.paneHeightWindowHint')}
      </p>;
    }
    const size = width ? managedPaneWidth : managedPaneHeight;
    return typeof size === 'number' && Number.isFinite(size) && <ColumnStepper key={axis} label={label}
      cols={size} unit={width ? 'resize.columns' : 'resize.rows'}
      onAdjust={(delta, displayedValue) => void resizeManagedPaneDimension(axis, delta, displayedValue)} {...restorePaneControl} />;
  });
  const rexHasStepper = managedRexPane && paneSizeAxes.some(axis => rexGridSplit(managedPane, axis));
  const rexRestoreOnly = managedRexPane && !!managedPane && paneLayoutRestoreReady && !rexHasStepper;
  const paneSizeContent = <>{paneSizeControls}{rexRestoreOnly && <div className="sheet-size-buttons">
    <SizeRestoreButton {...restorePaneControl} />
  </div>}</>;
  const rexSizeOwners = rexHasStepper || rexRestoreOnly
    ? rexPaneSizeOwners(current?.panes ?? [], managedPane, rexPaneResizeRef.current?.restore?.dividers) : null;
  const rexSizeOwnerMessage = rexSizeOwners?.size === 1 && rexSizeOwners.has(undefined)
    ? t('resize.rexSizeUnknown') : rexSizeOwners?.size ? t('resize.rexSizeControlled', {
      owners: new Intl.ListFormat(getLangCode()).format(
        Array.from(rexSizeOwners, name => name ?? t('resize.rexSizeClient'))),
    }) : null;
  const { deleteManagedWindow, moveManagedWindow } = windows;
  const transfer = useTransferMenu(manageWindow, windows, () => setManageWindow(null));
  const managedWindowList = manageWindow?.manageSessionWindows ?? current?.windows ?? [];
  const managedWindowIsLast = managedWindowList.length <= 1;

  return <>
    <ActionSheet management
      open={!!manageWindow}
      title={transfer.mobile?.title ?? t('app.manageWindow')}
      {...(transfer.mobile && { onBack:transfer.mobile.back })}
      subtitle={!transfer.mobile && manageWindow ? windowManageSubtitle(manageWindow) + (isRexWindowAddress(manageWindow.id) ? '' : ` · ${manageWindow.id}`) : ''}
      onClose={() => setManageWindow(null)}
      actions={!transfer.mobile && manageWindow ? [
        // A single-pane window has nothing to reorder-within, but IS splittable — offer it here so a
        // lone pane can be split from the window-level menu (the per-pane menu only appears once there's
        // a map to long-press). Shown for ANY single-pane window, current or not (split switches to it).
        ...(manageWindow.panes === 1 ? [
          [
            { key: 'split-h', icon: <SplitHIcon />, label: t('pane.splitH'), onClick: () => splitWindowAction(manageWindow, 'h') },
            { key: 'split-v', icon: <SplitVIcon />, label: t('pane.splitV'), onClick: () => splitWindowAction(manageWindow, 'v') },
          ],
        ] : []),
        // A window that ALREADY has a split → jump straight to its split map to manage the panes.
        ...(manageWindow.panes > 1 ? [
          { key: 'manage-split', icon: <PaneMapIcon />, label: t('pane.manage'), onClick: () => manageSplit(manageWindow) },
        ] : []),
        // Reorder: shown only with >1 window (nothing to reorder otherwise, mirrors delete). Each
        // direction disables at its edge so positions stay put during repeated taps. onClick does
        // NOT close the sheet — moveManagedWindow keeps it open for the next nudge.
        ...(managedWindowList.length > 1 ? [[
          {
            key: 'move-left', icon: <ArrowUpIcon />, label: t('app.windowUp'),
            disabled: !moveTarget(managedWindowList, manageWindow.id, 'left'),
            onClick: () => moveManagedWindow('left'),
          },
          {
            key: 'move-right', icon: <span className="drawer-order-icon-down"><ArrowUpIcon /></span>, label: t('app.windowDown'),
            disabled: !moveTarget(managedWindowList, manageWindow.id, 'right'),
            onClick: () => moveManagedWindow('right'),
          },
        ]] : []),
        ...transfer.actions,
        {
          key: 'rename', icon: <PencilIcon />, label: t('common.rename'),
          onClick: () => {
            const sessionId = manageWindow.manageSession?.id ?? current?.session?.id;
            const sessionName = manageWindow.manageSession?.name ?? current?.session?.name;
            setRenameTarget({
              kind: 'window', id: manageWindow.id, name: manageWindow.name || '',
              ...(sessionId ? { sessionId } : {}),
              ...(sessionName ? { sessionName } : {}),
            });
            setManageWindow(null);
          },
        },
        // Deleting the session's last window takes the whole session down — still allowed, but the
        // confirm step warns about it explicitly (a normal window just confirms the delete).
        {
          key: `delete-${manageWindow.id}-${managedWindowIsLast ? 'session' : 'window'}`,
          icon: <XIcon />, label: t('app.deleteWindow'), danger: true, confirm: true,
          confirmLabel: managedWindowIsLast
            ? t('app.deleteLastWindowConfirm')
            : t('app.deleteConfirm'),
          onClick: () => deleteManagedWindow(managedWindowIsLast),
        },
      ] : []}
    >
      {transfer.mobile ? transfer.mobile.list : <>
        {windowSizeControls(manageWindow)}
        {manageWindow?.manageError && <p className="sheet-error" role="alert">{manageWindow.manageError}</p>}
      </>}
    </ActionSheet>
    {transfer.overlays}
    <ActionSheet management
      open={!!managePane}
      title={t('pane.manageTitle')}
      subtitle={managePane ? isRexPaneAddress(managePane)
        ? terminalPaneLabel(managedPane ?? { id: managePane })
        : `${paneManageSubtitle(current?.panes, managePane)} · ${managePane}` : ''}
      onClose={closePaneManagement}
      actions={managePane ? [
        [
          { key: 'split-h', icon: <SplitHIcon />, label: t('pane.splitH'), onClick: () => splitPaneAction(managePane, 'h') },
          { key: 'split-v', icon: <SplitVIcon />, label: t('pane.splitV'), onClick: () => splitPaneAction(managePane, 'v') },
        ],
        ...(!isRexPaneAddress(managePane) || (current?.panes.length ?? 0) > 1 ? [{
          key: `close-${managePane}`, icon: <XIcon />, label: t('pane.close'), danger: true, confirm: true,
          confirmLabel: t('pane.closeConfirm'), onClick: closeManagedPane,
        }] : []),
      ] : []}
    >
      {rexSizeOwners ? <div className="sheet-size-section">
        <fieldset className="sheet-size-group" disabled={!!rexSizeOwnerMessage}>{paneSizeContent}</fieldset>
        <p className="sheet-size-owner" role="status">{rexSizeOwnerMessage}</p>
      </div> : paneSizeContent}
      {paneSplitError && <p className="sheet-error" role="alert">{paneSplitError}</p>}
    </ActionSheet>
  </>;
}
