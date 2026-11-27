"""Table definitions (SQLAlchemy Core). The schema itself is created by the Alembic migration."""

from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    ForeignKey,
    MetaData,
    SmallInteger,
    String,
    Table,
)
from sqlalchemy.dialects.postgresql import UUID

metadata = MetaData()

accounts = Table(
    "accounts",
    metadata,
    Column("code", String(8), primary_key=True),
    Column("name", String(100), nullable=False),
    Column("type", String(16), nullable=False),
    Column("normal_side", String(6), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
)

# Which account a payment method or ticket type posts to. Adding a payment method (Wallet, Crypto)
# needs a clearing account and one row here, no code change.
account_map = Table(
    "account_map",
    metadata,
    Column("kind", String(32), primary_key=True),
    Column("key", String(32), primary_key=True),
    Column("account_code", String(8), ForeignKey("accounts.code"), nullable=False),
)

journal_entries = Table(
    "journal_entries",
    metadata,
    Column("id", UUID(as_uuid=True), primary_key=True),
    Column("seq", BigInteger, nullable=False, unique=True),
    Column("source", String(32), nullable=False),
    Column("source_ref", UUID(as_uuid=True), nullable=False, unique=True),
    Column("request_hash", String(64), nullable=False),
    Column("transaction_id", UUID(as_uuid=True), nullable=False),
    Column("order_id", UUID(as_uuid=True), nullable=False),
    Column("order_number", String(32), nullable=False),
    Column("payment_reference", String(32), nullable=False),
    Column("description", String(256), nullable=False),
    Column("currency", String(3), nullable=False),
    Column("occurred_at", DateTime(timezone=True), nullable=False),
    Column("posted_at", DateTime(timezone=True), nullable=False),
    Column("prev_hash", String(64), nullable=False),
    Column("hash", String(64), nullable=False, unique=True),
)

journal_signatures = Table(
    "journal_signatures",
    metadata,
    Column("entry_id", UUID(as_uuid=True), ForeignKey("journal_entries.id"), primary_key=True),
    Column("algorithm", String(16), nullable=False),
    Column("key_id", String(16), nullable=False),
    Column("signature", String(88), nullable=False),
    Column("signed_at", DateTime(timezone=True), nullable=False),
)

journal_lines = Table(
    "journal_lines",
    metadata,
    Column("id", BigInteger, primary_key=True),
    Column("entry_id", UUID(as_uuid=True), ForeignKey("journal_entries.id"), nullable=False),
    Column("line_no", SmallInteger, nullable=False),
    Column("account_code", String(8), ForeignKey("accounts.code"), nullable=False),
    Column("side", String(6), nullable=False),
    Column("amount_minor", BigInteger, nullable=False),
)
