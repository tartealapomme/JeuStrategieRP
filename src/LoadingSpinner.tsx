type LoadingSpinnerProps = {
  size?: number
  className?: string
}

export function LoadingSpinner({ size = 16, className = '' }: LoadingSpinnerProps) {
  return (
    <span
      className={`loading-spinner ${className}`.trim()}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  )
}

type LoadingIndicatorProps = {
  label: string
  size?: number
}

export function LoadingIndicator({ label, size = 16 }: LoadingIndicatorProps) {
  return (
    <span className="loading-indicator">
      <LoadingSpinner size={size} />
      <span>{label}</span>
    </span>
  )
}
