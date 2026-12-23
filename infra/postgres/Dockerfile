# postgis/postgis images are amd64-only; this builds PostGIS natively on any architecture.
# Floating 18.x minor: the PGDG PostGIS package always targets the newest 18.x server.
FROM postgres:18
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-18-postgis-3 \
 && rm -rf /var/lib/apt/lists/*
COPY init-test-db.sql /docker-entrypoint-initdb.d/
