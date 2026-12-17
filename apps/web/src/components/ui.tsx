import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type SelectHTMLAttributes,
  type ReactNode,
} from 'react';
import { cn } from '../lib/cn.ts';

type Variant = 'primary' | 'gold' | 'outline' | 'ghost';

const variants: Record<Variant, string> = {
  primary: 'bg-ink text-cream hover:bg-ink-700 shadow-sm',
  gold: 'bg-gold text-cream hover:bg-gold-400 shadow-sm',
  outline: 'border border-ink/25 text-ink hover:border-ink/50 hover:bg-ink/5',
  ghost: 'text-ink hover:bg-ink/5',
};

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }
>(function Button({ className, variant = 'primary', ...props }, ref) {
  return (
    <button
      ref={ref}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium tracking-wide',
        'transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/60 focus-visible:ring-offset-2 focus-visible:ring-offset-cream',
        variants[variant],
        className,
      )}
      {...props}
    />
  );
});

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.08em] text-ink-500">
        {label}
      </span>
      {children}
      {hint && !error && <span className="mt-1 block text-xs text-charcoal-soft">{hint}</span>}
      {error && <span className="mt-1 block text-xs text-wine">{error}</span>}
    </label>
  );
}

const inputBase =
  'w-full rounded-lg border border-ink/15 bg-white/70 px-3.5 py-2.5 text-sm text-charcoal ' +
  'placeholder:text-charcoal-soft/60 transition-colors ' +
  'focus:border-gold focus:outline-none focus:ring-2 focus:ring-gold/30 ' +
  // Sin esto un campo deshabilitado se ve idéntico a uno editable: el fondo propio
  // pisa el gris que el navegador aplicaría por omisión.
  'disabled:cursor-not-allowed disabled:bg-ink/5 disabled:text-charcoal-soft';

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function TextInput({ className, ...props }, ref) {
    return <input ref={ref} className={cn(inputBase, className)} {...props} />;
  },
);

/** Solo los dígitos, sin ceros a la izquierda. Es el valor que viaja al estado. */
function soloDigitos(v: unknown): string {
  return String(v ?? '')
    .replace(/\D/g, '')
    .replace(/^0+(?=\d)/, '');
}

/**
 * Lo que se tecleó, limpio: dígitos y un punto con a lo más dos decimales
 * ("7,850.505" → "7850.50"). Las comas son de millar: se quitan.
 */
export function limpiarMonto(v: unknown): string {
  const texto = String(v ?? '').replace(/[^\d.]/g, '');
  const punto = texto.indexOf('.');
  if (punto === -1) return soloDigitos(texto);
  const entero = soloDigitos(texto.slice(0, punto)) || '0';
  const decimales = texto.slice(punto + 1).replace(/\./g, '').slice(0, 2);
  return `${entero}.${decimales}`;
}

/** Lo que cuenta para colocar el cursor: dígitos y el punto (las comas no). */
const SIGNIFICATIVO = /[\d.]/;

/** ¿Dicen la misma cantidad? "3987." = "3987" = "3987.0"; "" cuenta como 0. */
function mismaCifra(a: string, b: string): boolean {
  // Vacío y "0" NO son la misma cifra: en el DJ vacío es «no se ofrece» y 0 es
  // «gratis»; si el padre pasa de uno a otro, el campo debe mostrarlo.
  if ((a === '') !== (b === '')) return false;
  return Number(a) === Number(b);
}

/**
 * Campo de dinero con signo de pesos y comas de millar.
 *
 * `125300` y `125,300` se leen distinto, y el segundo es el que evita teclear un
 * cero de más sin notarlo. El estado guarda la cifra pelona ("7850.50"): quien lo
 * usa la convierte con `Number()`.
 *
 * Acepta centavos (Jorge, 15-oct-2026). Desde el 17-dic-2026 también en el
 * catálogo: ya no hay campos de dinero en pesos enteros.
 *
 * Lo tecleado se guarda como borrador propio (17-dic-2026, "no deja poner
 * decimales"): hay quien guarda el monto como `number` y lo regresa con
 * `String(n)`, y así "3987." volvía como "3987" y el punto se perdía en la misma
 * tecla. Ahora el borrador solo se reemplaza cuando el `value` de afuera dice
 * OTRA cantidad (un producto elegido, un reinicio del formulario); si dice la
 * misma, se queda lo tecleado, con su punto o su cero final.
 *
 * No es `type="number"`: ese no admite comas y además trae la ruedita del ratón,
 * que sobre un campo de dinero cambia el monto por accidente con solo pasar el
 * cursor. `inputMode="decimal"` conserva el teclado numérico (con punto) en
 * tablet, que es donde se captura la mayoría de los pagos.
 *
 * El cursor se queda donde estaba: se cuenta cuántos caracteres SIGNIFICATIVOS
 * (dígitos y el punto) quedaban a su izquierda y se recoloca después de esos
 * mismos. Sin eso, corregir una cifra a la mitad manda el cursor al final en
 * cada tecla.
 */
export const MoneyInput = forwardRef<
  HTMLInputElement,
  Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
    value: string | number;
    onValue: (cifra: string) => void;
  }
>(function MoneyInput({ className, value, onValue, ...props }, ref) {
  const propio = useRef<HTMLInputElement | null>(null);
  const caret = useRef<number | null>(null);

  const deFuera = limpiarMonto(value);
  const [borrador, setBorrador] = useState(deFuera);
  const cifra = mismaCifra(borrador, deFuera) ? borrador : deFuera;
  // Ajuste de estado durante el render (el patrón que recomienda React para
  // seguir a una prop): en el siguiente render ya coinciden y no se repite.
  if (cifra !== borrador) setBorrador(cifra);

  const [entero, decimales] = cifra.split('.');
  const visible =
    cifra === '' ? '' : `${Number(entero).toLocaleString('es-MX')}${decimales !== undefined ? `.${decimales}` : ''}`;

  useEffect(() => {
    const el = propio.current;
    const pendientes = caret.current;
    if (!el || pendientes == null) return;
    caret.current = null;
    // Después de N caracteres significativos contando desde la izquierda, ¿en
    // qué posición del texto con comas queda el cursor?
    let vistos = 0;
    let pos = el.value.length;
    for (let i = 0; i < el.value.length; i++) {
      if (SIGNIFICATIVO.test(el.value[i] ?? '')) vistos++;
      if (vistos === pendientes) {
        pos = i + 1;
        break;
      }
    }
    if (pendientes === 0) pos = 0;
    el.setSelectionRange(pos, pos);
  }, [visible]);

  // El "$" va fuera del valor: es un adorno, así que copiar el monto o leerlo
  // con lector de pantalla sigue dando solo la cifra. El `pl-7` va al final para
  // que ningún `px-*` de quien lo usa lo tape.
  return (
    <span className="relative block">
      <span
        aria-hidden
        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-charcoal-soft"
      >
        $
      </span>
      <input
        ref={(el) => {
          propio.current = el;
          if (typeof ref === 'function') ref(el);
          else if (ref) ref.current = el;
        }}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={visible}
        onChange={(e) => {
          const hastaElCursor = e.target.value.slice(0, e.target.selectionStart ?? 0);
          caret.current = hastaElCursor.split('').filter((c) => SIGNIFICATIVO.test(c)).length;
          const limpio = limpiarMonto(e.target.value);
          setBorrador(limpio);
          onValue(limpio);
        }}
        className={cn(inputBase, 'tabular-nums', className, 'pl-6')}
        {...props}
      />
    </span>
  );
});

/**
 * Lee una hora guardada como `[H]H:MM` (lo que siempre ha guardado la app) y la
 * parte en hora 0–23 y minutos. Tolera "7:30 PM" por si algún dato viejo o
 * importado viene así, para no mostrarlo vacío.
 */
function partirHora(v: unknown): { h: string; m: string } {
  if (typeof v !== 'string') return { h: '', m: '' };
  const r = v.trim().match(/^(\d{1,2}):(\d{2})\s*([ap])?\.?\s*m?\.?$/i);
  if (!r) return { h: '', m: '' };
  let h = Number(r[1]);
  const sufijo = r[3]?.toLowerCase();
  if (sufijo === 'p' && h < 12) h += 12;
  if (sufijo === 'a' && h === 12) h = 0;
  if (h > 23) return { h: '', m: '' };
  return { h: String(h).padStart(2, '0'), m: r[2] ?? '00' };
}

const HORAS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTOS = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));

type TimeInputProps = {
  value?: string | null;
  /** Mismo contrato que un <input>: `e.target.value` trae "HH:MM" o "" (sin hora). */
  onChange?: (e: { target: { value: string } }) => void;
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
};

/**
 * Selector de hora en formato 24 h (00–23 : minutos de 5 en 5).
 *
 * Antes era el `<input type="time">` nativo, que pinta AM/PM o 24 h según el
 * idioma del sistema de cada equipo: no hay forma de forzarlo. Dos `<select>`
 * se ven igual en todos lados y siguen dando la rueda nativa en tablet/móvil.
 * Guarda exactamente lo mismo que antes ("HH:MM"), así que no hay migración.
 */
export function TimeInput({ value, onChange, className, disabled, 'aria-label': ariaLabel }: TimeInputProps) {
  const { h, m } = partirHora(value);
  // Un minuto guardado que no cae en múltiplo de 5 (p. ej. 19:07) se respeta.
  const minutos = m && !MINUTOS.includes(m) ? [...MINUTOS, m].sort() : MINUTOS;
  const emitir = (hh: string, mm: string) => onChange?.({ target: { value: hh ? `${hh}:${mm || '00'}` : '' } });
  const base = cn(inputBase, 'appearance-none px-2 text-center tabular-nums');
  return (
    <span className={cn('inline-flex w-full items-center gap-1', className)} role="group" aria-label={ariaLabel}>
      <select
        aria-label={ariaLabel ? `${ariaLabel} (hora)` : 'Hora'}
        value={h}
        disabled={disabled}
        onChange={(e) => emitir(e.target.value, m)}
        className={base}
      >
        <option value="">--</option>
        {HORAS.map((x) => (
          <option key={x} value={x}>{x}</option>
        ))}
      </select>
      <span className="text-charcoal-soft">:</span>
      <select
        aria-label={ariaLabel ? `${ariaLabel} (minutos)` : 'Minutos'}
        value={h ? m || '00' : ''}
        disabled={disabled || !h}
        onChange={(e) => emitir(h, e.target.value)}
        className={base}
      >
        {!h && <option value="">--</option>}
        {minutos.map((x) => (
          <option key={x} value={x}>{x}</option>
        ))}
      </select>
    </span>
  );
}

export const SelectInput = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function SelectInput({ className, children, ...props }, ref) {
    return (
      <select ref={ref} className={cn(inputBase, 'appearance-none pr-9', className)} {...props}>
        {children}
      </select>
    );
  },
);

export function Card({
  className,
  children,
  onClick,
}: {
  className?: string;
  children: ReactNode;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={cn(
        'rounded-[var(--radius-card)] border border-cream-300/80 bg-white/80 backdrop-blur',
        'shadow-[var(--shadow-card)]',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function ArrowDivider({ children }: { children: ReactNode }) {
  return <div className="divider-arrow text-[0.7rem] uppercase tracking-[0.25em]">{children}</div>;
}
