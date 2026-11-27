"""Ed25519 signature per journal entry, append-only like the journal itself.

Revision ID: 0002
"""

import os

from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

APP_ROLE = os.environ.get("LEDGER_APP_ROLE", "ledger_app")


def upgrade() -> None:
    op.execute("""
    CREATE TABLE journal_signatures (
        entry_id   uuid        PRIMARY KEY REFERENCES journal_entries(id),
        algorithm  varchar(16) NOT NULL CHECK (algorithm = 'Ed25519'),
        key_id     char(16)    NOT NULL,
        signature  text        NOT NULL CHECK (length(signature) = 88),
        signed_at  timestamptz NOT NULL
    );
    CREATE INDEX ix_journal_signatures_key_id ON journal_signatures (key_id);

    CREATE TRIGGER trg_journal_signatures_append_only BEFORE UPDATE OR DELETE ON journal_signatures
        FOR EACH ROW EXECUTE FUNCTION ledger_forbid_change();
    CREATE TRIGGER trg_journal_signatures_no_truncate BEFORE TRUNCATE ON journal_signatures
        FOR EACH STATEMENT EXECUTE FUNCTION ledger_forbid_change();
    """)
    op.execute(f'GRANT SELECT, INSERT ON journal_signatures TO "{APP_ROLE}"')


def downgrade() -> None:
    raise RuntimeError("The ledger schema is never downgraded; financial history must not be dropped.")
