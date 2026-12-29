import { useEffect } from 'react';

const SITE = 'Empório Cajuí';

/** Define o título da aba enquanto a página estiver aberta. */
export function usePageTitle(title?: string): void {
  useEffect(() => {
    document.title = title ? `${title} | ${SITE}` : SITE;
  }, [title]);
}
