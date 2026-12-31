#!/bin/sh
# Cada hora pregunta "¿ya toca?". No usa cron a propósito: si el servidor estaba
# apagado a la hora del respaldo, cron se lo salta una semana; esto lo hace en
# cuanto vuelve. Y si un intento falla, se reintenta a la hora siguiente.
trap 'exit 0' TERM INT
while true; do
  if /respaldo/respaldar.sh; then touch /tmp/ultimo-ok; else echo "ERROR: el respaldo falló; se reintenta en una hora" >&2; fi
  sleep "${CADA_SEGUNDOS:-3600}" &
  wait $!
done
