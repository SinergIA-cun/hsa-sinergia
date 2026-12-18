import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PrismaClient, Prisma } from '@hsa/database';
import {
  centavos,
  computeQuote,
  quoteSelectionSchema,
  servicioBanqueteroSchema,
  type ServicioBanqueteroInput,
  estadoFacturaPago,
  datosFiscalesEditables,
  hoyCivilMexico,
  motivoObligatorio,
  montoNoNegativoSchema,
  conEspacioOCapilla,
  unSoloDescuento,
  unModoHoraExtra,
  prorratearRenta,
  tieneContacto,
  MENSAJE_SIN_CONTACTO,
  type QuoteExtra,
  type QuoteSelection,
  formasSinNotas,
  TIPOS_CLIENTE,
  comisionDelEvento,
  type QuoteBreakdown as DesgloseCotizacion,
  conOtrosRecalculados,
  seleccionSoloOtros,
} from '@hsa/shared';
import { loadCatalog } from '../catalog/loader.js';
import { getAvailability } from '../availability/service.js';
import { cuentaDelEvento, productosDelEvento } from '../cargos/cuenta.js';
import { cuentaBanquete } from '../payments/banquete.js';
import { sincronizarContrato } from '../cargos/contrato.js';
import { logActivity } from './activityLog.js';
import { cambiosDeServicios, conNombres, type ServiciosDeCotizacion } from './serviciosDiff.js';
import { calcularCodigo, motivosDelCambio, renglonDeCodigo, historialDeCodigos } from './codigo.js';
import { resumenCancelacion } from './ciclo.js';
import { archivarEvento, yaPaso } from '../historico/archivar.js';
import { computeEstadoCuenta, esUpgrade, type EstadoCuenta, type SpaceRuleWithRent } from './estadoCuenta.js';
import { ligarProveedores } from '../proveedores/ligar.js';
import { camposDeFactura, numerosDeFactura } from '../facturacion/numeros.js';

export interface Actor {
  id: string;
  role: 'ventas' | 'admin';
}

/**
 * Los cuatro estatus vivos. `enviada`, `aceptada` y `vencida` se retiraron el
 * 13-ago-2026 (punto 8): nadie los movía a mano y `vencida` era además el único
 * mecanismo automático que limpiaba la agenda. Con él se fue `expireStaleQuotes`.
 */
export const QUOTE_STATUSES = ['borrador', 'formalizada', 'complementada', 'liquidada'] as const;

const clientSchema = z.object({
  nombre: z.string().min(1),
  /** Persona o empresa. Omitido deja el que tenía; null lo borra. */
  tipo: z.enum(TIPOS_CLIENTE).nullish(),
  telefono: z.string().optional(),
  correo: z.string().email().optional(),
  empresa: z.string().optional(),
  // Datos fiscales (CFDI 4.0). Se validan de forma laxa aquí —un cliente puede
  // guardarse a medias mientras junta los papeles— y la lista de requisitos de
  // @hsa/shared es la que dice si ya se le puede facturar.
  //
  // `nullish` y no `optional`: null es un valor legítimo ("este cliente no tiene
  // RFC") y es como se borra un dato mal capturado. Omitir el campo deja el valor
  // anterior intacto; mandarlo en null lo limpia.
  rfc: z.string().max(13).nullish(),
  razonSocial: z.string().max(200).nullish(),
  regimenFiscal: z.string().max(3).nullish(),
  cpFiscal: z.string().max(5).nullish(),
  usoCfdi: z.string().max(4).nullish(),
  correoFacturacion: z.string().max(200).nullish(),
});

/**
 * Los tres campos del desplegable "¿Para quién es este evento?".
 *
 * Con banquetero, ÉL es el cliente de la hacienda: firma él y se le factura a él
 * (decisión del dueño). El festejado es el cliente FINAL y es dato operativo: va
 * en la hoja operativa y **no** en el contrato.
 *
 * `nullish` y no `optional`: null es como se limpian —cambiar de banquetero a
 * cliente directo tiene que poder borrar los tres.
 */
const paraQuienSchema = {
  banqueteroId: z.string().nullish(),
  festejado: z.string().max(120).nullish(),
  festejadoTelefono: z.string().max(40).nullish(),
};

/** Un servicio del banquetero como se guarda (sin monto = `null`). */
const aServicioBanquetero = (s: ServicioBanqueteroInput) => ({ nombre: s.nombre, cantidad: s.cantidad, monto: s.monto ?? null });

export const createQuoteSchema = quoteSelectionSchema
  .extend({
    eventTypeId: z.string(),
    horasEvento: z.number().int().positive().optional(),
    esCortesia: z.boolean().default(false),
    esPromocion: z.boolean().default(false),
    requiereFactura: z.boolean().default(false),
    capillaHorario: z.string().max(20).nullable().optional(),
    // El formulario manda `null` cuando el cobro se deja vacío (= la regla del día).
    capillaMonto: montoNoNegativoSchema.nullish(),
    clientId: z.string().optional(),
    client: clientSchema.optional(),
    ...paraQuienSchema,
    serviciosBanquetero: z.array(servicioBanqueteroSchema).max(50).default([]),
  })
  .refine((d) => Boolean(d.clientId ?? d.client), {
    message: 'Se requiere clientId o datos de client',
  })
  // El motivo del descuento es obligatorio si hay descuento. Va aquí y no en
  // `quoteSelectionSchema` porque `.refine()` devuelve un ZodEffects sin `.extend()`.
  .refine(motivoObligatorio.check, motivoObligatorio.opts)
  .refine(unSoloDescuento.check, unSoloDescuento.opts)
  .refine(unModoHoraExtra.check, unModoHoraExtra.opts)
  .refine(conEspacioOCapilla.check, conEspacioOCapilla.opts);

export const updateQuoteSchema = quoteSelectionSchema
  .extend({
    eventTypeId: z.string(),
    horasEvento: z.number().int().positive().nullable().optional(),
    esCortesia: z.boolean().default(false),
    esPromocion: z.boolean().default(false),
    requiereFactura: z.boolean().default(false),
    capillaHorario: z.string().max(20).nullable().optional(),
    // El formulario manda `null` cuando el cobro se deja vacío (= la regla del día).
    capillaMonto: montoNoNegativoSchema.nullish(),
    client: clientSchema.optional(),
    ...paraQuienSchema,
    // Sin la llave, se quedan como están: los caminos que recalculan sin el
    // formulario (mover fecha, mover catálogo) no los conocen y no los borran.
    serviciosBanquetero: z.array(servicioBanqueteroSchema).max(50).optional(),
  })
  .refine(motivoObligatorio.check, motivoObligatorio.opts)
  .refine(unSoloDescuento.check, unSoloDescuento.opts)
  .refine(unModoHoraExtra.check, unModoHoraExtra.opts)
  .refine(conEspacioOCapilla.check, conEspacioOCapilla.opts);

export const statusSchema = z.object({
  status: z.enum(QUOTE_STATUSES),
  /** El correo tecleado en el evento y aún sin guardar (ver `completarCorreoDelCliente`). */
  correo: z.string().trim().max(200).optional(),
});

/** Los seis campos del cliente que congela el candado de facturación. */
const CAMPOS_FISCALES = ['rfc', 'razonSocial', 'regimenFiscal', 'cpFiscal', 'usoCfdi', 'correoFacturacion'] as const;

// El catálogo viaja con la cotización porque es el dato que explica por qué dos
// cotizaciones de fechas parecidas tienen precios distintos. Sin él, la interfaz
// solo puede enseñar un cuid, que no le dice nada a nadie.
export const includeRels = {
  client: true,
  eventType: true,
  createdBy: { select: { id: true, nombre: true } },
  priceList: { select: { id: true, nombre: true, anio: true } },
  // El banquetero por nombre: el formulario tiene que poder reabrir la cotización
  // en modo "Banquetero" y enseñar de quién se trata sin otra consulta.
  banquetero: { select: { id: true, nombre: true, telefono: true, comisionPct: true } },
  // La agencia del paquete (BI #4): aparte del banquetero-cliente.
  agencia: { select: { id: true, nombre: true, comisionPct: true } },
  // Quién cerró el evento ("Cerrar evento", 15-oct-2026).
  cerradoBy: { select: { nombre: true } },
  // Los servicios sueltos del evento: no viven en el catálogo, así que la única
  // forma de recuperarlos para reeditar (y para recalcular) es leerlos de aquí.
  extras: { select: { nombre: true, kind: true, monto: true, cantidad: true, proveedor: true, proveedorId: true, productoProveedorId: true, comisionPct: true, comisionMonto: true } },
  // Lo que pone el banquetero: informativo, no entra al precio.
  serviciosBanquetero: { select: { nombre: true, cantidad: true, monto: true }, orderBy: { id: 'asc' as const } },
};

// Se permite editar el desglose incluso con compromiso de pago (formalizada/complementada);
// las ediciones en esos estatus quedan registradas en la bitácora de actividad.
/**
 * Todo lo que tiene fecha se edita, liquidado incluido: "TODO editable, sin
 * tener que regresarlo a borrador" (Jorge, 15-oct-2026). Regresarlo a borrador
 * para corregir un nombre es justo como se quedó atorado un importado del BI.
 */
const EDITABLE_STATUSES = new Set(['borrador', 'formalizada', 'complementada', 'liquidada']);

// --- Código del evento -------------------------------------------------------

/**
 * El código que le toca a un evento NUEVO (ver `codigo.ts`). Lo usa también la
 * importación del BI.
 */
export async function generarEtiqueta(
  db: PrismaClient,
  datos: { fecha: string; cliente: string; spaceIds: string[] },
): Promise<string> {
  return calcularCodigo(db, datos);
}

/**
 * Valida el banquetero elegido en el formulario. Un id que no existe se rechaza
 * con 400 y no con un error de FK de Postgres: el mensaje de Prisma no le dice
 * nada a nadie y la cotización quedaría a medias.
 */
async function assertBanquetero(db: PrismaClient, banqueteroId: string | null | undefined): Promise<void> {
  if (!banqueteroId) return;
  const existe = await db.banquetero.findUnique({ where: { id: banqueteroId }, select: { id: true } });
  if (!existe) throw new QuoteError(400, 'El banquetero elegido no existe.');
}

/**
 * Teléfono o correo: al menos uno (decisión del dueño). Un cliente al que no se
 * le puede avisar nada no se da de alta.
 *
 * Se revisa cómo QUEDARÍA el cliente y no lo que trae la petición: al reutilizar
 * uno existente, lo que no se manda se conserva (así escribe Prisma), y un cliente
 * viejo sin contacto tiene que completarlo la próxima vez que se edite su evento.
 * Corre antes de cualquier escritura: un rechazo no deja nada a medias.
 */
async function assertContactoCliente(
  db: PrismaClient,
  clientId: string | undefined,
  datos: { telefono?: string | null; correo?: string | null } | undefined,
): Promise<void> {
  const actual = clientId
    ? await db.client.findUnique({ where: { id: clientId }, select: { telefono: true, correo: true } })
    : null;
  const final = {
    telefono: datos?.telefono !== undefined ? datos.telefono : actual?.telefono,
    correo: datos?.correo !== undefined ? datos.correo : actual?.correo,
  };
  if (!tieneContacto(final)) throw new QuoteError(400, MENSAJE_SIN_CONTACTO);
}

/**
 * El catálogo activo, o un 409 si no hay ninguno. Es el que se le fija a una
 * cotización nueva; de ahí en adelante manda el fijado, no el activo.
 */
export async function catalogoActivo(db: PrismaClient): Promise<{ id: string }> {
  const activo = await db.priceList.findFirst({
    where: { activa: true },
    orderBy: { anio: 'desc' },
    select: { id: true },
  });
  if (!activo) throw new QuoteError(409, 'No hay catálogo activo: pide a un administrador que active uno.');
  return activo;
}

/**
 * Un catálogo por id, o 409 si ya no existe.
 *
 * Dos caminos llegan aquí: el precio garantizado de un apartado, y el catálogo
 * que el vendedor elige al crear el contrato. Por eso el mensaje ya no dice
 * "garantizado" —era cierto solo para el primero— sino algo que se lee bien en
 * los dos.
 */
async function catalogoPorId(db: PrismaClient, priceListId: string): Promise<{ id: string }> {
  const cat = await db.priceList.findUnique({ where: { id: priceListId }, select: { id: true } });
  if (!cat) throw new QuoteError(409, 'El catálogo indicado ya no existe.');
  return cat;
}

/** Calcula el desglose y enriquece las líneas de renta con el nombre del espacio. */
async function computeAndEnrich(db: PrismaClient, selection: QuoteSelection, priceListId?: string) {
  const catalog = await loadCatalog(db, priceListId ? { priceListId } : {});
  // Lo que el motor rechaza ("Arcos no se ofrece en sábado", "no caben") es un
  // problema de los datos de la cotización, no del servidor: 400 con su mensaje.
  let breakdown: ReturnType<typeof computeQuote>;
  try {
    breakdown = computeQuote(catalog, selection);
  } catch (e) {
    throw new QuoteError(400, e instanceof Error ? e.message : 'No se pudo calcular la cotización.');
  }
  const spaces = await db.space.findMany({ where: { id: { in: selection.spaceIds } } });
  const nameById = new Map(spaces.map((s) => [s.id, s.nombre]));
  const enriched = {
    ...breakdown,
    lines: breakdown.lines.map((l) => {
      // `spaceId` viene del motor: no hace falta interpretar el texto del concepto.
      // El `...l` conserva el spaceId en la línea guardada, que es de donde después
      // se recupera la renta de cada espacio para ponderar el plan de pagos.
      const nombre = l.spaceId ? nameById.get(l.spaceId) : undefined;
      return nombre ? { ...l, concepto: `Renta ${nombre}` } : l;
    }),
  };
  return { breakdown, enriched };
}

export function toSelection(input: {
  fecha: string;
  invitados: number;
  spaceIds: string[];
  horasExtra: number;
  horaExtraPct?: number | null;
  horaExtraMonto?: number | null;
  descuentoAlimentosPct?: number | null;
  usaCapilla?: boolean;
  capillaMonto?: number | null;
  usaDjHoraExtra?: boolean;
  eventTypeId?: string;
  foodPackageId?: string;
  addOns: { addOnId: string; cantidad: number }[];
  extras?: QuoteExtra[];
  descuentoPct?: number | null;
  descuentoMonto?: number | null;
  descuentoMotivo?: string | null;
  esPromocion?: boolean;
}): QuoteSelection {
  return {
    fecha: input.fecha,
    invitados: input.invitados,
    spaceIds: input.spaceIds,
    horasExtra: input.horasExtra,
    horaExtraPct: input.horaExtraPct ?? undefined,
    horaExtraMonto: input.horaExtraMonto ?? undefined,
    descuentoAlimentosPct: input.descuentoAlimentosPct ?? undefined,
    usaCapilla: input.usaCapilla ?? false,
    capillaMonto: input.capillaMonto ?? undefined,
    usaDjHoraExtra: input.usaDjHoraExtra ?? false,
    eventTypeId: input.eventTypeId,
    foodPackageId: input.foodPackageId,
    addOns: input.addOns,
    extras: input.extras ?? [],
    descuentoPct: input.descuentoPct ?? undefined,
    descuentoMonto: input.descuentoMonto ?? undefined,
    descuentoMotivo: input.descuentoMotivo ?? undefined,
    esPromocion: input.esPromocion ?? false,
  };
}

// --- Reconstruir la selección de una cotización guardada ----------------------
//
// Tres caminos recalculan el desglose SIN que nadie vuelva a capturar el
// formulario: arrastrar la fecha en la agenda, mover de catálogo y la vista
// previa de ese movimiento. Los tres tienen que reconstruir la selección desde
// lo guardado, y armarla a mano campo por campo ya costó tres bugs de dinero en
// esta rama: cada campo nuevo del motor (los extras, el descuento de cortesía)
// se olvidaba en uno de los sitios y el recálculo lo borraba en silencio.
//
// Por eso hay UN solo armador. Y lo que lo hace a prueba de olvidos es el tipo:
// `SeleccionGuardadaInput` exige `extras`, `descuentoPct` y `descuentoMotivo`, y
// una cotización leída sin `include: SELECCION_INCLUDE` no los tiene, así que
// olvidarlos no compila en vez de perder dinero.

/**
 * Lo que hay que `include` al leer una cotización que se va a recalcular.
 *
 * Los extras no son columnas: si no se piden, `existing.extras` no existe y
 * `seleccionGuardada` no acepta el objeto. Ese es el candado.
 */
export const SELECCION_INCLUDE = {
  extras: { select: { nombre: true, kind: true, monto: true, cantidad: true, proveedor: true, proveedorId: true, productoProveedorId: true, comisionPct: true, comisionMonto: true } },
} as const;

/** Una cotización guardada, con TODO lo que el motor necesita para recalcular. */
interface SeleccionGuardadaInput {
  fechaEvento: Date;
  invitados: number;
  spaceIds: string[];
  horasExtra: number;
  usaCapilla: boolean;
  capillaHorario: string | null;
  capillaMonto: number | null;
  esCortesia: boolean;
  esPromocion: boolean;
  usaDjHoraExtra: boolean;
  requiereFactura: boolean;
  eventTypeId: string;
  foodPackageId: string | null;
  horasEvento: number | null;
  addOns: Prisma.JsonValue;
  extras: QuoteExtra[];
  descuentoPct: number | null;
  descuentoMonto: number | null;
  descuentoMotivo: string | null;
  horaExtraPct: number | null;
  horaExtraMonto: number | null;
  descuentoAlimentosPct: number | null;
  // No entran al precio, pero SÍ al guardado: `updateQuote` los reescribe, así que
  // dejarlos fuera de aquí haría que arrastrar la fecha borrara al banquetero y al
  // festejado — el mismo bug que este armador existe para prevenir.
  banqueteroId: string | null;
  festejado: string | null;
  festejadoTelefono: string | null;
}

/** La entrada de `updateQuoteSchema` equivalente a lo que la cotización TIENE hoy. */
export interface SeleccionGuardada {
  fecha: string;
  invitados: number;
  spaceIds: string[];
  horasExtra: number;
  usaCapilla: boolean;
  capillaHorario: string | null;
  capillaMonto: number | undefined;
  esCortesia: boolean;
  esPromocion: boolean;
  usaDjHoraExtra: boolean;
  requiereFactura: boolean;
  eventTypeId: string;
  foodPackageId: string | undefined;
  horasEvento: number | null;
  addOns: { addOnId: string; cantidad: number }[];
  extras: QuoteExtra[];
  // `undefined` y no `null`: los esquemas de crear/editar declaran estos dos
  // `.optional()` (no `.nullish()`), y "sin descuento" se expresa omitiéndolos.
  // Mandar `null` los hace fallar la validación.
  descuentoPct: number | undefined;
  descuentoMonto: number | undefined;
  descuentoMotivo: string | undefined;
  horaExtraPct: number | undefined;
  horaExtraMonto: number | undefined;
  descuentoAlimentosPct: number | undefined;
  banqueteroId: string | null;
  festejado: string | null;
  festejadoTelefono: string | null;
}

/**
 * Reconstruye la selección completa de una cotización guardada, tal como la
 * mandaría el formulario si alguien la abriera y le diera guardar sin cambiar
 * nada. Quien recalcula parte de aquí y solo sobrescribe lo que de verdad cambia
 * (la fecha al arrastrar; el paquete y los servicios retraducidos al mover de
 * catálogo).
 */
export function seleccionGuardada(q: SeleccionGuardadaInput): SeleccionGuardada {
  return {
    fecha: q.fechaEvento.toISOString().slice(0, 10),
    invitados: q.invitados,
    spaceIds: q.spaceIds,
    horasExtra: q.horasExtra,
    usaCapilla: q.usaCapilla,
    capillaHorario: q.capillaHorario,
    capillaMonto: q.capillaMonto ?? undefined,
    esCortesia: q.esCortesia,
    esPromocion: q.esPromocion,
    usaDjHoraExtra: q.usaDjHoraExtra,
    requiereFactura: q.requiereFactura,
    eventTypeId: q.eventTypeId,
    foodPackageId: q.foodPackageId ?? undefined,
    horasEvento: q.horasEvento,
    addOns: (q.addOns as unknown as { addOnId: string; cantidad: number }[] | null) ?? [],
    extras: q.extras,
    descuentoPct: q.descuentoPct ?? undefined,
    descuentoMonto: q.descuentoMonto ?? undefined,
    descuentoMotivo: q.descuentoMotivo ?? undefined,
    horaExtraPct: q.horaExtraPct ?? undefined,
    horaExtraMonto: q.horaExtraMonto ?? undefined,
    descuentoAlimentosPct: q.descuentoAlimentosPct ?? undefined,
    banqueteroId: q.banqueteroId,
    festejado: q.festejado,
    festejadoTelefono: q.festejadoTelefono,
  };
}

/** ¿Cambió lo que define alimentos y servicios? (paquete, servicios, DJ de horas extra) */
function cambiaronLosOtros(
  antes: SeleccionGuardada,
  despues: {
    foodPackageId?: string;
    addOns: { addOnId: string; cantidad: number }[];
    extras: QuoteExtra[];
    usaDjHoraExtra?: boolean;
    horasExtra: number;
  },
): boolean {
  const servicios = (a: { addOnId: string; cantidad: number }[]) =>
    JSON.stringify([...a].sort((x, y) => x.addOnId.localeCompare(y.addOnId)).map((x) => [x.addOnId, x.cantidad]));
  // Con proveedor ligado cuenta su id, no el nombre: renombrarlo en Proveedores
  // no es cambiar el servicio (ligar pone el nombre de hoy al guardar).
  const extras = (e: QuoteExtra[]) =>
    JSON.stringify(
      e.map((x) => [x.nombre, x.kind, x.monto, x.cantidad, x.proveedorId ? null : (x.proveedor ?? null), x.proveedorId ?? null, x.productoProveedorId ?? null, x.comisionPct ?? null, x.comisionMonto ?? null]),
    );
  const dj = (usa: boolean | undefined, horas: number) => (usa ? horas : 0);
  return (
    (antes.foodPackageId ?? null) !== (despues.foodPackageId || null) ||
    servicios(antes.addOns) !== servicios(despues.addOns) ||
    extras(antes.extras) !== extras(despues.extras) ||
    dj(antes.usaDjHoraExtra, antes.horasExtra) !== dj(despues.usaDjHoraExtra, despues.horasExtra)
  );
}

/** Un evento sin salón con la capilla marcada: se renta solo la capilla. */
export function esSoloCapilla(q: { spaceIds: string[]; usaCapilla?: boolean | null }): boolean {
  return q.spaceIds.length === 0 && Boolean(q.usaCapilla);
}

/** Cómo se nombra en su código un evento sin salón: el de solo capilla. */
function sinSalonDe(q: { spaceIds: string[]; usaCapilla?: boolean | null }): string | undefined {
  return esSoloCapilla(q) ? 'Capilla' : undefined;
}

/** Ventas solo ve/edita lo suyo; admin todo. */
export function ownershipWhere(actor: Actor): Prisma.QuoteWhereInput {
  return actor.role === 'admin' ? {} : { createdById: actor.id };
}

/**
 * El espacio comprometido no se puede sobrevender. El navegador ya avisa antes de
 * guardar, pero la autoridad es el servidor: sin esto, una llamada directa a la
 * API —o dos personas de ventas guardando al mismo tiempo— pisan el compromiso.
 */
export async function assertEspaciosDisponibles(
  db: PrismaClient,
  fecha: string,
  spaceIds: string[],
  excludeQuoteId?: string,
  excludeApartadoId?: string,
): Promise<void> {
  const disp = await getAvailability(db, fecha, spaceIds, excludeQuoteId, { excludeApartadoId });
  const ocupados = disp.spaces.filter((s) => s.level === 'bloqueada');
  if (ocupados.length > 0) {
    const nombres = ocupados.map((s) => s.nombre).join(', ');
    throw new QuoteError(409, `${nombres} no está disponible el ${fecha}: ya hay un evento comprometido.`);
  }
}

/**
 * Renta atribuida a cada espacio, con las horas extra y la capilla ya repartidas.
 *
 * Los renglones `Renta {spaceId}` del desglose son los únicos que traen `spaceId`;
 * horas extra y capilla entran a `rentaTotal` sin dueño. Se prorratean para que
 * la suma de las bases sea exactamente `rentaTotal` y el complemento no cambie.
 *
 * Las cotizaciones anteriores al campo `spaceId` no lo traen: su catálogo queda
 * en ceros y el prorrateo reparte en partes iguales, que para un solo espacio es
 * el monto completo.
 */
export function rentaBasePorEspacio(breakdown: unknown, spaceIds: string[], rentaTotal: number): Map<string, number> {
  const lines = (breakdown as { lines?: { spaceId?: string; monto?: number }[] } | null)?.lines ?? [];
  const catalogo = new Map<string, number>();
  for (const id of spaceIds) catalogo.set(id, 0);
  for (const l of lines) {
    if (l.spaceId && typeof l.monto === 'number' && catalogo.has(l.spaceId)) {
      catalogo.set(l.spaceId, (catalogo.get(l.spaceId) ?? 0) + l.monto);
    }
  }
  return prorratearRenta(catalogo, rentaTotal);
}

/**
 * Reglas de pago listas para el motor, o `null` si falta la de algún espacio.
 *
 * Basta que UN espacio no tenga regla para que el plan quede pendiente: no se
 * puede cobrar un plan a medias. Cuatro espacios (Balcones, Pajaritos, Jardín
 * del Caballo, Capilla) todavía no tienen montos definidos.
 */
function armarReglas(
  reglas: { spaceId: string; anticipo: number; complementoPct: number; liquidarDiasAntes: number }[],
  spaceIds: string[],
  rentaBase: Map<string, number>,
): SpaceRuleWithRent[] | null {
  if (spaceIds.length === 0 || reglas.length !== spaceIds.length) return null;
  return reglas.map((r) => ({
    spaceId: r.spaceId,
    rule: { anticipo: r.anticipo, complementoPct: r.complementoPct, liquidarDiasAntes: r.liquidarDiasAntes },
    rentaBase: rentaBase.get(r.spaceId) ?? 0,
  }));
}

// El plan de pagos, el saldo y el finiquito se miden SOLO sobre la renta (lo que
// cobra HSA). Los alimentos se pagan directo al banquetero y no se rastrean aquí.
/** Carga las reglas de los espacios + pagos y arma el estado de cuenta (base: renta). */
export async function loadEstadoCuenta(db: PrismaClient, quote: {
  id: string; rentaTotal: number; fechaEvento: Date; status: string; spaceIds: string[]; breakdown: unknown;
  usaCapilla: boolean;
}) {
  const [rules, payments, firstApartado, devoluciones] = await Promise.all([
    db.spacePaymentRule.findMany({ where: { spaceId: { in: quote.spaceIds } } }),
    // SOLO los de la renta: los cobros de la cuenta del punto de venta (horas
    // extra, multas) no son parte del valor del evento ni de su plan de pagos.
    db.payment.findMany({ where: { quoteId: quote.id, destino: 'evento' }, orderBy: { fecha: 'asc' } }),
    db.activityLog.findFirst({
      // Primer momento en que el evento alcanzó el hito del anticipo. Se aceptan
      // ambos términos: 'formalizada' es el nombre actual y 'apartada' el que
      // quedó escrito en la bitácora de los eventos anteriores al renombrado.
      where: {
        quoteId: quote.id,
        tipo: 'estatus',
        OR: [{ descripcion: { contains: 'formalizada' } }, { descripcion: { contains: 'apartada' } }],
      },
      orderBy: { createdAt: 'asc' }, select: { createdAt: true },
    }),
    // Lo devuelto al cliente de la renta resta de lo pagado: el plan, el saldo y
    // el estatus sugerido se miden sobre el dinero que se quedó.
    db.devolucion.findMany({
      where: { quoteId: quote.id, destino: 'evento', anuladoAt: null },
      select: { monto: true },
    }),
  ]);

  const rentaBase = rentaBasePorEspacio(quote.breakdown, quote.spaceIds, quote.rentaTotal);
  const ec = computeEstadoCuenta({
    total: quote.rentaTotal,
    fechaEvento: quote.fechaEvento,
    status: quote.status,
    rules: armarReglas(rules, quote.spaceIds, rentaBase),
    soloCapilla: esSoloCapilla(quote),
    payments: [
      ...payments.map((p) => ({ monto: p.monto, anuladoAt: p.anuladoAt })),
      ...devoluciones.map((d) => ({ monto: -d.monto, anuladoAt: null })),
    ],
    fechaApartado: firstApartado?.createdAt ?? null,
  });
  return { estadoCuenta: ec, payments };
}

export interface QuoteEC {
  id: string;
  rentaTotal: number;
  fechaEvento: Date;
  status: string;
  spaceIds: string[];
  breakdown: unknown;
  usaCapilla: boolean;
}

/**
 * Estado de cuenta de varias cotizaciones en una sola tanda de consultas
 * (regla/pagos/apartado en bloque), para evitar N+1 en listas y paneles.
 */
export async function loadEstadoCuentaBulk(
  db: PrismaClient,
  quotes: QuoteEC[],
): Promise<Map<string, EstadoCuenta>> {
  const out = new Map<string, EstadoCuenta>();
  if (quotes.length === 0) return out;

  const quoteIds = quotes.map((q) => q.id);
  // Todos los espacios de todas las cotizaciones: un evento puede usar hasta 3.
  const spaceIds = [...new Set(quotes.flatMap((q) => q.spaceIds))];

  const [rules, payments, apartados, devoluciones] = await Promise.all([
    db.spacePaymentRule.findMany({ where: { spaceId: { in: spaceIds } } }),
    // Igual que `loadEstadoCuenta`: la cuenta de cargos no abona a la renta.
    db.payment.findMany({ where: { quoteId: { in: quoteIds }, destino: 'evento' } }),
    db.activityLog.findMany({
      // Ver la nota en loadEstadoCuenta: se aceptan el término nuevo y el legado.
      where: {
        quoteId: { in: quoteIds },
        tipo: 'estatus',
        OR: [{ descripcion: { contains: 'formalizada' } }, { descripcion: { contains: 'apartada' } }],
      },
      orderBy: { createdAt: 'asc' },
      select: { quoteId: true, createdAt: true },
    }),
    db.devolucion.findMany({
      where: { quoteId: { in: quoteIds }, destino: 'evento', anuladoAt: null },
      select: { quoteId: true, monto: true },
    }),
  ]);

  const ruleBySpace = new Map(rules.map((r) => [r.spaceId, r]));
  const pagosByQuote = new Map<string, { monto: number; anuladoAt: Date | null }[]>();
  for (const p of payments) {
    const arr = pagosByQuote.get(p.quoteId) ?? [];
    arr.push({ monto: p.monto, anuladoAt: p.anuladoAt });
    pagosByQuote.set(p.quoteId, arr);
  }
  // Las devoluciones de la renta restan, igual que en `loadEstadoCuenta`.
  for (const d of devoluciones) {
    const arr = pagosByQuote.get(d.quoteId!) ?? [];
    arr.push({ monto: -d.monto, anuladoAt: null });
    pagosByQuote.set(d.quoteId!, arr);
  }
  const apartadoByQuote = new Map<string, Date>();
  for (const a of apartados) {
    if (!apartadoByQuote.has(a.quoteId)) apartadoByQuote.set(a.quoteId, a.createdAt);
  }

  for (const q of quotes) {
    const rentaBase = rentaBasePorEspacio(q.breakdown, q.spaceIds, q.rentaTotal);
    const reglas = q.spaceIds
      .map((id) => ruleBySpace.get(id))
      .filter((r): r is NonNullable<typeof r> => r != null);
    out.set(
      q.id,
      computeEstadoCuenta({
        total: q.rentaTotal,
        fechaEvento: q.fechaEvento,
        status: q.status,
        rules: armarReglas(reglas, q.spaceIds, rentaBase),
        soloCapilla: esSoloCapilla(q),
        payments: pagosByQuote.get(q.id) ?? [],
        fechaApartado: apartadoByQuote.get(q.id) ?? null,
      }),
    );
  }
  return out;
}

export interface CambioEstatus {
  quoteId: string;
  cliente: string;
  de: string;
  a: string;
  pagado: number;
}

/**
 * Reconcilia el estatus de las cotizaciones contra lo YA pagado.
 *
 * El auto-avance normal solo dispara al registrar un pago. Las cotizaciones que
 * pagaron antes de que existieran las reglas de pago (o cuyo estatus se movió a
 * mano) se quedan atrás. Esto las pone al día: nunca baja un estatus, solo
 * avanza cuando el acumulado ya cruzó un hito.
 */
export async function reconcileStatuses(
  db: PrismaClient,
  opts: { dryRun?: boolean; actorId?: string } = {},
): Promise<CambioEstatus[]> {
  const quotes = await db.quote.findMany({
    where: { deletedAt: null, payments: { some: { anuladoAt: null, destino: 'evento' } } },
    select: {
      id: true,
      status: true,
      rentaTotal: true,
      fechaEvento: true,
      spaceIds: true, usaCapilla: true,
      // El desglose lleva la renta de cada espacio, que pondera el complemento.
      breakdown: true,
      client: { select: { nombre: true } },
    },
  });
  if (quotes.length === 0) return [];

  const estados = await loadEstadoCuentaBulk(db, quotes);
  const cambios: CambioEstatus[] = [];

  for (const q of quotes) {
    const ec = estados.get(q.id);
    if (!ec || !esUpgrade(q.status, ec.sugerido)) continue;

    const cambio: CambioEstatus = {
      quoteId: q.id,
      cliente: q.client?.nombre ?? 'Cliente',
      de: q.status,
      a: ec.sugerido!,
      pagado: ec.pagado,
    };
    cambios.push(cambio);

    if (!opts.dryRun) {
      await db.quote.update({ where: { id: q.id }, data: { status: ec.sugerido! } });
      await logActivity(db, {
        quoteId: q.id,
        tipo: 'estatus',
        descripcion: `Estatus: ${q.status} → ${ec.sugerido} (reconciliación por pagos)`,
        meta: { de: q.status, a: ec.sugerido, auto: true, reconciliacion: true, pagado: ec.pagado },
        actorId: opts.actorId,
      });
    }
  }
  return cambios;
}

/**
 * Lo que solo puede decidir un camino INTERNO, nunca el formulario: por eso no
 * vive en `createQuoteSchema`. Hoy lo usa la conversión de un apartado de fecha
 * (`banqueteros/apartados.ts`), que necesita las dos cosas.
 */
export interface CreateQuoteOpts {
  /**
   * El catálogo con el que nace, en vez del activo. Es el precio GARANTIZADO que
   * se le negoció al apartado ("te congelo 2027 más ocho por ciento"): si al
   * convertir tomara el activo, la garantía se perdería en silencio.
   */
  priceListId?: string;
  /**
   * El apartado que se está convirtiendo, para que la cotización nueva no choque
   * contra él. El apartado bloquea exactamente la fecha y el espacio que ella
   * pide, así que sin esto convertir sería imposible.
   */
  excludeApartadoId?: string;
}

export async function createQuote(
  db: PrismaClient,
  rawInput: unknown,
  actor: Actor,
  opts: CreateQuoteOpts = {},
) {
  const parsed = createQuoteSchema.parse(rawInput);
  // Proveedor y producto escogidos de "Proveedores": validados y con su nombre.
  const input = { ...parsed, extras: await ligarProveedores(db, parsed.extras) };
  // Antes de CUALQUIER escritura (incluida la del cliente): una cotización
  // rechazada no debe dejar un cliente huérfano en la base.
  await assertEspaciosDisponibles(db, input.fecha, input.spaceIds, undefined, opts.excludeApartadoId);
  await assertBanquetero(db, input.banqueteroId);
  await assertContactoCliente(db, input.clientId, input.client);
  // El catálogo se fija AQUÍ y queda casado a la cotización: reeditarla más
  // adelante recalcula contra este, no contra el que esté activo ese día.
  const catalogo = opts.priceListId
    ? await catalogoPorId(db, opts.priceListId)
    : await catalogoActivo(db);
  const { breakdown, enriched } = await computeAndEnrich(db, toSelection(input), catalogo.id);

  let clientId = input.clientId;
  if (!clientId && input.client) {
    const created = await db.client.create({ data: input.client });
    clientId = created.id;
  } else if (clientId && input.client) {
    // Cliente reutilizado: sus datos fiscales pueden venir capturados por
    // primera vez en ESTE evento (el que vuelve y hasta ahora pide factura).
    // Sin esto se perdían en silencio, que es justo lo que la tarjeta existe
    // para capturar. Nombre, teléfono y correo no divergen: editarlos en el
    // formulario desvincula al cliente, así que reescribirlos es un no-op.
    await db.client.update({ where: { id: clientId }, data: input.client });
  }

  // El nombre con el que se arma el código: el capturado si vino en la petición,
  // y si no el del cliente que se reutilizó.
  const nombreCliente =
    input.client?.nombre ??
    (await db.client.findUnique({ where: { id: clientId! }, select: { nombre: true } }))?.nombre ??
    '';

  // El folio lo pone Postgres al insertar; aquí va el código, que es el
  // principal, con el primer renglón de su historial.
  const datosCodigo = { fecha: input.fecha, cliente: nombreCliente, spaceIds: input.spaceIds, sinSalon: sinSalonDe(input) };
  const etiqueta = await generarEtiqueta(db, datosCodigo);

  const created = await db.quote.create({
        data: {
          etiqueta,
          codigos: { create: renglonDeCodigo(etiqueta, datosCodigo, ['alta'], actor.id) },
          clientId: clientId!,
          eventTypeId: input.eventTypeId,
          fechaEvento: new Date(`${input.fecha}T00:00:00.000Z`),
          horasEvento: input.horasEvento ?? null,
          invitados: input.invitados,
          spaceIds: input.spaceIds,
          horasExtra: input.horasExtra,
          usaCapilla: input.usaCapilla ?? false,
          capillaHorario: input.capillaHorario ?? null,
          capillaMonto: input.usaCapilla ? (input.capillaMonto ?? null) : null,
          esCortesia: input.esCortesia ?? false,
          esPromocion: input.esPromocion ?? false,
          requiereFactura: input.requiereFactura,
          usaDjHoraExtra: input.usaDjHoraExtra ?? false,
          foodPackageId: input.foodPackageId ?? null,
          addOns: input.addOns as unknown as Prisma.InputJsonValue,
          // Los extras se copian tal cual: nombre y monto, no un id de catálogo.
          extras: { create: input.extras },
          // Solo con banquetero: sin él no hay quién los ponga.
          ...(input.banqueteroId && input.serviciosBanquetero.length > 0
            ? { serviciosBanquetero: { create: input.serviciosBanquetero.map(aServicioBanquetero) } }
            : {}),
          descuentoPct: input.descuentoPct ?? null,
          descuentoMonto: input.descuentoMonto ?? null,
          descuentoMotivo: input.descuentoMotivo ?? null,
          horaExtraPct: input.horaExtraPct ?? null,
          horaExtraMonto: input.horaExtraMonto ?? null,
          descuentoAlimentosPct: input.descuentoAlimentosPct ?? null,
          // Con banquetero, él es el cliente de la hacienda; el festejado es dato
          // operativo y no entra al contrato.
          banqueteroId: input.banqueteroId ?? null,
          festejado: input.festejado ?? null,
          festejadoTelefono: input.festejadoTelefono ?? null,
          breakdown: enriched as unknown as Prisma.InputJsonValue,
          total: centavos(breakdown.total),
          rentaTotal: centavos(breakdown.rentaTotal),
          publicToken: randomUUID().replace(/-/g, ''),
          vigenciaHasta: vigenciaDesde(new Date()),
          createdById: actor.id,
          priceListId: catalogo.id,
        },
        include: includeRels,
      });
  await logActivity(db, { quoteId: created.id, tipo: 'creada', descripcion: 'Cotización creada', actorId: actor.id });
  return created;
}

/**
 * Clona una cotización como nueva (mismo cliente/evento/figuras), en borrador
 * y con token propio. Ahorra recapturar; el vendedor ajusta la fecha después.
 * Copia el desglose tal cual; al reeditar y guardar se recalcula con precios vigentes.
 */
export async function duplicateQuote(db: PrismaClient, id: string, actor: Actor) {
  const src = await db.quote.findFirst({
    where: { id, ...ownershipWhere(actor) },
    // Los extras se copian con el desglose: si no viajaran, la copia mostraría un
    // total que incluye un servicio que la cotización nueva ya no tiene, y al
    // reeditarla el monto se caería sin que nadie lo decidiera.
    include: { ...SELECCION_INCLUDE, client: { select: { nombre: true } } },
  });
  if (!src) throw new QuoteError(404, 'Cotización no encontrada');

  // La copia nace con SU PROPIO folio —lo asigna Postgres, es otro evento— y
  // con su propio código: mismo cliente, misma fecha y mismo salón que el
  // original, así que lleva sufijo (`-2`). El código es el principal y dos
  // eventos no pueden compartirlo.
  const datosCodigo = {
    fecha: src.fechaEvento.toISOString().slice(0, 10),
    cliente: src.client?.nombre ?? '',
    spaceIds: src.spaceIds,
    sinSalon: sinSalonDe(src),
  };
  const etiqueta = await generarEtiqueta(db, datosCodigo);

  const created = await db.quote.create({
        data: {
          etiqueta,
          codigos: { create: renglonDeCodigo(etiqueta, datosCodigo, ['alta'], actor.id) },
          clientId: src.clientId,
          eventTypeId: src.eventTypeId,
          fechaEvento: src.fechaEvento,
          horasEvento: src.horasEvento,
          invitados: src.invitados,
          spaceIds: src.spaceIds,
          horasExtra: src.horasExtra,
          usaCapilla: src.usaCapilla,
          capillaHorario: src.capillaHorario,
          capillaMonto: src.capillaMonto,
          usaDjHoraExtra: src.usaDjHoraExtra,
          foodPackageId: src.foodPackageId,
          addOns: src.addOns as unknown as Prisma.InputJsonValue,
          extras: { create: src.extras },
          // La copia lleva el mismo descuento con su misma casilla: sin ellas, una
          // cortesía duplicada perdía el verde de la agenda y conservaba el descuento.
          esCortesia: src.esCortesia,
          esPromocion: src.esPromocion,
          descuentoPct: src.descuentoPct,
          descuentoMonto: src.descuentoMonto,
          descuentoMotivo: src.descuentoMotivo,
          horaExtraPct: src.horaExtraPct,
          horaExtraMonto: src.horaExtraMonto,
          descuentoAlimentosPct: src.descuentoAlimentosPct,
          // La copia es OTRO evento del mismo comprador: el banquetero y el
          // festejado viajan con ella (justo el caso del banquetero que compra
          // tres fechas y las duplica para no recapturar).
          banqueteroId: src.banqueteroId,
          festejado: src.festejado,
          festejadoTelefono: src.festejadoTelefono,
          breakdown: src.breakdown as unknown as Prisma.InputJsonValue,
          total: src.total,
          rentaTotal: src.rentaTotal,
          publicToken: randomUUID().replace(/-/g, ''),
          vigenciaHasta: vigenciaDesde(new Date()),
          createdById: actor.id,
          // La copia hereda el catálogo del original: copia el desglose tal cual,
          // así que tiene que poder recalcularse contra los MISMOS precios.
          priceListId: src.priceListId,
        },
        include: includeRels,
      });
  await logActivity(db, {
    quoteId: created.id,
    tipo: 'creada',
    descripcion: `Cotización creada (duplicada de ${src.id})`,
    meta: { duplicadaDe: src.id },
    actorId: actor.id,
  });
  // Los cargos del punto de venta son del ORIGINAL: el desglose copiado los trae
  // como renglones, y la copia no tiene ninguno.
  const { despues } = await sincronizarContrato(db, created.id);
  return despues === created.total ? created : db.quote.findUniqueOrThrow({ where: { id: created.id }, include: includeRels });
}

export class QuoteError extends Error {
  status: number;
  /**
   * Detalle estructurado que viaja junto al mensaje.
   *
   * Existe para los errores que necesitan que la interfaz haga algo con ellos y
   * no solo los imprima: "no se puede borrar, lo usan estos contratos" trae la
   * lista, y la pantalla la pinta como ligas. Un mensaje de texto obliga a
   * buscar a mano.
   */
  detalle?: Record<string, unknown>;
  constructor(status: number, message: string, detalle?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.detalle = detalle;
  }
}

/** Una cotización en la papelera es de solo lectura (evidencia de auditoría). */
/**
 * Un evento en standby o cancelado no se edita ni se mueve por los caminos
 * normales: primero se reprograma (y ahí se revisa que la fecha siga libre).
 */
export function assertConFecha(status: string): void {
  if (status === 'standby') {
    throw new QuoteError(409, 'El evento está en standby (sin fecha). Reprográmalo para editarlo.');
  }
  if (status === 'cancelada') {
    throw new QuoteError(409, 'El evento está cancelado. Un admin lo puede reactivar.');
  }
}

export function assertNotTrashed(quote: { deletedAt: Date | null }): void {
  if (quote.deletedAt) {
    throw new QuoteError(409, 'La cotización está en la papelera (solo lectura); restáurala para modificarla');
  }
}

export async function updateQuote(db: PrismaClient, id: string, rawInput: unknown, actor: Actor) {
  const existing = await db.quote.findFirst({
    where: { id, ...ownershipWhere(actor) },
    include: { ...SELECCION_INCLUDE, serviciosBanquetero: { select: { nombre: true, cantidad: true, monto: true } } },
  });
  if (!existing) throw new QuoteError(404, 'Cotización no encontrada');
  assertNotTrashed(existing);
  assertConFecha(existing.status);
  if (!EDITABLE_STATUSES.has(existing.status)) {
    throw new QuoteError(409, `No se puede editar una cotización en estatus "${existing.status}"`);
  }
  // La vendedora edita los datos de SU evento también después de formalizar
  // (Jorge, 16-oct-2026: nombre, PAX, tipo, fecha…; "los pagos no"). Que sea
  // suyo ya lo exige la búsqueda de arriba; los pagos tienen sus propios
  // candados de admin (anular, corregir, mover, folios).
  const parsed = updateQuoteSchema.parse(rawInput);
  const input = { ...parsed, extras: await ligarProveedores(db, parsed.extras) };
  // Se excluye a sí misma: editar sin mover fecha ni espacio no se auto-bloquea.
  await assertEspaciosDisponibles(db, input.fecha, input.spaceIds, id);
  await assertBanquetero(db, input.banqueteroId);
  // Solo si el formulario trae al cliente: mover la fecha o el catálogo no lo
  // toca, y no tiene por qué tropezar con un cliente viejo sin contacto.
  if (input.client) await assertContactoCliente(db, existing.clientId, input.client);
  // Con el catálogo que la cotización FIJÓ al crearse, nunca con el activo:
  // reeditar una cotización de 2027 debe usar precios de 2027 aunque el catálogo
  // vigente ya sea 2028. Sin esto, cambiarle el nombre al cliente la represia.
  /**
   * Un evento importado del BI tiene PRECIO PACTADO: se vendió antes del sistema
   * a los montos que trae su desglose, y el catálogo de hoy no tiene por qué dar
   * lo mismo. Nunca se recotiza —ni al editarlo ni al moverlo de fecha—, y ni
   * siquiera se corre el motor: su selección (sin paquete ni servicios) no
   * describe lo que se vendió, y un salón o PAX fuera de catálogo haría fallar
   * una edición que solo quería cambiar el festejado.
   */
  const precioPactado = existing.precioPactado;
  const { breakdown, enriched } = precioPactado
    ? {
        breakdown: { total: existing.total, rentaTotal: existing.rentaTotal },
        enriched: existing.breakdown,
      }
    : await computeAndEnrich(db, toSelection(input), existing.priceListId);

  /**
   * Un evento que ya pasó deja de recalcular precio.
   *
   * "Editable pero no dinámico": después de un evento sí se corrigen cosas
   * reales —el conteo final de personas, el salón que de verdad se usó— y
   * bloquear la edición obliga a mentir en otro lado. Pero que esas correcciones
   * muevan el precio de algo que ya se dio y ya se cobró, no: el precio es un
   * hecho, no una previsión.
   *
   * Se exige que la fecha esté en el pasado ANTES y DESPUÉS de la edición. Un
   * evento pospuesto a una fecha futura vuelve a ser una previsión y sí tiene que
   * recalcular; y uno que se mueve del futuro al pasado se recalcula para que su
   * desglose corresponda al tipo de día en el que quedó.
   */
  const congelaPrecio =
    precioPactado ||
    (yaPaso(existing.fechaEvento) && yaPaso(new Date(`${input.fecha}T00:00:00.000Z`)));

  /**
   * Con el precio congelado, alimentos y servicios SÍ se agregan (11-nov-2026:
   * "meter un banquete o paquete aunque el evento esté formalizado o hasta
   * liquidado"). La renta se queda como está y solo se recalculan los renglones
   * de alimentos y servicios, y solo si cambiaron: editar el festejado de un
   * evento pasado no tiene por qué repreciar su paquete.
   */
  const conOtros =
    congelaPrecio && cambiaronLosOtros(seleccionGuardada(existing), input)
      ? conOtrosRecalculados(
          existing.breakdown as unknown as DesgloseCotizacion,
          (await computeAndEnrich(db, seleccionSoloOtros(toSelection(input)), existing.priceListId)).breakdown,
          (await db.priceList.findUnique({ where: { id: existing.priceListId }, select: { ivaRate: true } }))?.ivaRate ?? 0.16,
        )
      : null;

  // El nombre ANTES de editar al cliente: sirve para explicar por qué cambió el código.
  const nombreClienteAntes =
    (await db.client.findUnique({ where: { id: existing.clientId }, select: { nombre: true } }))?.nombre ?? '';

  let bitacoraFiscal: { campos: string[]; desbloqueoDeAdmin: boolean } | null = null;
  if (input.client) {
    // Los datos fiscales se congelan cuando ya salió un CFDI con ellos: cambiarlos
    // por debajo desalinea lo timbrado. Un admin sí puede corregirlos (típicamente
    // tras cancelar el CFDI) y el cambio queda en la bitácora.
    //
    // Se compara VALOR contra valor, y solo de las llaves presentes:
    //  · El formulario manda SIEMPRE los seis campos fiscales (ver
    //    `fiscalesParaGuardar` en el front). Bloquear por presencia haría imposible
    //    editar cualquier otra cosa del evento —invitados, horas extra— en cuanto
    //    se emite la primera factura.
    //  · `Object.hasOwn` y no `in`: `in` recorre la cadena de prototipos, así que
    //    un campo ausente que exista en `Object.prototype` se leería como enviado.
    //  · Omitir una llave significa "déjala como está" (así lo trata Prisma), no
    //    "ponla en null"; por eso la ausencia nunca cuenta como cambio.
    const clienteActual = await db.client.findUnique({ where: { id: existing.clientId } });
    const camposFiscalesCambiados = CAMPOS_FISCALES.filter(
      (campo) =>
        Object.hasOwn(input.client!, campo) &&
        (input.client![campo] ?? null) !== (clienteActual?.[campo] ?? null),
    );

    let congelado = false;
    if (camposFiscalesCambiados.length > 0) {
      const pagos = await db.payment.findMany({
        where: { quoteId: id },
        select: { fecha: true, facturadoAt: true, desbloqueoAt: true, anuladoAt: true },
      });
      const edicion = datosFiscalesEditables(pagos);
      congelado = !edicion.editable;
      if (congelado && actor.role !== 'admin') {
        throw new QuoteError(409, edicion.motivo ?? 'Los datos fiscales ya no se pueden modificar.');
      }
      bitacoraFiscal = { campos: [...camposFiscalesCambiados], desbloqueoDeAdmin: congelado };
    }

    await db.client.update({ where: { id: existing.clientId }, data: input.client });
  }

  // El código se recalcula SIEMPRE, también con el evento ya formalizado: si el
  // evento se movió de fecha o de salón, su código tiene que decirlo. Cada cambio
  // deja su renglón en el historial, así que el código viejo de un recibo sigue
  // llevando a este evento. El folio, la llave interna, no se toca nunca.
  const nombreCliente =
    input.client?.nombre ?? nombreClienteAntes;
  const datosCodigo = { fecha: input.fecha, cliente: nombreCliente, spaceIds: input.spaceIds, sinSalon: sinSalonDe(input) };
  const etiqueta = await calcularCodigo(db, datosCodigo, { id, etiqueta: existing.etiqueta });
  const cambioDeCodigo =
    etiqueta !== existing.etiqueta
      ? renglonDeCodigo(
          etiqueta,
          datosCodigo,
          motivosDelCambio(
            {
              fecha: existing.fechaEvento.toISOString().slice(0, 10),
              cliente: nombreClienteAntes,
              spaceIds: existing.spaceIds,
            },
            datosCodigo,
          ),
          actor.id,
        )
      : null;

  const escribir = (etiqueta: string) =>
    db.quote.update({
      where: { id },
      data: {
        etiqueta,
        ...(cambioDeCodigo ? { codigos: { create: cambioDeCodigo } } : {}),
        eventTypeId: input.eventTypeId,
        fechaEvento: new Date(`${input.fecha}T00:00:00.000Z`),
        horasEvento: input.horasEvento ?? null,
        invitados: input.invitados,
        spaceIds: input.spaceIds,
        horasExtra: input.horasExtra,
        usaCapilla: input.usaCapilla ?? false,
        capillaHorario: input.capillaHorario ?? null,
        capillaMonto: input.usaCapilla ? (input.capillaMonto ?? null) : null,
        esCortesia: input.esCortesia ?? false,
        esPromocion: input.esPromocion ?? false,
        requiereFactura: input.requiereFactura,
        usaDjHoraExtra: input.usaDjHoraExtra ?? false,
        foodPackageId: input.foodPackageId ?? null,
        addOns: input.addOns as unknown as Prisma.InputJsonValue,
        // Se reemplazan en bloque, igual que los add-ons: el formulario manda la
        // lista completa, así que borrar y recrear es lo que refleja lo capturado.
        extras: { deleteMany: {}, create: input.extras },
        // Se reemplazan si el formulario los manda; si el evento ya no tiene
        // banquetero, se van.
        ...(!input.banqueteroId
          ? { serviciosBanquetero: { deleteMany: {} } }
          : input.serviciosBanquetero
            ? { serviciosBanquetero: { deleteMany: {}, create: input.serviciosBanquetero.map(aServicioBanquetero) } }
            : {}),
        descuentoPct: input.descuentoPct ?? null,
        descuentoMonto: input.descuentoMonto ?? null,
        descuentoMotivo: input.descuentoMotivo ?? null,
        horaExtraPct: input.horaExtraPct ?? null,
        horaExtraMonto: input.horaExtraMonto ?? null,
        descuentoAlimentosPct: input.descuentoAlimentosPct ?? null,
        banqueteroId: input.banqueteroId ?? null,
        festejado: input.festejado ?? null,
        festejadoTelefono: input.festejadoTelefono ?? null,
        breakdown: (conOtros ?? (congelaPrecio ? existing.breakdown : enriched)) as unknown as Prisma.InputJsonValue,
        total: conOtros ? centavos(conOtros.total) : congelaPrecio ? existing.total : centavos(breakdown.total),
        rentaTotal: congelaPrecio ? existing.rentaTotal : centavos(breakdown.rentaTotal),
      },
      include: includeRels,
    });

  const updated = await escribir(etiqueta);

  // Todo cambio de datos fiscales se registra, esté o no congelado el candado:
  // el RFC con el que se timbra es información que hay que poder auditar hacia
  // atrás. La marca de "desbloqueo de admin" señala los que rompieron el candado.
  if (bitacoraFiscal) {
    await logActivity(db, {
      quoteId: id,
      tipo: 'fiscal',
      descripcion: `Datos fiscales actualizados${bitacoraFiscal.desbloqueoDeAdmin ? ' (desbloqueo de admin)' : ''}: ${bitacoraFiscal.campos.join(', ')}`,
      meta: { campos: bitacoraFiscal.campos, desbloqueoDeAdmin: bitacoraFiscal.desbloqueoDeAdmin },
      actorId: actor.id,
    });
  }

  // Que el precio se haya quedado quieto NO puede ser silencioso. Quien editó un
  // evento pasado esperando ver otro total tiene que encontrar la explicación en
  // la bitácora, y no concluir que la aplicación perdió su cambio.
  if (conOtros) {
    await logActivity(db, {
      quoteId: id,
      tipo: 'edicion',
      descripcion:
        centavos(conOtros.total) === existing.total
          ? 'Proveedor o comisión de los servicios actualizados (el total no cambió).'
          : `Alimentos y servicios actualizados con el precio de la renta congelado: ` +
            `total ${existing.total} → ${centavos(conOtros.total)}; la renta se queda en ${existing.rentaTotal}.`,
      meta: { precioCongelado: true, otrosRecalculados: true, totalAntes: existing.total, totalDespues: centavos(conOtros.total) },
      actorId: actor.id,
    });
  } else if (congelaPrecio && centavos(breakdown.total) !== existing.total) {
    await logActivity(db, {
      quoteId: id,
      tipo: 'edicion',
      descripcion:
        `Edición de un evento ya pasado: el precio NO se recalculó. ` +
        `Se mantiene en ${existing.total} (el recálculo habría dado ${centavos(breakdown.total)}).`,
      meta: {
        precioCongelado: true,
        totalVigente: existing.total,
        totalQueHabriaDado: centavos(breakdown.total),
      },
      actorId: actor.id,
    });
  }

  // Se registra CUALQUIER edición que cambie algo material, no solo las de eventos
  // con compromiso de pago: el BI necesita el historial completo de cambios de
  // salón y de tamaño de evento. Si no cambió nada, no se escribe: una bitácora
  // llena de ruido no sirve para auditar.
  const antes = {
    invitados: existing.invitados,
    espacios: [...existing.spaceIds].sort(),
    fecha: existing.fechaEvento.toISOString().slice(0, 10),
    total: existing.total,
    rentaTotal: existing.rentaTotal,
  };
  const despues = {
    invitados: updated.invitados,
    espacios: [...updated.spaceIds].sort(),
    fecha: updated.fechaEvento.toISOString().slice(0, 10),
    total: updated.total,
    rentaTotal: updated.rentaTotal,
  };
  const serviciosDe = (q: {
    foodPackageId: string | null;
    addOns: Prisma.JsonValue;
    extras: ServiciosDeCotizacion['extras'];
    serviciosBanquetero: NonNullable<ServiciosDeCotizacion['serviciosBanquetero']>;
  }) => ({
    foodPackageId: q.foodPackageId,
    addOns: (q.addOns as unknown as ServiciosDeCotizacion['addOns'] | null) ?? [],
    extras: q.extras,
    serviciosBanquetero: q.serviciosBanquetero,
  });
  const cambioServicios = cambiosDeServicios(serviciosDe(existing), serviciosDe({ ...updated, extras: input.extras ?? [] }));
  if (JSON.stringify(antes) !== JSON.stringify(despues) || cambioServicios) {
    await logActivity(db, {
      quoteId: id,
      tipo: 'edicion',
      descripcion: `Edición en ${existing.status}: total ${existing.total} → ${updated.total}`,
      meta: {
        ...(cambioServicios ? { servicios: (await conNombres(db, cambioServicios)) as unknown as Prisma.InputJsonValue } : {}),
        invitadosAntes: antes.invitados, invitadosDespues: despues.invitados,
        espaciosAntes: existing.spaceIds, espaciosDespues: updated.spaceIds,
        fechaAntes: antes.fecha, fechaDespues: despues.fecha,
        totalAntes: antes.total, totalDespues: despues.total,
        rentaTotalAntes: antes.rentaTotal, rentaTotalDespues: despues.rentaTotal,
      },
      actorId: actor.id,
    });
  }

  // Recalcular desde el catálogo deja fuera los cargos que suben el contrato
  // (horas extra, PAX extra): se vuelven a poner.
  const { antes: sinCargos, despues: conCargos } = await sincronizarContrato(db, id);

  // Editar un evento ya comprometido puede cambiar lo que debe: uno liquidado al
  // que le suben los PAX vuelve a tener saldo, y uno al que se le baja el total
  // puede quedar liquidado. El estatus lo dicen sus pagos, como al corregirlos.
  // (Import dinámico: `payments/estatus` importa este módulo.)
  if (existing.status !== 'borrador' && conCargos !== existing.total) {
    const { ponerAlDia } = await import('../payments/estatus.js');
    await ponerAlDia(db, id, actor.id, 'se editó el evento');
  }

  // La foto se pone al día si el evento ya pasó (idempotente: si nada cambió, no
  // escribe versión nueva).
  await archivarEvento(db, id);

  return sinCargos === conCargos ? updated : db.quote.findUniqueOrThrow({ where: { id }, include: includeRels });
}

/**
 * Mueve un evento a otra fecha (arrastre en la agenda).
 *
 * Cambiar la fecha cambia el precio: la renta depende del tipo de día. Por eso
 * NO se escribe la fecha a secas — se reconstruye la selección actual con la
 * fecha nueva y se delega en `updateQuote`, que recalcula el desglose, valida
 * que el espacio esté libre en el destino y respeta ownership y estatus
 * editables.
 *
 * La selección la arma `seleccionGuardada`, no este código: armarla a mano dejaba
 * fuera los extras y el descuento de cortesía, y el arrastre —que el dueño usa a
 * diario— borraba el descuento y represiaba el evento solo.
 */
export async function moveQuoteDate(db: PrismaClient, id: string, fecha: string, actor: Actor) {
  return moverEvento(db, id, { fecha }, actor);
}

/** Lo que se mueve de un evento: la fecha, los salones, o los dos. */
export interface DestinoEvento {
  fecha?: string;
  spaceIds?: string[];
}

function describirMovimiento(antes: { fecha: string; espacios: string }, despues: { fecha: string; espacios: string }): string {
  const partes: string[] = [];
  if (antes.fecha !== despues.fecha) partes.push(`Fecha: ${antes.fecha} → ${despues.fecha}`);
  if (antes.espacios !== despues.espacios) partes.push(`Lugar: ${antes.espacios} → ${despues.espacios}`);
  return partes.join(' · ');
}

/** Nombres de los salones, en el orden en que se eligieron. */
export async function nombresDeSalones(db: PrismaClient, spaceIds: string[]): Promise<{ id: string; nombre: string }[]> {
  const spaces = await db.space.findMany({ where: { id: { in: spaceIds } }, select: { id: true, nombre: true } });
  const porId = new Map(spaces.map((s) => [s.id, s]));
  return spaceIds.map((sid) => {
    const sp = porId.get(sid);
    if (!sp) throw new QuoteError(400, 'Uno de los salones elegidos no existe.');
    return sp;
  });
}

/**
 * Mueve un evento de fecha, de salón o de los dos, RECOTIZANDO.
 *
 * Cambiar la fecha o el salón cambia el precio: la renta depende del tipo de día
 * y del salón. Por eso no se escribe a secas — se reconstruye la selección actual
 * con el destino y se delega en `updateQuote`, que recalcula el desglose, valida
 * que los salones estén libres en el destino y respeta ownership y estatus
 * editables.
 *
 * La selección la arma `seleccionGuardada`, no este código: armarla a mano dejaba
 * fuera los extras y el descuento de cortesía, y el arrastre —que el dueño usa a
 * diario— borraba el descuento y represiaba el evento solo.
 */
export async function moverEvento(db: PrismaClient, id: string, destino: DestinoEvento, actor: Actor) {
  const existing = await db.quote.findFirst({
    where: { id, ...ownershipWhere(actor) },
    include: SELECCION_INCLUDE,
  });
  if (!existing) throw new QuoteError(404, 'Cotización no encontrada');
  assertNotTrashed(existing);
  assertConFecha(existing.status);
  if (!EDITABLE_STATUSES.has(existing.status)) {
    throw new QuoteError(409, `No se puede mover una cotización en estatus "${existing.status}"`);
  }

  const seleccion = seleccionGuardada(existing);
  const fecha = destino.fecha ?? existing.fechaEvento.toISOString().slice(0, 10);
  const spaceIds = destino.spaceIds ?? existing.spaceIds;
  const [salonesAntes, salonesDespues] = await Promise.all([
    nombresDeSalones(db, existing.spaceIds),
    nombresDeSalones(db, spaceIds),
  ]);
  const antes = { fecha: existing.fechaEvento.toISOString().slice(0, 10), espacios: salonesAntes.map((s) => s.nombre).join(' + ') };
  const despues = { fecha, espacios: salonesDespues.map((s) => s.nombre).join(' + ') };

  // Todo lo demás se recalcula con lo que la cotización ya tenía.
  const actualizada = await updateQuote(db, id, { ...seleccion, fecha, spaceIds }, actor);

  await logActivity(db, {
    quoteId: id,
    tipo: 'edicion',
    descripcion: `${describirMovimiento(antes, despues)} · total ${existing.total} → ${actualizada.total}`,
    meta: {
      fechaAntes: antes.fecha,
      fechaDespues: despues.fecha,
      espaciosAntes: existing.spaceIds,
      espaciosDespues: spaceIds,
      totalAntes: existing.total,
      totalDespues: actualizada.total,
    },
    actorId: actor.id,
  });

  return actualizada;
}

/**
 * Vista previa de mover un evento (fecha y/o salones), SIN escribir: el total con
 * el destino (el mismo cálculo que hará el guardado) y qué salones estarían
 * ocupados. Para el modal de "Mover evento" y el de "Reprogramar".
 */
export async function simularMovimiento(db: PrismaClient, id: string, destino: DestinoEvento, actor: Actor) {
  const existing = await db.quote.findFirst({
    where: { id, ...ownershipWhere(actor) },
    include: SELECCION_INCLUDE,
  });
  if (!existing) throw new QuoteError(404, 'Cotización no encontrada');
  assertNotTrashed(existing);
  const fecha = destino.fecha ?? existing.fechaEvento.toISOString().slice(0, 10);
  const spaceIds = destino.spaceIds ?? existing.spaceIds;
  const disp = await getAvailability(db, fecha, spaceIds, id);
  const ocupados = disp.spaces.filter((sp) => sp.level === 'bloqueada').map((sp) => sp.nombre);
  let despues: number | null = null;
  let error: string | null = null;
  if (existing.precioPactado) {
    despues = existing.total; // precio pactado: no se recotiza
  } else {
    try {
      const { breakdown } = await computeAndEnrich(
        db,
        toSelection({ ...seleccionGuardada(existing), fecha, spaceIds }),
        existing.priceListId,
      );
      despues = centavos(breakdown.total);
    } catch (e) {
      error = e instanceof Error ? e.message : 'No se pudo calcular el precio con ese cambio.';
    }
  }
  return { antes: existing.total, despues, ocupados, error, precioPactado: existing.precioPactado };
}

/** Compatibilidad: la vista previa de solo cambiar la fecha. */
export async function simularFecha(db: PrismaClient, id: string, fecha: string, actor: Actor) {
  return simularMovimiento(db, id, { fecha }, actor);
}

export const moverCatalogoSchema = z.object({ priceListId: z.string().min(1) });

/** Lo que la cotización guarda como selección de alimentos y servicios. */
type SeleccionCatalogo = { foodPackageId: string | null; addOns: { addOnId: string; cantidad: number }[] };

/**
 * Traduce el paquete y los servicios elegidos a los registros EQUIVALENTES del
 * catálogo destino.
 *
 * Clonar un catálogo crea filas nuevas con ids nuevos: el paquete "SUPREME" de
 * 2028 no es el mismo registro que el "SUPREME" de 2027. Mover la cotización sin
 * retraducir la dejaría irrecalculable —el motor lanza `Paquete de alimentos …
 * no existe`—, que es exactamente la clase de bug que este plan vino a matar.
 *
 * El casamiento es por nombre, que es lo que el clon conserva; el paquete lleva
 * además su tipo de evento porque el mismo nombre ("3 Tiempos") se repite entre
 * tipos. Si el destino no trae el equivalente, se aborta con 409 y se dice cuál
 * falta: mover borrando conceptos cobrados sería peor que no mover.
 */
async function traducirSeleccion(
  db: PrismaClient,
  quote: { foodPackageId: string | null; addOns: unknown; eventTypeId: string },
  destinoId: string,
): Promise<SeleccionCatalogo> {
  const addOns = (quote.addOns as unknown as { addOnId: string; cantidad: number }[] | null) ?? [];

  let foodPackageId: string | null = null;
  if (quote.foodPackageId) {
    const actual = await db.foodPackage.findUnique({ where: { id: quote.foodPackageId } });
    if (!actual) throw new QuoteError(409, 'El paquete de alimentos de la cotización ya no existe.');
    const equivalente = await db.foodPackage.findFirst({
      where: { priceListId: destinoId, nombre: actual.nombre, eventTypeId: actual.eventTypeId },
    });
    if (!equivalente) {
      throw new QuoteError(409, `El catálogo destino no tiene el paquete "${actual.nombre}".`);
    }
    foodPackageId = equivalente.id;
  }

  if (addOns.length === 0) return { foodPackageId, addOns: [] };

  const actuales = await db.addOn.findMany({ where: { id: { in: addOns.map((a) => a.addOnId) } } });
  const nombrePorId = new Map(actuales.map((a) => [a.id, a.nombre]));
  const destino = await db.addOn.findMany({ where: { priceListId: destinoId } });
  const idPorNombre = new Map(destino.map((a) => [a.nombre, a.id]));

  const traducidos = addOns.map((a) => {
    const nombre = nombrePorId.get(a.addOnId);
    if (!nombre) throw new QuoteError(409, 'Un servicio de la cotización ya no existe.');
    const id = idPorNombre.get(nombre);
    if (!id) throw new QuoteError(409, `El catálogo destino no tiene el servicio "${nombre}".`);
    return { addOnId: id, cantidad: a.cantidad };
  });

  return { foodPackageId, addOns: traducidos };
}

/**
 * Todo lo que hace falta para mover una cotización de catálogo, SIN escribir
 * nada: validaciones, traducción de la selección y el recálculo con el catálogo
 * destino.
 *
 * Existe separado para que la vista previa y el movimiento real corran
 * exactamente el mismo código. Si la previa calculara por su cuenta —o peor, en
 * el navegador—, el número que alguien aprueba y el que se guarda podrían
 * diferir, y es dinero.
 */
async function prepararMovimiento(db: PrismaClient, id: string, priceListId: string, actor: Actor) {
  if (actor.role !== 'admin') {
    throw new QuoteError(403, 'Solo un admin puede mover una cotización de catálogo.');
  }
  const existing = await db.quote.findFirst({
    where: { id, ...ownershipWhere(actor) },
    // Los extras y el descuento de cortesía NO viven en el catálogo, así que
    // mover de catálogo no debe tocarlos. Sin leerlos aquí, el recálculo los
    // dejaría fuera y el movimiento le borraría dinero a la cotización.
    include: SELECCION_INCLUDE,
  });
  if (!existing) throw new QuoteError(404, 'Cotización no encontrada');
  assertNotTrashed(existing);
  // Mover de catálogo ES recotizar, y un evento importado del BI tiene precio
  // pactado: se vendió a esos montos y ningún catálogo los mueve.
  if (existing.precioPactado) {
    throw new QuoteError(409, 'Este evento tiene precio pactado: no se mueve de catálogo.');
  }

  const destino = await db.priceList.findUnique({ where: { id: priceListId } });
  if (!destino) throw new QuoteError(404, `El catálogo ${priceListId} no existe`);
  const origen = await db.priceList.findUnique({
    where: { id: existing.priceListId },
    select: { nombre: true },
  });

  const seleccion = await traducirSeleccion(db, existing, destino.id);
  const { breakdown, enriched } = await computeAndEnrich(
    db,
    toSelection({
      ...seleccionGuardada(existing),
      // Lo único que cambia son el paquete y los servicios, RETRADUCIDOS a los
      // registros equivalentes del catálogo destino.
      foodPackageId: seleccion.foodPackageId ?? undefined,
      addOns: seleccion.addOns,
    }),
    destino.id,
  );

  return {
    existing,
    destino,
    origen,
    seleccion,
    breakdown,
    enriched,
    antes: existing.total,
    despues: centavos(breakdown.total),
  };
}

/**
 * Vista previa del movimiento: el mismo cálculo que `moverCatalogo`, sin tocar
 * la cotización ni la bitácora.
 *
 * La interfaz la usa para enseñar el antes y el después ANTES de confirmar.
 * Falla igual que el movimiento real (403, 404, 409 si el catálogo destino no
 * trae un paquete o servicio equivalente), y ese es el punto: quien va a mover
 * se entera del problema mientras todavía puede cancelar.
 */
export async function simularCatalogo(db: PrismaClient, id: string, priceListId: string, actor: Actor) {
  const { antes, despues } = await prepararMovimiento(db, id, priceListId, actor);
  return { antes, despues };
}

/**
 * Mueve una cotización a otro catálogo y la represia A PROPÓSITO.
 *
 * Es la única puerta que rompe el casamiento hecho al crear, y por eso es de
 * admin y deja rastro: el caso real es el cliente que apartó para 2027 y corre su
 * evento a 2029, donde los precios ya son otros. Devuelve el antes y el después
 * para que quien confirme vea con cuánto se va a quedar el cliente.
 */
export async function moverCatalogo(db: PrismaClient, id: string, priceListId: string, actor: Actor) {
  const { existing, destino, origen, seleccion, breakdown, enriched, antes, despues } =
    await prepararMovimiento(db, id, priceListId, actor);

  const quote = await db.quote.update({
    where: { id },
    data: {
      priceListId: destino.id,
      // El paquete y los servicios se guardan RETRADUCIDOS: si se dejaran los
      // ids viejos, el siguiente guardado del formulario reventaría.
      foodPackageId: seleccion.foodPackageId,
      addOns: seleccion.addOns as unknown as Prisma.InputJsonValue,
      breakdown: enriched as unknown as Prisma.InputJsonValue,
      total: despues,
      rentaTotal: centavos(breakdown.rentaTotal),
    },
    include: includeRels,
  });

  await logActivity(db, {
    quoteId: id,
    tipo: 'catalogo',
    descripcion: `Catálogo: ${origen?.nombre ?? existing.priceListId} → ${destino.nombre} · total ${antes} → ${despues}`,
    meta: { de: existing.priceListId, a: destino.id, totalAntes: antes, totalDespues: despues },
    actorId: actor.id,
  });

  // Los cargos que suben el contrato sobreviven al cambio de catálogo.
  const sync = await sincronizarContrato(db, id);
  if (sync.antes === sync.despues) return { quote, antes, despues };
  return { quote: await db.quote.findUniqueOrThrow({ where: { id }, include: includeRels }), antes, despues: sync.despues };
}

export async function updateStatus(
  db: PrismaClient,
  id: string,
  status: (typeof QUOTE_STATUSES)[number],
  actor: Actor,
) {
  const existing = await db.quote.findFirst({ where: { id, ...ownershipWhere(actor) } });
  if (!existing) throw new QuoteError(404, 'Cotización no encontrada');
  assertNotTrashed(existing);
  // Salir de standby o de cancelado tiene su propio camino (ponerle fecha, ver
  // si sigue libre): cambiarle el estatus a mano se saltaría todo eso.
  assertConFecha(existing.status);
  const updated = await db.quote.update({ where: { id }, data: { status }, include: includeRels });
  await logActivity(db, {
    quoteId: id,
    tipo: 'estatus',
    descripcion: `Estatus: ${existing.status} → ${status}`,
    meta: { de: existing.status, a: status },
    actorId: actor.id,
  });
  return updated;
}

// Datos operativos que se capturan al formalizar; alimentan el contrato, la
// hoja operativa por evento, el correo diario y el ERP futuro. No recalculan
// el desglose. Los horarios son columnas; la "hoja" rica va en Json.
export const hojaOperativaSchema = z.object({
  nombreFestejado: z.string().max(120).optional(),
  relacionCliente: z.string().max(60).optional(),
  horaMisa: z.string().max(20).optional(),
  capilla: z.boolean().optional(),
  fotografia: z.boolean().optional(),
  banquetero: z.string().max(120).optional(),
  banqueteroPaqHsa: z.boolean().optional(),
  estrado: z.string().max(60).optional(),
  pista: z.string().max(60).optional(),
  personalHsa: z.string().max(600).optional(), // derivado de personalHsaRows para impresión/ficha
  // Renglones estructurados del personal (elegidos de cuadrilla/empleados + horario).
  personalHsaRows: z
    .array(
      z.object({
        nombre: z.string().max(80),
        hora: z.string().max(20).optional(),
        rol: z.string().max(60).optional(),
      }),
    )
    .max(40)
    .optional(),
  personalSeguridadHora: z.string().max(20).optional(),
  personalSeguridadElementos: z.number().int().min(0).max(50).optional(),
  limpiezaNocturna: z.boolean().optional(),
  habitacion: z.string().max(20).optional(),
  seQuedaEquipo: z.string().max(200).optional(),
  maniobras: z.boolean().optional(), // sólo aparece en la hoja cuando está activo
  anotaciones: z.string().max(500).optional(), // notas libres (ej. "Colgante · Padre Carmelo · Fotos 18:00")
});

export const operativaSchema = z.object({
  horarioCivil: z.string().max(120).nullable().optional(),
  horaInicio: z.string().max(20).nullable().optional(),
  horaTermino: z.string().max(20).nullable().optional(),
  banqueteroId: z.string().nullable().optional(),
  hoja: hojaOperativaSchema.optional(),
});

export async function updateOperativa(db: PrismaClient, id: string, rawInput: unknown, actor: Actor) {
  const existing = await db.quote.findFirst({ where: { id, ...ownershipWhere(actor) } });
  if (!existing) throw new QuoteError(404, 'Cotización no encontrada');
  assertNotTrashed(existing);
  const input = operativaSchema.parse(rawInput);

  // El banquetero se elige del catálogo (para ventas por banquetero); guardamos
  // también su nombre en la hoja para que la impresión no dependa del join.
  let banquetero: { id: string; nombre: string } | null = null;
  if (input.banqueteroId) {
    banquetero = await db.banquetero.findUnique({ where: { id: input.banqueteroId }, select: { id: true, nombre: true } });
  }
  // Personal HSA: si llegan renglones estructurados, se deriva la cadena de texto
  // (una línea por persona) para que la ficha y la impresión no cambien.
  const rows = input.hoja?.personalHsaRows;
  const personalHsa = rows
    ? rows
        .map((r) => {
          const detalle = [r.nombre, r.rol].filter(Boolean).join(' · ');
          return r.hora ? `${r.hora} — ${detalle}` : detalle;
        })
        .join('\n')
    : input.hoja?.personalHsa;

  const hoja = {
    ...(input.hoja ?? {}),
    banquetero: banquetero?.nombre ?? input.hoja?.banquetero ?? null,
    personalHsa: personalHsa ?? null,
  };

  const actualizada = await db.quote.update({
    where: { id },
    data: {
      horarioCivil: input.horarioCivil ?? null,
      horaInicio: input.horaInicio ?? null,
      horaTermino: input.horaTermino ?? null,
      banqueteroId: input.banqueteroId ?? null,
      operativa: hoja as Prisma.InputJsonValue,
    },
    include: includeRels,
  });

  // La hoja de un evento pasado sigue siendo editable —el conteo final de
  // personas y quién trabajó de verdad se corrigen DESPUÉS—, y cada corrección
  // deja una versión nueva de la foto. Eso es lo que significa "editable pero no
  // dinámico": se puede corregir el registro, no reescribir la historia.
  await archivarEvento(db, id);

  return actualizada;
}

/**
 * Eventos operativos de un día (hoja operativa completa por evento). Fuente
 * única para: el documento imprimible, el correo diario al admin y el ERP futuro.
 * Incluye apartados/formalizados/liquidados (los que ya son evento real).
 */
export async function getOperativaDelDia(db: PrismaClient, fechaISO: string) {
  const gte = new Date(`${fechaISO}T00:00:00.000Z`);
  const lt = new Date(gte);
  lt.setUTCDate(lt.getUTCDate() + 1);
  const quotes = await db.quote.findMany({
    where: {
      fechaEvento: { gte, lt },
      deletedAt: null,
      status: { in: ['formalizada', 'complementada', 'liquidada'] },
    },
    include: {
      client: true,
      eventType: true,
      createdBy: { select: { nombre: true } },
      banquetero: { select: { nombre: true } },
    },
    orderBy: { horaInicio: 'asc' },
  });

  const spaceIds = [...new Set(quotes.flatMap((q) => q.spaceIds))];
  const spaces = await db.space.findMany({ where: { id: { in: spaceIds } } });
  const spaceName = new Map(spaces.map((s) => [s.id, s.nombre]));

  return {
    fecha: fechaISO,
    eventos: quotes.map((q) => ({
      quoteId: q.id,
      fechaEvento: q.fechaEvento.toISOString(),
      invitados: q.invitados,
      tipoEvento: q.eventType?.nombre ?? 'Evento',
      lugar: q.spaceIds.map((id) => spaceName.get(id) ?? id).join(', '),
      cliente: q.client?.nombre ?? 'Cliente',
      // El festejado es dato OPERATIVO: sale aquí (hoja operativa, correo diario,
      // ERP) y nunca en el contrato, que lee al cliente porque es quien firma.
      // La columna manda sobre `hoja.nombreFestejado`, que es donde se capturaba
      // antes y queda como respaldo de los eventos anteriores.
      festejado: q.festejado ?? ((q.operativa as { nombreFestejado?: string } | null)?.nombreFestejado ?? null),
      festejadoTelefono: q.festejadoTelefono,
      banquetero: q.banquetero?.nombre ?? null,
      status: q.status,
      total: q.total,
      rentaTotal: q.rentaTotal,
      costoHoraExtra: centavos(q.rentaTotal * 0.05),
      horaInicio: q.horaInicio,
      horaTermino: q.horaTermino,
      horarioCivil: q.horarioCivil,
      vendedor: q.createdBy?.nombre ?? null,
      hoja: (q.operativa ?? {}) as Record<string, unknown>,
    })),
  };
}

// --- Vigencia -----------------------------------------------------------------

// Los precios de una cotización valen 30 días (política del negocio, impresa en
// la página pública). `vigenciaHasta` se guarda y se muestra, pero NO degrada
// nada: el vencimiento automático se eliminó junto con el estatus `vencida`
// (punto 8, decisión del dueño). La consecuencia la aceptó explícitamente —
// nada limpia la agenda sola, y un borrador viejo sigue pintando su fecha hasta
// que alguien lo mande a la papelera.
export const VIGENCIA_DIAS = 30;

export function vigenciaDesde(creacion: Date): Date {
  const d = new Date(creacion);
  d.setUTCDate(d.getUTCDate() + VIGENCIA_DIAS);
  return d;
}

// --- Papelera (soft-delete) ---------------------------------------------------

const TRASH_RETENTION_DAYS = 30;

function trashCutoff(): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - TRASH_RETENTION_DAYS);
  return d;
}

/** Borra definitivamente las cotizaciones en papelera con más de 30 días. Best-effort. */
export async function purgeExpiredTrash(db: PrismaClient): Promise<void> {
  try {
    const expired = await db.quote.findMany({
      where: { deletedAt: { lt: trashCutoff() } },
      select: { id: true },
    });
    if (expired.length === 0) return;
    const ids = expired.map((q) => q.id);
    await db.payment.deleteMany({ where: { quoteId: { in: ids } } });
    await db.activityLog.deleteMany({ where: { quoteId: { in: ids } } });
    // También sus fotos del histórico. La llave foránea es RESTRICT a propósito
    // —el archivo no se borra por accidente— así que sin esta línea la purga
    // tronaría, y como el `catch` de abajo se traga el error, la papelera dejaría
    // de vaciarse para siempre sin que nadie se enterara.
    //
    // Se pueden borrar sin remordimiento: a la papelera solo llegan BORRADORES
    // sin pagos (lo exige `softDeleteQuote`) o eventos que el admin quitó del
    // Histórico por ser de prueba (`eliminarDelHistorico`). Ninguno es un evento
    // que sucedió. Los segundos pueden traer cargos y devoluciones, que también
    // son RESTRICT.
    await db.cargoEvento.deleteMany({ where: { quoteId: { in: ids } } });
    await db.devolucion.deleteMany({ where: { quoteId: { in: ids } } });
    await db.eventoHistorico.deleteMany({ where: { quoteId: { in: ids } } });
    await db.quote.deleteMany({ where: { id: { in: ids } } });
  } catch {
    // no bloquea la operación principal
  }
}

/** Envía una cotización a la papelera. Solo borradores y NUNCA con pagos
 *  registrados (candado anti-irregularidades: un cliente que pagó no puede
 *  terminar en la papelera). Queda registrado quién la eliminó. */
export async function softDeleteQuote(db: PrismaClient, id: string, actor: Actor) {
  const existing = await db.quote.findFirst({ where: { id, ...ownershipWhere(actor), deletedAt: null } });
  if (!existing) throw new QuoteError(404, 'Cotización no encontrada');
  if (existing.status !== 'borrador') {
    throw new QuoteError(409, 'Solo se pueden eliminar cotizaciones en borrador');
  }
  const pagosVigentes = await db.payment.count({ where: { quoteId: id, anuladoAt: null } });
  if (pagosVigentes > 0) {
    throw new QuoteError(
      409,
      `No se puede eliminar: tiene ${pagosVigentes} ${pagosVigentes === 1 ? 'pago vigente' : 'pagos vigentes'}. Un admin tiene que anularlos primero, desde Pagos en el evento.`,
    );
  }
  await db.quote.update({ where: { id }, data: { deletedAt: new Date() } });
  await logActivity(db, {
    quoteId: id,
    tipo: 'eliminada',
    descripcion: 'Enviada a la papelera',
    actorId: actor.id,
  });
}

/** Restaura una cotización desde la papelera (queda registrado quién). */
export async function restoreQuote(db: PrismaClient, id: string, actor: Actor) {
  const existing = await db.quote.findFirst({ where: { id, ...ownershipWhere(actor), deletedAt: { not: null } } });
  if (!existing) throw new QuoteError(404, 'Cotización no encontrada en la papelera');
  const restored = await db.quote.update({ where: { id }, data: { deletedAt: null }, include: includeRels });
  await logActivity(db, {
    quoteId: id,
    tipo: 'restaurada',
    descripcion: 'Restaurada de la papelera',
    actorId: actor.id,
  });
  return restored;
}

/** Cotizaciones en papelera (no purgadas). Purga las que ya pasaron los 30 días. */
export async function listTrash(db: PrismaClient, actor: Actor) {
  await purgeExpiredTrash(db);
  return db.quote.findMany({
    where: { ...ownershipWhere(actor), deletedAt: { not: null } },
    orderBy: { deletedAt: 'desc' },
    include: includeRels,
  });
}

/**
 * Cuántas cotizaciones en papelera no ha visto ESTE usuario.
 *
 * El sello (`User.papeleraVistaAt`) es por usuario y el conteo respeta
 * `ownershipWhere`: una vendedora nunca cuenta lo que otra eliminó, y el admin
 * cuenta todo. Sin sello (nunca abrió la papelera) cuenta su papelera completa.
 *
 * No purga: es un contador que la interfaz pide seguido, y la purga de los 30
 * días ya corre en `listQuotes` y `listTrash`.
 */
export async function contarPapeleraSinVer(db: PrismaClient, actor: Actor): Promise<number> {
  const user = await db.user.findUnique({
    where: { id: actor.id },
    select: { papeleraVistaAt: true },
  });
  const sello = user?.papeleraVistaAt ?? null;
  return db.quote.count({
    where: {
      ...ownershipWhere(actor),
      // `gt` sobre el sello, no `not: null` a secas: lo ya visto no vuelve a
      // contar. Restaurar una cotización la saca del conteo por sí solo, porque
      // le pone `deletedAt` en null.
      deletedAt: sello ? { gt: sello } : { not: null },
    },
  });
}

/** Marca la papelera como vista AHORA para este usuario (pone el contador en cero). */
export async function marcarPapeleraVista(db: PrismaClient, actor: Actor): Promise<Date> {
  const vistoAt = new Date();
  await db.user.update({ where: { id: actor.id }, data: { papeleraVistaAt: vistoAt } });
  return vistoAt;
}

export async function listQuotes(db: PrismaClient, actor: Actor) {
  void purgeExpiredTrash(db);
  const quotes = await db.quote.findMany({
    where: { ...ownershipWhere(actor), deletedAt: null },
    orderBy: { createdAt: 'desc' },
    include: includeRels,
  });
  const [estados, historial] = await Promise.all([
    loadEstadoCuentaBulk(db, quotes),
    db.codigoEvento.findMany({
      where: { quoteId: { in: quotes.map((q) => q.id) } },
      select: { quoteId: true, codigo: true },
    }),
  ]);
  // Los códigos que tuvo y ya no tiene: el buscador los encuentra, para que el
  // código de un recibo viejo siga llevando al evento.
  const anteriores = new Map<string, Set<string>>();
  for (const h of historial) {
    anteriores.set(h.quoteId, (anteriores.get(h.quoteId) ?? new Set()).add(h.codigo));
  }
  // `desfase`: el estatus exige un pago que aún no está cubierto (bandera de auditoría).
  return quotes.map((q) => ({
    ...q,
    desfase: estados.get(q.id)?.desfase ?? false,
    codigosAnteriores: [...(anteriores.get(q.id) ?? [])].filter((c) => c !== q.etiqueta),
  }));
}

export async function getQuote(db: PrismaClient, id: string, actor: Actor) {
  const quote = await db.quote.findFirst({ where: { id, ...ownershipWhere(actor) }, include: includeRels });
  if (!quote) return null;
  const { estadoCuenta, payments } = await loadEstadoCuenta(db, quote);
  const activityLog = await db.activityLog.findMany({ where: { quoteId: id }, orderBy: { createdAt: 'desc' }, include: { actor: { select: { nombre: true } } } });

  // El candado de facturación se calcula al vuelo: depende del calendario, no de
  // un campo guardado, así que un pago "caduca" solo al cerrar su mes.
  const hoy = hoyCivilMexico();

  // La cuenta del punto de venta va aparte del estado de cuenta: son ventas
  // posteriores que no cambian el valor del evento.
  const { paqueteDelEvento } = await import('./agencia.js');
  const [cuenta, banquete, productos, devoluciones, codigos, cancelacion, paquete] = await Promise.all([
    cuentaDelEvento(db, id),
    cuentaBanquete(db, quote),
    productosDelEvento(db, quote),
    db.devolucion.findMany({
      where: { quoteId: id },
      orderBy: { fecha: 'asc' },
      include: { registradoBy: { select: { nombre: true } } },
    }),
    historialDeCodigos(db, id),
    resumenCancelacion(db, quote),
    paqueteDelEvento(db, quote),
  ]);
  // El número de factura de cada pago (17-dic-2026): sale del espejo del PAC por
  // el UUID, en una sola consulta para la renta, la cuenta y el banquete.
  const numeros = await numerosDeFactura(db, [...payments, ...cuenta.pagos, ...banquete.pagos].map((p) => p.facturaUuid));
  const conCandado = <P extends Parameters<typeof estadoFacturaPago>[0] & { facturaUuid: string | null }>(p: P) => {
    const est = estadoFacturaPago(p, hoy);
    return { ...p, facturable: est.facturable, motivoFactura: est.motivo, ...camposDeFactura(numeros, p.facturaUuid) };
  };
  const paymentsConCandado = payments.map(conCandado);
  const cuentaConCandado = { ...cuenta, pagos: cuenta.pagos.map(conCandado) };

  return {
    quote,
    estadoCuenta,
    payments: paymentsConCandado,
    fiscalEditable: datosFiscalesEditables(payments),
    activityLog,
    cuenta: cuentaConCandado,
    // La cuenta del banquete: alimentos y servicios que cobra la hacienda aparte.
    banquete: { ...banquete, pagos: banquete.pagos.map(conCandado) },
    productosPuntoDeVenta: productos,
    devoluciones,
    // Todos los códigos que ha tenido, del primero al vigente.
    codigos,
    // Si está cancelado: lo acordado, lo devuelto y lo que falta devolver.
    cancelacion,
    // El paquete de alimentos y su agencia (BI #4), con la comisión de HSA
    // (21-oct-2026): de la agencia o cliente profesional, o la del evento.
    paquete: paquete ? { ...paquete, comision: comisionDelPaquete(quote) } : null,
  };
}

/** La comisión de HSA del paquete: %, de dónde sale y cuánto es sobre el subtotal de alimentos. */
function comisionDelPaquete(quote: Parameters<typeof comisionDelEvento>[0] & { breakdown: unknown }) {
  const c = comisionDelEvento(quote);
  const lineas = ((quote.breakdown as DesgloseCotizacion | null)?.lines ?? []).filter((l) => l.ref?.tipo === 'alimentos');
  // El IVA de los alimentos es el general; el subtotal es la base de la comisión.
  const iva = 1.16;
  const subtotal = lineas.reduce((s, l) => s + (l.ivaIncluido ? l.monto / iva : l.monto), 0);
  return { ...c, monto: lineas.length ? Math.round(subtotal * c.pct) / 100 : null };
}

/** Vista pública por token: cotización + estado de cuenta con pagos. */
export async function getByToken(db: PrismaClient, token: string) {
  const quote = await db.quote.findUnique({ where: { publicToken: token }, include: includeRels });
  if (!quote || quote.deletedAt) return null; // en papelera: invisible para el cliente
  const { estadoCuenta, payments } = await loadEstadoCuenta(db, quote);
  const [cuenta, banquete] = await Promise.all([cuentaDelEvento(db, quote.id), cuentaBanquete(db, quote)]);
  const aPublico = (p: (typeof payments)[number]) => ({
      id: p.id,
      folio: p.folio,
      folioLetra: p.folioLetra,
      monto: p.monto,
      concepto: p.concepto,
      metodo: p.metodo,
      // Las partes de un pago dividido, para que el recibo diga cuánto fue con
      // cada tarjeta. No es dato sensible: el cliente es quien pagó.
      // Las notas de cada parte son internas, como las del pago.
      formas: formasSinNotas(p.formas),
      fecha: p.fecha.toISOString(),
      tieneComprobante: Boolean(p.comprobanteKey),
      destino: p.destino,
    });
  const pagosPublicos = payments.filter((p) => p.anuladoAt == null).map(aPublico);
  // La cuenta del punto de venta: lo que se cargó después de contratar. Es del
  // cliente —él pidió las horas extra—, así que ve renglones y saldo. Sin quién
  // lo registró ni anulaciones: eso es interno.
  const cuentaPublica = {
    cargos: cuenta.cargos
      .filter((c) => c.anuladoAt == null)
      .map((c) => ({
        id: c.id,
        descripcion: c.descripcion,
        cantidad: c.cantidad,
        precioUnitario: c.precioUnitario,
        total: c.total,
        fecha: c.fecha.toISOString(),
      })),
    pagos: cuenta.pagos.filter((p) => p.anuladoAt == null).map(aPublico),
    total: cuenta.total,
    pagado: cuenta.pagado,
    saldo: cuenta.saldo,
  };
  // El banquete es del cliente: ve su total, lo pagado y sus recibos.
  const banquetePublico = {
    total: banquete.total,
    pagado: banquete.pagado,
    saldo: banquete.saldo,
    pagos: banquete.pagos.filter((p) => p.anuladoAt == null).map(aPublico),
  };
  return { quote, estadoCuenta: { ...estadoCuenta, pagos: pagosPublicos }, cuenta: cuentaPublica, banquete: banquetePublico };
}
