import { montoSchema, montoNoNegativoSchema, tieneCentavosValidos } from './dinero.js';
import { z } from 'zod';

/**
 * Servicio suelto de UN evento, fuera del catálogo. Ej.: el proveedor de comida
 * cobra $200 más por persona por cambio de menú, solo para este evento.
 *
 * NO es un add-on del catálogo, y es importante que no lo sea: vive en la
 * cotización, así que no puede cambiar de precio bajo sus pies cuando alguien
 * edita el catálogo. Por eso lleva el nombre y el monto copiados, no un id.
 *
 * El monto SIEMPRE trae IVA incluido (decisión del dueño): lo teclado es lo final.
 */
/**
 * Quién da un servicio y cuánto le paga a la hacienda por él (11-nov-2026: el
 * grupo musical de un evento). El proveedor se teclea —casi nunca está dado de
 * alta— y la comisión va en % del subtotal sin IVA o en monto fijo, una u otra.
 * Sin ninguna, no deja comisión. Lo usan los servicios del evento y los cargos
 * del punto de venta.
 */
export const camposComision = {
  proveedor: z.string().trim().max(120).nullish(),
  /** Escogidos de "Proveedores" (11-nov-2026): el BI recibe el proveedor por su id. */
  proveedorId: z.string().min(1).nullish(),
  productoProveedorId: z.string().min(1).nullish(),
  comisionPct: z.number().min(0).max(100).nullish(),
  comisionMonto: montoNoNegativoSchema.nullish(),
};
export const unaComision = {
  check: (d: { comisionPct?: number | null; comisionMonto?: number | null }): boolean =>
    !(d.comisionPct != null && d.comisionMonto != null),
  opts: { message: 'La comisión es en porcentaje o en monto fijo, no las dos.', path: ['comisionMonto'] },
};

export const quoteExtraSchema = z.object({
  nombre: z.string().min(1).max(120),
  kind: z.enum(['fijo', 'porPersona', 'porUnidad']),
  /** Con IVA y hasta dos decimales: la columna es `Float` ("3,987.35", 17-dic-2026). */
  monto: montoNoNegativoSchema,
  /** Solo se usa en `porUnidad`; `fijo` y `porPersona` la ignoran. */
  cantidad: z.number().int().positive().default(1),
  /** Proveedor y comisión (ver `camposComision`). */
  ...camposComision,
}).refine(unaComision.check, unaComision.opts);

export type QuoteExtra = z.infer<typeof quoteExtraSchema>;

/**
 * Lo que pone el banquetero en un evento suyo. Informativo para el BI: no entra
 * al desglose ni al total (lo que el evento le debe a la hacienda).
 */
export const servicioBanqueteroSchema = z.object({
  nombre: z.string().trim().min(1).max(120),
  cantidad: z.number().int().positive().default(1),
  /** Lo que cobra el banquetero por eso (pesos, total). Opcional. */
  monto: montoNoNegativoSchema.nullish(),
});

export type ServicioBanqueteroInput = z.infer<typeof servicioBanqueteroSchema>;

/** Tope de la promoción por contratar alimentos, en % de la renta. */
export const DESCUENTO_ALIMENTOS_MAXIMO = 5;

/** Hasta cuánto se puede SUBIR la renta en porcentaje con el ajuste de precio. */
export const AUMENTO_PCT_MAXIMO = 500;

export const quoteSelectionSchema = z.object({
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  invitados: z.number().int().positive(),
  // Vacío = evento de SOLO CAPILLA (30-oct-2026); lo exige `conEspacioOCapilla`.
  spaceIds: z
    .array(z.string())
    .max(3, { message: 'Máximo 3 espacios por evento' })
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'spaceIds no debe tener duplicados',
    }),
  horasExtra: z.number().int().min(0).default(0),
  /**
   * Cómo se cobra cada hora extra de ESTE evento (Fernando, 16-oct-2026): en %
   * de la renta ya descontada (0..100) o en monto fijo por hora, con IVA. Uno u
   * otro; sin ninguno, el % del catálogo.
   */
  horaExtraPct: z.number().min(0).max(100).optional(),
  horaExtraMonto: montoSchema.optional(),
  /**
   * "Aplicar promoción" por contratar alimentos (21-oct-2026): ya no siempre se
   * descuenta. % de la renta ya descontada, de 0 a `DESCUENTO_ALIMENTOS_MAXIMO`;
   * 0 = sin promoción. Omitido = el % del catálogo (eventos de antes).
   */
  descuentoAlimentosPct: z.number().min(0).max(DESCUENTO_ALIMENTOS_MAXIMO, `La promoción por alimentos es de hasta ${DESCUENTO_ALIMENTOS_MAXIMO}%.`).optional(),
  usaCapilla: z.boolean().default(false),
  /**
   * Lo que se cobra de capilla en ESTE evento, con IVA (30-oct-2026: "siempre
   * poder cobrar variable la capilla"; un viernes se cobraron 30 minutos, un
   * sábado $2,000). Omitido = la regla de siempre: cortesía entre semana y la
   * tarifa del catálogo en sábado.
   */
  capillaMonto: montoNoNegativoSchema.optional(),
  usaDjHoraExtra: z.boolean().default(false),
  // Tipo de evento: necesario para el precio del DJ por hora extra. Opcional en el
  // motor puro; la API/UI siempre lo envían (y lo exigen en su propio esquema).
  eventTypeId: z.string().optional(),
  foodPackageId: z.string().optional(),
  addOns: z
    .array(
      z.object({
        addOnId: z.string(),
        cantidad: z.number().int().positive().default(1),
      }),
    )
    .default([])
    .refine((arr) => new Set(arr.map((a) => a.addOnId)).size === arr.length, {
      message: 'addOnId no debe repetirse',
    }),
  /** Servicios sueltos de ESTE evento (ver `quoteExtraSchema`). */
  extras: z.array(quoteExtraSchema).default([]),
  /**
   * Ajuste de la renta en por ciento: positivo BAJA (descuento, hasta 100) y
   * negativo SUBE (hasta `AUMENTO_PCT_MAXIMO`; "Ajuste en precio / promoción",
   * 21-oct-2026). Pega SOLO sobre la renta:
   * CAMBIA EL PRECIO de la renta, y lo que se deriva de ese precio —las horas
   * extra y el descuento del 5% por alimentos— se calcula sobre el precio ya
   * descontado. La capilla NO se descuenta nunca. Alimentos y servicios se cobran
   * completos. Con 100% la renta queda en cero (más la capilla si la hay).
   */
  descuentoPct: z
    .number()
    .min(-AUMENTO_PCT_MAXIMO, `El ajuste sube la renta hasta ${AUMENTO_PCT_MAXIMO}%.`)
    .max(100)
    .optional(),
  /**
   * El mismo descuento, en MONTO FIJO con IVA (hasta dos decimales): "$5,000 de
   * descuento". Es uno u otro: porcentaje o monto (el dueño, 5-oct-2026). Como
   * el porcentaje: positivo baja (nunca más que la renta de los salones) y
   * negativo sube.
   */
  descuentoMonto: z
    .number()
    .refine((n) => n !== 0 && tieneCentavosValidos(n), 'El ajuste es un monto distinto de cero, con hasta dos decimales.')
    .optional(),
  /** Motivo del descuento. Obligatorio si hay descuento: sin él no es auditable. */
  descuentoMotivo: z.string().min(1).max(300).optional(),
  /**
   * El descuento es una **promoción** y no una cortesía familiar. Funciona igual
   * —el mismo porcentaje, solo sobre la renta del local— pero no marca el evento
   * en verde y el renglón dice "Descuento / promoción" (decisión del dueño).
   */
  esPromocion: z.boolean().optional(),
});

/**
 * "Si hay descuento, tiene que haber motivo": un descuento de cientos de miles
 * sin explicación es un problema de auditoría, no un campo opcional.
 *
 * Va como refinamiento suelto y NO pegado a `quoteSelectionSchema` porque la API
 * lo extiende con `.extend()`, y `.refine()` devuelve un ZodEffects que ya no
 * tiene ese método. Los esquemas de crear/editar lo aplican al final.
 */
export const motivoObligatorio = {
  check: (d: { descuentoPct?: number | null; descuentoMonto?: number | null; descuentoMotivo?: string | null }): boolean =>
    !((d.descuentoPct != null && d.descuentoPct !== 0) || (d.descuentoMonto != null && d.descuentoMonto !== 0)) ||
    Boolean(d.descuentoMotivo?.trim()),
  opts: { message: 'Un descuento requiere motivo', path: ['descuentoMotivo'] },
};

/**
 * Un evento lleva al menos un salón, o es de solo capilla (sin salón y con la
 * capilla marcada). Suelto por la misma razón que `motivoObligatorio`.
 */
export const conEspacioOCapilla = {
  check: (d: { spaceIds: string[]; usaCapilla?: boolean }): boolean => d.spaceIds.length > 0 || Boolean(d.usaCapilla),
  opts: { message: 'Elige al menos un espacio, o la capilla sola.', path: ['spaceIds'] },
};

/** Cupo de la capilla cuando se renta sola. */
export const CUPO_CAPILLA = 170;

/** Un descuento es en porcentaje O en monto fijo, nunca los dos. */
/** La hora extra es en porcentaje o en monto fijo, no los dos. */
export const unModoHoraExtra = {
  check: (d: { horaExtraPct?: number | null; horaExtraMonto?: number | null }): boolean =>
    !(d.horaExtraPct != null && d.horaExtraMonto != null),
  opts: { message: 'La hora extra es en porcentaje o en monto fijo, no los dos.', path: ['horaExtraMonto'] },
};

export const unSoloDescuento = {
  check: (d: { descuentoPct?: number | null; descuentoMonto?: number | null }): boolean =>
    !(d.descuentoPct != null && d.descuentoPct !== 0 && d.descuentoMonto != null && d.descuentoMonto !== 0),
  opts: { message: 'El descuento es en porcentaje o en monto fijo, no los dos.', path: ['descuentoMonto'] },
};

/** Tipo derivado del esquema (salida post-parse): fuente única de verdad. */
export type QuoteSelection = z.infer<typeof quoteSelectionSchema>;
