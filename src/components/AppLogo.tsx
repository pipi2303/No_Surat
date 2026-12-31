export function AppLogo({ className = '' }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="Pinus Technology"
      className={`block shrink-0 rounded-[24%] ${className}`}
      // Frame the square badge within the original wide artwork.
      style={{ background: 'url(/pinus-technology.png) 49.8% 42% / 330% auto no-repeat' }}
    />
  );
}
