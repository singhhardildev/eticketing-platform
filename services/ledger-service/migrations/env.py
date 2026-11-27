"""Alembic environment. Migrations run as the schema owner (LEDGER_MIGRATIONS_DB_URL), never as the app role."""

import os

from alembic import context
from sqlalchemy import create_engine

url = os.environ.get("LEDGER_MIGRATIONS_DB_URL")
if not url:
    raise SystemExit("LEDGER_MIGRATIONS_DB_URL is required")

engine = create_engine(url)
with engine.connect() as connection:
    context.configure(connection=connection, transaction_per_migration=True)
    with context.begin_transaction():
        context.run_migrations()
