#!/bin/sh
# Abre un respaldo en un Postgres desechable de Docker y dice cuántas filas trae
# cada tabla. No toca ninguna base existente.
#   ./restaurar.sh hsa-AAAAMMDD-HHMMSS.dump.cms [llave-privada.pem]
set -eu
archivo="${1:?falta el archivo .dump.cms}"
llave="${2:-$HOME/.config/hsa-respaldo/llave-privada.pem}"
aqui=$(cd "$(dirname "$0")" && pwd)
nombre="hsa-restaurado-$(date +%s)"
# El openssl de macOS (LibreSSL) no sirve: se usa el de la imagen del respaldo.
docker build -q -t hsa-respaldo "$aqui" >/dev/null
docker run -d --rm --name "$nombre" --entrypoint docker-entrypoint.sh --user root -e POSTGRES_PASSWORD=local -e POSTGRES_DB=hsa hsa-respaldo postgres >/dev/null
listo=0
trap '[ $listo = 1 ] || docker stop "$nombre" >/dev/null' EXIT
until docker exec "$nombre" pg_isready -q -h 127.0.0.1 -U postgres; do sleep 1; done
docker cp -q "$archivo" "$nombre:/tmp/respaldo.cms"
docker exec -i "$nombre" sh -c 'umask 077; cat > /dev/shm/llave && openssl cms -decrypt -binary -inform DER -in /tmp/respaldo.cms -inkey /dev/shm/llave -out /tmp/dump; r=$?; rm -f /dev/shm/llave; exit $r' < "$llave"
docker exec "$nombre" pg_restore --exit-on-error --no-owner --no-privileges -U postgres -d hsa /tmp/dump
docker exec "$nombre" sh -c "psql -U postgres -d hsa -Atc \"select format('select %L, count(*) from %I.%I;', table_name, table_schema, table_name) from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by table_name\" | psql -U postgres -d hsa -At"
listo=1
echo "Restaurado en el contenedor $nombre. Al terminar: docker stop $nombre" >&2
