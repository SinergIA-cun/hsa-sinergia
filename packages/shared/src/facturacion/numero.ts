/*
 * El número de una factura: su serie y su folio (17-dic-2026). El cliente lo
 * pidió en el cotizador y en la columna FACTURA del BI. El UUID es el folio
 * fiscal; el número es lo que la gente lee ("A-123").
 */

const ENTIDADES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Quita las entidades XML de un valor de atributo. */
function sinEntidades(v: string): string {
  return v.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) => {
    if (e.startsWith('#x')) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith('#')) return String.fromCodePoint(parseInt(e.slice(1), 10));
    return ENTIDADES[e] ?? '';
  });
}

/**
 * Serie y Folio del XML timbrado. Solo se leen de la etiqueta de apertura del
 * `cfdi:Comprobante` (los atributos van en cualquier orden): los complementos
 * tienen sus propios "Folio" que no son el de la factura. Si no vienen, `null`.
 */
export function serieFolioDeXml(xml: string): { serie: string | null; folio: string | null } {
  const etiqueta = /<(?:[\w.-]+:)?Comprobante\b((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(xml)?.[1];
  if (!etiqueta) return { serie: null, folio: null };
  const atributos = new Map<string, string>();
  for (const m of etiqueta.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    atributos.set(m[1]!, sinEntidades(m[2] ?? m[3] ?? '').trim());
  }
  const de = (nombre: string) => atributos.get(nombre) || null;
  return { serie: de('Serie'), folio: de('Folio') };
}

/** "A-123", o solo "123" sin serie. Sin folio no hay número: `null`. */
export function numeroDeFactura(serie: string | null | undefined, folio: string | null | undefined): string | null {
  const f = folio?.trim();
  if (!f) return null;
  const s = serie?.trim();
  return s ? `${s}-${f}` : f;
}
