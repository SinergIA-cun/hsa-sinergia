#!/bin/sh
# Saca un pg_dump, lo comprueba, lo cifra con la llave PÚBLICA y lo sube como
# release a un repositorio privado de GitHub. Aquí no hay nada con qué abrirlo:
# la llave privada nunca toca el servidor.
#
# Variables: DATABASE_URL, GITHUB_TOKEN, GITHUB_REPO (dueño/repo)
# Opcionales: DIAS (7), CONSERVAR (12), GITHUB_API
set -eu
umask 077
: "${DATABASE_URL:?falta DATABASE_URL}" "${GITHUB_TOKEN:?falta GITHUB_TOKEN}" "${GITHUB_REPO:?falta GITHUB_REPO}"
DIAS="${DIAS:-7}"; CONSERVAR="${CONSERVAR:-12}"
API="${GITHUB_API:-https://api.github.com}/repos/$GITHUB_REPO"
LLAVE="${LLAVE:-/respaldo/llave-publica.pem}"
TMP=$(mktemp -d)
borrador=""

# El token va en un archivo y no como argumento, para que no salga en `ps`.
printf 'header = "Authorization: Bearer %s"\nheader = "Accept: application/vnd.github+json"\n' "$GITHUB_TOKEN" > "$TMP/curl"
gh() { curl -sS --fail-with-body --retry 3 --max-time 300 -K "$TMP/curl" "$@"; }

limpiar() {
  if [ -n "$borrador" ]; then gh -X DELETE "$API/releases/$borrador" >/dev/null || true; fi
  rm -rf "$TMP"
}
trap limpiar EXIT

# Datos de clientes, aunque cifrados: nunca a un repositorio público.
gh "$API" > "$TMP/repo" || { echo "ERROR: no se pudo leer $GITHUB_REPO; revisa el token" >&2; exit 1; }
[ "$(jq -r .private "$TMP/repo")" = "true" ] || { echo "ERROR: $GITHUB_REPO no es privado" >&2; exit 1; }

gh "$API/releases?per_page=100" > "$TMP/releases"
# Solo cuentan los publicados y con archivo; un borrador es un intento a medias.
PROPIOS='[.[] | select(.draft|not) | select(.tag_name|startswith("hsa-")) | select(.assets|length > 0)] | sort_by(.tag_name)'
ultimo=$(jq -r "$PROPIOS | last | .published_at // empty | fromdateiso8601" "$TMP/releases")
ahora=$(date +%s)
# Una hora de holgura para que el respaldo no se recorra cada semana.
if [ -n "$ultimo" ] && [ $((ahora - ultimo)) -lt $((DIAS * 86400 - 3600)) ]; then exit 0; fi

nombre="hsa-$(date -u +%Y%m%d-%H%M%S)"
echo "Respaldando $nombre"
# Prisma agrega ?schema=…, que pg_dump no entiende.
pg_dump --format=custom --no-owner --no-privileges --file="$TMP/dump" "${DATABASE_URL%%\?*}"
tablas=$(pg_restore --list "$TMP/dump" | grep -c 'TABLE DATA' || true)
[ "$tablas" -gt 0 ] || { echo "ERROR: el respaldo no trae tablas" >&2; exit 1; }

openssl cms -encrypt -binary -aes-256-gcm -outform DER -in "$TMP/dump" -out "$TMP/$nombre.dump.cms" "$LLAVE"
suma=$(sha256sum "$TMP/$nombre.dump.cms" | cut -d' ' -f1)
rm -f "$TMP/dump"

jq -n --arg t "$nombre" --arg b "$tablas tablas. SHA-256 del archivo: $suma" \
  '{tag_name:$t, name:$t, body:$b, draft:true}' > "$TMP/cuerpo"
gh -X POST --data-binary "@$TMP/cuerpo" "$API/releases" > "$TMP/nuevo"
borrador=$(jq -r .id "$TMP/nuevo")
subir=$(jq -r .upload_url "$TMP/nuevo" | sed 's/{.*//')
gh -X POST -H 'Content-Type: application/octet-stream' --data-binary "@$TMP/$nombre.dump.cms" "$subir?name=$nombre.dump.cms" > "$TMP/subido"
[ "$(jq -r .size "$TMP/subido")" = "$(wc -c < "$TMP/$nombre.dump.cms" | tr -d ' ')" ] || { echo "ERROR: se subió incompleto" >&2; exit 1; }
gh -X PATCH --data-binary '{"draft":false}' "$API/releases/$borrador" >/dev/null
borrador=""
echo "Listo: $nombre, $tablas tablas"

# Los viejos se borran solo después de publicar el nuevo.
jq -r "$PROPIOS | .[:-($CONSERVAR - 1)] | .[] | \"\(.id) \(.tag_name)\"" "$TMP/releases" | while read -r id tag; do
  gh -X DELETE "$API/releases/$id" >/dev/null && gh -X DELETE "$API/git/refs/tags/$tag" >/dev/null && echo "Borrado el viejo $tag"
done
