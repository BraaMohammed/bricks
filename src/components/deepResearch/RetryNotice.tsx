import type { ReactNode } from 'react';

interface RetryNoticeProps {
  onClick: () => void;
  className?: string;
  title?: string;
  children: ReactNode;
}

/** Shared retry control for failed discovery/cache loads. */
export function RetryNotice({
  onClick,
  className,
  title,
  children,
}: RetryNoticeProps) {
  return (
    <button type="button" onClick={onClick} title={title} className={className}>
      {children}
    </button>
  );
}
