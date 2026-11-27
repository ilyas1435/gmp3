export function BrandMark({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="48" height="48" rx="14" fill="#261A32" />
      <path d="M13.5 25V19a10.5 10.5 0 0 1 21 0v6" stroke="#E9A563" strokeWidth="3" strokeLinecap="round" />
      <rect x="10.5" y="22" width="6" height="10" rx="3" fill="#E9A563" />
      <rect x="31.5" y="22" width="6" height="10" rx="3" fill="#E9A563" />
      <path d="M16 29h16v3.5a8 8 0 0 1-8 8h0a8 8 0 0 1-8-8V29Z" fill="#FFF0D5" />
      <path d="M35 24h1.2a5 5 0 0 1 0 10h-3.1" stroke="#FFF0D5" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M16.5 42h16" stroke="#FFF0D5" strokeWidth="3.2" strokeLinecap="round" />
    </svg>
  );
}
