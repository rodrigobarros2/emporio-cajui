import type { ReactNode } from 'react';

export function Spinner({ className = 'size-5' }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`girando inline-block rounded-full border-[3px] border-current border-r-transparent ${className}`}
    />
  );
}

/** Aviso de erro com ação opcional de tentar de novo. */
export function ErrorNotice({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div role="alert" className="rounded-xl border-2 border-caju bg-caju-claro p-4 text-tinta">
      <p className="font-semibold">{title}</p>
      {children && <div className="mt-1 text-sm">{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
