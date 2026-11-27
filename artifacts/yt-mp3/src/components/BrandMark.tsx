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
      <path d="M21 11.5V17" stroke="#E9A563" strokeWidth="2.8" strokeLinecap="round" />
      <path d="M21 11.5L30 10v5.5" stroke="#E9A563" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="18.3" cy="18.6" r="2.7" fill="#E9A563" />
      <path d="M12 22h23v5.2A11.8 11.8 0 0 1 23.2 39h-.4A10.8 10.8 0 0 1 12 28.2V22Z" fill="#FFF0D5" />
      <path d="M35 24h1.2a5 5 0 0 1 0 10h-3.1" stroke="#FFF0D5" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M16.5 42h16" stroke="#FFF0D5" strokeWidth="3.2" strokeLinecap="round" />
    </svg>
  );
}
