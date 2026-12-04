// Shared waiting state for app startup and both lenses: a three-dot wave with a short hint.
// pointer-events:none: it never intercepts taps meant for the surface beneath.
export default function LensBoot({ hint }: { hint?: string | null }) {
  return (
    <div className="lens-boot" role="status">
      <div className="lens-boot-dots" aria-hidden="true">
        <span className="lens-boot-dot" />
        <span className="lens-boot-dot" />
        <span className="lens-boot-dot" />
      </div>
      {hint && <div className="lens-boot-hint">{hint}</div>}
    </div>
  );
}
