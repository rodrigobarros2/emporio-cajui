import { eq } from 'drizzle-orm';
import jwt from 'jsonwebtoken';
import type { Db } from '../../db/client.js';
import { users, type UserRole } from '../../db/schema.js';
import { AppError } from '../../shared/errors.js';
import { hashPassword, verifyPassword } from '../../shared/password.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
}

export const TOKEN_TTL_SECONDS = 2 * 60 * 60;
const ISSUER = 'emporio-cajui';

const invalidCredentials = () => new AppError(401, 'INVALID_CREDENTIALS', 'E-mail ou senha incorretos.');
const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Faça login para continuar.');

export class AuthService {
  /** Hash usado quando o e-mail não existe, para a resposta levar o mesmo tempo. */
  private dummyHash: Promise<string> | null = null;

  constructor(
    private readonly db: Db,
    private readonly jwtSecret: string,
  ) {}

  /**
   * Confere e-mail e senha e devolve um JWT de curta duração.
   * A mensagem de erro é a mesma para "e-mail não existe" e "senha errada",
   * para não revelar quais e-mails estão cadastrados.
   */
  async login(email: string, password: string): Promise<{ token: string; expiresIn: number; user: AuthenticatedUser }> {
    const [user] = await this.db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);

    if (!user) {
      this.dummyHash ??= hashPassword('senha-que-nao-existe');
      await verifyPassword(password, await this.dummyHash);
      throw invalidCredentials();
    }
    if (!(await verifyPassword(password, user.passwordHash))) throw invalidCredentials();

    const token = jwt.sign({ role: user.role, email: user.email }, this.jwtSecret, {
      algorithm: 'HS256',
      subject: user.id,
      issuer: ISSUER,
      expiresIn: TOKEN_TTL_SECONDS,
    });
    return { token, expiresIn: TOKEN_TTL_SECONDS, user: { id: user.id, email: user.email, role: user.role } };
  }

  /** Valida assinatura, emissor, algoritmo e validade do token. */
  verifyToken(token: string): AuthenticatedUser {
    try {
      const payload = jwt.verify(token, this.jwtSecret, { algorithms: ['HS256'], issuer: ISSUER });
      if (typeof payload === 'string' || !payload.sub || typeof payload.role !== 'string') throw unauthenticated();
      return { id: payload.sub, email: String(payload.email ?? ''), role: payload.role as UserRole };
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError(401, 'TOKEN_EXPIRED', 'Sua sessão expirou. Faça login de novo.');
      }
      throw unauthenticated();
    }
  }

  /** Cria o usuário administrador ou atualiza sua senha (usado pelo seed). */
  async upsertAdmin(email: string, password: string): Promise<void> {
    const passwordHash = await hashPassword(password);
    await this.db
      .insert(users)
      .values({ email: email.toLowerCase(), passwordHash, role: 'admin' })
      .onConflictDoUpdate({ target: users.email, set: { passwordHash, role: 'admin' } });
  }
}
