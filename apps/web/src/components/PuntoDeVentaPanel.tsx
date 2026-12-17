import { SeccionPlegable } from './SeccionPlegable.tsx';
import { Fragment, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Receipt, ShoppingBag } from 'lucide-react';
import { ReciboWhatsApp, type ClienteContacto } from './ReciboWhatsApp.tsx';
import { centavos, describirFormasPago, formatFolio, PRODUCTO_INFO } from '@hsa/shared';
import { api, API_BASE } from '../lib/api.ts';
import { formatMXN } from '../lib/money.ts';
import { formatEventDate } from '../lib/date.ts';
import { Button, Field, MoneyInput, TextInput } from './ui.tsx';
import { FormasPagoCampo, errorFormas, formasEnFormData, formasIniciales } from './FormasPagoCampo.tsx';
import { apiErrorMessage } from './admin/shared.tsx';
import type { CuentaEvento, ProductoPuntoDeVenta } from '../lib/types.ts';
import { NotasCampo } from './NotasPago.tsx';
import { ComisionServicio, type DatosComision } from './ComisionServicio.tsx';

/**
 * El punto de venta del evento.
 *
 * Lo que se vende después de contratar se carga aquí, como en una caja: "durante
 * el evento quieren extender, entonces agrego un producto a su cuenta que es
 * horas extras y pongo cuántas fueron" (el dueño). Multas, daños, invitados de
 * más y gastos imprevistos, igual.
 *
 * Todo lo que se carga SUBE el valor del evento y se cobra con sus pagos, salvo
 * multas y daños (30-oct-2026): esos no son ingreso del evento, se cobran en esta
 * cuenta aparte, cada cobro con su folio de la serie I, y todo le llega al BI.
 */

const hoy = () => new Date().toISOString().slice(0, 10);

export function PuntoDeVentaPanel({
  quoteId,
  publicToken,
  cliente,
  cuenta,
  productos,
  isAdmin,
  readOnly = false,
}: {
  quoteId: string;
  publicToken: string;
  /** A quién se le manda el recibo por WhatsApp. */
  cliente?: ClienteContacto | null;
  cuenta: CuentaEvento;
  productos: ProductoPuntoDeVenta[];
  isAdmin: boolean;
  readOnly?: boolean;
}) {
  const qc = useQueryClient();
  const refrescar = async () => {
    await qc.invalidateQueries({ queryKey: ['quote', quoteId] });
    await qc.invalidateQueries({ queryKey: ['quotes'] });
  };

  const cargosVivos = cuenta.cargos.filter((c) => !c.anuladoAt);

  // Proveedor y comisión de un cargo (11-nov-2026: el grupo musical). Se edita en su renglón.
  const [comisionDe, setComisionDe] = useState<string | null>(null);
  const [borrador, setBorrador] = useState<DatosComision>({});
  const [guardandoComision, setGuardandoComision] = useState(false);
  async function guardarComision(cargoId: string) {
    setGuardandoComision(true);
    try {
      await api.patch(`/api/quotes/${quoteId}/cargos/${cargoId}/comision`, {
        proveedor: borrador.proveedor?.trim() || null,
        proveedorId: borrador.proveedorId ?? null,
        productoProveedorId: borrador.productoProveedorId ?? null,
        comisionPct: borrador.comisionPct ?? null,
        comisionMonto: borrador.comisionMonto ?? null,
      });
      setComisionDe(null);
      await refrescar();
    } catch (e) {
      window.alert(apiErrorMessage(e, 'No se pudo guardar la comisión.'));
    } finally {
      setGuardandoComision(false);
    }
  }

  async function anular(cargoId: string) {
    const motivo = window.prompt('Motivo de la anulación:');
    if (!motivo) return;
    try {
      await api.patch(`/api/quotes/${quoteId}/cargos/${cargoId}/anular`, { motivo });
      await refrescar();
    } catch (e) {
      window.alert(apiErrorMessage(e, 'No se pudo anular el cargo.'));
    }
  }

  async function anularCobro(paymentId: string) {
    const motivo = window.prompt('Motivo de la anulación del cobro:');
    if (!motivo) return;
    try {
      await api.patch(`/api/quotes/${quoteId}/payments/${paymentId}/anular`, { motivo });
      await refrescar();
    } catch (e) {
      window.alert(apiErrorMessage(e, 'No se pudo anular el cobro.'));
    }
  }

  return (
    <SeccionPlegable
      titulo={
        <>
          <ShoppingBag size={18} className="text-gold" /> Punto de venta · cuenta del evento
        </>
      }
      resumen={`Cargado ${formatMXN(cuenta.total)} · Por cobrar ${formatMXN(cuenta.saldo)}`}
      abiertaAlInicio={false}
      className="mt-8"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="max-w-xl text-sm text-charcoal-soft">
            Lo que se agrega después de contratar. <strong>Todo se suma al contrato</strong>: sube
            el total del evento y se cobra con sus pagos. Solo las multas y los daños no cambian el
            valor del evento y se cobran aquí, aparte.
          </p>
        </div>
        <div className="grid grid-cols-3 gap-4 text-center">
          <Cifra etiqueta="Cargado" valor={cuenta.total} />
          <Cifra etiqueta="Cobrado" valor={cuenta.pagado} />
          <Cifra etiqueta="Por cobrar" valor={cuenta.saldo} resaltar />
        </div>
      </div>

      {!readOnly && <AgregarCargo quoteId={quoteId} productos={productos} onListo={refrescar} />}

      {cuenta.cargos.length > 0 && (
        <table className="mt-6 w-full text-sm">
          <thead>
            <tr className="border-b border-cream-300 text-left text-[0.65rem] uppercase tracking-wide text-charcoal-soft">
              <th className="py-2 font-medium">Fecha</th>
              <th className="py-2 font-medium">Concepto</th>
              <th className="py-2 text-right font-medium">Cantidad</th>
              <th className="py-2 text-right font-medium">Precio</th>
              <th className="py-2 text-right font-medium">Total</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-cream-200">
            {cuenta.cargos.map((c) => (
              <Fragment key={c.id}>
              <tr className={c.anuladoAt ? 'text-charcoal-soft line-through' : ''}>
                <td className="py-2 pr-3">{formatEventDate(c.fecha)}</td>
                <td className="py-2 pr-3">
                  {c.descripcion}
                  {c.descripcion !== PRODUCTO_INFO[c.producto].nombre && (
                    <span className="block text-xs text-charcoal-soft">{PRODUCTO_INFO[c.producto].nombre}</span>
                  )}
                  {c.sumaAlContrato && (
                    <span className="mt-0.5 inline-block rounded-full bg-gold/15 px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide text-gold">
                      En el contrato
                    </span>
                  )}
                  {(c.proveedor || c.comisionPct != null || c.comisionMonto != null) && (
                    <span className="block text-xs text-charcoal-soft">
                      {[
                        c.proveedor,
                        c.comisionMonto != null
                          ? `comisión ${formatMXN(c.comisionMonto)}`
                          : c.comisionPct != null
                            ? `comisión ${c.comisionPct}%`
                            : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                  {c.anuladoAt && c.motivoAnulacion && (
                    <span className="block text-xs text-wine no-underline">Anulado: {c.motivoAnulacion}</span>
                  )}
                </td>
                <td className="py-2 text-right tabular-nums">{c.cantidad}</td>
                <td className="py-2 text-right tabular-nums">{formatMXN(c.precioUnitario)}</td>
                <td className="py-2 text-right tabular-nums">{formatMXN(c.total)}</td>
                <td className="space-x-3 whitespace-nowrap py-2 pl-3 text-right">
                  {!readOnly && !c.anuladoAt && (
                    <button
                      type="button"
                      onClick={() => {
                        setComisionDe(comisionDe === c.id ? null : c.id);
                        setBorrador({
                          proveedor: c.proveedor,
                          proveedorId: c.proveedorId,
                          productoProveedorId: c.productoProveedorId,
                          comisionPct: c.comisionPct,
                          comisionMonto: c.comisionMonto,
                        });
                      }}
                      className="text-xs text-charcoal-soft hover:text-ink hover:underline"
                    >
                      Comisión
                    </button>
                  )}
                  {isAdmin && !readOnly && !c.anuladoAt && (
                    <button type="button" onClick={() => anular(c.id)} className="text-xs text-wine hover:underline">
                      Anular
                    </button>
                  )}
                </td>
              </tr>
              {comisionDe === c.id && (
                <tr>
                  <td colSpan={6} className="pb-3">
                    <div className="space-y-2 rounded-lg bg-cream-200/60 px-3 py-2">
                      <p className="text-xs text-charcoal-soft">
                        Quién da este servicio y cuánto le paga a la hacienda. No cambia lo que se cobra.
                      </p>
                      <ComisionServicio
                        valor={borrador}
                        base={c.total}
                        onChange={(patch) => setBorrador((b) => ({ ...b, ...patch }))}
                        disabled={guardandoComision}
                      />
                      <div className="flex justify-end gap-2">
                        <Button variant="ghost" onClick={() => setComisionDe(null)} disabled={guardandoComision}>
                          Cancelar
                        </Button>
                        <Button variant="gold" onClick={() => guardarComision(c.id)} disabled={guardandoComision}>
                          {guardandoComision ? 'Guardando…' : 'Guardar comisión'}
                        </Button>
                      </div>
                    </div>
                  </td>
                </tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}

      {!readOnly && cargosVivos.length > 0 && cuenta.saldo > 0 && (
        // `key`: al cambiar el saldo (otro cargo, un cobro) el formulario se arma
        // de nuevo con el monto pendiente, en vez de quedarse con el anterior.
        <CobrarCuenta key={cuenta.saldo} quoteId={quoteId} saldo={cuenta.saldo} onListo={refrescar} />
      )}

      {cuenta.pagos.length > 0 && (
        <div className="mt-6">
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-ink-500">Cobros de la cuenta</h4>
          <ul className="divide-y divide-cream-200 text-sm">
            {cuenta.pagos.map((p) => (
              <li
                key={p.id}
                className={`flex flex-wrap items-center justify-between gap-2 py-2 ${p.anuladoAt ? 'line-through opacity-50' : ''}`}
              >
                <span>
                  <span className="font-medium text-charcoal-soft">{formatFolio(p.folio, p.folioLetra)}</span> ·{' '}
                  {formatEventDate(p.fecha)} · {describirFormasPago(p)}
                </span>
                <span className="flex items-center gap-3">
                  <span className="tabular-nums">{formatMXN(p.monto)}</span>
                  {!p.anuladoAt && (
                    <a
                      href={`/c/${publicToken}/recibo/${p.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-gold hover:underline"
                    >
                      <Receipt size={12} /> Ver recibo
                    </a>
                  )}
                  {!p.anuladoAt && <ReciboWhatsApp cliente={cliente} publicToken={publicToken} pago={p} />}
                  {isAdmin && !readOnly && !p.anuladoAt && (
                    <button type="button" onClick={() => anularCobro(p.id)} className="text-xs text-wine hover:underline">
                      Anular
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </SeccionPlegable>
  );
}

function Cifra({ etiqueta, valor, resaltar = false }: { etiqueta: string; valor: number; resaltar?: boolean }) {
  return (
    <div>
      <p className="text-[0.65rem] uppercase tracking-wide text-charcoal-soft">{etiqueta}</p>
      <p className={`font-display text-xl tabular-nums ${resaltar && valor > 0 ? 'text-gold' : 'text-ink'}`}>
        {formatMXN(valor)}
      </p>
    </div>
  );
}

/** Elegir el producto, cuántos y a qué precio. El precio sugerido se puede corregir. */
function AgregarCargo({
  quoteId,
  productos,
  onListo,
}: {
  quoteId: string;
  productos: ProductoPuntoDeVenta[];
  onListo: () => Promise<void>;
}) {
  const [elegido, setElegido] = useState<ProductoPuntoDeVenta | null>(null);
  const [cantidad, setCantidad] = useState('1');
  const [precio, setPrecio] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [fecha, setFecha] = useState(hoy);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Quién da lo que se vende y su comisión; un producto de "Proveedores" la llena (11-nov-2026).
  const [comision, setComision] = useState<DatosComision>({});

  function elegir(p: ProductoPuntoDeVenta) {
    setElegido(p);
    setCantidad('1');
    setPrecio(p.precioSugerido != null ? String(p.precioSugerido) : '');
    setDescripcion('');
    setComision({});
    setError('');
  }

  // En centavos, igual que el servidor (17-dic-2026): 3 × 3,987.35 da 11,962.05 y no 11,962.050000000001.
  const total = centavos((Number(cantidad) || 0) * (Number(precio) || 0));

  async function guardar(e: FormEvent) {
    e.preventDefault();
    if (!elegido) return;
    setError('');
    if (!(Number(cantidad) > 0) || !(Number(precio) > 0)) {
      setError('Captura cuántos y el precio.');
      return;
    }
    if (elegido.pideDescripcion && !descripcion.trim()) {
      setError('Describe qué pasó: sin descripción no se puede cobrar ni aclarar después.');
      return;
    }
    setBusy(true);
    try {
      await api.post(`/api/quotes/${quoteId}/cargos`, {
        producto: elegido.producto,
        cantidad: Number(cantidad),
        precioUnitario: Number(precio),
        descripcion: descripcion.trim() || undefined,
        fecha,
        proveedor: comision.proveedor?.trim() || null,
        proveedorId: comision.proveedorId ?? null,
        productoProveedorId: comision.productoProveedorId ?? null,
        comisionPct: comision.comisionPct ?? null,
        comisionMonto: comision.comisionMonto ?? null,
      });
      setElegido(null);
      await onListo();
    } catch (err) {
      setError(apiErrorMessage(err, 'No se pudo agregar a la cuenta.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-5">
      <div className="flex flex-wrap gap-2">
        {productos.map((p) => (
          <button
            key={p.producto}
            type="button"
            onClick={() => elegir(p)}
            className={`rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
              elegido?.producto === p.producto
                ? 'border-gold bg-gold/10 text-ink'
                : 'border-ink/12 bg-white/60 text-ink hover:border-ink/30'
            }`}
          >
            <span className="block font-medium">{p.nombre}</span>
            <span className="block text-xs text-charcoal-soft">
              {p.precioSugerido != null ? `${formatMXN(p.precioSugerido)} c/u` : 'Precio a capturar'}
              {p.afectaContrato && ' · suma al contrato'}
            </span>
          </button>
        ))}
      </div>

      {elegido && (
        <form onSubmit={guardar} className="mt-4 grid gap-3 rounded-lg border border-cream-300 bg-cream-50 p-4 sm:grid-cols-4">
          <Field label={`Cuántos (${elegido.unidad})`}>
            <TextInput
              inputMode="numeric"
              value={cantidad}
              onChange={(e) => setCantidad(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
          <Field
            label="Precio c/u (con IVA)"
            hint={
              elegido.precio === 'horaDeRenta'
                ? 'Sugerido: 5% de la renta del evento.'
                : elegido.precio === 'rentaPorPersona'
                  ? 'Sugerido: la renta de una persona en el nivel del evento.'
                  : elegido.precio === 'alimentosPorPersona'
                    ? 'Sugerido: el precio por persona de su paquete, con IVA. Se le paga al proveedor.'
                    : undefined
            }
          >
            <MoneyInput value={precio} onValue={setPrecio} />
          </Field>
          <Field label="Fecha">
            <TextInput type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} />
          </Field>
          <div className="flex items-end">
            <p className="font-display text-2xl tabular-nums text-ink">{formatMXN(total)}</p>
          </div>
          <div className="sm:col-span-4">
            <Field label={elegido.pideDescripcion ? 'Qué pasó' : 'Descripción (opcional)'}>
              <TextInput
                value={descripcion}
                onChange={(e) => setDescripcion(e.target.value)}
                placeholder={elegido.pideDescripcion ? 'ej. Rompieron dos sillas Tiffany' : elegido.nombre}
              />
            </Field>
          </div>
          {/* Multas y daños no son la venta de un proveedor: sin comisión. */}
          {elegido.producto !== 'multa' && elegido.producto !== 'danos' && (
            <div className="sm:col-span-4">
              <ComisionServicio
                valor={comision}
                base={total}
                onChange={(patch) => setComision((c) => ({ ...c, ...patch }))}
                onProducto={(p) => {
                  setDescripcion(p.nombre);
                  if (p.precio != null) setPrecio(String(p.precio));
                }}
              />
            </div>
          )}
          {error && <p className="text-sm text-wine sm:col-span-4">{error}</p>}
          <div className="flex gap-2 sm:col-span-4">
            <Button type="submit" variant="gold" disabled={busy}>
              {busy ? 'Agregando…' : 'Agregar a la cuenta'}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setElegido(null)}>
              Cancelar
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Cobrar lo que debe la cuenta, con las mismas formas de pago que cualquier cobro. */
function CobrarCuenta({ quoteId, saldo, onListo }: { quoteId: string; saldo: number; onListo: () => Promise<void> }) {
  const [monto, setMonto] = useState(String(saldo));
  const [formas, setFormas] = useState(() => formasIniciales('tarjetaCredito'));
  const [fecha, setFecha] = useState(hoy);
  const [referencia, setReferencia] = useState('');
  const [notas, setNotas] = useState('');
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const apiBase = API_BASE;

  async function cobrar(e: FormEvent) {
    e.preventDefault();
    setError('');
    setOk('');
    const n = Number(monto);
    if (!(n > 0)) {
      setError('Captura el monto a cobrar.');
      return;
    }
    const errorDeFormas = errorFormas(formas, n);
    if (errorDeFormas) {
      setError(errorDeFormas);
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set('monto', String(n));
      fd.set('fecha', fecha);
      fd.set('destino', 'cargos');
      formasEnFormData(fd, formas);
      if (referencia.trim()) fd.set('referencia', referencia.trim());
      if (notas.trim()) fd.set('notas', notas.trim());
      const res = await fetch(`${apiBase}/api/quotes/${quoteId}/payments`, { method: 'POST', credentials: 'include', body: fd });
      const cuerpo = (await res.json().catch(() => null)) as { error?: string; payment?: { folio: number } } | null;
      if (!res.ok) throw new Error(cuerpo?.error ?? 'No se pudo registrar el cobro.');
      setOk(`Cobro registrado con el folio ${formatFolio(cuerpo?.payment?.folio)}.`);
      setFormas(formasIniciales('tarjetaCredito'));
      setReferencia('');
      setNotas('');
      await onListo();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo registrar el cobro.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={cobrar} className="mt-6 grid gap-3 border-t border-cream-200 pt-5 sm:grid-cols-2">
      <h4 className="font-display text-lg text-ink sm:col-span-2">Cobrar la cuenta</h4>
      <Field label="Monto" hint={`Debe ${formatMXN(saldo)}.`}>
        <MoneyInput value={monto} onValue={setMonto} />
      </Field>
      <Field label="Fecha">
        <TextInput type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} />
      </Field>
      <FormasPagoCampo value={formas} onChange={setFormas} monto={Number(monto) || 0} />
      <Field label="Referencia (opcional)">
        <TextInput value={referencia} onChange={(e) => setReferencia(e.target.value)} />
      </Field>
      <div className="sm:col-span-2">
        <NotasCampo value={notas} onChange={setNotas} />
      </div>
      {error && <p className="text-sm text-wine sm:col-span-2">{error}</p>}
      {ok && <p className="text-sm text-emerald-700 sm:col-span-2">{ok}</p>}
      <div className="sm:col-span-2">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Cobrando…' : 'Cobrar'}
        </Button>
      </div>
    </form>
  );
}
