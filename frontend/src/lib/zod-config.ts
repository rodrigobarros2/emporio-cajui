import { z } from 'zod';

// O Zod testa se pode usar new Function para acelerar a validação. A CSP da loja
// proíbe isso de propósito; desligar evita um aviso de bloqueio no navegador.
z.config({ jitless: true });
