import type { PrismaClient } from '@hsa/database';
import { numeroDeFactura } from '@hsa/shared';

/*
 * El número de factura de cada pago (17-dic-2026), para el cotizador y para la
 * columna FACTURA del BI. No se guarda en el pago: sale de `FacturaPac` por el
 * UUID, igual que el panel. Así una cancelación en el PAC se ve sola.
 */

export interface NumeroFactura {
  serie: string | null;
  folio: string | null;
  /** "A-123", o solo el folio. `null` si aún no se conoce el folio. */
  numero: string | null;
  cancelada: boolean;
}

/** Los números de varias facturas en una consulta, por UUID en MAYÚSCULAS. */
export async function numerosDeFactura(db: PrismaClient, uuids: (string | null | undefined)[]): Promise<Map<string, NumeroFactura>> {
  // `FacturaPac.uuid` ya va en mayúsculas; un UUID capturado a mano puede no.
  const unicos = [...new Set(uuids.filter((u): u is string => !!u).map((u) => u.toUpperCase()))];
  if (unicos.length === 0) return new Map();
  const facturas = await db.facturaPac.findMany({
    where: { uuid: { in: unicos } },
    select: { uuid: true, serie: true, folio: true, cancelada: true },
  });
  return new Map(
    facturas.map((f) => [f.uuid.toUpperCase(), { serie: f.serie, folio: f.folio, numero: numeroDeFactura(f.serie, f.folio), cancelada: f.cancelada }]),
  );
}

/**
 * Los dos campos que se agregan a un pago. Sin UUID o sin la factura en el
 * espejo del PAC: `null` en los dos (todavía no se sabe).
 */
export function camposDeFactura(numeros: Map<string, NumeroFactura>, uuid: string | null | undefined) {
  const n = uuid ? numeros.get(uuid.toUpperCase()) : undefined;
  return { facturaNumero: n?.numero ?? null, facturaCancelada: n ? n.cancelada : null };
}
