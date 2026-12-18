import { describe, it, expect } from 'vitest';
import { computeQuote, porPersonaDelNivel } from './engine.js';
import { centavos, sumarDinero } from '../dinero.js';
import type { Catalog, QuoteBreakdown } from '../types.js';
import type { QuoteSelection } from '../schemas.js';

/**
 * Centavos en todo el motor (17-dic-2026, "no deja poner decimales en ningún
 * campo… si pones música no puedes poner 3,987.35"). Los servicios del evento ya
 * los aceptaban en el servidor; desde hoy también el catálogo (servicios,
 * alimentos, DJ, capilla y rentas). Lo que se cuida: que los bloques sigan
 * cuadrando al centavo (renta + otros = total; subtotal + IVA = total) y que un
 * precio con centavos no se redondee a pesos en el camino.
 */
const catalogo: Catalog = {
  ivaRate: 0.16,
  extraHourRate: 0.05,
  foodDiscountRate: 0,
  capillaSabado: 5000.5,
  djHoraExtraByEventType: { boda: 2950.75 },
  rentalPrices: [
    { spaceId: 'jardin', min: 1, max: 100, prices: { viernes: 40000, viernesEspecial: 40000, sabado: 45000.5, domAJue: 30000 } },
    { spaceId: 'jardin', min: 101, max: 200, prices: { viernes: 50000, viernesEspecial: 50000, sabado: 55000.25, domAJue: 40000 } },
  ],
  rentalPricesFlat: [],
  flatRentalEventTypeIds: [],
  foodPackages: [
    {
      id: 'conIva', eventTypeId: 'boda', name: 'Con IVA', ivaIncluded: true,
      brackets: [{ packageId: 'conIva', min: 1, max: null, pricePerPerson: 450.5 }],
    },
    {
      id: 'sinIva', eventTypeId: 'boda', name: 'Sin IVA', ivaIncluded: false,
      brackets: [{ packageId: 'sinIva', min: 1, max: null, pricePerPerson: 1019 }],
    },
  ],
  addOns: [
    { id: 'pista', name: 'Pista', kind: 'fijo', price: 1234.56, activo: true },
    { id: 'copa', name: 'Copa', kind: 'porPersona', price: 12.34, activo: true },
    { id: 'silla', name: 'Silla', kind: 'porUnidad', price: 35.5, activo: true },
  ],
};

function sel(extra: Partial<QuoteSelection> = {}): QuoteSelection {
  return {
    fecha: '2027-05-08', // sábado
    invitados: 150,
    spaceIds: ['jardin'],
    horasExtra: 0,
    usaCapilla: false,
    usaDjHoraExtra: false,
    addOns: [],
    extras: [],
    ...extra,
  };
}

/** Los bloques cuadran al centavo, sin el ruido de la coma flotante. */
function cuadra(b: QuoteBreakdown): void {
  expect(sumarDinero(b.rentaTotal, b.otrosTotal ?? 0)).toBe(b.total);
  expect(sumarDinero(b.subtotal, b.iva)).toBe(b.total);
  expect(sumarDinero(b.rentaSubtotal ?? 0, b.rentaIva ?? 0)).toBe(b.rentaTotal);
  expect(sumarDinero(b.otrosSubtotal ?? 0, b.otrosIva ?? 0)).toBe(b.otrosTotal);
  // Ningún total trae más de dos decimales.
  for (const n of [b.total, b.subtotal, b.iva, b.rentaTotal, b.otrosTotal ?? 0]) expect(centavos(n)).toBe(n);
}

const linea = (b: QuoteBreakdown, concepto: string) => b.lines.find((l) => l.concepto === concepto)!;

describe('servicios del evento con centavos', () => {
  it('monto fijo de 3,987.35 (el grupo musical) entra tal cual y el total cuadra', () => {
    const b = computeQuote(catalogo, sel({ extras: [{ nombre: 'Música', kind: 'fijo', monto: 3987.35, cantidad: 1 }] }));
    expect(linea(b, 'Música').monto).toBe(3987.35);
    expect(b.otrosTotal).toBe(3987.35);
    expect(b.total).toBe(sumarDinero(55000.25, 3987.35));
    cuadra(b);
  });

  it('por persona y por unidad con centavos: × invitados y × cantidad, al centavo', () => {
    const b = computeQuote(
      catalogo,
      sel({
        extras: [
          { nombre: 'Música', kind: 'fijo', monto: 3987.35, cantidad: 1 },
          { nombre: 'Postre', kind: 'porPersona', monto: 123.45, cantidad: 1 },
          { nombre: 'Velas', kind: 'porUnidad', monto: 99.99, cantidad: 3 },
        ],
      }),
    );
    expect(linea(b, 'Postre').monto).toBe(18517.5); // 123.45 × 150
    expect(linea(b, 'Velas').monto).toBe(299.97); // 99.99 × 3
    expect(linea(b, 'Postre').ref?.precioUnitario).toBe(123.45);
    expect(b.otrosTotal).toBe(sumarDinero(3987.35, 18517.5, 299.97));
    cuadra(b);
  });

  it('centavos que suman feo en coma flotante (0.1 + 0.2) igual cuadran', () => {
    const b = computeQuote(
      catalogo,
      sel({
        extras: [
          { nombre: 'A', kind: 'fijo', monto: 0.1, cantidad: 1 },
          { nombre: 'B', kind: 'fijo', monto: 0.2, cantidad: 1 },
          { nombre: 'C', kind: 'porPersona', monto: 0.07, cantidad: 1 },
        ],
      }),
    );
    expect(b.otrosTotal).toBe(10.8); // 0.1 + 0.2 + 0.07 × 150
    cuadra(b);
  });
});

describe('catálogo con centavos', () => {
  it('servicio del catálogo: el precio con centavos se respeta en fijo, por persona y por unidad', () => {
    const b = computeQuote(
      catalogo,
      sel({
        addOns: [
          { addOnId: 'pista', cantidad: 1 },
          { addOnId: 'copa', cantidad: 1 },
          { addOnId: 'silla', cantidad: 7 },
        ],
      }),
    );
    expect(linea(b, 'Pista').monto).toBe(1234.56);
    expect(linea(b, 'Pista').ref?.precioUnitario).toBe(1234.56);
    expect(linea(b, 'Copa').monto).toBe(1851); // 12.34 × 150
    expect(linea(b, 'Silla').monto).toBe(248.5); // 35.5 × 7
    // Sin IVA en el catálogo: el bloque le suma 16%.
    expect(b.otrosSubtotal).toBe(sumarDinero(1234.56, 1851, 248.5));
    expect(b.otrosTotal).toBe(centavos(sumarDinero(1234.56, 1851, 248.5) * 1.16));
    cuadra(b);
  });

  it('renta con centavos: el salón se cobra al centavo', () => {
    const b = computeQuote(catalogo, sel({ invitados: 80 }));
    expect(b.lines.find((l) => l.spaceId === 'jardin')!.monto).toBe(45000.5);
    expect(b.rentaTotal).toBe(45000.5);
    cuadra(b);
  });

  it('capilla en sábado y DJ por hora extra con centavos', () => {
    const b = computeQuote(
      catalogo,
      sel({ usaCapilla: true, usaDjHoraExtra: true, horasExtra: 2, eventTypeId: 'boda' }),
    );
    expect(linea(b, 'Capilla').monto).toBe(5000.5);
    expect(linea(b, 'DJ Hora extra').monto).toBe(5901.5); // 2950.75 × 2
    cuadra(b);
  });

  it('alimentos con IVA incluido y centavos: × invitados, y la persona extra sugerida no pierde los centavos', () => {
    const b = computeQuote(catalogo, sel({ eventTypeId: 'boda', foodPackageId: 'conIva' }));
    expect(linea(b, 'Alimentos Con IVA').monto).toBe(67575); // 450.5 × 150
    cuadra(b);
    expect(porPersonaDelNivel(catalogo, sel({ eventTypeId: 'boda', foodPackageId: 'conIva' })).alimentos).toBe(450.5);
  });

  it('alimentos sin IVA en pesos enteros: la persona extra se sigue sugiriendo en pesos redondos', () => {
    // 1,019 + 16% = 1,182.04 → 1,182, como antes del 17-dic-2026.
    expect(porPersonaDelNivel(catalogo, sel({ eventTypeId: 'boda', foodPackageId: 'sinIva' })).alimentos).toBe(1182);
  });

  it('todo junto (catálogo y servicios del evento con centavos) cuadra al centavo', () => {
    const b = computeQuote(
      catalogo,
      sel({
        eventTypeId: 'boda',
        foodPackageId: 'sinIva',
        usaCapilla: true,
        usaDjHoraExtra: true,
        horasExtra: 1,
        addOns: [
          { addOnId: 'pista', cantidad: 1 },
          { addOnId: 'copa', cantidad: 1 },
        ],
        extras: [
          { nombre: 'Música', kind: 'fijo', monto: 3987.35, cantidad: 1 },
          { nombre: 'Postre', kind: 'porPersona', monto: 123.45, cantidad: 1 },
        ],
        descuentoPct: 7.5,
        descuentoMotivo: 'promoción de prueba',
      }),
    );
    cuadra(b);
  });
});
