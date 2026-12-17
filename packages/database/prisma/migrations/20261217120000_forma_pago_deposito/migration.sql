-- Forma de pago nueva: depósito (efectivo depositado en ventanilla del banco).
-- Se factura con la clave SAT 01 (17-dic-2026).
--
-- Escrita a mano y sola en su migración: `ADD VALUE` no puede usarse en la misma
-- transacción en que se agrega, y `migrate dev` mete en el diff el
-- `DROP SEQUENCE "recibo_folio_seq"` que mata el folio de los recibos.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'deposito';
