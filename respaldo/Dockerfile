# Respaldo semanal de la base, cifrado y guardado FUERA del servidor.
# Producción corre Postgres 17 (el compose dice 16). La versión de aquí debe ser
# igual o más nueva que la del servidor: si no, pg_dump se niega.
FROM postgres:17-alpine
RUN apk add --no-cache curl jq openssl
COPY respaldar.sh vigilar.sh llave-publica.pem /respaldo/
RUN chmod 755 /respaldo/*.sh && chmod 644 /respaldo/llave-publica.pem
USER postgres
# El contenedor está sano si el último ciclo terminó bien hace menos de 3 horas.
HEALTHCHECK --interval=5m --start-period=10m CMD test -n "$(find /tmp/ultimo-ok -mmin -180 2>/dev/null)"
ENTRYPOINT ["/respaldo/vigilar.sh"]
