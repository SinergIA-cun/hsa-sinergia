import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  tieneCentavosValidos,
  centavos,
  capacidadTotal,
  computeQuote,
  conCargosDelContrato,
  tablaDeRenta,
  AUMENTO_PCT_MAXIMO,
  DESCUENTO_ALIMENTOS_MAXIMO,
  CUPO_CAPILLA,
  conOtrosRecalculados,
  seleccionSoloOtros,
  tieneContacto,
  MENSAJE_SIN_CONTACTO,
  listaParaFecha,
  type PeriodoLista,
  type DatosFiscales,
  type QuoteBreakdown,
  type QuoteLine,
  type TipoCliente,
} from '@hsa/shared';
import { Sparkles, AlertTriangle, CheckCircle2, Ban, UserCheck, X, Plus, Trash2 } from 'lucide-react';
import { FechasLibres } from './FechasLibres.tsx';
import { api } from '../lib/api.ts';
import { formatMXN } from '../lib/money.ts';
import { formatEventDate } from '../lib/date.ts';
import { Button, Card, Field, MoneyInput, TextInput, TimeInput, SelectInput } from './ui.tsx';
import { ClienteCombobox, type ClienteLite } from './ClienteSearch.tsx';
import { BanqueteroPicker, TipoClienteChips, type BanqueteroLite, type ModoVenta } from './banqueteros/BanqueteroPicker.tsx';
import { FacturacionSection } from './FacturacionSection.tsx';
import { SeccionPlegable } from './SeccionPlegable.tsx';
import { BreakdownGrouped } from './BreakdownGrouped.tsx';
import type { Catalog, Availability, SpaceAvailability, QuoteExtraInput, ServicioBanqueteroInput } from '../lib/types.ts';
import { ServiciosBanqueteroCampo } from './ServiciosBanqueteroCampo.tsx';
import { ServiciosSelector } from './ServiciosSelector.tsx';
import { ComisionServicio } from './ComisionServicio.tsx';

const MAX_ESPACIOS = 3; // Hay graduaciones que juntan salones; el tope es 3.

const vacioANull = (v: string | null | undefined): string | null => {
  const s = (v ?? '').trim();
  return s === '' ? null : s;
};

/**
 * Normaliza los datos fiscales para mandarlos: lo vacío viaja como `null`.
 *
 * Los seis campos van SIEMPRE en el payload. Omitir uno dejaría el valor
 * anterior intacto en el cliente, así que borrar un RFC mal capturado no
 * surtiría efecto y la corrección se perdería en silencio.
 */
function fiscalesParaGuardar(d: DatosFiscales): DatosFiscales {
  return {
    rfc: vacioANull(d.rfc),
    razonSocial: vacioANull(d.razonSocial),
    regimenFiscal: vacioANull(d.regimenFiscal),
    cpFiscal: vacioANull(d.cpFiscal),
    usoCfdi: vacioANull(d.usoCfdi),
    correoFacturacion: vacioANull(d.correoFacturacion),
  };
}

export interface QuoteFormInitial {
  nombre: string;
  /** Persona o empresa (cliente directo). `''` = sin elegir todavía. */
  tipoCliente: TipoCliente | '';
  telefono: string;
  correo: string;
  eventTypeId: string;
  fecha: string;
  invitados: number;
  spaceIds: string[];
  foodPackageId: string;
  horasExtra: number;
  /** Cómo se cobra la hora extra en este evento (uno u otro; sin ninguno, el % del catálogo). */
  horaExtraPct: number | null;
  horaExtraMonto: number | null;
  /** Promoción por alimentos (0–5%); `null` = evento de antes: el % del catálogo. */
  descuentoAlimentosPct: number | null;
  usaCapilla: boolean;
  capillaHorario: string;
  /** Lo que se cobra de capilla en este evento; `null` = la regla del día. */
  capillaMonto?: number | null;
  esCortesia: boolean;
  esPromocion: boolean;
  usaDjHoraExtra: boolean;
  addOns: Record<string, number>;
  extras: QuoteExtraInput[];
  /** Lo que pone el banquetero (solo en eventos de banquetero). */
  serviciosBanquetero?: ServicioBanqueteroInput[];
  descuentoPct: number | null;
  descuentoMonto: number | null;
  descuentoMotivo: string;
  requiereFactura: boolean;
  fiscales: DatosFiscales;
  /** El banquetero que compró el evento (`''` = cliente directo). */
  banqueteroId: string;
  /**
   * Su nombre. Hace falta porque `/api/banqueteros` solo devuelve los ACTIVOS: sin
   * él, reeditar un evento cuyo banquetero se dio de baja dejaría el desplegable en
   * blanco y al guardar lo desligaría sin que nadie lo pidiera.
   */
  banqueteroNombre: string;
  festejado: string;
  festejadoTelefono: string;
}

export interface QuotePayload {
  /** El catálogo con el que se cotiza. Solo lo manda la pantalla de nuevo
   *  contrato; al editar, el catálogo ya quedó casado y no viaja. */
  priceListId?: string;
  fecha: string;
  invitados: number;
  spaceIds: string[];
  horasExtra: number;
  horaExtraPct?: number;
  horaExtraMonto?: number;
  descuentoAlimentosPct?: number;
  usaCapilla: boolean;
  capillaHorario?: string | null;
  capillaMonto?: number | null;
  esCortesia: boolean;
  esPromocion: boolean;
  usaDjHoraExtra: boolean;
  foodPackageId?: string;
  addOns: { addOnId: string; cantidad: number }[];
  /** Servicios sueltos de este evento. Se manda la lista COMPLETA: el servidor
   *  reemplaza en bloque, igual que con los add-ons. */
  extras: QuoteExtraInput[];
  /** Lo que pone el banquetero. Lista COMPLETA; vacía sin banquetero. */
  serviciosBanquetero: ServicioBanqueteroInput[];
  /** Descuento sobre la renta: en % o en monto fijo (uno u otro). Se omite si no hay. */
  descuentoPct?: number;
  descuentoMonto?: number;
  descuentoMotivo?: string;
  eventTypeId: string;
  requiereFactura: boolean;
  /** Los datos fiscales viajan dentro del cliente: son suyos, no del evento. */
  client: { nombre: string; telefono?: string; correo?: string } & DatosFiscales;
  /** Si se reutiliza un cliente existente, su id (el backend lo prioriza sobre `client`). */
  clientId?: string;
  /**
   * Los tres campos del desplegable "¿Para quién es este evento?". Viajan SIEMPRE,
   * en `null` cuando es cliente directo: omitirlos dejaría el banquetero anterior
   * pegado a la cotización, y cambiar de banquetero a cliente no surtiría efecto.
   */
  banqueteroId: string | null;
  festejado: string | null;
  festejadoTelefono: string | null;
}

interface Props {
  /**
   * Los catálogos entre los que se puede cotizar. Solo lo manda la pantalla de
   * NUEVO contrato: al editar, el catálogo ya quedó casado y se cambia desde
   * "Mover de catálogo", que avisa del impacto.
   */
  catalogos?: { id: string; nombre: string; anio: number; activa: boolean }[];
  /**
   * Los periodos de fechas ↔ lista que dio de alta la administración. Con
   * ellos la fecha escoge la lista (`listaParaFecha`).
   */
  periodos?: PeriodoLista[];
  /** El catálogo con el que se está cotizando ahora mismo. */
  priceListId?: string;
  /** Pide a la pantalla que cargue otro catálogo. */
  onPriceListChange?: (id: string) => void;

  catalog: Catalog;
  initial?: Partial<QuoteFormInitial>;
  submitLabel: string;
  onSubmit: (payload: QuotePayload) => Promise<void>;
  errorMsg?: string;
  /** Al editar, excluye la propia cotización del chequeo de disponibilidad. */
  excludeQuoteId?: string;
  /**
   * El apartado que se está convirtiendo. Sin esta salida, sus propios espacios
   * se pintarían como APARTADOS —lo están, por él mismo— y parecería que la
   * fecha no se puede usar.
   */
  excludeApartadoId?: string;
  /**
   * Lo que viene de un apartado y no se toca aquí: la fecha, los espacios y el
   * banquetero son lo que se apartó y lo que se pagó. Se muestran, no se editan.
   */
  /**
   * Lo que viene impuesto al convertir un apartado. `cliente`: lo apartó un
   * cliente directo; su nombre no se cambia, solo se le completa el contacto.
   */
  bloqueado?: { fecha?: boolean; espacios?: boolean; banquetero?: boolean; cliente?: boolean };
  /** Habilita el buscador de clientes existentes (solo al crear). */
  enableClientSearch?: boolean;
  /**
   * Candado de facturación del evento. Solo lo manda la edición: una cotización
   * nueva no tiene pagos, así que sus datos fiscales siempre son capturables.
   */
  fiscalEditable?: { editable: boolean; motivo: string | null };
  /** Un admin puede corregir datos fiscales ya congelados por una factura emitida. */
  isAdmin?: boolean;
  /**
   * El desglose GUARDADO de un evento con precio pactado (importado del BI o
   * apartado con renta acordada). Con él, el formulario edita los datos —cliente,
   * tipo de evento, PAX, festejado, facturación— pero no recotiza: el precio es el
   * que se pactó y el servidor no lo toca. Lo que solo mueve el precio (salón,
   * alimentos, servicios) no se enseña; la fecha y el salón van por "Mover
   * evento" y el precio por "Ajustar precio".
   */
  precioPactado?: QuoteBreakdown;
  /**
   * El teléfono es obligatorio (no basta el correo). Al convertir un apartado
   * rápido en evento: en el apartado fue opcional (reunión del 15-oct-2026).
   */
  telefonoObligatorio?: boolean;
  /**
   * Hay que elegir Cliente o Empresa para guardar. Sí al crear y al convertir un
   * apartado; no al editar un evento viejo que nunca lo tuvo: ahí el botón se
   * quedaba apagado sin decir por qué y no se podía cambiar nada (21-oct-2026).
   */
  tipoClienteObligatorio?: boolean;
  /**
   * Los renglones de cargos del punto de venta que suben el contrato, tal como
   * están en el desglose guardado. El motor no los conoce: se suman encima.
   */
  cargosContrato?: QuoteLine[];
  /** Avisa el correo tecleado (aún sin guardar): cambiar el estatus lo necesita. */
  onCorreoChange?: (correo: string) => void;
}

const SIN_CARGOS: QuoteLine[] = [];

export function QuoteForm({
  catalog,
  catalogos,
  priceListId,
  periodos,
  onPriceListChange,
  initial,
  submitLabel,
  onSubmit,
  errorMsg,
  excludeQuoteId,
  excludeApartadoId,
  bloqueado,
  enableClientSearch = false,
  fiscalEditable,
  isAdmin = false,
  precioPactado,
  telefonoObligatorio = false,
  tipoClienteObligatorio = true,
  cargosContrato = SIN_CARGOS,
  onCorreoChange,
}: Props) {
  const [nombre, setNombre] = useState(initial?.nombre ?? '');
  const [tipoCliente, setTipoCliente] = useState<TipoCliente | ''>(initial?.tipoCliente ?? '');
  const [telefono, setTelefono] = useState(initial?.telefono ?? '');
  const [correo, setCorreo] = useState(initial?.correo ?? '');
  // Cliente reutilizado: si viene de una búsqueda, guardamos su id; si el usuario
  // edita cualquier dato del cliente, se "desvincula" y se tratará como nuevo.
  const [pickedClientId, setPickedClientId] = useState<string | undefined>(undefined);
  const [pickedRef, setPickedRef] = useState<number | null>(null);
  const [requiereFactura, setRequiereFactura] = useState(initial?.requiereFactura ?? false);
  const [fiscales, setFiscales] = useState<DatosFiscales>(initial?.fiscales ?? {});

  // ¿Para quién es este evento? Con banquetero, ÉL es el cliente de la hacienda:
  // firma él y se le factura a él (decisión del dueño). El festejado es el cliente
  // FINAL y es dato operativo: va en la hoja operativa y NO en el contrato.
  const [banqueteroId, setBanqueteroId] = useState(initial?.banqueteroId ?? '');
  const [festejado, setFestejado] = useState(initial?.festejado ?? '');
  const [festejadoTelefono, setFestejadoTelefono] = useState(initial?.festejadoTelefono ?? '');
  const esDeBanquetero = banqueteroId !== '';
  const [modoVenta, setModoVenta] = useState<ModoVenta>(esDeBanquetero ? 'banquetero' : 'cliente');
  /** Se está buscando banquetero y todavía no hay ninguno elegido. */
  const buscandoBanquetero = modoVenta === 'banquetero' && !esDeBanquetero;

  const { data: banqData } = useQuery({
    queryKey: ['banqueteros'],
    queryFn: () => api.get<{ banqueteros: BanqueteroLite[] }>('/api/banqueteros'),
  });
  /**
   * Los banqueteros del desplegable: los activos, más el de ESTA cotización si ya
   * se dio de baja. Sin ese añadido el desplegable saldría en blanco y guardar
   * desligaría al banquetero en silencio.
   */
  const banqueteros = useMemo(() => {
    const activos = banqData?.banqueteros ?? [];
    const suyo = initial?.banqueteroId;
    if (!suyo || activos.some((b) => b.id === suyo)) return activos;
    return [{ id: suyo, nombre: `${initial?.banqueteroNombre ?? 'Banquetero'} (inactivo)`, telefono: null }, ...activos];
  }, [banqData, initial?.banqueteroId, initial?.banqueteroNombre]);

  // Un evento de profesional que se guardó sin su correo (antes solo se traían
  // nombre y teléfono): se completa con el de su ficha en cuanto llega la lista.
  // Una sola vez: si luego lo borran a mano, no se vuelve a poner.
  const correoDeFichaPuesto = useRef(false);
  useEffect(() => {
    if (correoDeFichaPuesto.current || !esDeBanquetero || correo.trim() !== '') return;
    const b = banqueteros.find((x) => x.id === banqueteroId);
    if (!b) return;
    correoDeFichaPuesto.current = true;
    if (b.correo) setCorreo(b.correo);
  }, [banqueteros, banqueteroId, esDeBanquetero, correo]);

  useEffect(() => {
    onCorreoChange?.(correo);
  }, [correo, onCorreoChange]);

  function pickCliente(c: ClienteLite) {
    setNombre(c.nombre);
    if (c.tipo) setTipoCliente(c.tipo);
    setTelefono(c.telefono ?? '');
    setCorreo(c.correo ?? '');
    setPickedClientId(c.id);
    setPickedRef(c.numeroReferencia);
    // Los datos fiscales son del cliente: al reutilizarlo no hay que recapturarlos.
    setFiscales({
      rfc: c.rfc,
      razonSocial: c.razonSocial,
      regimenFiscal: c.regimenFiscal,
      cpFiscal: c.cpFiscal,
      usoCfdi: c.usoCfdi,
      correoFacturacion: c.correoFacturacion,
    });
  }
  function desvincular() {
    // El guard no es cosmético: esto corre en CADA tecla del nombre. Sin él, capturar los datos fiscales de un cliente nuevo y luego
    // corregir una letra de su nombre los borraría.
    if (!pickedClientId) return;
    setPickedClientId(undefined);
    setPickedRef(null);
    // Desvincular significa "este es otro cliente": sus datos fiscales se van
    // con él, o acabaríamos guardando el RFC del anterior en el nuevo.
    setFiscales({});
  }
  /**
   * Cambia el desplegable "¿Para quién es este evento?".
   *
   * Con banquetero, sus datos LLENAN los del cliente: es él quien firma y a quien
   * se factura, así que el cliente de la cotización tiene que ser él, no el
   * festejado. Volver a "Cliente" no borra lo capturado —puede ser el mismo dato
   * que ya estaba— pero sí suelta el festejado, que solo aplica a la reventa.
   */
  function elegirBanquetero(id: string) {
    setBanqueteroId(id);
    if (id === '') {
      setFestejado('');
      setFestejadoTelefono('');
      return;
    }
    const b = banqueteros.find((x) => x.id === id);
    if (!b) return;
    setNombre(b.nombre);
    setTelefono(b.telefono ?? '');
    // Su correo también: ahí le llegan su confirmación y sus recibos, y sin él no
    // se formaliza (21-oct-2026: solo se traían nombre y teléfono).
    setCorreo(b.correo ?? '');
    // Es otro cliente: se desvincula del que estuviera elegido para no guardarle
    // los datos fiscales del anterior.
    desvincular();
  }

  const [eventTypeId, setEventTypeId] = useState(initial?.eventTypeId ?? '');
  const [fecha, setFecha] = useState(initial?.fecha ?? '');
  const [invitados, setInvitados] = useState(initial?.invitados ?? 150);
  const [spaceIds, setSpaceIds] = useState<string[]>(initial?.spaceIds ?? []);
  const [foodPackageId, setFoodPackageId] = useState(initial?.foodPackageId ?? '');
  const [horasExtra, setHorasExtra] = useState(initial?.horasExtra ?? 0);
  // Cómo se cobra cada hora extra (Fernando, 16-oct-2026): % de la renta o monto
  // fijo por hora. En %, vacío = el del catálogo; en monto, hay que teclearlo.
  const pctCatalogo = Math.round(catalog.engine.extraHourRate * 10_000) / 100;
  const [horaExtraTipo, setHoraExtraTipo] = useState<'pct' | 'monto'>(initial?.horaExtraMonto != null ? 'monto' : 'pct');
  const [horaExtraValor, setHoraExtraValor] = useState<string>(
    initial?.horaExtraMonto != null
      ? String(initial.horaExtraMonto)
      : initial?.horaExtraPct != null
        ? String(initial.horaExtraPct)
        : '',
  );
  const horaExtra = useMemo((): { horaExtraPct?: number; horaExtraMonto?: number; invalida?: string } => {
    if (horasExtra <= 0) return {};
    const v = horaExtraValor.trim();
    const n = Number(v);
    if (horaExtraTipo === 'pct') {
      if (v === '') return {};
      if (!Number.isFinite(n) || n < 0 || n > 100) return { invalida: 'La hora extra en % va de 0 a 100.' };
      return n === pctCatalogo ? {} : { horaExtraPct: n };
    }
    if (v === '' || !tieneCentavosValidos(n) || n <= 0) return { invalida: 'Escribe cuánto se cobra por hora extra.' };
    return { horaExtraMonto: n };
  }, [horasExtra, horaExtraTipo, horaExtraValor, pctCatalogo]);
  // "Aplicar promoción" por contratar alimentos (21-oct-2026): ya no siempre hay
  // descuento. Un evento de antes (`null`) con alimentos traía el % del catálogo:
  // arranca palomeado con ese %, para que guardar no le cambie el precio.
  const pctAlimentosCatalogo = Math.round(catalog.engine.foodDiscountRate * 10_000) / 100;
  const promoAlimentosInicial =
    initial?.descuentoAlimentosPct != null
      ? initial.descuentoAlimentosPct
      : initial?.foodPackageId
        ? Math.min(pctAlimentosCatalogo, DESCUENTO_ALIMENTOS_MAXIMO)
        : 0;
  const [promoAlimentos, setPromoAlimentos] = useState(promoAlimentosInicial > 0);
  const [promoAlimentosValor, setPromoAlimentosValor] = useState(
    String(promoAlimentosInicial > 0 ? promoAlimentosInicial : DESCUENTO_ALIMENTOS_MAXIMO),
  );
  const [usaCapilla, setUsaCapilla] = useState(initial?.usaCapilla ?? false);
  const [capillaHorario, setCapillaHorario] = useState(initial?.capillaHorario ?? '');
  // Lo que se cobra de capilla en ESTE evento (30-oct-2026: "siempre poder
  // cobrar variable la capilla"). Vacío = la regla del día: cortesía entre
  // semana, la tarifa del catálogo en sábado.
  const [capillaMontoTxt, setCapillaMontoTxt] = useState(initial?.capillaMonto != null ? String(initial.capillaMonto) : '');
  const capillaMonto = useMemo((): { monto?: number; invalida?: boolean } => {
    if (!usaCapilla || capillaMontoTxt.trim() === '') return {};
    const n = Number(capillaMontoTxt);
    if (!Number.isFinite(n) || n < 0 || !tieneCentavosValidos(n)) return { invalida: true };
    return { monto: n };
  }, [usaCapilla, capillaMontoTxt]);
  // Sin salón y con la capilla: se renta solo la capilla.
  const soloCapilla = spaceIds.length === 0 && usaCapilla;
  // Lo que cobraría la regla del día, para proponerlo en el campo vacío.
  const capillaPorDia = fecha && new Date(`${fecha}T12:00:00`).getDay() === 6 ? catalog.engine.capillaSabado : 0;
  const [esCortesia, setEsCortesia] = useState(initial?.esCortesia ?? false);
  const [esPromocion, setEsPromocion] = useState(initial?.esPromocion ?? false);
  const [usaDjHoraExtra, setUsaDjHoraExtra] = useState(initial?.usaDjHoraExtra ?? false);
  // El DJ por hora extra se sigue vendiendo en el punto de venta: aquí solo para
  // los contratos que ya lo traían.
  const djCotizado = initial?.usaDjHoraExtra === true;
  const [addOns, setAddOns] = useState<Record<string, number>>(initial?.addOns ?? {});
  const [extras, setExtras] = useState<QuoteExtraInput[]>(initial?.extras ?? []);
  const [serviciosBanquetero, setServiciosBanquetero] = useState<ServicioBanqueteroInput[]>(initial?.serviciosBanquetero ?? []);
  // El descuento es en porcentaje O en monto fijo (el dueño, 5-oct-2026): primero
  // se elige cuál, y luego el valor. Vacío = sin descuento.
  const [descuentoTipo, setDescuentoTipo] = useState<'pct' | 'monto'>(initial?.descuentoMonto != null ? 'monto' : 'pct');
  // El ajuste baja o SUBE la renta (21-oct-2026). Se guarda con signo
  // (negativo = sube); aquí se captura la dirección aparte y el valor sin signo.
  const ajusteGuardado = initial?.descuentoMonto ?? initial?.descuentoPct ?? null;
  const [ajusteSube, setAjusteSube] = useState(ajusteGuardado != null && ajusteGuardado < 0);
  const [descuentoValor, setDescuentoValor] = useState<string>(ajusteGuardado != null ? String(Math.abs(ajusteGuardado)) : '');
  const [descuentoMotivo, setDescuentoMotivo] = useState(initial?.descuentoMotivo ?? '');
  const [busy, setBusy] = useState(false);

  // ── El catálogo con el que se cotiza ──────────────────────────────────────
  //
  // La operación no cotiza con "el catálogo activo hoy": cotiza con el que
  // corresponde a la FECHA DEL EVENTO. Desde el 24-nov-2026 la administración
  // casa periodos de fechas con listas (Admin → Catálogos), y la fecha escoge
  // la lista sola: el periodo más corto que la contenga gana. Sin periodo, la
  // regla de antes: el único catálogo del año.
  //
  // Con periodo, ventas NO elige: escoger la lista a mano era justo el error que
  // se quería quitar. La administración sí puede cambiarla (negociaciones que
  // se cierran con la lista del año pasado). Sin periodo, sugiere y la persona
  // puede cambiarla, como antes.
  const [catalogoManual, setCatalogoManual] = useState(false);

  const sugerido = useMemo(
    () => (catalogos && fecha ? listaParaFecha(fecha, periodos ?? [], catalogos) : undefined),
    [catalogos, periodos, fecha],
  );
  const idSugerido = sugerido && sugerido.motivo !== 'conflicto' ? sugerido.priceListId : undefined;
  const listaBloqueada = !isAdmin && sugerido?.motivo === 'periodo';
  const periodoAplicado =
    sugerido?.motivo === 'periodo' ? periodos?.find((p) => p.id === sugerido.periodoId) : undefined;

  const hintLista = periodoAplicado
    ? `Según la fecha: periodo del ${formatEventDate(periodoAplicado.desde)} al ${formatEventDate(periodoAplicado.hasta)}${periodoAplicado.nota ? ` (${periodoAplicado.nota})` : ''}.${listaBloqueada ? '' : ' Como admin puedes cambiarla.'}`
    : sugerido?.motivo === 'conflicto'
      ? 'Dos periodos chocan en esta fecha: elige la lista y avisa a la administración.'
      : catalogoManual
        ? 'Elegida a mano. La fecha ya no la cambia.'
        : 'Se propone por el año del evento. Puedes cambiarla.';

  useEffect(() => {
    if ((catalogoManual && !listaBloqueada) || !idSugerido || !onPriceListChange) return;
    if (idSugerido !== priceListId) onPriceListChange(idSugerido);
  }, [idSugerido, catalogoManual, listaBloqueada, priceListId, onPriceListChange]);

  // Al cambiar de catálogo, lo que se eligió del anterior deja de existir: los
  // paquetes de alimentos y los servicios son SUYOS. Se limpian en vez de dejar
  // ids que el catálogo nuevo no puede resolver.
  const catalogoPrevio = useRef(priceListId);
  useEffect(() => {
    if (catalogoPrevio.current === priceListId) return;
    catalogoPrevio.current = priceListId;
    setFoodPackageId('');
    setAddOns({});
  }, [priceListId]);

  const eventType = catalog.eventTypes.find((e) => e.id === eventTypeId);
  const foodPackages = eventType?.foodPackages ?? [];
  // Precio del DJ por hora extra según el tipo de evento (undefined = no aplica).
  const djPrecio = eventTypeId ? catalog.engine.djHoraExtraByEventType[eventTypeId] : undefined;
  // Cuánta gente cabe entre los espacios elegidos. Sale del catálogo del motor,
  // que es el mismo que decide el precio: un cupo calculado aparte podría decir
  // que sí y el motor que no.
  // Con la tabla de renta del tipo de evento (21-oct-2026): un tipo sin tabla no
  // tiene cupo que decir; el desglose ya explica por qué no se puede cotizar.
  const cupoElegido = useMemo(() => {
    try {
      return capacidadTotal(spaceIds, tablaDeRenta(catalog.engine, eventTypeId || null).rows);
    } catch {
      return 0;
    }
  }, [spaceIds, catalog.engine, eventTypeId]);

  /**
   * El descuento capturado, ya validado, o `undefined` si no hay. Solo cuenta con
   * la casilla de cortesía marcada: un descuento escondido detrás de una casilla
   * apagada movería dinero sin que se vea en la pantalla.
   */
  const conDescuento = esCortesia || esPromocion;
  const pctValido = useMemo(() => {
    if (!conDescuento || descuentoTipo !== 'pct' || descuentoValor.trim() === '') return undefined;
    const n = Number(descuentoValor);
    if (!Number.isFinite(n) || n <= 0 || n > (ajusteSube ? AUMENTO_PCT_MAXIMO : 100)) return undefined;
    return ajusteSube ? -n : n;
  }, [conDescuento, descuentoTipo, descuentoValor, ajusteSube]);
  const montoValido = useMemo(() => {
    if (!conDescuento || descuentoTipo !== 'monto' || descuentoValor.trim() === '') return undefined;
    const n = Number(descuentoValor);
    if (!tieneCentavosValidos(n) || n <= 0) return undefined;
    return ajusteSube ? -n : n;
  }, [conDescuento, descuentoTipo, descuentoValor, ajusteSube]);
  const hayDescuento = pctValido != null || montoValido != null;
  /** Los extras válidos (con nombre y monto): un renglón a medias no se cobra. */
  const extrasValidos = useMemo(
    () => extras.filter((e) => e.nombre.trim() !== '' && tieneCentavosValidos(e.monto) && e.monto > 0),
    [extras],
  );

  /** La promoción por alimentos que se manda: 0 sin palomear; `invalida` si no es 0–5. */
  const promoAlimentosPct = useMemo((): { pct?: number; invalida?: boolean } => {
    if (!foodPackageId) return {};
    if (!promoAlimentos) return { pct: 0 };
    const n = Number(promoAlimentosValor);
    if (promoAlimentosValor.trim() === '' || !Number.isFinite(n) || n <= 0 || n > DESCUENTO_ALIMENTOS_MAXIMO) return { invalida: true };
    return { pct: Math.round(n * 100) / 100 };
  }, [foodPackageId, promoAlimentos, promoAlimentosValor]);

  const selection = useMemo(
    () => ({
      fecha: fecha || '2027-01-01',
      invitados,
      spaceIds,
      horasExtra,
      horaExtraPct: horaExtra.horaExtraPct,
      horaExtraMonto: horaExtra.horaExtraMonto,
      descuentoAlimentosPct: promoAlimentosPct.pct,
      usaCapilla,
      capillaMonto: capillaMonto.monto,
      usaDjHoraExtra,
      eventTypeId: eventTypeId || undefined,
      foodPackageId: foodPackageId || undefined,
      addOns: Object.entries(addOns).map(([addOnId, cantidad]) => ({ addOnId, cantidad })),
      extras: extrasValidos,
      descuentoPct: pctValido,
      descuentoMonto: montoValido,
      descuentoMotivo: descuentoMotivo.trim() || undefined,
      esPromocion,
    }),
    [fecha, invitados, spaceIds, horasExtra, horaExtra, promoAlimentosPct, usaCapilla, capillaMonto, usaDjHoraExtra, eventTypeId, foodPackageId, addOns, extrasValidos, pctValido, montoValido, descuentoMotivo, esPromocion],
  );

  // Lo que define alimentos y servicios, para saber si cambió respecto a lo guardado.
  const firmaOtros = firmaDeOtros(foodPackageId, addOns, extrasValidos, usaDjHoraExtra ? horasExtra : 0);
  const [firmaOtrosInicial] = useState(() =>
    firmaDeOtros(initial?.foodPackageId ?? '', initial?.addOns ?? {}, initial?.extras ?? [], initial?.usaDjHoraExtra ? (initial.horasExtra ?? 0) : 0),
  );

  const { breakdown, calcError } = useMemo(() => {
    if (precioPactado) {
      // Con precio pactado la renta no se recotiza; si cambiaron alimentos o
      // servicios, esos renglones sí (igual que hace el servidor al guardar).
      if (firmaOtros === firmaOtrosInicial) return { breakdown: precioPactado, calcError: '' };
      try {
        const otros = computeQuote(catalog.engine, seleccionSoloOtros(selection));
        return { breakdown: conOtrosRecalculados(precioPactado, otros, catalog.engine.ivaRate), calcError: '' };
      } catch (e) {
        return { breakdown: null, calcError: e instanceof Error ? e.message : 'No se pudo calcular' };
      }
    }
    if (spaceIds.length === 0 && !usaCapilla) return { breakdown: null as QuoteBreakdown | null, calcError: '' };
    try {
      const calculado = computeQuote(catalog.engine, selection);
      // Los cargos del punto de venta que suben el contrato (horas extra, PAX
      // extra) van en el total del evento: sin ellos el desglose en vivo decía
      // menos que el estado de cuenta (21-oct-2026).
      const conCargos = cargosContrato.length
        ? conCargosDelContrato(calculado, cargosContrato, catalog.engine.ivaRate)
        : calculado;
      return { breakdown: conCargos, calcError: '' };
    } catch (e) {
      return { breakdown: null, calcError: e instanceof Error ? e.message : 'No se pudo calcular' };
    }
  }, [catalog, selection, spaceIds.length, usaCapilla, precioPactado, cargosContrato, firmaOtros, firmaOtrosInicial]);

  // El selector solo OFRECE los add-ons vigentes. Uno dado de baja aparece SOLO
  // si esta cotización ya lo trae seleccionado: el motor lo sigue cobrando, así
  // que hay que poder verlo y quitarlo A PROPÓSITO. Quitarlo solo, en automático,
  // le movería el dinero a una cotización sin que nadie lo decida.
  const addOnsVisibles = catalog.addOns.filter((a) => a.activo || a.id in addOns);

  // `catalog.spaces` trae TAMBIÉN los espacios dados de baja: el catálogo debe
  // poder NOMBRAR uno que una cotización ya emitida referencia por id, o el
  // contrato imprime el cuid crudo (fue el bug de La Capilla). Por eso el mapa de
  // nombres se arma con todos y el selector se arma con `espaciosVisibles`.
  const spaceNameById = new Map(catalog.spaces.map((s) => [s.id, s.nombre]));
  const lineLabel = (line: QuoteLine): string => {
    const nombre = line.spaceId ? spaceNameById.get(line.spaceId) : undefined;
    return nombre ? `Renta ${nombre}` : line.concepto;
  };

  // Igual que con los add-ons: solo se OFRECEN los vigentes, más el que esta
  // cotización ya traiga elegido, para poder quitarlo a propósito.
  const espaciosVisibles = catalog.spaces.filter((s) => s.activo || spaceIds.includes(s.id));

  // Disponibilidad de los espacios ofrecidos en la fecha (global, todo el equipo
  // de ventas), en una sola llamada: así el selector puede pintarse con colores
  // sin que haya que hacer clic para descubrir que un salón está ocupado.
  const todosLosEspacios = espaciosVisibles.map((s) => s.id).join(',');
  const { data: availability } = useQuery({
    queryKey: ['availability', fecha, todosLosEspacios, excludeQuoteId, excludeApartadoId],
    queryFn: () =>
      api.get<Availability>(
        `/api/availability?fecha=${fecha}&spaceIds=${todosLosEspacios}` +
          (excludeQuoteId ? `&excludeQuoteId=${excludeQuoteId}` : '') +
          (excludeApartadoId ? `&excludeApartadoId=${excludeApartadoId}` : ''),
      ),
    enabled: Boolean(fecha && todosLosEspacios),
  });

  const availBySpace = useMemo(
    () => new Map((availability?.spaces ?? []).map((s) => [s.spaceId, s])),
    [availability],
  );
  // OJO: `blocked` se mide SOLO sobre los espacios seleccionados. Si se usara el
  // `blocked` global de la respuesta, cualquier fecha con un evento en cualquier
  // salón impediría guardar.
  const blocked = spaceIds.some((id) => availBySpace.get(id)?.level === 'bloqueada');

  // La capilla la pueden usar varios eventos el mismo día: solo se informa quién más.
  const capillaEventos = availability?.capillaEventos ?? [];

  // El motivo es obligatorio cuando hay descuento: un descuento de cientos de
  // miles sin explicación es un problema de auditoría, no un campo opcional.
  const faltaMotivo = hayDescuento && descuentoMotivo.trim() === '';
  // Teléfono o correo, al menos uno (decisión del dueño). La misma regla que exige la API.
  const faltaTelefono = telefonoObligatorio && telefono.replace(/\D/g, '').length < 10;
  const faltaContacto = !tieneContacto({ telefono, correo }) || faltaTelefono;
  // Cliente directo: termina de elegir si es cliente o empresa (como el tipo del profesional).
  const faltaTipoCliente = tipoClienteObligatorio && !esDeBanquetero && tipoCliente === '';
  const canSave = Boolean(
    nombre && !faltaContacto && !faltaTipoCliente && eventTypeId && fecha && (spaceIds.length >= 1 || soloCapilla) && spaceIds.length <= MAX_ESPACIOS &&
    breakdown && !calcError && !blocked && !faltaMotivo && !horaExtra.invalida && !promoAlimentosPct.invalida &&
    !capillaMonto.invalida,
  );

  const faltantes = [
    !nombre && 'el nombre',
    faltaTipoCliente && 'elegir Cliente o Empresa',
    faltaContacto && (faltaTelefono ? 'el teléfono' : 'un teléfono o un correo'),
    !eventTypeId && 'el tipo de evento',
    !fecha && 'la fecha',
    spaceIds.length === 0 && !usaCapilla && 'el espacio (o la capilla sola)',
    blocked && 'un espacio libre ese día',
    faltaMotivo && (esPromocion ? 'el motivo del ajuste' : 'el motivo del descuento'),
    horaExtra.invalida && 'el cobro de la hora extra',
    promoAlimentosPct.invalida && `la promoción por alimentos (de 1 a ${DESCUENTO_ALIMENTOS_MAXIMO}%)`,
    capillaMonto.invalida && 'el cobro de la capilla',
    calcError && 'corregir el desglose',
  ].filter((x): x is string => Boolean(x));

  // Hasta 3 espacios por evento (hay graduaciones que juntan salones).
  function toggleSpace(id: string) {
    setSpaceIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= MAX_ESPACIOS) return prev;
      return [...prev, id];
    });
  }

  /** Cambia un campo de un renglón de servicio suelto, sin mutar el arreglo. */
  function actualizarExtra(i: number, patch: Partial<QuoteExtraInput>) {
    setExtras((prev) => prev.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  }

  function toggleAddOn(id: string) {
    setAddOns((prev) => {
      const next = { ...prev };
      if (id in next) delete next[id];
      else next[id] = 1;
      return next;
    });
  }

  async function handleSubmit() {
    setBusy(true);
    try {
      await onSubmit({
        fecha,
        priceListId,
        invitados,
        spaceIds,
        horasExtra,
        horaExtraPct: horaExtra.horaExtraPct,
        horaExtraMonto: horaExtra.horaExtraMonto,
        descuentoAlimentosPct: promoAlimentosPct.pct,
        usaCapilla,
        capillaHorario: usaCapilla ? capillaHorario || null : null,
        // Sin monto no se manda: la API lo guarda como `null` (la regla del día).
        capillaMonto: capillaMonto.monto,
        esCortesia,
        esPromocion,
        usaDjHoraExtra,
        foodPackageId: foodPackageId || undefined,
        addOns: Object.entries(addOns).map(([addOnId, cantidad]) => ({ addOnId, cantidad })),
        extras: extrasValidos,
        // Un renglón sin nombre no dice nada: no se guarda.
        serviciosBanquetero: esDeBanquetero
          ? serviciosBanquetero.filter((s) => s.nombre.trim() !== '').map((s) => ({ ...s, nombre: s.nombre.trim() }))
          : [],
        descuentoPct: pctValido,
        descuentoMonto: montoValido,
        descuentoMotivo: hayDescuento ? descuentoMotivo.trim() : undefined,
        eventTypeId,
        requiereFactura,
        client: {
          nombre,
          ...(esDeBanquetero || !tipoCliente ? {} : { tipo: tipoCliente }),
          telefono: telefono || undefined,
          correo: correo || undefined,
          ...fiscalesParaGuardar(fiscales),
        },
        clientId: pickedClientId,
        // Los tres viajan siempre: en null limpian, que es cómo se pasa de
        // banquetero a cliente directo.
        banqueteroId: banqueteroId || null,
        festejado: esDeBanquetero ? vacioANull(festejado) : null,
        festejadoTelefono: esDeBanquetero ? vacioANull(festejadoTelefono) : null,
      });
    } finally {
      setBusy(false);
    }
  }

  // Lo que se ve de cada sección cuando está plegada (22-oct-2026).
  const resumenCliente = nombre ? [nombre, telefono || correo].filter(Boolean).join(' · ') : undefined;
  const resumenEspacio =
    spaceIds.map((id) => spaceNameById.get(id)).filter(Boolean).join(', ') || (soloCapilla ? 'Solo capilla' : undefined);
  const resumenEvento =
    [eventType?.nombre, fecha && new Date(`${fecha}T12:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }), `${invitados} invitados`]
      .filter(Boolean)
      .join(' · ') || undefined;
  const resumenAlimentos = foodPackageId
    ? `${foodPackages.find((p) => p.id === foodPackageId)?.nombre ?? 'Con alimentos'}${promoAlimentosPct.pct ? ` · promoción ${promoAlimentosPct.pct}%` : ''}`
    : 'Sin alimentos';
  const nServicios = Object.keys(addOns).length + extrasValidos.length + (esDeBanquetero ? serviciosBanquetero.filter((x) => x.nombre.trim()).length : 0);
  const resumenServicios = nServicios ? `${nServicios} servicio${nServicios === 1 ? '' : 's'}` : 'Ninguno';
  return (
    <div className="grid gap-8 lg:grid-cols-[1.4fr_1fr]">
      {/* Formulario */}
      <div className="space-y-6">
        {/* relative z-10: la lista de clientes que ya existen se despliega encima
            de la tarjeta de abajo, no detrás. */}
        <SeccionPlegable titulo="Cliente" resumen={resumenCliente} className="relative z-10">

          {/* ¿Para quién es este evento? Con banquetero, ÉL es el cliente de la
              hacienda: firma él y se le factura a él. El festejado (el cliente
              final) es dato operativo y no entra al contrato. */}
          {bloqueado?.cliente ? (
            /* Lo apartó un cliente directo: el evento es suyo. El nombre no se
               toca (sería convertir la fecha a nombre de otra persona); el
               teléfono o el correo sí, porque el contrato exige uno. */
            <div className="rounded-lg border border-ink/10 bg-ink/[0.03] px-3 py-2.5">
              <p className="text-[0.7rem] font-semibold uppercase tracking-wide text-charcoal-soft">
                Cliente o empresa
              </p>
              <p className="mt-0.5 text-sm text-ink">{nombre}</p>
              <p className="mt-1 text-xs text-charcoal-soft">
                Es quien apartó la fecha. Completa su teléfono o correo si no los tiene.
              </p>
              <div className="mt-2.5">
                <TipoClienteChips value={tipoCliente} onChange={setTipoCliente} />
              </div>
            </div>
          ) : bloqueado?.banquetero ? (
            /* Al convertir un apartado, el banquetero es quien lo apartó y quien
               ya abonó. Ofrecer el interruptor invitaría a cambiarlo y a crear un
               cliente paralelo del mismo señor. */
            <div className="rounded-lg border border-ink/10 bg-ink/[0.03] px-3 py-2.5">
              <p className="text-[0.7rem] font-semibold uppercase tracking-wide text-charcoal-soft">
                Profesional de eventos
              </p>
              <p className="mt-0.5 text-sm text-ink">
                {banqueteros.find((b) => b.id === banqueteroId)?.nombre ?? nombre}
              </p>
              <p className="mt-1 text-xs text-charcoal-soft">
                Es quien apartó la fecha. Él firma y se le factura a él.
              </p>
            </div>
          ) : (
            <BanqueteroPicker
              banqueteros={banqueteros}
              value={banqueteroId}
              nombreActual={banqueteros.find((b) => b.id === banqueteroId)?.nombre ?? nombre}
              onChange={elegirBanquetero}
              modo={modoVenta}
              onModo={setModoVenta}
              tipoCliente={tipoCliente}
              onTipoCliente={setTipoCliente}
            />
          )}

          {esDeBanquetero && (
            <p className="rounded-lg bg-cream-200/70 px-3 py-2 text-sm text-ink">
              El profesional de eventos es el cliente de la hacienda: <strong>firma él y se le factura a él</strong>.
              Sus datos quedan de solo lectura; para corregirlos, edítalo en{' '}
              <a href="/banqueteros" className="underline">Prof. Evento</a>.
              {enableClientSearch && ' Si ya tiene ficha de cliente, aparece abajo de su nombre: úsala para no duplicarla.'}
            </p>
          )}

          {pickedClientId && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-gold/40 bg-gold/5 px-3 py-2 text-sm">
              <span className="inline-flex items-center gap-2 text-ink">
                <UserCheck size={15} className="text-gold" />
                Cliente existente{pickedRef != null && ` · ref ${pickedRef}`}
              </span>
              <button type="button" onClick={desvincular} className="inline-flex items-center gap-1 text-xs text-charcoal-soft hover:text-ink">
                <X size={13} /> Usar otro / nuevo
              </button>
            </div>
          )}

          {/* El nombre ES el buscador: mientras se escribe aparecen los clientes
              que ya existen. Mientras se busca al banquetero no busca —dos
              listas encimadas confunden—; con banquetero elegido enseña su ficha
              si ya tiene una, para no duplicarla. */}
          <ClienteCombobox
            label={
              esDeBanquetero
                ? 'Nombre (del profesional)'
                : tipoCliente === 'empresa'
                  ? 'Nombre de la empresa'
                  : tipoCliente === 'persona'
                    ? 'Nombre del cliente'
                    : 'Nombre o empresa'
            }
            value={nombre}
            readOnly={esDeBanquetero || bloqueado?.cliente}
            buscar={enableClientSearch && !pickedClientId && !buscandoBanquetero && !bloqueado?.cliente}
            onPick={pickCliente}
            onChange={(v) => {
              setNombre(v);
              desvincular();
            }}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            {/* Cambiar el teléfono o el correo de un cliente existente NO lo
                desvincula: es el mismo cliente con su dato al día, y así se
                completa la ficha de uno viejo que no traía contacto. */}
            <Field label="Teléfono">
              <TextInput
                type="tel"
                value={telefono}
                readOnly={esDeBanquetero}
                onChange={(e) => setTelefono(e.target.value)}
                placeholder="55 1234 5678"
              />
            </Field>
            <Field label="Correo" hint="Obligatorio para formalizar: ahí le llegan su confirmación y sus recibos.">
              <TextInput
                type="email"
                value={correo}
                onChange={(e) => setCorreo(e.target.value)}
                placeholder="nombre@correo.com"
              />
            </Field>
          </div>
          {/* En rojo solo cuando ya es lo único que falta: gritarlo desde la
              primera letra del nombre regaña antes de tiempo. */}
          <p className={`-mt-2 text-xs ${faltaContacto && nombre && fecha && spaceIds.length > 0 ? 'text-wine' : 'text-charcoal-soft'}`}>
            {telefonoObligatorio
              ? 'El teléfono es obligatorio para convertir el apartado en evento.'
              : faltaContacto && nombre && fecha && spaceIds.length > 0
                ? `${MENSAJE_SIN_CONTACTO}${esDeBanquetero && !telefono ? ' El profesional no tiene teléfono: captura su correo.' : ''}`
                : 'Teléfono o correo: al menos uno es obligatorio.'}
            {pickedClientId && !faltaContacto && ' Si lo cambias, se actualiza en su ficha.'}
          </p>

          {/* El festejado: el cliente FINAL de la reventa. Solo aparece con
              banquetero, porque es ahí donde "quién compró" y "quién festeja"
              dejan de ser la misma persona. */}
          {esDeBanquetero && (
            <div className="space-y-4 rounded-lg border border-cream-200 p-4">
              <h3 className="font-display text-base text-ink">Festejado (cliente final)</h3>
              <p className="text-sm text-charcoal-soft">
                Dato operativo: se imprime en la hoja operativa del evento y{' '}
                <strong>no</strong> en el contrato. La hacienda no se mete en la reventa.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Nombre del festejado">
                  <TextInput
                    value={festejado}
                    onChange={(e) => setFestejado(e.target.value)}
                    placeholder="ej. Alondra Muñoz"
                  />
                </Field>
                <Field label="Teléfono del festejado">
                  <TextInput
                    value={festejadoTelefono}
                    onChange={(e) => setFestejadoTelefono(e.target.value)}
                    placeholder="Opcional"
                  />
                </Field>
              </div>
            </div>
          )}
        </SeccionPlegable>

        {/* Espacio va antes que Evento (22-oct-2026). Con precio pactado no se enseña. */}
        {!precioPactado && (
        <SeccionPlegable titulo="Espacio" resumen={resumenEspacio}>
          <p className="-mt-1 text-xs text-charcoal-soft">
            {bloqueado?.espacios
              ? 'Son los espacios que se apartaron. No se cambian aquí.'
              : `Hasta ${MAX_ESPACIOS} espacios por evento. ${fecha ? 'El color indica la disponibilidad.' : 'Elige la fecha para ver disponibilidad.'}`}
          </p>
          {/* Tres columnas: Cúpula, Arcos y Campos arriba; Balcones y Pajaritos
              debajo (el orden lo da la API). */}
          <div className="grid gap-2 sm:grid-cols-3">
            {/* Con los espacios bloqueados solo se muestran los del apartado: los
                demás no son una opción, y ofrecerlos apagados es ruido. */}
            {(bloqueado?.espacios ? espaciosVisibles.filter((s) => spaceIds.includes(s.id)) : espaciosVisibles).map((s) => {
              const active = spaceIds.includes(s.id);
              const av = fecha ? availBySpace.get(s.id) : undefined;
              const ocupado = av?.level === 'bloqueada';
              const topeAlcanzado = !active && spaceIds.length >= MAX_ESPACIOS;

              const estado = !av
                ? 'border-ink/12 bg-white/50 text-charcoal hover:border-ink/30'
                : av.level === 'bloqueada'
                  ? 'border-wine/30 bg-wine/10 text-wine/70 line-through'
                  : av.level === 'cotizaciones'
                    ? 'border-amber-500/40 bg-amber-500/10 text-charcoal hover:border-amber-500/70'
                    : 'border-emerald-600/30 bg-emerald-600/5 text-charcoal hover:border-emerald-600/60';

              return (
                <button
                  key={s.id}
                  type="button"
                  disabled={ocupado || topeAlcanzado || bloqueado?.espacios}
                  onClick={() => toggleSpace(s.id)}
                  title={
                    ocupado
                      ? `${s.nombre} ya tiene un evento comprometido el ${fecha}`
                      : topeAlcanzado
                        ? `Máximo ${MAX_ESPACIOS} espacios`
                        : undefined
                  }
                  className={`flex items-center justify-between rounded-lg border px-4 py-3 text-left text-sm transition-colors disabled:cursor-not-allowed ${
                    active ? 'border-gold bg-gold/10 text-ink' : estado
                  } ${topeAlcanzado && !ocupado ? 'opacity-50' : ''}`}
                >
                  <span className="font-medium">{s.nombre}</span>
                  <span className="text-right text-xs">
                    {ocupado ? (
                      <span className="text-wine">
                        {/* Un espacio puede estar bloqueado por una cotización
                            comprometida O por un apartado de banquetero, que no
                            tiene cliente. Sin mirar `apartados` el chip decía
                            solo "apartado" y nadie sabía por quién. */}
                        {av!.quotes[0]?.cliente
                          ? `apartado · ${av!.quotes[0]!.cliente}`
                          : av!.apartados[0]
                            ? `apartado · ${av!.apartados[0]!.banquetero}`
                            : 'apartado'}
                      </span>
                    ) : av?.level === 'cotizaciones' ? (
                      <span className="text-amber-700">{av.counts.cotizaciones} cotización(es)</span>
                    ) : (
                      s.capacidadMax && <span className="text-charcoal-soft">hasta {s.capacidadMax}</span>
                    )}
                  </span>
                </button>
              );
            })}
            {/* Solo capilla (30-oct-2026): hay eventos que solo rentan la capilla.
                No ocupa la fecha —la comparten varios eventos el mismo día—, así
                que no se pinta por disponibilidad: abajo se dice quién más la usa. */}
            {(!bloqueado?.espacios || soloCapilla) && (
              <button
                type="button"
                disabled={bloqueado?.espacios}
                aria-pressed={soloCapilla}
                onClick={() => {
                  if (soloCapilla) {
                    setUsaCapilla(false);
                  } else {
                    setSpaceIds([]);
                    setUsaCapilla(true);
                  }
                }}
                title="Rentar solo la capilla, sin salón"
                className={`flex items-center justify-between rounded-lg border px-4 py-3 text-left text-sm transition-colors disabled:cursor-not-allowed ${
                  soloCapilla
                    ? 'border-gold bg-gold/10 text-ink'
                    : 'border-ink/12 bg-white/50 text-charcoal hover:border-ink/30'
                }`}
              >
                <span className="font-medium">Capilla</span>
                <span className="text-right text-xs text-charcoal-soft">
                  {capillaEventos.length > 0 ? `${capillaEventos.length} evento(s) ese día` : `hasta ${CUPO_CAPILLA}`}
                </span>
              </button>
            )}
          </div>
          {fecha && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-charcoal-soft">
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-emerald-600" />Disponible</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-amber-500" />Con cotizaciones</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-wine" />Apartado</span>
            </div>
          )}
          {/* El cupo de la combinación. Con dos salones de 400 el tope real es
              800, y sin decirlo la gente captura 600, ve un error de precios y
              concluye que no se puede. */}
          {spaceIds.length > 1 && cupoElegido > 0 && (
            <p
              className={`text-xs ${invitados > cupoElegido ? 'font-medium text-wine' : 'text-charcoal-soft'}`}
            >
              Cupo entre los {spaceIds.length} espacios elegidos: <strong>{cupoElegido}</strong>{' '}
              invitados
              {invitados > cupoElegido && ` — capturaste ${invitados}`}
            </p>
          )}

          {spaceIds.map((id) => (
            <AvailabilityBanner key={id} avail={availBySpace.get(id)} fecha={fecha} />
          ))}

          {/* Salones ocupados ese día: sus fechas libres, a un clic (15-oct-2026). */}
          {fecha && !bloqueado?.fecha && !precioPactado && (
            <div className="space-y-1.5">
              {espaciosVisibles
                .filter((s) => availBySpace.get(s.id)?.level === 'bloqueada')
                .map((s) => (
                  <FechasLibres
                    key={s.id}
                    fecha={fecha}
                    spaceIds={[s.id]}
                    etiqueta={s.nombre}
                    excludeQuoteId={excludeQuoteId}
                    onElegir={setFecha}
                  />
                ))}
            </div>
          )}

          {/* Apartados rápidos en fila ese día: solo avisan, no bloquean (15-oct-2026). */}
          {fecha && (availability?.filaEspera?.total ?? 0) > 0 && (
            <p className="rounded-lg border border-gold/40 bg-gold/10 px-3 py-2 text-sm text-ink">
              Hay <strong>{availability!.filaEspera!.total}</strong>{' '}
              {availability!.filaEspera!.total === 1 ? 'persona' : 'personas'} en la fila de apartados de ese día
              {availability!.filaEspera!.primero ? ` (primero: ${availability!.filaEspera!.primero})` : ''}. No bloquea la
              fecha, pero conviene revisarlo en{' '}
              <a href={`/agenda/apartados?v=mes&d=${fecha}`} className="underline">Apartados</a>.
            </p>
          )}

          {/* Capilla: cortesía (entre semana) / $5,000 sábado. La comparten varios eventos el día. */}
          <div className={`mt-1 rounded-lg border px-4 py-3 text-sm transition-colors ${usaCapilla ? 'border-gold bg-gold/10' : 'border-ink/12 bg-white/50'}`}>
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={usaCapilla}
                onChange={(e) => setUsaCapilla(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--color-gold)]"
              />
              <span className="flex-1">
                <span className="font-medium text-ink">{soloCapilla ? 'Solo capilla, sin salón' : 'Usar la Capilla'}</span>
                <span className="block text-xs text-charcoal-soft">
                  Cortesía entre semana · {formatMXN(catalog.engine.capillaSabado)} en sábado, salvo que pongas otro
                  cobro. Aparece en la hoja operativa.
                </span>
              </span>
            </label>

            {usaCapilla && (
              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 pl-7">
                <span className="flex items-center gap-2">
                  <span className="text-xs font-medium text-charcoal-soft">Horario de la capilla</span>
                  <TimeInput
                    aria-label="Horario de la capilla"
                    value={capillaHorario}
                    onChange={(e) => setCapillaHorario(e.target.value)}
                    className="w-40"
                  />
                </span>
                <span className="flex items-center gap-2">
                  <span className="text-xs font-medium text-charcoal-soft">Cobro de la capilla</span>
                  <MoneyInput
                    value={capillaMontoTxt}
                    onValue={setCapillaMontoTxt}
                    placeholder={capillaPorDia === 0 ? '0 · cortesía' : capillaPorDia.toLocaleString('es-MX')}
                    aria-label="Cobro de la capilla"
                    className="w-36"
                  />
                </span>
                {capillaMonto.invalida && <span className="w-full text-xs text-wine">Un monto en pesos, con hasta dos decimales.</span>}
              </div>
            )}

            {capillaEventos.length > 0 && (
              <div className="mt-3 rounded-md bg-ink/[0.04] px-3 py-2 pl-3 text-xs text-charcoal-soft">
                <span className="font-medium text-ink">La capilla ya está apartada este día por:</span>
                <ul className="mt-1 space-y-0.5">
                  {capillaEventos.map((c) => (
                    <li key={c.quoteId}>
                      • {c.cliente}
                      {c.horario ? ` — ${c.horario}` : ' — horario por definir'}
                    </li>
                  ))}
                </ul>
                <span className="mt-1 block italic">Coordina el horario para no encimarse.</span>
              </div>
            )}
          </div>

          {/* Cortesía familiar: marca el evento en verde en la agenda. */}
          <label
            className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 text-sm transition-colors ${
              esCortesia ? 'border-emerald-600 bg-emerald-600/10' : 'border-ink/12 bg-white/50 hover:border-ink/30'
            }`}
          >
            <input
              type="checkbox"
              checked={esCortesia}
              onChange={(e) => {
                setEsCortesia(e.target.checked);
                // Cortesía y promoción son el MISMO descuento: es una u otra. Pasar
                // de una a la otra conserva el porcentaje y el motivo.
                // La cortesía solo baja el precio.
                if (e.target.checked) {
                  setEsPromocion(false);
                  setAjusteSube(false);
                }
                // Apagar la casilla limpia el descuento: si se quedara guardado,
                // el precio traería un descuento que la pantalla ya no muestra.
                else {
                  setDescuentoValor('');
                  setDescuentoMotivo('');
                }
              }}
              className="mt-0.5 h-4 w-4 accent-emerald-600"
            />
            <span className="flex-1">
              <span className="font-medium text-ink">Cortesía familiar</span>
              <span className="block text-xs text-charcoal-soft">
                Marca el evento en verde en la agenda y permite descontar la renta.
              </span>
            </span>
          </label>

          {/* Descuento / promoción: el mismo descuento que la cortesía, sin
              color en la agenda (un 5%, un 25% a un evento). */}
          <label
            className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 text-sm transition-colors ${
              esPromocion ? 'border-gold bg-gold/10' : 'border-ink/12 bg-white/50 hover:border-ink/30'
            }`}
          >
            <input
              type="checkbox"
              checked={esPromocion}
              onChange={(e) => {
                setEsPromocion(e.target.checked);
                if (e.target.checked) setEsCortesia(false);
                else {
                  setDescuentoValor('');
                  setDescuentoMotivo('');
                  setAjusteSube(false);
                }
              }}
              className="mt-0.5 h-4 w-4 accent-[var(--color-gold)]"
            />
            <span className="flex-1">
              <span className="font-medium text-ink">Ajuste en precio / Promoción</span>
              <span className="block text-xs text-charcoal-soft">
                Sube o baja la renta del local, en porcentaje o monto fijo. No marca color en la agenda.
              </span>
            </span>
          </label>

          {/* Descuento de cortesía: CAMBIA EL PRECIO de la renta. Las horas extra
              y el 5% por alimentos salen del precio ya descontado; la capilla no
              se descuenta. Con 100% la renta queda en cero (más la capilla). */}
          {conDescuento && (
            <div
              className={`space-y-3 rounded-lg border px-4 py-3 ${
                esCortesia ? 'border-emerald-600/40 bg-emerald-600/5' : 'border-gold/40 bg-gold/5'
              }`}
            >
              <p className="text-xs text-charcoal-soft">
                El {esPromocion ? 'ajuste' : 'descuento'} cambia el{' '}
                <span className="font-medium text-ink">precio de la renta del salón</span>: las horas extra y el 5% por
                alimentos se calculan sobre el precio ya {ajusteSube ? 'ajustado' : 'descontado'}. La capilla, los
                alimentos y los servicios se cobran completos.
              </p>
              <div className="flex flex-wrap gap-2">
                {/* Con promoción, primero si baja o sube; la cortesía solo baja. */}
                {esPromocion && (
                  <div role="radiogroup" aria-label="Bajar o subir el precio" className="inline-flex rounded-lg border border-ink/15 bg-white/70 p-0.5 text-sm">
                    {(
                      [
                        [false, 'Bajar precio'],
                        [true, 'Subir precio'],
                      ] as const
                    ).map(([sube, etiqueta]) => (
                      <button
                        key={etiqueta}
                        type="button"
                        role="radio"
                        aria-checked={ajusteSube === sube}
                        onClick={() => setAjusteSube(sube)}
                        className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                          ajusteSube === sube ? 'bg-ink text-cream' : 'text-ink hover:bg-ink/5'
                        }`}
                      >
                        {etiqueta}
                      </button>
                    ))}
                  </div>
                )}
              {/* Luego cómo: porcentaje o monto fijo. */}
              <div role="radiogroup" aria-label="Porcentaje o monto" className="inline-flex rounded-lg border border-ink/15 bg-white/70 p-0.5 text-sm">
                {(
                  [
                    ['pct', 'Porcentaje (%)'],
                    ['monto', 'Monto fijo ($)'],
                  ] as const
                ).map(([tipo, etiqueta]) => (
                  <button
                    key={tipo}
                    type="button"
                    role="radio"
                    aria-checked={descuentoTipo === tipo}
                    onClick={() => {
                      if (tipo === descuentoTipo) return;
                      setDescuentoTipo(tipo);
                      setDescuentoValor('');
                    }}
                    className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                      descuentoTipo === tipo ? 'bg-ink text-cream' : 'text-ink hover:bg-ink/5'
                    }`}
                  >
                    {etiqueta}
                  </button>
                ))}
              </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                {descuentoTipo === 'pct' ? (
                  <Field label={ajusteSube ? 'Aumento (%)' : 'Descuento (%)'}>
                    <TextInput
                      type="number"
                      min={0}
                      max={ajusteSube ? AUMENTO_PCT_MAXIMO : 100}
                      // "any" y no 1 (17-dic-2026): un 7.5 % se marcaba inválido.
                      step="any"
                      value={descuentoValor}
                      onChange={(e) => setDescuentoValor(e.target.value)}
                      placeholder="0"
                    />
                  </Field>
                ) : (
                  <Field label={ajusteSube ? 'Aumento ($, con IVA)' : 'Descuento ($, con IVA)'}>
                    <MoneyInput value={descuentoValor} onValue={setDescuentoValor} placeholder="0" />
                  </Field>
                )}
                <Field label={esPromocion ? 'Motivo del ajuste' : 'Motivo del descuento'}>
                  <TextInput
                    value={descuentoMotivo}
                    onChange={(e) => setDescuentoMotivo(e.target.value)}
                    placeholder={esCortesia ? 'Ej.: boda de la hija del dueño' : 'Ej.: promoción de octubre'}
                  />
                </Field>
              </div>
              {faltaMotivo && (
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-wine">
                  <AlertTriangle size={13} /> El motivo es obligatorio: un cambio de precio sin explicación no se
                  puede auditar.
                </p>
              )}
              {descuentoValor.trim() !== '' && !hayDescuento && !faltaMotivo && (
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-wine">
                  <AlertTriangle size={13} />{' '}
                  {descuentoTipo === 'pct'
                    ? `${ajusteSube ? 'El aumento' : 'El descuento'} debe ser un porcentaje entre 1 y ${ajusteSube ? AUMENTO_PCT_MAXIMO : 100}.`
                    : `${ajusteSube ? 'El aumento' : 'El descuento'} debe ser un monto mayor a cero, con hasta dos decimales.`}
                </p>
              )}
            </div>
          )}
        </SeccionPlegable>
        )}

        <SeccionPlegable titulo="Evento" resumen={resumenEvento}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Tipo de evento">
              <SelectInput
                value={eventTypeId}
                onChange={(e) => {
                  setEventTypeId(e.target.value);
                  setFoodPackageId('');
                }}
              >
                <option value="">Selecciona…</option>
                {catalog.eventTypes.map((et) => (
                  <option key={et.id} value={et.id}>
                    {et.nombre}
                  </option>
                ))}
              </SelectInput>
            </Field>
            <Field
              label="Fecha del evento"
              hint={
                bloqueado?.fecha
                  ? 'Es la fecha que se apartó.'
                  : precioPactado
                    ? 'Se cambia con "Mover evento", que revisa que el salón esté libre.'
                    : undefined
              }
            >
              <TextInput
                type="date"
                value={fecha}
                onChange={(e) => setFecha(e.target.value)}
                disabled={bloqueado?.fecha || Boolean(precioPactado)}
              />
            </Field>
            {catalogos && catalogos.length > 0 && (
              <Field
                label="Lista de precios"
                hint={hintLista}
              >
                <SelectInput
                  value={priceListId ?? ''}
                  disabled={listaBloqueada}
                  onChange={(e) => {
                    setCatalogoManual(true);
                    onPriceListChange?.(e.target.value);
                  }}
                >
                  {catalogos.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nombre}
                      {c.activa ? ' · en uso hoy' : ''}
                    </option>
                  ))}
                </SelectInput>
              </Field>
            )}
            <Field label="Invitados">
              <TextInput type="number" min={1} value={invitados} onChange={(e) => setInvitados(Number(e.target.value))} />
            </Field>
            {/* Horas extra al cotizar (Fernando, 16-oct-2026: "necesito
                regresarlo"). Las que se piden durante el evento se siguen cargando
                en el punto de venta. Con precio pactado no se recotiza: no van. */}
            {!precioPactado && (
              <Field label="Horas extra" hint="Las que se contratan desde ahora. Las que se piden durante el evento se cargan en el punto de venta.">
                <TextInput type="number" min={0} value={horasExtra} onChange={(e) => setHorasExtra(Math.max(0, Math.trunc(Number(e.target.value) || 0)))} />
              </Field>
            )}
          </div>
          {/* Al poner horas extra: cómo se cobra cada una (16-oct-2026). */}
          {!precioPactado && horasExtra > 0 && (
            <div className="space-y-2 rounded-lg border border-cream-300 bg-cream-100/60 p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-charcoal-soft">Cobro de cada hora extra</p>
              <div role="radiogroup" aria-label="Cobro de la hora extra" className="inline-flex rounded-lg border border-ink/15 bg-white/70 p-0.5 text-sm">
                {(
                  [
                    ['pct', '% de la renta'],
                    ['monto', 'Monto fijo por hora ($)'],
                  ] as const
                ).map(([tipo, etiqueta]) => (
                  <button
                    key={tipo}
                    type="button"
                    role="radio"
                    aria-checked={horaExtraTipo === tipo}
                    onClick={() => {
                      if (tipo === horaExtraTipo) return;
                      setHoraExtraTipo(tipo);
                      setHoraExtraValor('');
                    }}
                    className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                      horaExtraTipo === tipo ? 'bg-ink text-cream' : 'text-ink hover:bg-ink/5'
                    }`}
                  >
                    {etiqueta}
                  </button>
                ))}
              </div>
              <div className="max-w-56">
                {horaExtraTipo === 'pct' ? (
                  <Field label="% de la renta por hora" hint={`Vacío: el del catálogo (${pctCatalogo}%).`}>
                    <TextInput
                      type="number"
                      min={0}
                      max={100}
                      step="any"
                      value={horaExtraValor}
                      onChange={(e) => setHoraExtraValor(e.target.value)}
                      placeholder={String(pctCatalogo)}
                    />
                  </Field>
                ) : (
                  <Field label="$ por hora (con IVA)">
                    <MoneyInput value={horaExtraValor} onValue={setHoraExtraValor} placeholder="0" />
                  </Field>
                )}
              </div>
              {horaExtra.invalida && horaExtraValor.trim() !== '' && (
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-wine">
                  <AlertTriangle size={13} /> {horaExtra.invalida}
                </p>
              )}
              {horaExtra.invalida && horaExtraValor.trim() === '' && (
                <p className="text-xs text-charcoal-soft">{horaExtra.invalida}</p>
              )}
            </div>
          )}
        </SeccionPlegable>

        {/* Alimentos y servicios se enseñan también con precio pactado (11-nov-2026):
            lo que se le paga al proveedor se agrega aunque el evento esté formalizado
            o liquidado; la renta pactada no se mueve. */}
        <SeccionPlegable titulo="Alimentos" resumen={resumenAlimentos} abiertaAlInicio={false}>
          <SelectInput value={foodPackageId} onChange={(e) => setFoodPackageId(e.target.value)} disabled={!eventType}>
            <option value="">Sin alimentos</option>
            {foodPackages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nombre}
              </option>
            ))}
          </SelectInput>
          {!eventType && <p className="text-xs text-charcoal-soft">Selecciona un tipo de evento primero.</p>}
          {precioPactado && (
            <p className="text-xs text-charcoal-soft">
              El evento tiene precio pactado: el paquete se suma aparte y la renta no cambia.
            </p>
          )}
          {/* Contratar alimentos YA NO da siempre el descuento (21-oct-2026): es una
              promoción que se palomea, de hasta 5% de la renta. Con precio pactado no:
              se restaría de una renta que no se mueve. */}
          {foodPackageId && !precioPactado && (
            <div className="space-y-2">
              <label
                className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 text-sm transition-colors ${
                  promoAlimentos ? 'border-gold bg-gold/10' : 'border-ink/12 bg-white/50 hover:border-ink/30'
                }`}
              >
                <input
                  type="checkbox"
                  checked={promoAlimentos}
                  onChange={(e) => setPromoAlimentos(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[var(--color-gold)]"
                />
                <span className="flex-1">
                  <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                    <Sparkles size={13} className="text-gold" /> Aplicar promoción
                  </span>
                  <span className="block text-xs text-charcoal-soft">
                    Descuento en la renta por contratar alimentos, de hasta {DESCUENTO_ALIMENTOS_MAXIMO}%.
                  </span>
                </span>
              </label>
              {promoAlimentos && (
                <div className="flex flex-wrap items-end gap-3 pl-1">
                  <Field label="Descuento en la renta (%)">
                    <TextInput
                      type="number"
                      min={0}
                      max={DESCUENTO_ALIMENTOS_MAXIMO}
                      step="any"
                      value={promoAlimentosValor}
                      onChange={(e) => setPromoAlimentosValor(e.target.value)}
                      className="w-32"
                    />
                  </Field>
                  {promoAlimentosPct.invalida && (
                    <p className="inline-flex items-center gap-1.5 pb-2 text-xs font-medium text-wine">
                      <AlertTriangle size={13} /> Entre 1 y {DESCUENTO_ALIMENTOS_MAXIMO}%.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </SeccionPlegable>

        <SeccionPlegable titulo="Servicios adicionales" resumen={resumenServicios} abiertaAlInicio={false}>

          {/* DJ Hora extra: se vende en el punto de venta. Solo sigue aquí para los
              contratos que ya lo traían (Fernando, 16-oct-2026: "No DJ, solo Hora extra"). */}
          {djPrecio != null && djCotizado && (
            <label
              className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 text-sm transition-colors ${
                usaDjHoraExtra ? 'border-gold bg-gold/10' : 'border-ink/12 bg-white/50 hover:border-ink/30'
              }`}
            >
              <input
                type="checkbox"
                checked={usaDjHoraExtra}
                onChange={(e) => setUsaDjHoraExtra(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--color-gold)]"
              />
              <span className="flex-1">
                <span className="font-medium text-ink">DJ Hora extra</span>
                <span className="block text-xs text-charcoal-soft">
                  {formatMXN(djPrecio)} por hora extra. Con alimentos, el DJ de las horas base ya viene incluido.
                </span>
                {usaDjHoraExtra && horasExtra === 0 && (
                  <span className="mt-1 block text-xs font-medium text-gold">
                    Agrega horas extra arriba para que se cobre el DJ.
                  </span>
                )}
              </span>
            </label>
          )}

          <ServiciosSelector
            servicios={addOnsVisibles}
            seleccion={addOns}
            onToggle={toggleAddOn}
            onCantidad={(id, n) => setAddOns((prev) => ({ ...prev, [id]: n }))}
          />

          {/* Servicios sueltos de ESTE evento (fuera del catálogo). El ejemplo real
              del dueño: el proveedor de comida cobra $200 más por persona por
              cambio de menú, solo para este evento. */}
          <div className="space-y-2 border-t border-cream-300 pt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-medium text-ink">Servicios de este evento</span>
              <span className="text-xs text-charcoal-soft">
                No son del catálogo: valen <span className="font-medium">solo para este evento</span>. El monto{' '}
                <span className="font-medium">ya incluye IVA</span>.
              </span>
            </div>

            {extras.map((e, i) => (
              <div key={i} className="grid gap-2 rounded-lg border border-ink/10 px-3 py-2.5 sm:grid-cols-[1fr_9rem_7rem_6rem_auto]">
                <TextInput
                  value={e.nombre}
                  onChange={(ev) => actualizarExtra(i, { nombre: ev.target.value })}
                  placeholder="Ej.: cambio de menú"
                  aria-label="Nombre del servicio"
                />
                <SelectInput
                  value={e.kind}
                  onChange={(ev) => actualizarExtra(i, { kind: ev.target.value as QuoteExtraInput['kind'] })}
                  aria-label="Tipo de cobro"
                >
                  <option value="fijo">Monto fijo</option>
                  <option value="porPersona">Por persona</option>
                  <option value="porUnidad">Por unidad</option>
                </SelectInput>
                <MoneyInput
                  value={e.monto === 0 ? '' : String(e.monto)}
                  // Sin `Math.trunc` (17-dic-2026): el servicio lleva centavos ("3,987.35").
                  onValue={(v) => actualizarExtra(i, { monto: Number(v) || 0 })}
                  placeholder="Monto"
                  aria-label="Monto con IVA incluido"
                />
                {e.kind === 'porUnidad' ? (
                  <TextInput
                    type="number"
                    min={1}
                    step={1}
                    value={String(e.cantidad)}
                    onChange={(ev) => actualizarExtra(i, { cantidad: Math.max(1, Math.trunc(Number(ev.target.value) || 1)) })}
                    aria-label="Cantidad"
                  />
                ) : (
                  <span className="self-center text-xs text-charcoal-soft">
                    {e.kind === 'porPersona' ? `× ${invitados} invitados` : 'monto único'}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setExtras((prev) => prev.filter((_, j) => j !== i))}
                  aria-label={`Quitar el servicio ${e.nombre || 'sin nombre'}`}
                  className="self-center justify-self-end rounded-md p-1.5 text-charcoal-soft transition-colors hover:bg-wine/10 hover:text-wine"
                >
                  <Trash2 size={15} />
                </button>
                {/* Quién lo da y lo que le paga a la hacienda (11-nov-2026: el grupo musical). */}
                <ComisionServicio
                  valor={e}
                  base={centavos(e.kind === 'fijo' ? e.monto : e.kind === 'porPersona' ? e.monto * invitados : e.monto * e.cantidad)}
                  onChange={(patch) => actualizarExtra(i, patch)}
                  // El precio de un producto es de una venta, no por persona.
                  onProducto={(p) => actualizarExtra(i, { nombre: p.nombre, kind: 'fijo', cantidad: 1, ...(p.precio != null ? { monto: p.precio } : {}) })}
                />
              </div>
            ))}

            <button
              type="button"
              onClick={() => setExtras((prev) => [...prev, { nombre: '', kind: 'porPersona', monto: 0, cantidad: 1 }])}
              className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-ink/25 px-3 py-2 text-sm text-charcoal-soft transition-colors hover:border-gold hover:text-ink"
            >
              <Plus size={15} /> Agregar servicio de este evento
            </button>
          </div>

          {esDeBanquetero && (
            <ServiciosBanqueteroCampo servicios={serviciosBanquetero} onChange={setServiciosBanquetero} />
          )}
        </SeccionPlegable>

        <FacturacionSection
          requiereFactura={requiereFactura}
          onRequiereFactura={setRequiereFactura}
          datos={fiscales}
          onChange={(patch) => setFiscales((prev) => ({ ...prev, ...patch }))}
          editable={fiscalEditable?.editable ?? true}
          motivoBloqueo={fiscalEditable?.motivo}
          esAdmin={isAdmin}
        />
      </div>

      {/* Desglose en vivo */}
      <div className="lg:sticky lg:top-24 lg:self-start">
        <Card className="overflow-hidden">
          <div className="bg-ink px-6 py-4 text-cream">
            <p className="text-xs uppercase tracking-[0.2em] text-gold-200">
              {precioPactado ? 'Precio pactado' : 'Desglose en vivo'}
            </p>
            <p className="mt-1 font-display text-3xl">{breakdown ? formatMXN(breakdown.total) : '—'}</p>
          </div>
          <div className="p-6">
            {precioPactado && (
              <p className="mb-4 rounded-lg bg-cream-200/70 px-3 py-2 text-xs text-charcoal">
                Editar estos datos no cambia el precio. La fecha y el salón se cambian con "Mover evento"; el
                precio, con "Ajustar precio".
              </p>
            )}
            {calcError && (
              <p className="rounded-lg bg-wine/10 px-3 py-2 text-xs text-wine">Ajusta los datos: {calcError}</p>
            )}
            {!breakdown && !calcError && (
              <p className="text-sm text-charcoal-soft">Selecciona espacio, fecha e invitados para ver el cálculo.</p>
            )}
            {breakdown && (
              <>
                <BreakdownGrouped breakdown={breakdown} lineLabel={lineLabel} />
              </>
            )}

            <Button variant="gold" disabled={!canSave || busy} onClick={handleSubmit} className="mt-6 w-full py-3">
              {busy ? 'Guardando…' : submitLabel}
            </Button>
            {/* Un botón apagado sin decir por qué parece un error de la app. */}
            {!canSave && !busy && faltantes.length > 0 && (
              <p className="mt-2 text-center text-xs text-charcoal-soft">Para guardar falta: {faltantes.join(' · ')}.</p>
            )}
            {errorMsg && <p className="mt-2 text-center text-xs text-wine">{errorMsg}</p>}
          </div>
        </Card>
      </div>
    </div>
  );
}

function AvailabilityBanner({
  avail,
  fecha,
}: {
  avail?: SpaceAvailability;
  fecha: string;
}) {
  if (!fecha || !avail) return null;

  if (avail.level === 'bloqueada') {
    // Sin cotizaciones que bloqueen, el bloqueo viene de un apartado de
    // banquetero: una fecha pagada SIN precio todavía. Decir "ya tiene un evento
    // comprometido" ahí sería falso y mandaría a buscar un contrato que no existe.
    const soloApartado = avail.quotes.length === 0 && avail.apartados.length > 0;
    return (
      <div className="flex items-start gap-2 rounded-lg border border-wine/30 bg-wine/10 px-3 py-2.5 text-sm text-wine">
        <Ban size={16} className="mt-0.5 shrink-0" />
        {soloApartado ? (
          <span>
            <strong>{avail.nombre}</strong> está apartado el {fecha} por{' '}
            <strong>{avail.apartados.map((a) => a.banquetero).join(', ')}</strong>: una fecha
            comprada sin precio todavía. Se libera si el apartado vence o se cancela.
          </span>
        ) : (
          <span>
            <strong>{avail.nombre}</strong> ya tiene un evento comprometido en esta fecha. No se
            puede cotizar este espacio para el {fecha}.
          </span>
        )}
      </div>
    );
  }
  if (avail.level === 'cotizaciones') {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-ink/15 bg-ink/5 px-3 py-2.5 text-sm text-ink-500">
        <AlertTriangle size={16} className="mt-0.5 shrink-0" />
        <span>
          Hay {avail.counts.cotizaciones} contrato(s) para <strong>{avail.nombre}</strong> en
          esta fecha, ninguno con pago aún.
        </span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 rounded-lg border border-emerald-600/20 bg-emerald-600/5 px-3 py-2.5 text-sm text-emerald-700">
      <CheckCircle2 size={16} className="shrink-0" />
      <span>
        <strong>{avail.nombre}</strong> está disponible el {fecha}.
      </span>
    </div>
  );
}

/** Alimentos y servicios en un texto comparable (paquete, servicios del catálogo y del evento, DJ). */
function firmaDeOtros(foodPackageId: string, addOns: Record<string, number>, extras: QuoteExtraInput[], horasDj: number): string {
  return JSON.stringify([
    foodPackageId || null,
    Object.entries(addOns).sort(([a], [b]) => a.localeCompare(b)),
    extras.map((e) => [
      e.nombre, e.kind, e.monto, e.cantidad, e.proveedor || null, e.proveedorId ?? null, e.productoProveedorId ?? null,
      e.comisionPct ?? null, e.comisionMonto ?? null,
    ]),
    horasDj,
  ]);
}
