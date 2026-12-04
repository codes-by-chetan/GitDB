export function LoadingSpinner({
  size = 'md',
  label,
}: {
  size?: 'sm' | 'md' | 'lg';
  label?: string;
}) {
  const sizeClass = size === 'sm' ? 'spinner-sm' : size === 'lg' ? 'spinner-lg' : '';
  return (
    <span className="loading-inline" role="status" aria-live="polite">
      <span className={`spinner ${sizeClass}`.trim()} aria-hidden="true" />
      {label && <span>{label}</span>}
    </span>
  );
}

export function LoadingPanel({ label = 'Loading data...' }: { label?: string }) {
  return (
    <div className="loading-panel" role="status" aria-live="polite">
      <span className="spinner spinner-lg" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function SkeletonRows({
  rows = 5,
  cols = 3,
  label,
}: {
  rows?: number;
  cols?: number;
  label?: string;
}) {
  const colTemplate = cols === 1 ? '1fr' : cols === 2 ? '1.3fr 1fr' : '1.1fr 2fr 88px';
  return (
    <div role="status" aria-live="polite">
      {label && (
        <div
          style={{
            padding: '10px 14px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <LoadingSpinner size="sm" label={label} />
        </div>
      )}
      {Array.from({ length: rows }).map((_, rowIdx) => (
        <div key={rowIdx} className="skeleton-row" style={{ gridTemplateColumns: colTemplate }}>
          {Array.from({ length: cols }).map((__, colIdx) => (
            <div
              key={colIdx}
              className="skeleton-line"
              style={{
                width:
                  colIdx === cols - 1 && cols >= 3
                    ? '64%'
                    : `${72 + ((rowIdx + colIdx) % 3) * 10}%`,
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export function SkeletonCards({ count = 4, columns = 4 }: { count?: number; columns?: 2 | 3 | 4 }) {
  const gridClass = columns === 2 ? 'grid-2' : columns === 3 ? 'grid-3' : 'grid-4';
  return (
    <div className={gridClass} style={{ marginBottom: 18 }} role="status" aria-live="polite">
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="skeleton-card">
          <div className="skeleton-line" style={{ width: '48%', height: 10 }} />
          <div className="skeleton-line" style={{ width: '68%', height: 22 }} />
          <div className="skeleton-line" style={{ width: '85%', height: 10 }} />
        </div>
      ))}
    </div>
  );
}
