#!/bin/sh
# Prueba completa contra la base local de desarrollo (solo la lee).
set -eu
cd "$(dirname "$0")/.."
T=$(mktemp -d); F=http://127.0.0.1:8899
docker build -q -t hsa-respaldo . >/dev/null
python3 prueba/github_falso.py "$T" & P=$!
trap 'kill $P; rm -rf "$T" "$T.log"' EXIT
sleep 1
correr() { docker run --rm --network hacienda-san-andres_default --add-host host.docker.internal:host-gateway --entrypoint /respaldo/respaldar.sh \
  -e DATABASE_URL="$(docker exec hsa-postgres sh -c 'echo "postgresql://$POSTGRES_USER:$POSTGRES_PASSWORD@hsa-postgres:5432/$POSTGRES_DB?schema=public"')" \
  -e GITHUB_TOKEN="${TOK:-token-de-prueba}" -e GITHUB_REPO=x/y -e GITHUB_API=http://host.docker.internal:8899 hsa-respaldo; }
poner() { curl -s -X PUT -d "$1" $F/_estado >/dev/null; }
cuenta() { curl -s $F/_estado | jq "$1"; }
ok() { [ "$2" = "$3" ] && echo "ok   $1" || { echo "MAL  $1: $2 != $3"; exit 1; }; }
# Debe fallar Y por el motivo esperado; si no, una falla ajena pasaría por buena.
falla() { if correr >"$T.log" 2>&1; then echo "MAL  $1: no falló"; exit 1; fi
  grep -q "$2" "$T.log" || { echo "MAL  $1: otro motivo"; cat "$T.log"; exit 1; }; echo "ok   $1"; }

TOK=otro; falla "token malo falla" "error: 401"; TOK=token-de-prueba
poner '{"privado":false}'; falla "repositorio público se rechaza" "no es privado"
poner '{"privado":true,"falla_subida":true}'; falla "subida rota falla" "error: 422"
ok "subida rota no deja borrador" "$(cuenta length)" 0
poner '{"falla_subida":false,"viejos":14}'
correr
ok "conserva 12" "$(cuenta length)" 12
ok "archivos subidos" "$(ls "$T" | wc -l | tr -d ' ')" 1
correr
ok "no repite antes de 7 días" "$(ls "$T" | wc -l | tr -d ' ')" 1
if grep -aq PGDMP "$T"/*.cms; then echo "MAL  sin cifrar"; exit 1; else echo "ok   va cifrado"; fi
ls -lh "$T" | tail -1
./restaurar.sh "$T"/*.cms > "$T/restaurado" 2>"$T/err" || { cat "$T/err"; exit 1; }
C=$(sed -n 's/.*contenedor \(hsa-restaurado-[0-9]*\).*/\1/p' "$T/err"); docker stop "$C" >/dev/null
docker exec hsa-postgres sh -c "psql -U \$POSTGRES_USER -d \$POSTGRES_DB -Atc \"select format('select %L, count(*) from %I.%I;', table_name, table_schema, table_name) from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by table_name\" | psql -U \$POSTGRES_USER -d \$POSTGRES_DB -At" > "$T/original"
diff "$T/original" "$T/restaurado" && echo "ok   restaurado = original: $(wc -l < "$T/original" | tr -d ' ') tablas, $(awk -F'|' '{s+=$2} END{print s}' "$T/original") filas"
