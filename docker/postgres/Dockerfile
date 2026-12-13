# syntax=docker/dockerfile:1.7
# PostgreSQL 18 with pgBackRest for WAL archiving and encrypted base backups
# (ADR 0034). Multi-architecture: the base image and the PGDG packages exist
# for linux/arm64 (the OCI A1 VM) and linux/amd64.
FROM postgres:18.4-bookworm

# pgBackRest comes from the PGDG repository the base image already uses.
RUN apt-get update \
  && apt-get install -y --no-install-recommends pgbackrest ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && install -d -o postgres -g postgres -m 0750 \
      /var/spool/pgbackrest /var/lib/pgbackrest /var/log/pgbackrest \
  && install -d -m 0755 /etc/pgbackrest \
  && pgbackrest version

COPY --chmod=0644 deploy/oci/postgres/pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
COPY --chmod=0755 docker/postgres/zampayroll-pgbackrest.sh /usr/local/bin/zampayroll-pgbackrest
