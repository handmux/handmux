import { t } from '../i18n';

// Compact iOS-style stepper used inside the window/pane management sheets. The caller owns the
// target and the optimistic value so this control can never accidentally resize "whatever is current".
interface SizeRestoreProps {
  onRestore?: () => void;
  restoreLabel?: string;
  restoreDisabled?: boolean;
}

export function SizeRestoreButton({ onRestore, restoreLabel, restoreDisabled }: SizeRestoreProps) {
  return onRestore && restoreLabel ? <button type="button" className="fontbtn sheet-size-restore" disabled={restoreDisabled}
    aria-label={restoreLabel} title={restoreLabel} onClick={onRestore}>
    ↺ {t('resize.restore')}
  </button> : null;
}

interface ColumnStepperProps extends SizeRestoreProps {
  label: string;
  cols: number;
  unit?: 'resize.columns' | 'resize.rows';
  onAdjust: (step: number, cols: number) => void;
}

export default function ColumnStepper(props: ColumnStepperProps) {
  const { label } = props;
  const value = t(props.unit ?? 'resize.columns', { n: props.cols });
  const steps = [-10, -1, 1, 10];
  return (
    <div className="sheet-size-control">
      <div className="sheet-size-head">
        <span className="settings-label">{label}</span>
        <span className="sheet-size-value">{value}</span>
      </div>
      <div className="sheet-size-buttons">
        {steps.map((step) => {
          const magnitude = Math.abs(step);
          const caption = `${step > 0 ? '+' : '−'}${magnitude}`;
          return <button
            key={step}
            type="button"
            className={`fontbtn col-step${magnitude === 1 ? ' col-fine' : ''}`}
            aria-label={`${label} ${caption}`}
            onClick={() => props.onAdjust(step, props.cols)}
          >
            {caption}
          </button>;
        })}
        <SizeRestoreButton {...props} />
      </div>
    </div>
  );
}
