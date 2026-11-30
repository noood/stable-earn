export function LoadingIcon({ className, "data-icon": dataIcon }: { className: string; "data-icon"?: string }) {
  return <svg className={`svg-spinner ${className}`} data-icon={dataIcon} viewBox="0 0 24 24" aria-hidden="true">
    <path d="M20.5 12a8.5 8.5 0 1 1-8.5-8.5" />
  </svg>;
}
