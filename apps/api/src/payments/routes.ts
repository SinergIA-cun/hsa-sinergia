import type { FastifyInstance } from 'fastify';
import { requireAuth, requireAdmin } from '../auth/plugin.js';
import { QuoteError, type Actor } from '../quotes/service.js';
import {
  registerPayment,
  anularPayment,
  anularSchema,
  editarConcepto,
  editarNotasPago,
  desbloquearFactura,
  marcarFacturado,
  marcarFacturadoSchema,
  capturarUuidFactura,
  capturarUuidSchema,
  loadComprobanteInterno,
  loadComprobantePublico,
} from './service.js';
import { ServerStorage } from './storage.js';
import { estadoFolios, fijarSiguienteFolio } from './folios.js';
import { buscarRecibos, corregirPago, eventoPorCodigo, moverPago } from './correcciones.js';
import { exigirCorreoParaFormalizar } from '../correos/cola.js';
import { facturarPago, uuidDePago, vistaPreviaFactura } from '../facturacion/facturar.js';

/**
 * Las partes de un pago dividido llegan en multipart como UN campo con JSON
 * (`[{"forma":"tarjetaDebito","monto":6000},…]`): un formulario no sabe mandar
 * arreglos de objetos. Un JSON roto se deja pasar como texto para que el esquema
 * lo rechace con 400, en vez de ignorarlo y registrar el pago sin partes.
 */
export function formasDeMultipart(raw: string | undefined): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export async function paymentRoutes(app: FastifyInstance): Promise<void> {
  const storage = new ServerStorage(app.config.COMPROBANTES_DIR);

  // Registrar pago. Acepta multipart (con foto de comprobante, ideal para
  // cámara de tablet) o JSON (sin archivo).
  app.post<{ Params: { id: string } }>('/quotes/:id/payments', { preHandler: requireAuth }, async (req, reply) => {
    let rawInput: Record<string, unknown>;
    let file: { data: Buffer; mime: string } | undefined;

    if (req.isMultipart()) {
      const fields: Record<string, string> = {};
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          const buf = await part.toBuffer();
          if (part.fieldname === 'comprobante' && buf.length > 0) {
            file = { data: buf, mime: part.mimetype };
          }
        } else {
          fields[part.fieldname] = String(part.value);
        }
      }
      rawInput = {
        monto: fields.monto != null ? Number(fields.monto) : undefined,
        metodo: fields.metodo || undefined,
        formas: formasDeMultipart(fields.formas),
        concepto: fields.concepto,
        fecha: fields.fecha,
        referencia: fields.referencia || undefined,
        notas: fields.notas || undefined,
        folioPapel: fields.folioPapel ? Number(fields.folioPapel) : undefined,
        destino: fields.destino || undefined,
      };
    } else {
      rawInput = (req.body ?? {}) as Record<string, unknown>;
    }

    try {
      // El pago que formaliza el evento pide el correo del cliente: ahí le llegan
      // su confirmación y sus recibos. Va aquí, en la puerta de la pantalla, y no
      // en el servicio: convertir un apartado o repartir un depósito no se detiene.
      if ((rawInput.destino ?? 'evento') === 'evento' && typeof rawInput.monto === 'number') {
        await exigirCorreoParaFormalizar(app.prisma, req.params.id, rawInput.monto);
      }
      const result = await registerPayment(app.prisma, storage, req.params.id, rawInput, req.user as Actor, file);
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
      throw e; // ZodError → 400 vía el handler global
    }
  });

  app.patch<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/anular',
    { preHandler: requireAuth },
    async (req, reply) => {
      const parsed = anularSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Motivo requerido' });
      try {
        const result = await anularPayment(app.prisma, req.params.id, req.params.paymentId, parsed.data.motivo, req.user as Actor);
        return result;
      } catch (e) {
        if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    },
  );

  /** Un `QuoteError` con su código; lo demás (Zod → 400) al manejador global. */
  const conErrores = async <T>(reply: import('fastify').FastifyReply, fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
  };

  // Corregir un recibo ya registrado (monto, fecha, forma de pago, referencia o
  // folio de papel). Admin, con motivo.
  app.patch<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/corregir',
    { preHandler: requireAuth },
    async (req, reply) => conErrores(reply, () => corregirPago(app.prisma, req.params.id, req.params.paymentId, req.body, req.user as Actor)),
  );

  // Mover un recibo al evento correcto. Admin, con motivo.
  app.post<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/mover',
    { preHandler: requireAuth },
    async (req, reply) => conErrores(reply, () => moverPago(app.prisma, req.params.id, req.params.paymentId, req.body, req.user as Actor)),
  );

  // Buscar un recibo por su folio: `GET /recibos?folio=I 4201`.
  app.get<{ Querystring: { folio?: string } }>('/recibos', { preHandler: requireAuth }, async (req, reply) =>
    conErrores(reply, () => buscarRecibos(app.prisma, req.query.folio ?? '', req.user as Actor)),
  );

  // Un evento por su código, para confirmar a dónde se mueve un pago.
  app.get<{ Querystring: { codigo?: string } }>('/eventos/por-codigo', { preHandler: requireAuth }, async (req, reply) => {
    const ev = await eventoPorCodigo(app.prisma, req.query.codigo ?? '', req.user as Actor);
    if (!ev) return reply.code(404).send({ error: 'No hay un evento con ese código.' });
    return { evento: { id: ev.id, codigo: ev.etiqueta, fecha: ev.fechaEvento.toISOString().slice(0, 10), estatus: ev.status, cliente: ev.client?.nombre ?? null } };
  });

  // Corregir a mano el concepto de un pago. Lo puede hacer VENTAS sobre lo suyo:
  // es un error de captura, no un movimiento de dinero. La regla del finiquito se
  // reaplica después de la corrección, así que la respuesta trae el concepto con
  // el que el pago quedó — que puede no ser el que se pidió.
  app.patch<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/concepto',
    { preHandler: requireAuth },
    async (req, reply) => {
      try {
        return await editarConcepto(app.prisma, req.params.id, req.params.paymentId, req.body, req.user as Actor);
      } catch (e) {
        if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
        throw e; // ZodError → 400 vía el handler global
      }
    },
  );

  // Notas del pago: ventas sobre lo suyo, queda en bitácora.
  app.patch<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/notas',
    { preHandler: requireAuth },
    async (req, reply) => {
      try {
        return await editarNotasPago(app.prisma, req.params.id, req.params.paymentId, req.body, req.user as Actor);
      } catch (e) {
        if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    },
  );

  // Reabrir la facturación de un pago cuyo mes ya cerró (solo admin; queda en bitácora).
  app.patch<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/desbloquear-factura',
    { preHandler: requireAuth },
    async (req, reply) => {
      try {
        return await desbloquearFactura(app.prisma, req.params.id, req.params.paymentId, req.user as Actor);
      } catch (e) {
        if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    },
  );

  // Sellar un pago como facturado (solo admin). Sin PAC conectado, esta es la
  // única forma de que exista un `facturadoAt` y de que el candado fiscal cierre.
  app.post<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/facturado',
    { preHandler: requireAdmin },
    async (req, reply) => {
      const parsed = marcarFacturadoSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: 'Datos inválidos' });
      try {
        return await marcarFacturado(app.prisma, req.params.id, req.params.paymentId, parsed.data, req.user as Actor);
      } catch (e) {
        if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    },
  );

  // Capturar el UUID de un pago sellado a mano sin él (solo admin, 17-dic-2026).
  app.post<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/factura-uuid',
    { preHandler: requireAdmin },
    async (req, reply) => {
      const parsed = capturarUuidSchema.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: 'El folio fiscal debe ser un UUID.' });
      try {
        return await capturarUuidFactura(app.prisma, req.params.id, req.params.paymentId, parsed.data, req.user as Actor);
      } catch (e) {
        if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    },
  );

  // A quién y cuánto se facturaría el pago, sin timbrar (para confirmar antes).
  app.get<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/factura',
    { preHandler: requireAuth },
    async (req, reply) => {
      try {
        const vista = await vistaPreviaFactura(app.prisma, req.params.id, req.params.paymentId, req.user as Actor);
        return { ...vista, pacConfigurado: app.facturacion != null };
      } catch (e) {
        if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    },
  );

  // Timbrar con el PAC y mandarle la factura al cliente (solo admin).
  app.post<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/facturar',
    { preHandler: requireAdmin },
    async (req, reply) => {
      try {
        // Que el pago sea de este evento (la ruta lo dice; el servicio busca por id).
        await vistaPreviaFactura(app.prisma, req.params.id, req.params.paymentId, req.user as Actor);
        return await facturarPago(app.prisma, req.params.paymentId, {
          proveedor: app.facturacion,
          mailer: app.mailer,
          actorId: (req.user as Actor).id,
          origen: 'app',
        });
      } catch (e) {
        if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    },
  );

  // El PDF de la factura de un pago, tal como lo genera el PAC.
  app.get<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/payments/:paymentId/factura/pdf',
    { preHandler: requireAuth },
    async (req, reply) => {
      try {
        const uuid = await uuidDePago(app.prisma, req.params.id, req.params.paymentId, req.user as Actor);
        if (!app.facturacion) return reply.code(503).send({ error: 'El PAC no está configurado.' });
        const pdf = await (await app.facturacion()).pac.pdf(uuid);
        return reply.type('application/pdf').header('Content-Disposition', `inline; filename="${uuid}.pdf"`).send(pdf);
      } catch (e) {
        if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
        return reply.code(502).send({ error: `No se pudo bajar el PDF: ${e instanceof Error ? e.message : String(e)}` });
      }
    },
  );

  // El folio con el que sigue la serie I de la hoja foliada (solo admin).
  app.get('/admin/folios', { preHandler: requireAdmin }, async () => estadoFolios(app.prisma));
  app.put('/admin/folios', { preHandler: requireAdmin }, async (req, reply) => {
    try {
      return await fijarSiguienteFolio(app.prisma, req.body, req.user as Actor);
    } catch (e) {
      if (e instanceof QuoteError) return reply.code(e.status).send({ error: e.message });
      throw e; // ZodError → 400 vía el handler global
    }
  });

  // Proxy interno de la imagen del comprobante (vendedora/admin, con ownership).
  app.get<{ Params: { id: string; paymentId: string } }>(
    '/quotes/:id/comprobante/:paymentId',
    { preHandler: requireAuth },
    async (req, reply) => {
      const c = await loadComprobanteInterno(app.prisma, storage, req.params.id, req.params.paymentId, req.user as Actor);
      if (!c) return reply.code(404).send({ error: 'Comprobante no encontrado' });
      return reply.type(c.mime).send(c.data);
    },
  );

  // Proxy público de la imagen del comprobante para el recibo del cliente (por token).
  app.get<{ Params: { token: string; paymentId: string } }>(
    '/c/:token/recibo/:paymentId/imagen',
    async (req, reply) => {
      const c = await loadComprobantePublico(app.prisma, storage, req.params.token, req.params.paymentId);
      if (!c) return reply.code(404).send({ error: 'No encontrado' });
      return reply.type(c.mime).send(c.data);
    },
  );
}
