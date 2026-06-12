#!/bin/sh
set -eu

mkdir -p /tmp/coturn-tls
install -m 600 -o nobody -g nogroup /etc/coturn/tls/fullchain.pem /tmp/coturn-tls/fullchain.pem
install -m 600 -o nobody -g nogroup /etc/coturn/tls/privkey.pem /tmp/coturn-tls/privkey.pem
sed \
  -e "s|__TURN_SECRET__|${TURN_SECRET}|g" \
  -e "s|__TURN_REALM__|${TURN_REALM}|g" \
  -e "s|__TURN_EXTERNAL_IP__|${TURN_EXTERNAL_IP}|g" \
  /etc/coturn/turnserver.template.conf > /tmp/turnserver.conf
chown nobody:nogroup /tmp/turnserver.conf
chmod 600 /tmp/turnserver.conf
exec setpriv --reuid=nobody --regid=nogroup --init-groups turnserver -c /tmp/turnserver.conf
