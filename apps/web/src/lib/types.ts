import type { ColumnaRenta } from '@hsa/shared';
import type { ProductoInfo } from '@hsa/shared';
import type { TipoProfesional } from '@hsa/shared';
import type { QuoteBreakdown, Catalog as EngineCatalog } from '@hsa/shared';

export type { QuoteBreakdown, EngineCatalog };

export interface SessionUser {
  id: string;
  nombre: string;
  email: string;
  role: 'ventas' | 'admin';
  /** Puede entrar al panel de Facturación (26-nov-2026). */
  accesoFacturacion?: boolean;
}

export interface SpacePaymentRule {
  anticipo: number;
  complementoPct: number;
  liquidarDiasAntes: number;
}

export interface Space {
  id: string;
  nombre: string;
  capacidadMax: number | null;
  activo: boolean;
  paymentRule?: SpacePaymentRule | null;
}

export interface FoodPackageBracket {
  min: number;
  max: number | null;
  pricePerPerson: number;
}

export interface FoodPackage {
  id: string;
  nombre: string;
  ivaIncluido: boolean;
  incluye: string | null;
  brackets: FoodPackageBracket[];
}

export interface EventType {
  id: string;
  nombre: string;
  slug: string;
  foodPackages: FoodPackage[];
}

export interface AddOn {
  id: string;
  nombre: string;
  /** Para agruparlos al cotizar; la pone el admin. `null` = sin categoría. */
  categoria?: string | null;
  kind: 'fijo' | 'porPersona' | 'porUnidad';
  price: number;
  activo: boolean;
  /** Cuántas cotizaciones de su catálogo lo llevan (para ofrecer primero los más usados). */
  usos?: number;
  /** Quién da el servicio y qué % del precio sin IVA gana la hacienda. Solo en Admin. */
  proveedorId?: string | null;
  comisionPct?: number | null;
  /** Quién se lo cobra al cliente: el proveedor directo o la hacienda. */
  cobra?: 'proveedor' | 'hacienda';
}

/** Proveedor de servicios del catálogo (global, no por catálogo). */
export interface Proveedor {
  id: string;
  nombre: string;
  telefono: string | null;
  activo: boolean;
  _count?: { servicios: number };
  /** La ficha del apartado "Proveedores" (11-nov-2026). */
  giro?: string | null;
  contacto?: string | null;
  correo?: string | null;
  razonSocial?: string | null;
  rfc?: string | null;
  notas?: string | null;
}

/** Lo que vende un proveedor y lo que le paga a la hacienda (% o monto, uno u otro). */
export interface ProductoProveedor {
  id: string;
  proveedorId: string;
  nombre: string;
  /** Sugerido, con IVA. */
  precio: number | null;
  comisionPct: number | null;
  comisionMonto: number | null;
  activo: boolean;
}

/** Un proveedor como lo lista el apartado "Proveedores": ficha, productos y servicios del catálogo. */
export interface ProveedorConProductos extends Proveedor {
  productos: ProductoProveedor[];
  serviciosCatalogo: { id: string; nombre: string; price: number; kind: string; comisionPct: number | null; activo: boolean; catalogo: string }[];
}

export interface Catalog {
  engine: EngineCatalog;
  spaces: Space[];
  eventTypes: EventType[];
  addOns: AddOn[];
}

export interface User {
  id: string;
  nombre: string;
  email: string;
  role: 'ventas' | 'admin';
  activo: boolean;
  /** Puede entrar al panel de Facturación (permiso aparte del rol). */
  accesoFacturacion: boolean;
  createdAt: string;
}

// Los parámetros de precio ya no son un singleton global: son los del CATÁLOGO
// ACTIVO (PriceList). `nombre` va aquí para que la pantalla diga cuál está
// editando — cambiarlos afecta lo que se cotice de aquí en adelante, nunca lo ya
// cotizado, porque cada cotización recalcula contra el catálogo que fijó.
/**
 * Un catálogo versionado tal como lo lista `GET /api/admin/price-lists`: el
 * año completo de precios (renta, servicios, alimentos) más sus parámetros.
 *
 * Los conteos vienen aplanados desde el `_count` de Prisma. `cotizaciones` es
 * el dato que dice si un catálogo se puede tocar sin represiar a nadie.
 */
export interface PriceList {
  id: string;
  nombre: string;
  anio: number;
  vigencia: string | null;
  activa: boolean;
  createdAt: string;
  ivaRate: number;
  extraHourRate: number;
  foodDiscountRate: number;
  capillaSabado: number;
  cotizaciones: number;
  renta: number;
  servicios: number;
  paquetes: number;
  /**
   * Precio del DJ por hora extra, por tipo de evento. Un tipo que no lo ofrece
   * simplemente NO viene en la lista (hoy: graduación, renta y team building).
   */
  dj: { eventTypeId: string; eventType: string; price: number }[];
}

/**
 * Un renglón de la matriz de renta, tal como lo devuelve
 * `GET /api/admin/price-lists/:id/contenido`.
 *
 * `id` es el de `RentalPrice` y es lo único con lo que se puede hacer
 * `PATCH …/rentas`. `min`/`max` van de solo lectura: los rangos de invitados no
 * se agregan ni se quitan —un hueco hace que el motor lance "no tiene rango de
 * renta para N invitados" meses después—, solo se editan los cuatro precios.
 */
export interface TablaRentaCatalogo {
  clave: string;
  nombre: string;
  eventTypeIds: string[];
}

export interface RentaRenglon {
  id: string;
  spaceId: string;
  espacio: string;
  /** La clave de su tabla de renta (`dia`, `plano` o una creada después). */
  tipo: string;
  min: number;
  max: number | null;
  /** Pesos por clave de columna; ausente o `null` = sin precio en esa columna. */
  precios: Record<string, number | null>;
}

export interface PaqueteCatalogo {
  id: string;
  nombre: string;
  eventTypeId: string;
  ivaIncluido: boolean;
  incluye: string | null;
  /** Comisión de la agencia por el paquete, % del subtotal sin IVA. */
  comisionPct?: number | null;
  brackets: FoodPackageBracket[];
}

/** Todo lo editable de un catálogo, con ids. Solo admin. */
export interface CatalogoContenido {
  priceList: {
    id: string;
    nombre: string;
    anio: number;
    activa: boolean;
    ivaRate: number;
    extraHourRate: number;
    foodDiscountRate: number;
    capillaSabado: number;
    /** Personas extra antes de brincar de nivel (0 = nunca). */
    toleranciaExtras: number;
  };
  renta: RentaRenglon[];
  /** Las columnas de la tabla de renta y su regla (días y meses). */
  columnasRenta: ColumnaRenta[];
  /** Las hojas de renta y a qué tipos de evento se le cobra con cada una. */
  tablasRenta: TablaRentaCatalogo[];
  /** Todos los salones, para agregar uno a la tabla. */
  espacios: { id: string; nombre: string; activo: boolean }[];
  servicios: AddOn[];
  paquetes: PaqueteCatalogo[];
  /** Un renglón por tipo de evento que SÍ ofrece DJ por hora extra. */
  dj: { eventTypeId: string; price: number }[];
  eventTypes: { id: string; nombre: string; slug: string }[];
}

/**
 * Cuántas cotizaciones puede represiar editar un catálogo, por estatus.
 *
 * No es una advertencia de que algo vaya a cambiar solo: los totales guardados
 * quedan congelados. Mide el riesgo de que alguien REEDITE una de ellas después,
 * que es cuando se recalcula contra el catálogo.
 */
export interface ImpactoCatalogo {
  priceListId: string;
  nombre: string;
  total: number;
  /** `formalizada` + `complementada` + `liquidada`: las que ya tienen dinero encima. */
  comprometidas: number;
  porEstatus: Partial<Record<QuoteStatus, number>>;
}

/** Un renglón de la bitácora del catálogo. */
export interface CambioCatalogo {
  id: string;
  tipo: 'renta' | 'servicio' | 'paquete' | 'dj' | 'parametros' | 'periodo';
  descripcion: string;
  /** Cuántas cotizaciones había casadas al catálogo AL MOMENTO del cambio. */
  cotizacionesEnRiesgo: number;
  createdAt: string;
  actor?: { id: string; nombre: string } | null;
  meta?: { impacto?: { total: number; comprometidas: number } } | null;
}

export interface Client {
  id: string;
  nombre: string;
  /** Persona o empresa; `null` en los de antes de preguntarlo. */
  tipo?: 'persona' | 'empresa' | null;
  telefono: string | null;
  correo: string | null;
  empresa: string | null;
  numeroReferencia?: number;
  rfc?: string | null;
  razonSocial?: string | null;
  regimenFiscal?: string | null;
  cpFiscal?: string | null;
  usoCfdi?: string | null;
  correoFacturacion?: string | null;
}

/**
 * Los cuatro estatus vivos. `enviada`, `aceptada` y `vencida` se retiraron el
 * 13-ago-2026 (punto 8). Debe seguir a `QUOTE_STATUSES` de la API.
 */
export const QUOTE_STATUSES = ['borrador', 'formalizada', 'complementada', 'liquidada'] as const;
/**
 * Más los dos que sueltan la fecha: `standby` (sin fecha) y `cancelada`. No se
 * eligen en el selector de estatus: tienen sus propios botones en el evento.
 */
export type QuoteStatus = (typeof QUOTE_STATUSES)[number] | 'standby' | 'cancelada';

/**
 * Servicio suelto de UN evento, fuera del catálogo. Ej.: el proveedor de comida
 * cobra $200 más por persona por cambio de menú, solo para este evento. El monto
 * SIEMPRE trae IVA incluido: lo teclado es lo final.
 */
export interface QuoteExtraInput {
  nombre: string;
  kind: 'fijo' | 'porPersona' | 'porUnidad';
  monto: number;
  cantidad: number;
  /** Quién da el servicio y cuánto le paga a la hacienda (% o monto, uno u otro). */
  proveedor?: string | null;
  /** Escogidos de "Proveedores". */
  proveedorId?: string | null;
  productoProveedorId?: string | null;
  comisionPct?: number | null;
  comisionMonto?: number | null;
}

/** Lo que pone el banquetero en un evento suyo. No entra al precio ni al total. */
export interface ServicioBanqueteroInput {
  nombre: string;
  cantidad: number;
  /** Lo que cobra el banquetero por eso (pesos, total). `null` = no se sabe. */
  monto: number | null;
}

export interface Quote {
  id: string;
  /** "Cerrar evento": cuándo y quién. Cerrado, nada cambia hasta reabrirlo. */
  cerradoAt?: string | null;
  cerradoBy?: { nombre: string } | null;
  /** El id del evento en el BI si vino de allá: tiene PRECIO PACTADO, no se recotiza. */
  importadoBI?: string | null;
  /** Precio pactado: no se recotiza (importado del BI o apartado con renta acordada). */
  precioPactado?: boolean;
  /** Cuándo se contrató, para los importados (se vendieron antes del sistema). */
  contratadoEl?: string | null;
  clientId: string;
  client?: Client;
  eventTypeId: string;
  eventType?: { id: string; nombre: string; slug: string };
  /**
   * Catálogo al que la cotización está casada. Manda al recalcular: reeditar una
   * de 2027 usa precios de 2027 aunque el catálogo activo ya sea 2028.
   */
  priceListId: string;
  priceList?: { id: string; nombre: string; anio: number } | null;
  fechaEvento: string;
  invitados: number;
  spaceIds: string[];
  horasExtra: number;
  usaCapilla?: boolean;
  capillaHorario?: string | null;
  /** Lo que se cobra de capilla en este evento; `null` = la regla del día. */
  capillaMonto?: number | null;
  esCortesia?: boolean;
  /** Descuento / promoción sobre la renta (como la cortesía, sin color en la agenda). */
  esPromocion?: boolean;
  usaDjHoraExtra?: boolean;
  requiereFactura?: boolean;
  /** El banquetero que compró el evento. Con banquetero, ÉL es el cliente de la
   *  hacienda: firma él y se le factura a él. */
  banqueteroId?: string | null;
  banquetero?: { id: string; nombre: string; telefono: string | null } | null;
  /** La agencia que paga la comisión del paquete (BI #4); aparte del banquetero-cliente. */
  agencia?: { id: string; nombre: string } | null;
  /** El cliente FINAL. Dato operativo: va en la hoja operativa, NO en el contrato. */
  festejado?: string | null;
  festejadoTelefono?: string | null;
  horasEvento?: number | null;
  horarioCivil?: string | null;
  horaInicio?: string | null;
  horaTermino?: string | null;
  operativa?: HojaOperativa | null;
  foodPackageId: string | null;
  addOns?: { addOnId: string; cantidad: number }[];
  /** Servicios sueltos de ESTE evento, fuera del catálogo (monto con IVA incluido). */
  extras?: QuoteExtraInput[];
  /** Lo que pone el banquetero (informativo; no entra al total). */
  serviciosBanquetero?: ServicioBanqueteroInput[];
  /** Descuento de cortesía, en % sobre la renta. `null` = sin descuento. */
  descuentoPct?: number | null;
  /** El mismo descuento en monto fijo (pesos con IVA). Uno u otro. */
  descuentoMonto?: number | null;
  /** Hora extra de este evento: % de la renta o monto fijo por hora. Sin ninguno, el del catálogo. */
  horaExtraPct?: number | null;
  horaExtraMonto?: number | null;
  descuentoAlimentosPct?: number | null;
  descuentoMotivo?: string | null;
  breakdown: QuoteBreakdown;
  total: number;
  rentaTotal: number;
  status: QuoteStatus;
  /** **El folio** (`27SEP-0184`): la llave interna, que no cambia nunca. Va en
   *  segundo plano, al lado del código. */
  folio: string;
  /** **El código** (`04SEP26-HLANGRUEN-CUPULA`): el identificador principal. Se
   *  recalcula si cambia la fecha, el salón o el cliente, y cada código que tuvo
   *  queda en su historial (`CodigoEvento`). */
  etiqueta?: string | null;
  /** Los códigos que tuvo y ya no tiene (solo en la lista, para el buscador). */
  codigosAnteriores?: string[];
  /** El estatus al que vuelve si sale de standby o se reactiva. */
  statusPrevio?: QuoteStatus | null;
  standbyDesde?: string | null;
  standbyMotivo?: string | null;
  canceladaAt?: string | null;
  cancelacionMotivo?: string | null;
  publicToken: string;
  createdAt: string;
  deletedAt?: string | null;
  createdBy?: { id: string; nombre: string } | null;
  desfase?: boolean;
}

export type PaymentConcept = 'anticipo' | 'complemento' | 'aCuenta' | 'finiquito';

/**
 * Debe seguir al enum `PaymentMethod` de Prisma. `tarjeta` es de los pagos de
 * antes de separar débito y crédito; `mixto`, de un pago dividido (ver `formas`).
 */
export type PaymentMethod = import('@hsa/shared').MetodoPago;
/** Una parte de un pago dividido. */
export type PartePago = import('@hsa/shared').PartePago;

export interface Payment {
  id: string;
  /** Serie I. Los pagos que salen de un mismo depósito comparten el suyo. */
  folio: number;
  /** Su letra dentro del depósito repartido (`I 5340-B`); `null` = pago directo. */
  folioLetra?: string | null;
  /** El depósito del banquetero del que salió (se corrige desde su cuenta). */
  pagoBanqueteroId?: string | null;
  monto: number;
  metodo: PaymentMethod;
  /** Las partes si vino dividido; `null` en los pagos de antes de la división. */
  formas: PartePago[] | null;
  /**
   * `evento` = abona a la renta; `cargos` = a la cuenta del punto de venta;
   * `banquete` = al banquete (alimentos y servicios), que cobra la hacienda aparte.
   */
  destino: 'evento' | 'cargos' | 'banquete';
  /**
   * El concepto EFECTIVO: se deduce de dónde deja el acumulado contra los hitos
   * del plan, no de lo que se teclea. Se reclasifica cuando cambia el acumulado
   * (registrar o anular un pago mueve a los posteriores).
   */
  concepto: PaymentConcept;
  /** Lo que alguien capturó a mano para discrepar. `null` = nadie discrepó. */
  conceptoManual?: PaymentConcept | null;
  fecha: string;
  referencia: string | null;
  /** Lo que ayuda a entender el pago. Internas: el cliente no las ve. */
  notas?: string | null;
  comprobanteKey: string | null;
  anuladoAt: string | null;
  motivoAnulacion: string | null;
  // Candado de facturación: el servidor lo calcula al vuelo con el calendario.
  facturable?: boolean;
  motivoFactura?: string | null;
  facturadoAt?: string | null;
  /** Folio fiscal del CFDI, si se capturó al sellar el pago. */
  facturaUuid?: string | null;
  /** "A-123": serie y folio de la factura, del espejo del PAC. `null` mientras no se conoce. */
  facturaNumero?: string | null;
  /** El PAC dice que se canceló. `null` mientras no se conoce. */
  facturaCancelada?: boolean | null;
  desbloqueoAt?: string | null;
}

export interface HojaOperativa {
  nombreFestejado?: string;
  relacionCliente?: string;
  horaMisa?: string;
  capilla?: boolean;
  fotografia?: boolean;
  banquetero?: string;
  banqueteroPaqHsa?: boolean;
  estrado?: string;
  pista?: string;
  personalHsa?: string;
  personalHsaRows?: PersonalHsaRow[];
  personalSeguridadHora?: string;
  personalSeguridadElementos?: number;
  limpiezaNocturna?: boolean;
  habitacion?: string;
  seQuedaEquipo?: string;
  maniobras?: boolean;
  anotaciones?: string;
}

/** Un renglón del complemento: `pct × rentaBase == monto`, exacto. */
export interface ComplementoPorEspacio {
  spaceId: string;
  rentaBase: number;
  pct: number;
  monto: number;
}

export interface Milestone {
  key: 'apartar' | 'complemento' | 'finiquito';
  label: string;
  objetivo: number;
  cubierto: number;
  restante: number;
  completo: boolean;
  venceISO: string | null;
  /** Solo el complemento: qué aporta cada salón. */
  desglose?: ComplementoPorEspacio[];
}

export interface EstadoCuenta {
  total: number;
  pagado: number;
  saldo: number;
  plan: Milestone[] | null;
  planPendiente: boolean;
  sugerido: 'formalizada' | 'complementada' | 'liquidada' | null;
  desfase: boolean;
  pagos?: unknown[];
}

export interface ActivityEntry {
  id: string;
  // Debe seguir a `LogTipo` de `apps/api/src/quotes/activityLog.ts`. La bitácora
  // se pinta con `descripcion`, así que un valor de más no rompe la pantalla,
  // pero un tipo desalineado sí engaña a quien filtre por él.
  tipo:
    | 'creada'
    | 'estatus'
    | 'pago'
    | 'pagoAnulado'
    | 'edicion'
    | 'eliminada'
    | 'restaurada'
    | 'factura'
    | 'fiscal'
    | 'catalogo'
    | 'cargo'
    | 'cargoAnulado';
  descripcion: string;
  createdAt: string;
  actor?: { nombre: string } | null;
}

export interface QuoteDetail {
  quote: Quote;
  estadoCuenta: EstadoCuenta;
  payments: Payment[];
  /** `editable: false` cuando ya se emitió una factura con estos datos. */
  fiscalEditable?: { editable: boolean; motivo: string | null };
  activityLog: ActivityEntry[];
  /** La cuenta del punto de venta: lo cargado después de contratar. */
  cuenta: CuentaEvento;
  /** La cuenta del banquete: alimentos y servicios del contrato que cobra la hacienda. */
  banquete: CuentaBanquete;
  productosPuntoDeVenta: ProductoPuntoDeVenta[];
  devoluciones: Devolucion[];
  /** Todos los códigos que ha tenido, del primero al vigente. */
  codigos?: CodigoHistorial[];
  /** Si está cancelado: lo acordado, lo devuelto y lo que falta devolver. */
  cancelacion?: ResumenCancelacion | null;
  /** El paquete de alimentos: del catálogo o puesto desde el BI en un importado. */
  paquete?: PaqueteDelEvento | null;
}

export interface PaqueteDelEvento {
  clave: string;
  nombre: string;
  comisionMonto: number | null;
  origen: 'catalogo' | 'pactado';
  /** La comisión de HSA (21-oct-2026): de la agencia o cliente, o del evento. */
  comision?: { pct: number; fuente: 'cliente' | 'evento'; de: string | null; monto: number | null };
}

export interface ResumenCancelacion {
  fecha: string;
  motivo: string | null;
  porcentaje: number;
  pagado: number;
  devolver: number;
  retenido: number;
  devuelto: number;
  pendiente: number;
}

/** Un evento en standby, para la lista "Sin fecha". */
export interface EventoSinFecha {
  quoteId: string;
  codigo: string | null;
  folio: string;
  cliente: string;
  eventoNombre: string;
  /** La fecha que tenía antes de quedarse sin fecha. */
  fechaQueTenia: string;
  spaceIds: string[];
  standbyDesde: string | null;
  motivo: string | null;
  statusPrevio: QuoteStatus | null;
}

/** Un código que tuvo el evento, y por qué cambió. */
export interface CodigoHistorial {
  codigo: string;
  /** `alta`, `fecha`, `espacio`, `cliente` o `repetido`. */
  motivos: string[];
  fechaEvento: string;
  /** Desde cuándo lo tiene (ISO). */
  desde: string;
  actor: string | null;
}

/** Dinero que la hacienda devolvió: a un cliente o a un banquetero. No lleva folio I. */
export interface Devolucion {
  id: string;
  quoteId: string | null;
  destino: 'evento' | 'cargos' | null;
  banqueteroId: string | null;
  pagoBanqueteroId: string | null;
  pagoBanquetero?: { id: string; folio: number | null } | null;
  monto: number;
  metodo: PaymentMethod;
  formas: PartePago[] | null;
  fecha: string;
  motivo: string;
  referencia: string | null;
  notaCreditoUuid: string | null;
  registradoBy?: { nombre: string } | null;
  anuladoAt: string | null;
  motivoAnulacion: string | null;
}

/** Un renglón de la cuenta del evento en el punto de venta. */
export interface CargoEvento {
  id: string;
  producto: import('@hsa/shared').ProductoCargo;
  descripcion: string;
  cantidad: number;
  precioUnitario: number;
  total: number;
  /** Si sube el valor del evento. Se guarda al registrarlo: los de antes del 30-oct-2026 siguen la regla de entonces. */
  sumaAlContrato: boolean;
  fecha: string;
  registradoBy?: { nombre: string } | null;
  anuladoAt: string | null;
  motivoAnulacion: string | null;
  /** Un servicio vendido aquí (el grupo musical): quién lo da y lo que le paga a la hacienda. */
  proveedor?: string | null;
  proveedorId?: string | null;
  productoProveedorId?: string | null;
  comisionPct?: number | null;
  comisionMonto?: number | null;
}

/** La cuenta del evento: sus cargos, sus cobros y el saldo. No toca el valor del evento. */
/** El banquete: el total es el bloque "Alimentos y otros servicios" del contrato. */
export interface CuentaBanquete {
  total: number;
  pagado: number;
  saldo: number;
  pagos: Payment[];
}

export interface CuentaEvento {
  cargos: CargoEvento[];
  pagos: Payment[];
  total: number;
  pagado: number;
  saldo: number;
}

/** Lo que ofrece el punto de venta de un evento, con su precio sugerido. */
export interface ProductoPuntoDeVenta extends ProductoInfo {
  /** `null` = no tiene tarifa, se teclea. */
  precioSugerido: number | null;
}

export type AvailabilityLevel = 'libre' | 'cotizaciones' | 'bloqueada';

/**
 * Un apartado de banquetero que bloquea el espacio.
 *
 * Viene en su propia lista y NO dentro de `quotes` porque no es una cotización:
 * no tiene cliente, ni total, ni estatus. Sin mirarla, un espacio bloqueado solo
 * por un apartado se pinta como "comprometido" sin poder decir por quién.
 */
export interface ApartadoBloqueo {
  apartadoId: string;
  banquetero: string;
  venceISO: string;
  /** Lo juntado en esa fecha. */
  abonado: number;
}

export interface SpaceAvailability {
  spaceId: string;
  nombre: string;
  level: AvailabilityLevel;
  counts: {
    cotizaciones: number;
    formalizadas: number;
    complementadas: number;
    liquidadas: number;
    apartados: number;
  };
  quotes: { id: string; cliente: string; status: string }[];
  apartados: ApartadoBloqueo[];
}

export interface CapillaEvento {
  quoteId: string;
  cliente: string;
  horario: string | null;
}

export interface Banquetero {
  id: string;
  nombre: string;
  /** B, BG, A o WP (reunión del 15-oct-2026). */
  tipo?: TipoProfesional;
  telefono?: string | null;
  correo?: string | null;
  /** Comisión de HSA por el paquete de alimentos de sus eventos (nace en 10%). */
  comisionPct?: number;
  activo: boolean;
  createdAt?: string;
}

// --- Cuenta corriente del banquetero (Plan H) ---

/**
 * Un pago por evento que salió de un depósito. Es un `Payment` de verdad, con su
 * folio de recibo: por eso el estado de cuenta, los hitos del plan y el candado
 * de facturación siguen funcionando sin enterarse del depósito madre.
 */
export interface AsignacionDeposito {
  id: string;
  quoteId: string;
  monto: number;
  folio: number;
  /** Su letra dentro del depósito: A, B, C… */
  folioLetra?: string | null;
  fecha: string;
  concepto: PaymentConcept;
  anuladoAt: string | null;
  motivoAnulacion: string | null;
  quote: { id: string; folio: string; etiqueta: string | null; client: { nombre: string } | null } | null;
}

/** Un depósito del banquetero, con su reparto y lo que sigue sin destino. */
export interface DepositoBanquetero {
  id: string;
  banqueteroId: string;
  /** Serie I. `null` = depósito de antes del folio. */
  folio: number | null;
  monto: number;
  metodo: PaymentMethod;
  formas: PartePago[] | null;
  /** Cuándo se RECIBIÓ. Es la fecha que heredan los pagos de sus asignaciones. */
  fecha: string;
  referencia: string | null;
  /** Lo que ayuda a entender este dinero. Internas. */
  notas?: string | null;
  comprobanteKey: string | null;
  comprobanteMime: string | null;
  anuladoAt: string | null;
  motivoAnulacion: string | null;
  createdAt: string;
  asignaciones: AsignacionDeposito[];
  /** `monto − Σ asignaciones vivas`. Dinero de la hacienda sin destino. */
  saldoSinAsignar: number;
}

/** Una fecha apartada sin precio, tal como la devuelve la API con sus derivados. */
/**
 * Una entrada de dinero sobre una fecha apartada.
 *
 * Un apartado no tiene precio —2029 no tiene catálogo, ni PAX, ni tipo de
 * evento— así que esto no abona a una deuda: junta dinero a favor de esa fecha.
 * Al convertirla, cada abono se vuelve un pago con SU fecha de recepción.
 */
export interface AbonoApartado {
  id: string;
  /** Serie I; si salió de un depósito, el del depósito. `null` = de antes del folio. */
  folio: number | null;
  folioLetra?: string | null;
  monto: number;
  metodo: PaymentMethod;
  formas: PartePago[] | null;
  /** Cuándo se RECIBIÓ el dinero. */
  fecha: string;
  referencia: string | null;
  /** Lo que ayuda a entender este dinero. Internas. */
  notas?: string | null;
  comprobanteKey: string | null;
  /** Si salió del saldo del banquetero, de qué depósito. */
  pagoBanqueteroId: string | null;
  /** El pago que nació de él al convertir. `null` = todavía es abono. */
  paymentId: string | null;
  registradoBy?: { nombre: string } | null;
  anuladoAt: string | null;
  motivoAnulacion: string | null;
  createdAt: string;
}

export interface ApartadoFecha {
  id: string;
  /** Quién apartó: un banquetero O un cliente directo (uno de los dos). */
  banqueteroId: string | null;
  clientId: string | null;
  /** El precio que ya se pactó por la fecha, si lo hay. */
  precioAcordado: number | null;
  eventTypeId: string | null;
  /** El idBI si vino del BI. */
  importadoBI: string | null;
  /** La fecha apartada lleva capilla (marca; prellena la conversión). */
  usaCapilla?: boolean;
  fechaEvento: string;
  spaceIds: string[];
  priceListId: string | null;
  /** Lo que lleva juntado esta fecha, sumando sus abonos vivos. NO es un saldo
   *  pendiente: un apartado no tiene precio contra el cual restar. */
  abonado: number;
  abonos: AbonoApartado[];
  vence: string;
  nota: string | null;
  quoteId: string | null;
  canceladoAt: string | null;
  motivoCancelacion: string | null;
  createdAt: string;
  banquetero?: { id: string; nombre: string; telefono: string | null } | null;
  client?: { id: string; nombre: string; tipo?: 'persona' | 'empresa' | null; telefono: string | null; correo: string | null } | null;
  eventType?: { id: string; nombre: string } | null;
  priceList?: { id: string; nombre: string; anio: number } | null;
  quote?: { id: string; folio: string; etiqueta: string | null; total: number; status: QuoteStatus } | null;
  /** Sigue bloqueando su fecha: ni cancelado, ni convertido, ni vencido. */
  vivo: boolean;
  /** Se le pasó el vencimiento sin convertirse: ya no bloquea nada. */
  vencido: boolean;
}

export interface EventoBanquetero {
  quoteId: string;
  folio: string | null;
  etiqueta: string | null;
  fechaEventoISO: string;
  status: QuoteStatus;
  cliente: string | null;
  festejado: string | null;
  festejadoTelefono: string | null;
  catalogo: string | null;
  total: number;
  rentaTotal: number;
  pagado: number;
  saldo: number;
  planPendiente: boolean;
}

export interface TotalesBanquetero {
  eventos: number;
  /** Solo de las cotizaciones: un apartado no tiene total. */
  rentaTotal: number;
  pagado: number;
  saldo: number;
  depositado: number;
  saldoSinAsignar: number;
  /**
   * Lo que el banquetero trae a favor: lo sin repartir MÁS lo que le devolvieron
   * las fechas que soltó. Es el número que se le enseña a él.
   */
  saldoAFavor: number;
  /** De ese saldo, lo que venía de fechas apartadas que vencieron o se cancelaron. */
  saldoLiberado: number;
  /** Lo que ya se le devolvió de su saldo a favor. */
  devuelto: number;
  apartadosVivos: number;
  apartadosPorVencer: number;
}

export interface EstadoCuentaBanquetero {
  banquetero: {
    id: string;
    nombre: string;
    tipo?: TipoProfesional;
    telefono: string | null;
    correo: string | null;
    comisionPct?: number;
    activo: boolean;
    publicToken: string;
  };
  eventos: EventoBanquetero[];
  depositos: DepositoBanquetero[];
  apartados: ApartadoFecha[];
  apartadosPorVencer: ApartadoFecha[];
  devoluciones: Devolucion[];
  totales: TotalesBanquetero;
}

/**
 * La proyección del enlace de solo lectura. Es un objeto DISTINTO al interno a
 * propósito: no trae ids, ni llaves de comprobante, ni motivos de anulación, ni
 * quién registró cada movimiento.
 */
export interface EstadoCuentaPublico {
  banquetero: { nombre: string; telefono: string | null };
  eventos: {
    folio: string | null;
  etiqueta: string | null;
    fechaEventoISO: string;
    status: QuoteStatus;
    festejado: string | null;
    total: number;
    rentaTotal: number;
    pagado: number;
    saldo: number;
  }[];
  /*
   * Aquí NO hay depósitos, a propósito.
   * El banquetero ve su saldo a favor, su saldo por cubrir y sus eventos. La
   * lista de depósitos deja ver de un vistazo cuánto factura la hacienda con él
   * al año, y ése es un número de la casa. El servidor tampoco los manda.
   */
  apartados: {
    fechaEventoISO: string;
    spaceIds: string[];
    /** Lo juntado en esa fecha. */
  abonado: number;
    venceISO: string;
    catalogo: string | null;
  }[];
  /** Recortados a mano: del interno solo sale lo que el dueño autorizó publicar. */
  totales: {
    eventos: number;
    /** Dinero suyo que todavía no se aplica a ningún evento. */
    saldoAFavor: number;
    /** Lo que falta por pagar de sus eventos. */
    saldoPorCubrir: number;
    apartadosVivos: number;
  };
}

/**
 * El renglón de `GET /api/banqueteros/resumen`: la cuenta de todos en una
 * consulta. Lo consumen la lista de admin y el tablero, y **no** filtra por
 * pertenencia: el saldo de una contraparte es uno solo.
 */
export interface ResumenBanquetero {
  banqueteroId: string;
  nombre: string;
  tipo?: TipoProfesional;
  telefono: string | null;
  correo: string | null;
  comisionPct?: number;
  activo: boolean;
  publicToken: string;
  eventos: number;
  depositado: number;
  saldoSinAsignar: number;
  apartadosVivos: number;
  apartadosPorVencer: number;
  proximoVencimientoISO: string | null;
}

/** Un apartado vivo sin convertir, con su urgencia ya calculada por el servidor. */
export interface ApartadoPendiente {
  apartadoId: string;
  banqueteroId: string;
  banquetero: string;
  fechaEventoISO: string;
  venceISO: string;
  diasParaVencer: number;
  /** Lo juntado en esa fecha. */
  abonado: number;
  spaceIds: string[];
  catalogo: string | null;
  nota: string | null;
}

export interface VentaBanquetero {
  banqueteroId: string;
  nombre: string;
  eventos: number;
  totalContratos: number;
  totalRenta: number;
  invitados: number;
}

export interface Empleado {
  id: string;
  nombre: string;
  rol?: string | null;
  activo: boolean;
  createdAt?: string;
}

export interface CuadrillaMiembro {
  id: string;
  empleado: { id: string; nombre: string; rol: string | null };
}

export interface Cuadrilla {
  id: string;
  nombre: string;
  activo: boolean;
  miembros: CuadrillaMiembro[];
}

/** Renglón de personal en la hoja operativa. */
export interface PersonalHsaRow {
  nombre: string;
  hora?: string;
  rol?: string;
}

export interface Availability {
  fecha: string;
  spaces: SpaceAvailability[];
  blocked: boolean;
  capillaEventos: CapillaEvento[];
  /** Apartados rápidos en fila ese día: solo avisan. */
  filaEspera?: { total: number; primero: string | null };
}

export interface AgendaEvent {
  quoteId: string;
  /** Evento de otro vendedor: solo se sabe que ocupa el salón (15-oct-2026). */
  ajeno?: boolean;
  /** "Cerrar evento": no se arrastra. */
  cerrado?: boolean;
  cliente: string;
  eventoNombre: string;
  fechaEvento: string;
  spaceIds: string[];
  status: QuoteStatus;
  esCortesia: boolean;
  usaCapilla?: boolean;
}

/**
 * Una fecha apartada, en la agenda.
 *
 * Llega en su PROPIA lista y no dentro de `events`: `AgendaEvent` exige
 * `quoteId` y un apartado no tiene cotización, así que meterlo ahí rompería en
 * runtime el arrastre y el aviso de empalmes. La agenda es quien lo pinta
 * distinto.
 */
export interface AgendaApartado {
  apartadoId: string;
  /** `null` si lo apartó un cliente directo: el chip abre la ficha del apartado. */
  banqueteroId: string | null;
  clienteId: string | null;
  /** Quien apartó, por nombre: el banquetero o el cliente. */
  banquetero: string;
  fechaEvento: string;
  spaceIds: string[];
  venceISO: string;
  /** Lo juntado en esa fecha. */
  abonado: number;
  nota: string | null;
}

export interface AgendaResponse {
  events: AgendaEvent[];
  apartados: AgendaApartado[];
}

/**
 * Cotización viva cuya fecha y espacio ya fueron apartados por otra.
 * Se calcula al vuelo en el servidor: no hay tabla ni "marcar como leído".
 */
export interface Desplazada {
  id: string;
  clienteNombre: string;
  fechaEvento: string;
  spaceIds: string[];
  /** Otro evento comprometido, o un apartado de banquetero (su id y su nombre). */
  bloqueadaPor: { id: string; clienteNombre: string; tipo: 'evento' | 'apartado' };
}

export type Semaforo = 'verde' | 'amarillo' | 'rojo';

export interface FiniquitoFicha {
  venceISO: string;
  pagado: boolean;
  pendiente: boolean;
  restante: number;
  planPendiente: boolean;
}

export interface HojaFicha {
  nombreFestejado: string | null;
  relacionCliente: string | null;
  horaMisa: string | null;
  fotografia: boolean;
  banquetero: string | null;
  banqueteroPaqHsa: boolean;
  estrado: string | null;
  pista: string | null;
  personalHsa: string | null;
  personalSeguridadHora: string | null;
  personalSeguridadElementos: number | null;
  limpiezaNocturna: boolean;
  habitacion: string | null;
  seQuedaEquipo: string | null;
  maniobras: boolean;
  anotaciones: string | null;
}

export interface FichaSemana {
  quoteId: string;
  cliente: string;
  evento: string;
  espacio: string;
  fechaEventoISO: string;
  semaforo: Semaforo;
  faltantes: string[];
  invitados: number;
  horasEvento: number | null;
  usaCapilla: boolean;
  capillaHorario: string | null;
  costoHoraExtra: number;
  horaInicio: string | null;
  horaTermino: string | null;
  horarioCivil: string | null;
  hoja: HojaFicha;
  finiquito: FiniquitoFicha;
}

/**
 * Un evento que YA PASÓ y sigue debiendo.
 *
 * Por la regla del negocio —"no hay forma de hacer el evento si no está
 * pagado"— no debería existir ninguno. Si existe, o no se capturó un pago o el
 * evento no se hizo.
 */
export interface EventoPasadoSinLiquidar {
  quoteId: string;
  cliente: string;
  evento: string;
  espacio: string;
  fechaEventoISO: string;
  status: QuoteStatus;
  restante: number;
  diasDesdeEvento: number;
}

export interface DashboardData {
  kpis: { eventosMes: number };
  fichasSemana: FichaSemana[];
  proximaSemana: {
    quoteId: string;
    cliente: string;
    evento: string;
    espacio: string;
    fechaEventoISO: string;
    status: QuoteStatus;
    dia: 'viernes' | 'sabado' | 'domingo';
  }[];
  alertas: {
    quoteId: string;
    cliente: string;
    evento: string;
    fechaEventoISO: string;
    finiquitoISO: string | null;
    restante: number;
    diasVencido: number;
  }[];
  pasadosSinLiquidar: EventoPasadoSinLiquidar[];
  /** La cartera de banqueteros. GLOBAL: no filtrada por pertenencia. */
  banqueteros: {
    totalSinAsignar: number;
    saldos: ResumenBanquetero[];
    apartados: ApartadoPendiente[];
    porVencer: number;
  };
}

// --- Bitácora forense (auditoría a nivel base de datos) ---

/**
 * De dónde salió un cambio.
 *
 * - `persona`: alguien con sesión, desde la aplicación.
 * - `sistema`: nuestro propio código sin persona detrás (migraciones, backfills).
 * - `externo`: **otro cliente de base de datos**. Ésta es la señal que importa.
 */
export type OrigenAuditoria = 'persona' | 'sistema' | 'externo';

/** Un cambio visto por los triggers de Postgres. */
export interface RenglonAuditoria {
  id: string;
  tabla: string;
  operacion: 'INSERT' | 'UPDATE' | 'DELETE' | 'TRUNCATE';
  registroId: string | null;
  actorId: string | null;
  actorNombre: string | null;
  origen: OrigenAuditoria;
  usuarioDb: string;
  aplicacion: string | null;
  direccionIp: string | null;
  createdAt: string;
  /** Campos que cambiaron (solo en UPDATE). */
  campos: string[];
  /** Qué pasó, en español. Lo arma la API; es lo que se lee primero. */
  frase: string;
  /** A cuál registro le pasó: el folio, el nombre, el número de recibo. */
  etiqueta: string | null;
  /** `secundario` es una consecuencia automática, no una acción de nadie. */
  relevancia: 'principal' | 'secundario';
  /** La transacción que lo escribió: es lo que permite juntar un movimiento. */
  txid: string;
}

export interface DetalleAuditoria extends RenglonAuditoria {
  antes: Record<string, unknown> | null;
  despues: Record<string, unknown> | null;
}

export interface PaginaAuditoria {
  filas: RenglonAuditoria[];
  siguienteCursor: string | null;
  /** Cambios de los últimos 30 días que entraron por fuera de la aplicación. */
  externosRecientes: number;
  tablas: string[];
}

// --- Histórico de eventos ---

/** Un pago tal como quedó en la foto. */
export interface PagoFoto {
  folio: number;
  folioLetra?: string | null;
  monto: number;
  metodo: string;
  concepto: string;
  fechaISO: string;
  referencia: string | null;
  registradoPor: string | null;
  facturado: boolean;
  facturaUuid: string | null;
  anulado: boolean;
  motivoAnulacion: string | null;
}

/**
 * Lo que sucedió ese día, resuelto y por NOMBRE.
 *
 * Se lee sola: no depende de los espacios, del catálogo ni del cliente vivos.
 */
export interface FotoEvento {
  tomadaEnISO: string;
  folio: string | null;
  etiqueta: string | null;
  fechaEventoISO: string;
  status: string;
  seRealizo: boolean;
  liquidado: boolean;
  cliente: {
    nombre: string;
    telefono: string | null;
    correo: string | null;
    empresa: string | null;
    referencia: number | null;
    rfc: string | null;
    razonSocial: string | null;
    regimenFiscal: string | null;
    cpFiscal: string | null;
    usoCfdi: string | null;
    correoFacturacion: string | null;
    requiereFactura: boolean;
  };
  banquetero: string | null;
  festejado: string | null;
  festejadoTelefono: string | null;
  vendedor: string | null;
  evento: {
    tipo: string;
    espacios: string[];
    catalogo: string;
    invitados: number;
    horasEvento: number | null;
    horasExtra: number;
    usaCapilla: boolean;
    capillaHorario: string | null;
    esCortesia: boolean;
    esPromocion?: boolean;
    descuentoPct: number | null;
    descuentoMonto?: number;
    descuentoMotivo: string | null;
    usaDjHoraExtra: boolean;
    horaInicio: string | null;
    horaTermino: string | null;
    horarioCivil: string | null;
  };
  desglose: QuoteBreakdown | null;
  /** `saldoRenta`: en esta aplicación el estado de cuenta se calcula sobre la RENTA. */
  totales: { total: number; rentaTotal: number; pagado: number; saldoRenta: number };
  pagos: PagoFoto[];
  /** Solo si el evento tuvo cargos (horas extra, multas…). Fotos viejas no lo traen. */
  cargos?: {
    descripcion: string;
    cantidad: number;
    precioUnitario: number;
    total: number;
    fechaISO: string;
    registradoPor: string | null;
    anulado: boolean;
  }[];
  cuentaCargos?: { total: number; pagado: number; saldo: number };
  operativa: Record<string, unknown> | null;
}

export interface RenglonHistorico {
  id: string;
  quoteId: string;
  version: number;
  versiones: number;
  fechaEventoISO: string;
  folio: string | null;
  etiqueta: string | null;
  cliente: string;
  banquetero: string | null;
  eventoTipo: string;
  espacios: string[];
  total: number;
  pagado: number;
  saldo: number;
  seRealizo: boolean;
  liquidado: boolean;
}

export interface PaginaHistorico {
  filas: RenglonHistorico[];
  total: number;
  hayMas: boolean;
  anios: number[];
}

export interface DetalleHistorico {
  id: string;
  quoteId: string;
  version: number;
  motivo: string;
  tomadaEnISO: string;
  foto: FotoEvento;
  versiones: { id: string; version: number; motivo: string; tomadaEnISO: string }[];
}

// --- "No se puede borrar: lo usan estos contratos" ---

/** Un contrato que impide borrar algo, con lo justo para poder abrirlo. */
export interface ContratoQueUsa {
  id: string;
  folio: string | null;
  etiqueta: string | null;
  cliente: string;
  fechaEventoISO: string;
  status: string;
  /** Está en la papelera: no aparece en ninguna lista, y por eso hay que decirlo. */
  enPapelera: boolean;
}

export interface UsoEnContratos {
  total: number;
  /** Los primeros; `total` dice cuántos son en realidad. */
  muestra: ContratoQueUsa[];
}

/** Un apartado rápido en la fila de un día (Jorge, 15-oct-2026). */
export interface ApartadoRapido {
  id: string;
  nombre: string;
  /** Opcional en el apartado; se exige al convertirlo en evento. */
  telefono: string | null;
  eventType: { id: string; nombre: string };
  /** YYYY-MM-DD */
  fecha: string;
  vence: string;
  diasRestantes: number;
  porVencer: boolean;
  /** Su lugar en la fila del día (1 = primero). */
  posicion: number;
  nota: string | null;
  extensiones: number;
  createdBy: { id: string; nombre: string };
  createdAt: string;
  puedeGestionar: boolean;
}
