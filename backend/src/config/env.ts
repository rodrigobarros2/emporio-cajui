import { z } from 'zod';

/**
 * Configuração da aplicação, lida de variáveis de ambiente e validada na subida.
 * Se algo obrigatório faltar, a API falha cedo com uma mensagem clara em vez de
 * quebrar no meio de um pagamento.
 */
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().positive().default(3333),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    DATABASE_URL: z.string().min(1, 'DATABASE_URL é obrigatória'),

    /** Origens liberadas no CORS, separadas por vírgula. A primeira é o endereço da loja. */
    FRONTEND_URL: z
      .string()
      .default('http://localhost:5173')
      .transform((value) => value.split(',').map((origin) => origin.trim().replace(/\/$/, '')))
      .pipe(z.array(z.url('cada endereço precisa ser uma URL completa')).min(1)),
    /** URL pública da API, usada para montar a notify_url enviada à gateway. */
    PUBLIC_API_URL: z.string().url().default('http://localhost:3333'),
    /**
     * Quantos proxies confiáveis existem na frente da API. Com 0, o header
     * X-Forwarded-For é ignorado: sem proxy, qualquer cliente poderia forjá-lo
     * e escapar do limite de requisições por IP.
     */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),

    /** Pasta com a loja compilada. Se definida, a API também serve a loja (deploy em um contêiner só). */
    STOREFRONT_DIR: z.string().optional(),

    /** Segredo que assina os tokens do painel administrativo. */
    JWT_SECRET: z.string().min(32, 'JWT_SECRET precisa ter ao menos 32 caracteres'),
    /** Se definidos, o seed cria (ou atualiza) o administrador com estes dados. */
    ADMIN_EMAIL: z.email().optional(),
    ADMIN_PASSWORD: z.string().min(10, 'ADMIN_PASSWORD precisa ter ao menos 10 caracteres').optional(),

    PAYMENT_PROVIDER: z.enum(['pagsmile', 'juntosefaz', 'mock']).default('juntosefaz'),
    PAGSMILE_BASE_URL: z.string().url().default('https://gateway-test.pagsmile.com'),
    PAGSMILE_APP_ID: z.string().optional(),
    PAGSMILE_SECURITY_KEY: z.string().optional(),
    /** Segredo usado no HMAC dos webhooks. Se vazio, usa a PAGSMILE_SECURITY_KEY. */
    PAGSMILE_WEBHOOK_SECRET: z.string().optional(),
    /** "pix" = API direta com QR na nossa tela; "checkout" = página de pagamento da Pagsmile. */
    PAGSMILE_INTEGRATION: z.enum(['pix', 'checkout']).default('pix'),

    JUNTOSEFAZ_BASE_URL: z.string().url().default('https://www.juntosefaz.com.br/gateway/api/v1'),
    JUNTOSEFAZ_TOKEN: z.string().optional(),

    /** Por quanto tempo um PIX gerado pode ser pago. */
    PIX_EXPIRATION_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
    /** Tempo máximo de espera por uma resposta da gateway. */
    GATEWAY_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
    /** Diferença máxima aceita entre o timestamp do webhook e o relógio do servidor. */
    WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(300),
    /** Intervalo da reconciliação automática de pagamentos em aberto. 0 desliga. */
    RECONCILE_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(60),
  })
  .superRefine((env, ctx) => {
    const required = {
      pagsmile: ['PAGSMILE_APP_ID', 'PAGSMILE_SECURITY_KEY'],
      juntosefaz: ['JUNTOSEFAZ_TOKEN'],
      mock: [],
    } as const;
    for (const key of required[env.PAYMENT_PROVIDER]) {
      if (!env[key]) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} é obrigatória quando PAYMENT_PROVIDER=${env.PAYMENT_PROVIDER}`,
        });
      }
    }
    for (const key of ['PAGSMILE_BASE_URL', 'JUNTOSEFAZ_BASE_URL'] as const) {
      if (env.NODE_ENV === 'production' && !env[key].startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'use HTTPS em produção' });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Strings vazias no .env contam como "não definido". */
function dropEmpty(source: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => {
      const value = entry[1];
      return typeof value === 'string' && value.trim() !== '';
    }),
  );
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(dropEmpty(source));
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(env)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Configuração inválida. Confira o arquivo .env:\n${problems}`);
  }
  return parsed.data;
}

/** Segredo efetivo para validar a assinatura dos webhooks, se houver. */
export function webhookSecret(env: Env): string | undefined {
  return env.PAGSMILE_WEBHOOK_SECRET ?? env.PAGSMILE_SECURITY_KEY;
}
