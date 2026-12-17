-- Catálogo con centavos (17-dic-2026, "no deja poner decimales en ningún campo"):
-- los precios del catálogo dejan la regla de pesos enteros y pasan a double
-- precision, como el resto del dinero desde el 15-oct-2026. Los valores actuales
-- se conservan tal cual (un entero cabe exacto en double precision). Las rentas
-- viven en `RentalPrice.precios` (JSON) y no necesitan cambio de columna.
ALTER TABLE "AddOn"            ALTER COLUMN "price"          TYPE DOUBLE PRECISION;
ALTER TABLE "FoodPackagePrice" ALTER COLUMN "pricePerPerson" TYPE DOUBLE PRECISION;
ALTER TABLE "DjHoraExtraPrice" ALTER COLUMN "price"          TYPE DOUBLE PRECISION;
ALTER TABLE "PriceList"        ALTER COLUMN "capillaSabado"  TYPE DOUBLE PRECISION;
ALTER TABLE "SpacePaymentRule" ALTER COLUMN "anticipo"       TYPE DOUBLE PRECISION;
