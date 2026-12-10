import { t } from '../i18n';

// Compact iOS-style stepper used inside the window/pane management sheets. The caller owns the
// target and the optimistic value so this control can never accidentally resize "whatever is current".
interface StepperControls {
  label: string;
  onRestore?: () => void;
  restoreLabel?: string;
  restoreDisabled?: boolean;
}

type ColumnStepperProps = StepperControls & (
  | { cols: number; unit?: 'resize.columns' | 'resize.rows'; onAdjust: (step: number, cols: number) => void }
  | { ratio: number; onAdjust: (percentagePoints: number) => void }
);

export default function ColumnStepper(props: ColumnStepperProps) {
  const { label, onRestore, restoreLabel, restoreDisabled = false } = props;
  const value = 'ratio' in props ? t('resize.percent', { n: Math.round(props.ratio * 100) })
    : t(props.unit ?? 'resize.columns', { n: props.cols });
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
          const amount = 'ratio' in props ? t('resize.percent', { n: magnitude }) : String(magnitude);
          const caption = `${step > 0 ? '+' : '−'}${amount}`;
          return <button
            key={step}
            type="button"
            className={`fontbtn col-step${magnitude === 1 ? ' col-fine' : ''}`}
            aria-label={`${label} ${caption}`}
            onClick={() => 'ratio' in props ? props.onAdjust(step) : props.onAdjust(step, props.cols)}
          >
            {caption}
          </button>;
        })}
        {onRestore && restoreLabel && <button type="button" className="fontbtn sheet-size-restore" disabled={restoreDisabled}
          aria-label={restoreLabel} title={restoreLabel} onClick={onRestore}>
          ↺ {t('resize.restore')}
        </button>}
      </div>
    </div>
  );
}
