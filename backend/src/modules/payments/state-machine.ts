import type { PaymentStatus } from '../../db/schema.js';

/**
 * Máquina de estados do pagamento.
 *
 *   INITIATED ──► PENDING ──► SUCCEEDED ──► REFUNDED
 *       │            │
 *       └────────────┴──► FAILED | CANCELED | EXPIRED   (finais)
 *
 * Regras que ela garante:
 * - um pagamento só é aprovado partindo de INITIATED ou PENDING;
 * - estados finais não voltam atrás (um webhook atrasado ou repetido não
 *   "desaprova" nem "reaprova" nada);
 * - só existe estorno de pagamento aprovado.
 */
const TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  INITIATED: ['PENDING', 'SUCCEEDED', 'FAILED', 'CANCELED', 'EXPIRED'],
  PENDING: ['SUCCEEDED', 'FAILED', 'CANCELED', 'EXPIRED'],
  SUCCEEDED: ['REFUNDED'],
  FAILED: [],
  CANCELED: [],
  EXPIRED: [],
  REFUNDED: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isFinal(status: PaymentStatus): boolean {
  return TRANSITIONS[status].length === 0;
}

export function isActive(status: PaymentStatus): boolean {
  return status === 'INITIATED' || status === 'PENDING';
}

/**
 * Traduz o trade_status da Pagsmile para o nosso estado. Devolve null para
 * estados que não mudam o pagamento do nosso ponto de vista (ex.: disputas em
 * andamento), que são apenas registrados no histórico.
 */
export function mapProviderStatus(providerStatus: string): PaymentStatus | null {
  switch (providerStatus.toUpperCase()) {
    case 'SUCCESS':
      return 'SUCCEEDED';
    case 'INITIAL':
    case 'PROCESSING':
    case 'RISK_CONTROLLING':
      return 'PENDING';
    case 'CANCEL':
    case 'CANCELED':
    case 'CANCELLED':
      return 'CANCELED';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'REFUSED':
    case 'FAILED':
      return 'FAILED';
    case 'REFUNDED':
    case 'CHARGEBACK':
      return 'REFUNDED';
    default:
      return null;
  }
}
