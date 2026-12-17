import { describe, it, expect } from 'vitest';
import { numeroDeFactura, serieFolioDeXml } from './numero.js';

// Un XML timbrado recortado: lo que importa es la etiqueta del Comprobante.
const xml = (atributos: string, cuerpo = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" ${atributos}>${cuerpo}</cfdi:Comprobante>`;

describe('serie y folio del XML timbrado', () => {
  it('los lee de la etiqueta del Comprobante, en cualquier orden', () => {
    expect(serieFolioDeXml(xml('Version="4.0" Serie="A" Folio="123" Total="100.00"'))).toEqual({ serie: 'A', folio: '123' });
    expect(serieFolioDeXml(xml('Folio="77" Total="1" Serie="HSA"'))).toEqual({ serie: 'HSA', folio: '77' });
  });

  it('acepta comillas simples, saltos de línea y entidades', () => {
    expect(serieFolioDeXml(xml("Version='4.0'\n  Serie='A&amp;B'\n  Folio='9'"))).toEqual({ serie: 'A&B', folio: '9' });
  });

  it('no confunde el Folio de otra etiqueta ni un atributo que termine en Folio', () => {
    const cuerpo = '<cfdi:Complemento><pago20:DoctoRelacionado Folio="999" Serie="Z"/></cfdi:Complemento>';
    expect(serieFolioDeXml(xml('Version="4.0" Total="1"', cuerpo))).toEqual({ serie: null, folio: null });
    expect(serieFolioDeXml(xml('NoFolio="5" Serie="A"'))).toEqual({ serie: 'A', folio: null });
  });

  it('sin Comprobante o con XML vacío, null', () => {
    expect(serieFolioDeXml('<cfdi:Comprobante/>')).toEqual({ serie: null, folio: null });
    expect(serieFolioDeXml('')).toEqual({ serie: null, folio: null });
    expect(serieFolioDeXml('no es xml')).toEqual({ serie: null, folio: null });
  });

  it('un atributo vacío cuenta como que no vino', () => {
    expect(serieFolioDeXml(xml('Serie="" Folio="  "'))).toEqual({ serie: null, folio: null });
  });
});

describe('número de factura', () => {
  it('serie-folio, solo folio, o null sin folio', () => {
    expect(numeroDeFactura('A', '123')).toBe('A-123');
    expect(numeroDeFactura(null, '123')).toBe('123');
    expect(numeroDeFactura(' ', '123')).toBe('123');
    expect(numeroDeFactura('A', null)).toBeNull();
    expect(numeroDeFactura(undefined, '')).toBeNull();
  });
});
