#!/bin/bash
set -eu
if [ ! -s "$POSTGRES_PASSWORD_FILE" ]; then
  if [ -s "$PGDATA/PG_VERSION" ]; then
    echo 'Missing credentials volume for existing database' >&2
    exit 1
  fi
  umask 077
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > /credentials/pending
  chown 10001:10001 /credentials/pending
  mv /credentials/pending "$POSTGRES_PASSWORD_FILE"
fi
exec docker-entrypoint.sh postgres
