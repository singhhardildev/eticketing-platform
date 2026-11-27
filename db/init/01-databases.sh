#!/bin/sh
# One Postgres server, three databases, one login per service. A service can reach only its own database.
# The ledger has two roles: `ledger` owns the schema (migrations), `ledger_app` can only SELECT and INSERT.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
CREATE ROLE tickets LOGIN PASSWORD '${TICKETS_DB_PASSWORD}';
CREATE DATABASE tickets OWNER tickets;
CREATE ROLE payments LOGIN PASSWORD '${PAYMENTS_DB_PASSWORD}';
CREATE DATABASE payments OWNER payments;
CREATE ROLE ledger LOGIN PASSWORD '${LEDGER_OWNER_PASSWORD}';
CREATE ROLE ledger_app LOGIN PASSWORD '${LEDGER_APP_PASSWORD}';
CREATE DATABASE ledger OWNER ledger;
REVOKE ALL ON DATABASE tickets, payments, ledger FROM PUBLIC;
GRANT CONNECT ON DATABASE ledger TO ledger_app;
SQL
