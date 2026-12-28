import type { Request, RequestHandler, Response, Router } from 'express';
import { z } from 'zod';

/**
 * Pequeno kit para declarar rotas do Express a partir de esquemas Zod.
 *
 * Cada rota é declarada uma única vez, e dessa declaração saem três coisas:
 *   1. a validação de params, query, headers e body antes do handler;
 *   2. os tipos do handler (inferidos dos esquemas);
 *   3. a documentação OpenAPI servida em /docs.
 * Assim a documentação não tem como ficar diferente do que a API aceita.
 */
type Schema = z.ZodType;
type Out<S> = S extends Schema ? z.output<S> : undefined;

export interface RouteResult {
  status?: number;
  body: unknown;
}

export interface RouteDefinition<
  P extends Schema | undefined = Schema | undefined,
  Q extends Schema | undefined = Schema | undefined,
  B extends Schema | undefined = Schema | undefined,
  H extends Schema | undefined = Schema | undefined,
> {
  method: 'get' | 'post';
  /** Caminho no formato do Express, ex.: /orders/:id */
  path: string;
  tags: string[];
  summary: string;
  description?: string;
  params?: P;
  query?: Q;
  body?: B;
  headers?: H;
  /** Se true, a rota exige `Authorization: Bearer <token>` (documentado no OpenAPI). */
  secured?: boolean;
  /** Middlewares executados antes da validação (rate limit, autenticação...). */
  middlewares?: RequestHandler[];
  responses: Record<number, { description: string; schema?: Schema }>;
  handler: (input: {
    params: Out<P>;
    query: Out<Q>;
    body: Out<B>;
    headers: Out<H>;
    req: Request;
    res: Response;
  }) => Promise<RouteResult> | RouteResult;
}

/** Função de identidade que só existe para o TypeScript inferir os tipos do handler. */
export function route<
  P extends Schema | undefined = undefined,
  Q extends Schema | undefined = undefined,
  B extends Schema | undefined = undefined,
  H extends Schema | undefined = undefined,
>(definition: RouteDefinition<P, Q, B, H>): RouteDefinition {
  return definition as unknown as RouteDefinition;
}

/** Erro de validação de entrada, com a parte da requisição em que ocorreu. */
export class RequestValidationError extends Error {
  constructor(
    readonly location: 'params' | 'query' | 'body' | 'headers',
    readonly issues: z.core.$ZodIssue[],
  ) {
    super('Dados inválidos');
    this.name = 'RequestValidationError';
  }
}

function parsePart(schema: Schema | undefined, value: unknown, location: RequestValidationError['location']) {
  if (!schema) return undefined;
  const result = schema.safeParse(value);
  if (!result.success) throw new RequestValidationError(location, result.error.issues);
  return result.data;
}

export function registerRoutes(
  router: Router,
  definitions: RouteDefinition[],
  options: { validateResponses: boolean },
): void {
  for (const definition of definitions) {
    // Express 5 encaminha sozinho ao handler de erros qualquer exceção de função async.
    const handler: RequestHandler = async (req, res) => {
      const input = {
        params: parsePart(definition.params, req.params, 'params'),
        query: parsePart(definition.query, req.query, 'query'),
        headers: parsePart(definition.headers, req.headers, 'headers'),
        body: parsePart(definition.body, req.body, 'body'),
        req,
        res,
      };
      const result = await definition.handler(input);
      const status = result.status ?? 200;

      // Nos testes, a resposta também é conferida contra o contrato declarado.
      const responseSchema = definition.responses[status]?.schema;
      if (options.validateResponses && responseSchema) responseSchema.parse(result.body);

      res.status(status).json(result.body);
    };
    router[definition.method](definition.path, ...(definition.middlewares ?? []), handler);
  }
}

// -----------------------------------------------------------------------------
// OpenAPI
// -----------------------------------------------------------------------------

type JsonSchema = Record<string, unknown> & {
  properties?: Record<string, JsonSchema>;
  required?: string[];
  description?: string;
};

const toJsonSchema = (schema: Schema, io: 'input' | 'output'): JsonSchema =>
  z.toJSONSchema(schema, { io, target: 'openapi-3.0', unrepresentable: 'any' }) as JsonSchema;

function parametersOf(schema: Schema | undefined, where: 'path' | 'query' | 'header') {
  if (!schema) return [];
  const json = toJsonSchema(schema, 'input');
  return Object.entries(json.properties ?? {}).map(([name, property]) => {
    const { description, ...rest } = property;
    return {
      name,
      in: where,
      required: where === 'path' || (json.required ?? []).includes(name),
      ...(description ? { description } : {}),
      schema: rest,
    };
  });
}

export interface OpenApiInfo {
  title: string;
  description: string;
  version: string;
  serverUrl: string;
  /** Prefixo sob o qual as rotas foram montadas (ex.: /api). */
  basePath: string;
}

export function buildOpenApiDocument(definitions: RouteDefinition[], info: OpenApiInfo) {
  const paths: Record<string, Record<string, unknown>> = {};

  for (const definition of definitions) {
    const openApiPath = `${info.basePath}${definition.path}`.replace(/:(\w+)/g, '{$1}');
    const responses: Record<string, unknown> = {};
    for (const [status, response] of Object.entries(definition.responses)) {
      responses[status] = {
        description: response.description,
        ...(response.schema
          ? { content: { 'application/json': { schema: toJsonSchema(response.schema, 'output') } } }
          : {}),
      };
    }

    paths[openApiPath] ??= {};
    paths[openApiPath][definition.method] = {
      tags: definition.tags,
      summary: definition.summary,
      ...(definition.description ? { description: definition.description } : {}),
      parameters: [
        ...parametersOf(definition.params, 'path'),
        ...parametersOf(definition.query, 'query'),
        ...parametersOf(definition.headers, 'header'),
      ],
      ...(definition.body
        ? { requestBody: { required: true, content: { 'application/json': { schema: toJsonSchema(definition.body, 'input') } } } }
        : {}),
      ...(definition.secured ? { security: [{ bearerAuth: [] }] } : {}),
      responses,
    };
  }

  return {
    openapi: '3.0.3',
    info: { title: info.title, description: info.description, version: info.version },
    servers: [{ url: info.serverUrl }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      },
    },
    paths,
  };
}
