"""Initial ledger schema: accounts, account map, append-only journal with balance and hash-chain support.

Revision ID: 0001
"""

import os

from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

APP_ROLE = os.environ.get("LEDGER_APP_ROLE", "ledger_app")


def upgrade() -> None:
    op.execute("""
    CREATE TABLE accounts (
        code         varchar(8)   PRIMARY KEY,
        name         varchar(100) NOT NULL,
        type         varchar(16)  NOT NULL CHECK (type IN ('ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE')),
        normal_side  varchar(6)   NOT NULL CHECK (normal_side IN ('DEBIT','CREDIT')),
        created_at   timestamptz  NOT NULL DEFAULT now()
    );

    CREATE TABLE account_map (
        kind          varchar(32) NOT NULL CHECK (kind IN ('PAYMENT_METHOD','TICKET_TYPE')),
        key           varchar(32) NOT NULL,
        account_code  varchar(8)  NOT NULL REFERENCES accounts(code),
        PRIMARY KEY (kind, key)
    );

    CREATE TABLE journal_entries (
        id                 uuid         PRIMARY KEY,
        seq                bigint       NOT NULL UNIQUE CHECK (seq > 0),
        source             varchar(32)  NOT NULL,
        source_ref         uuid         NOT NULL UNIQUE,
        request_hash       char(64)     NOT NULL,
        transaction_id     uuid         NOT NULL,
        order_id           uuid         NOT NULL,
        order_number       varchar(32)  NOT NULL,
        payment_reference  varchar(32)  NOT NULL,
        description        varchar(256) NOT NULL,
        currency           char(3)      NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
        occurred_at        timestamptz  NOT NULL,
        posted_at          timestamptz  NOT NULL,
        prev_hash          char(64)     NOT NULL,
        hash               char(64)     NOT NULL UNIQUE
    );
    CREATE INDEX ix_journal_entries_order_id ON journal_entries (order_id);
    CREATE INDEX ix_journal_entries_transaction_id ON journal_entries (transaction_id);
    CREATE INDEX ix_journal_entries_posted_at ON journal_entries (posted_at);

    CREATE TABLE journal_lines (
        id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        entry_id      uuid        NOT NULL REFERENCES journal_entries(id),
        line_no       smallint    NOT NULL CHECK (line_no > 0),
        account_code  varchar(8)  NOT NULL REFERENCES accounts(code),
        side          varchar(6)  NOT NULL CHECK (side IN ('DEBIT','CREDIT')),
        amount_minor  bigint      NOT NULL CHECK (amount_minor > 0),
        UNIQUE (entry_id, line_no)
    );
    CREATE INDEX ix_journal_lines_account_code ON journal_lines (account_code, entry_id);

    -- Append-only: nothing in the journal can be changed or removed. Corrections are new reversal entries.
    CREATE FUNCTION ledger_forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        RAISE EXCEPTION 'the ledger is append-only: % on % is not allowed', TG_OP, TG_TABLE_NAME
            USING ERRCODE = 'insufficient_privilege';
    END $$;
    CREATE TRIGGER trg_journal_entries_append_only BEFORE UPDATE OR DELETE ON journal_entries
        FOR EACH ROW EXECUTE FUNCTION ledger_forbid_change();
    CREATE TRIGGER trg_journal_entries_no_truncate BEFORE TRUNCATE ON journal_entries
        FOR EACH STATEMENT EXECUTE FUNCTION ledger_forbid_change();
    CREATE TRIGGER trg_journal_lines_append_only BEFORE UPDATE OR DELETE ON journal_lines
        FOR EACH ROW EXECUTE FUNCTION ledger_forbid_change();
    CREATE TRIGGER trg_journal_lines_no_truncate BEFORE TRUNCATE ON journal_lines
        FOR EACH STATEMENT EXECUTE FUNCTION ledger_forbid_change();

    -- Double entry, checked by the database at COMMIT: every entry has 2+ lines and debits = credits.
    CREATE FUNCTION ledger_assert_balanced(p_entry uuid) RETURNS void LANGUAGE plpgsql AS $$
    DECLARE
        v_debits  bigint;
        v_credits bigint;
        v_lines   integer;
    BEGIN
        SELECT coalesce(sum(amount_minor) FILTER (WHERE side = 'DEBIT'), 0),
               coalesce(sum(amount_minor) FILTER (WHERE side = 'CREDIT'), 0),
               count(*)
          INTO v_debits, v_credits, v_lines
          FROM journal_lines WHERE entry_id = p_entry;
        IF v_lines < 2 OR v_debits <> v_credits THEN
            RAISE EXCEPTION 'journal entry % is not balanced (debits %, credits %, lines %)',
                p_entry, v_debits, v_credits, v_lines USING ERRCODE = 'check_violation';
        END IF;
    END $$;
    CREATE FUNCTION ledger_check_entry() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM ledger_assert_balanced(NEW.id); RETURN NULL; END $$;
    CREATE FUNCTION ledger_check_line() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM ledger_assert_balanced(NEW.entry_id); RETURN NULL; END $$;
    CREATE CONSTRAINT TRIGGER trg_journal_entries_balanced AFTER INSERT ON journal_entries
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_check_entry();
    CREATE CONSTRAINT TRIGGER trg_journal_lines_balanced AFTER INSERT ON journal_lines
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_check_line();

    INSERT INTO accounts (code, name, type, normal_side) VALUES
        ('1100', 'Payment Gateway Clearing - Card', 'ASSET',   'DEBIT'),
        ('1110', 'Payment Gateway Clearing - QR',   'ASSET',   'DEBIT'),
        ('4000', 'Ticket Sales Revenue - Gold',     'REVENUE', 'CREDIT'),
        ('4010', 'Ticket Sales Revenue - Premium',  'REVENUE', 'CREDIT'),
        ('4020', 'Ticket Sales Revenue - VIP',      'REVENUE', 'CREDIT');

    INSERT INTO account_map (kind, key, account_code) VALUES
        ('PAYMENT_METHOD', 'CARD',    '1100'),
        ('PAYMENT_METHOD', 'QR',      '1110'),
        ('TICKET_TYPE',    'GOLD',    '4000'),
        ('TICKET_TYPE',    'PREMIUM', '4010'),
        ('TICKET_TYPE',    'VIP',     '4020');
    """)
    # The runtime role can read everything and append to the journal. It has no UPDATE, DELETE or
    # TRUNCATE anywhere, so even a bug or an injected query in the app cannot rewrite history.
    op.execute(f'GRANT SELECT ON ALL TABLES IN SCHEMA public TO "{APP_ROLE}"')
    op.execute(f'GRANT INSERT ON journal_entries, journal_lines TO "{APP_ROLE}"')
    op.execute(f'GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO "{APP_ROLE}"')


def downgrade() -> None:
    raise RuntimeError("The ledger schema is never downgraded; financial history must not be dropped.")
