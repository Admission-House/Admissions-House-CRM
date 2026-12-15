import { randomUUID } from 'node:crypto';
import { findBadText } from './common/clean-text.js';
import type { IncomingHttpHeaders } from 'node:http';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import helmet from '@fastify/helmet';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import type { Env } from './config/env.js';
import { MetricsService } from './metrics/metrics.service.js';

const REQUEST_ID = /^[\w-]{8,64}$/;

/** Keeps a caller's request id only if it looks sane, so log lines cannot be forged. */
export function requestIdFrom(headers: IncomingHttpHeaders): string {
  const incoming = headers['x-request-id'];
  return typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : randomUUID();
}

/**
 * Hop 0 is the socket (the nearest proxy). Trusting N proxies means trusting hops 0 to N-1; the
 * address after them is the client. Trusting one hop too many would let a caller choose their own IP.
 */
export function trustProxyFor(hops: number): false | ((address: string, hop: number) => boolean) {
  return hops > 0 ? (_address, hop) => hop < hops : false;
}

export function createAdapter(env: Env): FastifyAdapter {
  return new FastifyAdapter({
    trustProxy: trustProxyFor(env.TRUST_PROXY_HOPS),
    bodyLimit: env.BODY_LIMIT_BYTES,
    // Fastify must not read the header itself; genReqId decides whether to keep it.
    requestIdHeader: false,
    genReqId: (req: { headers: IncomingHttpHeaders }) => requestIdFrom(req.headers),
    forceCloseConnections: true,
    // A signed file link is a long path segment (about 300 characters); the default allows 100.
    routerOptions: { maxParamLength: 512 },
  });
}

/** Everything that is configured on the running app. Shared by the real server and the tests. */
export async function configureApp(app: NestFastifyApplication, env: Env): Promise<void> {
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();

  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onSend', async (request, reply) => {
      void reply.header('x-request-id', request.id);
      // Nothing from the API may be kept by a browser cache, proxy or CDN unless the endpoint says so
      // itself (the company logo does). Otherwise one person's lead list could be served to another.
      if (request.url.startsWith('/api/v1/') && !reply.hasHeader('cache-control'))
        void reply.header('cache-control', 'private, no-store');
    });

  // Text the database cannot store (a NUL character, half of a surrogate pair) is refused at the door with a plain
  // answer, instead of failing deep inside whichever screen happened to save it.
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('preValidation', async (request, reply) => {
      if (!request.url.startsWith('/api/v1/')) return;
      const found = findBadText(request.body) ?? findBadText(request.query);
      if (found) {
        return reply.status(400).send({
          error: {
            code: 'INVALID_TEXT',
            message:
              'Some of the text contains characters that cannot be saved. Remove them and try again.',
            fieldErrors: [{ field: found, message: 'Contains a character that cannot be saved' }],
            requestId: request.id,
          },
        });
      }
    });

  // Time every request for the monitoring numbers. The route is the pattern, not the real address.
  const metrics = app.get(MetricsService);
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onResponse', async (request, reply) => {
      const route = request.routeOptions?.url ?? 'unmatched';
      if (route !== '/api/v1/metrics')
        metrics.observe(request.method, route, reply.statusCode, reply.elapsedTime / 1000);
    });

  await app.register(cookie);
  // One file per request, no larger than the agreed limit; the server stops reading beyond it.
  await app.register(multipart, {
    limits: { fileSize: env.MAX_UPLOAD_BYTES, files: 1, fields: 12, parts: 16, headerPairs: 40 },
  });
  await app.register(helmet, { contentSecurityPolicy: !env.ENABLE_API_DOCS });
  app.enableCors({
    origin: env.CORS_ORIGINS,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['content-type', 'authorization', 'idempotency-key', 'x-request-id'],
    exposedHeaders: ['x-request-id'],
    maxAge: 600,
  });

  if (env.ENABLE_API_DOCS) {
    const config = new DocumentBuilder()
      .setTitle('Admissions House CRM API')
      .setVersion('1')
      .addBearerAuth()
      .build();
    SwaggerModule.setup(
      'api/docs',
      app,
      cleanupOpenApiDoc(SwaggerModule.createDocument(app, config)),
    );
  }
}
