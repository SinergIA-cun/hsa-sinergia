import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from './server.js';
import { loadConfig } from './config.js';

/**
 * Límite de peticiones por persona (8-dic-2026). Detrás de Traefik la API veía a
 * todos con la IP del proxy y el límite se repartía entre toda la hacienda. Con
 * el proxy contado, cada IP real tiene su propio cupo.
 */

const peticion = (app: FastifyInstance, xff: string) =>
  app.inject({ method: 'GET', url: '/health', headers: { 'x-forwarded-for': xff } });

describe('detrás de un proxy (TRUST_PROXY_HOPS=1)', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildServer({ config: { ...loadConfig(), TRUST_PROXY_HOPS: 1, RATE_LIMIT_POR_MINUTO: 3 } });
    await app.ready();
  });
  afterAll(() => app.close());

  it('cada IP real tiene su propio cupo', async () => {
    for (let i = 0; i < 3; i++) expect((await peticion(app, '10.0.0.1')).statusCode).toBe(200);
    expect((await peticion(app, '10.0.0.1')).statusCode).toBe(429);
    // Otra persona no paga lo que gastó la primera.
    expect((await peticion(app, '10.0.0.2')).statusCode).toBe(200);
  });

  it('una IP inventada al inicio del encabezado no sirve para saltarse el límite', async () => {
    // El proxy agrega la IP real al FINAL; lo que el cliente ponga antes se ignora.
    for (let i = 0; i < 3; i++) expect((await peticion(app, `1.2.3.${i}, 10.0.0.3`)).statusCode).toBe(200);
    expect((await peticion(app, '9.9.9.9, 10.0.0.3')).statusCode).toBe(429);
  });
});

describe('sin proxy (TRUST_PROXY_HOPS=0)', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildServer({ config: { ...loadConfig(), TRUST_PROXY_HOPS: 0, RATE_LIMIT_POR_MINUTO: 2 } });
    await app.ready();
  });
  afterAll(() => app.close());

  it('el encabezado se ignora: no se puede fingir otra IP', async () => {
    expect((await peticion(app, '10.0.0.1')).statusCode).toBe(200);
    expect((await peticion(app, '10.0.0.2')).statusCode).toBe(200);
    expect((await peticion(app, '10.0.0.3')).statusCode).toBe(429);
  });
});
