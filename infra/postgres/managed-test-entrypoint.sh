#!/bin/sh
set -eu

tls_directory=/var/lib/postgresql/tls
mkdir -p "$tls_directory"
if [ ! -s "$tls_directory/server.crt" ] || [ ! -s "$tls_directory/server.key" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
    -keyout "$tls_directory/server.key" -out "$tls_directory/server.crt" \
    -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
fi
chown postgres:postgres "$tls_directory/server.crt" "$tls_directory/server.key"
chmod 644 "$tls_directory/server.crt"
chmod 600 "$tls_directory/server.key"
exec /usr/local/bin/docker-entrypoint.sh "$@"
