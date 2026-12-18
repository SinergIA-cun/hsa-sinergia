import { prorratearRenta, sueltaLaFecha, sumarDinero, restarDinero } from '@hsa/shared';

export type PaymentStatus = 'formalizada' | 'complementada' | 'liquidada';

export interface SpaceRule {
  anticipo: number;
  complementoPct: number;
  liquidarDiasAntes: number;
}

/** Regla de un espacio junto con la renta base que aportó, para poder repartir
 *  el complemento en proporción cuando el evento usa más de un salón. */
export interface SpaceRuleWithRent {
  spaceId: string;
  rule: SpaceRule;
  rentaBase: number;
}

export interface PaymentLite {
  monto: number;
  anuladoAt: Date | null;
}

/** Un renglón del complemento: lo que aporta un salón, con su multiplicación a la vista. */
/**
 * Lo que un salón aporta a un hito. `monto` siempre; `rentaBase` y `pct` solo en
 * el complemento, que es el único que se imprime como "25% de $X = $Y".
 *
 * El apartado también lo lleva porque el contrato imprime un renglón por salón y
 * un total: si los renglones salieran del catálogo y el total del hito topado, el
 * documento firmado se contradiría solo en cuanto hubiera un descuento.
 */
export interface AportePorEspacio {
  spaceId: string;
  monto: number;
  rentaBase?: number;
  pct?: number;
}

/** @deprecated Nombre viejo de `AportePorEspacio`; se conserva por los importadores. */
export type ComplementoPorEspacio = AportePorEspacio;

export interface Milestone {
  key: 'apartar' | 'complemento' | 'finiquito';
  label: string;
  objetivo: number;
  cubierto: number;
  restante: number;
  completo: boolean;
  venceISO: string | null;
  /** Solo el complemento: qué aporta cada salón. `pct × rentaBase == monto`, exacto. */
  desglose?: AportePorEspacio[];
}

export interface EstadoCuenta {
  total: number;
  pagado: number;
  saldo: number;
  plan: Milestone[] | null;
  planPendiente: boolean;
  sugerido: PaymentStatus | null;
  desfase: boolean;
}

// Orden de los estatus con umbral de pago.
const RANK: Record<PaymentStatus, number> = { formalizada: 1, complementada: 2, liquidada: 3 };

function addMonths(d: Date, months: number): Date {
  const r = new Date(d);
  r.setUTCMonth(r.getUTCMonth() + months);
  return r;
}
function minusDays(d: Date, days: number): Date {
  const r = new Date(d);
  r.setUTCDate(r.getUTCDate() - days);
  return r;
}

export function computeEstadoCuenta(args: {
  total: number;
  fechaEvento: Date;
  status: string;
  rules: SpaceRuleWithRent[] | null;
  payments: PaymentLite[];
  fechaApartado?: Date | null;
  now?: Date;
  /** Evento de solo capilla: sin plan de pagos, se aparta con lo que dé y se liquida. */
  soloCapilla?: boolean;
}): EstadoCuenta {
  const { total, fechaEvento, status, rules, payments, fechaApartado } = args;
  const pagado = payments.filter((p) => p.anuladoAt == null).reduce((s, p) => sumarDinero(s, p.monto), 0);
  const saldo = restarDinero(total, pagado);

  // Solo capilla (30-oct-2026): "no hay plan de pagos; se aparta igual que lo
  // demás y se liquida". El primer pago la aparta y cubrir el total la liquida.
  if (args.soloCapilla) {
    const sugerido: PaymentStatus | null = pagado > 0 && pagado >= total ? 'liquidada' : pagado > 0 ? 'formalizada' : null;
    let desfase = false;
    if (status in RANK) {
      const req = RANK[status as PaymentStatus];
      if (req >= RANK.formalizada && pagado <= 0 && total > 0) desfase = true;
      if (req >= RANK.liquidada && pagado < total) desfase = true;
    }
    return { total, pagado, saldo, plan: null, planPendiente: true, sugerido, desfase };
  }

  if (!rules || rules.length === 0) {
    return { total, pagado, saldo, plan: null, planPendiente: true, sugerido: null, desfase: false };
  }

  // Anticipo: cada espacio aporta el suyo (sección H del contrato, por espacio).
  // En centavos (17-dic-2026): el anticipo es `double precision` desde que el catálogo lleva centavos.
  const apartarSinTope = rules.reduce((s, r) => sumarDinero(s, r.rule.anticipo), 0);

  // Complemento: cada salón aporta el porcentaje de SU renta. La renta que se le
  // pasa aquí ya viene prorrateada (incluye su parte de horas extra y capilla),
  // así que la suma de los renglones es idéntica al viejo `pctPonderado × total`
  // pero cada renglón multiplica exacto y se puede imprimir en el contrato.
  const desglose: AportePorEspacio[] = rules.map((r) => ({
    spaceId: r.spaceId,
    rentaBase: r.rentaBase,
    pct: r.rule.complementoPct,
    monto: Math.round(r.rule.complementoPct * r.rentaBase), // meta sugerida: en pesos redondos
  }));
  // Ningún hito puede pedir más de lo que cuesta el evento.
  //
  // `anticipo` es un monto FIJO del catálogo y no sabe de descuentos: con una
  // cortesía del 100% la renta queda en cero y el apartado seguía pidiendo sus
  // $20,000, mientras el finiquito pedía $0. Los hitos dejaban de ser una
  // escalera y el saldo salía negativo sin que nadie hubiera pagado de más.
  //
  // El tope no es un caso especial de la cortesía: cualquier descuento que deje
  // el total por debajo del anticipo fijo produce el mismo absurdo.
  const tope = Math.max(0, total);
  const objFiniquito = tope;
  const objApartar = Math.min(apartarSinTope, tope);
  const objComplemento = Math.min(sumarDinero(apartarSinTope, desglose.reduce((s, d) => sumarDinero(s, d.monto), 0)), tope);

  // El apartado por salón. Sin tope es su propio anticipo; con tope, su parte
  // proporcional — se reutiliza `prorratearRenta` porque garantiza que la suma
  // de los renglones sea exactamente el total (el último absorbe el redondeo).
  const anticipos = new Map(rules.map((r) => [r.spaceId, r.rule.anticipo]));
  const repartido = prorratearRenta(anticipos, objApartar);
  const desgloseApartar: AportePorEspacio[] = rules.map((r) => ({
    spaceId: r.spaceId,
    monto: apartarSinTope === objApartar ? r.rule.anticipo : (repartido.get(r.spaceId) ?? 0),
  }));

  // El finiquito más exigente manda cuando los espacios difieren.
  const liquidarDiasAntes = Math.max(...rules.map((r) => r.rule.liquidarDiasAntes));

  const finiquitoVence = minusDays(fechaEvento, liquidarDiasAntes);
  // Complemento: 3 meses después del anticipo, PERO nunca después del finiquito
  // (para eventos próximos, +3 meses caería después del evento). Se tope al finiquito.
  let complementoVence: Date | null = null;
  if (fechaApartado) {
    const tresMeses = addMonths(fechaApartado, 3);
    complementoVence = tresMeses < finiquitoVence ? tresMeses : finiquitoVence;
  }

  const hito = (
    key: Milestone['key'],
    label: string,
    objetivo: number,
    venceISO: string | null,
    desgloseHito?: AportePorEspacio[],
  ): Milestone => {
    const cubierto = Math.min(pagado, objetivo);
    return { key, label, objetivo, cubierto, restante: Math.max(0, restarDinero(objetivo, cubierto)), completo: pagado >= objetivo, venceISO, desglose: desgloseHito };
  };

  const plan: Milestone[] = [
    hito('apartar', 'Apartar fecha', objApartar, null, desgloseApartar),
    // La llave sigue siendo `complemento` (la lee el BI); la etiqueta dice "A
    // cuenta": el dueño quitó "complemento" de todos lados menos del contrato (6-oct-2026).
    hito('complemento', 'A cuenta', objComplemento, complementoVence?.toISOString() ?? null, desglose),
    hito('finiquito', 'Finiquito', objFiniquito, finiquitoVence.toISOString()),
  ];

  // Sin hitos intermedios (21-oct-2026: "no existen, no se enforzan"): un evento
  // pasa de formalizado a liquidado. `complementada` ya no se sugiere; el hito
  // `complemento` sigue en el plan solo porque lo lee el BI.
  let sugerido: PaymentStatus | null = null;
  if (pagado >= objFiniquito) sugerido = 'liquidada';
  else if (pagado >= objApartar) sugerido = 'formalizada';

  // Desfase: el estatus actual exige un umbral que el pagado ya no cubre.
  let desfase = false;
  if (status in RANK) {
    const req = RANK[status as PaymentStatus];
    if (req >= RANK.formalizada && pagado < objApartar) desfase = true;
    if (req >= RANK.liquidada && pagado < objFiniquito) desfase = true;
  }

  return { total, pagado, saldo, plan, planPendiente: false, sugerido, desfase };
}

/** ¿`sugerido` está más adelante que el estatus actual? (para proponer avanzar) */
export function esUpgrade(actual: string, sugerido: PaymentStatus | null): boolean {
  if (!sugerido) return false;
  // En standby o cancelado, ningún pago lo regresa a la agenda por su cuenta: eso
  // solo lo hace "Reprogramar". Sin esto, `standby` (que no tiene rango) contaba
  // como cero y el primer pago lo devolvía a formalizada con su fecha vieja.
  if (sueltaLaFecha(actual)) return false;
  const actualRank = actual in RANK ? RANK[actual as PaymentStatus] : 0;
  return RANK[sugerido] > actualRank;
}
