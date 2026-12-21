export function Logo({ small }: { small?: boolean }) {
  return (
    <span className={`logo ${small ? 'small' : ''}`}>
      <svg viewBox="0 0 32 32" width={small ? 22 : 28} height={small ? 22 : 28} aria-hidden>
        <rect width="32" height="32" rx="8" fill="#1f1d1a" />
        <rect x="7" y="9" width="11" height="11" rx="2" fill="#f6c453" />
        <rect x="14" y="13" width="11" height="11" rx="2" fill="#ff7a59" fillOpacity=".9" />
      </svg>
      mirro
    </span>
  );
}
