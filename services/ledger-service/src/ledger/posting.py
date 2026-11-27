"""Posting journal entries: the single place money enters the ledger."""

import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID, uuid7

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel
from sqlalchemy import Connection, select, text

from ledger.hashing import GENESIS_HASH, EntryData, LineData, entry_hash
from ledger.signing import ALGORITHM, Signer
from ledger.tables import account_map, journal_entries, journal_lines, journal_signatures

# Any constant works; every posting takes this transaction-scoped lock so sequence numbers and the
# hash chain are assigned strictly one after another, with no gaps.
LEDGER_LOCK_KEY = 7_311_101

Side = Literal["DEBIT", "CREDIT"]


class ApiModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid", frozen=True)


class SaleLine(ApiModel):
    ticket_code: Annotated[str, Field(min_length=1, max_length=32)]
    quantity: Annotated[int, Field(gt=0, le=1000)]
    amount_minor: Annotated[int, Field(gt=0)]


class PostEntryRequest(ApiModel):
    """A successful ticket sale, sent by the payment service."""

    source_ref: UUID = Field(description="Payment id. Posting is idempotent on this value.")
    transaction_id: UUID
    order_id: UUID
    order_number: Annotated[str, Field(min_length=1, max_length=32)]
    payment_reference: Annotated[str, Field(min_length=1, max_length=32)]
    method: Annotated[str, Field(min_length=1, max_length=32)]
    occurred_at: datetime
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
    amount_minor: Annotated[int, Field(gt=0)]
    lines: Annotated[list[SaleLine], Field(min_length=1, max_length=50)]

    @model_validator(mode="after")
    def check_totals(self) -> PostEntryRequest:
        if self.occurred_at.tzinfo is None:
            raise ValueError("occurredAt must include a timezone")
        if sum(line.amount_minor for line in self.lines) != self.amount_minor:
            raise ValueError("lines must add up to amountMinor")
        if len({line.ticket_code for line in self.lines}) != len(self.lines):
            raise ValueError("each ticket code may appear only once")
        return self

    def fingerprint(self) -> str:
        data = self.model_dump(mode="json", by_alias=True)
        return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class LedgerError(Exception):
    def __init__(self, status: int, code: str, title: str, detail: str | None = None) -> None:
        super().__init__(title)
        self.status = status
        self.code = code
        self.title = title
        self.detail = detail


@dataclass(frozen=True)
class PostResult:
    entry_id: UUID
    seq: int
    created: bool


def _account_for(conn: Connection, kind: str, key: str) -> str:
    code = conn.execute(
        select(account_map.c.account_code).where(account_map.c.kind == kind, account_map.c.key == key)
    ).scalar_one_or_none()
    if code is None:
        raise LedgerError(422, "no_account_mapping", f"No ledger account is mapped for {kind} {key}")
    return str(code)


def build_lines(conn: Connection, req: PostEntryRequest) -> tuple[LineData, ...]:
    """Debit the clearing account of the payment method; credit revenue per ticket type."""
    lines = [LineData(1, _account_for(conn, "PAYMENT_METHOD", req.method), "DEBIT", req.amount_minor)]
    for i, sale in enumerate(sorted(req.lines, key=lambda s: s.ticket_code), start=2):
        lines.append(
            LineData(i, _account_for(conn, "TICKET_TYPE", sale.ticket_code), "CREDIT", sale.amount_minor)
        )
    debits = sum(ln.amount_minor for ln in lines if ln.side == "DEBIT")
    credits = sum(ln.amount_minor for ln in lines if ln.side == "CREDIT")
    if debits != credits:  # pragma: no cover - guaranteed by the request validator; the DB checks again
        raise LedgerError(422, "unbalanced", "Debits and credits differ")
    return tuple(lines)


def seal_unsigned(conn: Connection, signer: Signer, now: datetime | None = None) -> int:
    """Signs entries that were posted before signatures existed. Returns how many were sealed.

    Runs under the same advisory lock as posting. It only ever adds signature rows; entries are untouched.
    """
    conn.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": LEDGER_LOCK_KEY})
    rows = conn.execute(
        select(journal_entries.c.id, journal_entries.c.seq, journal_entries.c.hash)
        .where(~journal_entries.c.id.in_(select(journal_signatures.c.entry_id)))
        .order_by(journal_entries.c.seq)
    ).all()
    signed_at = (now or datetime.now(UTC)).astimezone(UTC)
    for row in rows:
        conn.execute(
            journal_signatures.insert().values(
                entry_id=row.id,
                algorithm=ALGORITHM,
                key_id=signer.key_id,
                signature=signer.sign(row.seq, row.hash),
                signed_at=signed_at,
            )
        )
    return len(rows)


def post_entry(
    conn: Connection, req: PostEntryRequest, signer: Signer, now: datetime | None = None
) -> PostResult:
    """Posts one balanced entry. Must run inside a transaction (the caller commits).

    Idempotent: the same payment posted twice returns the first entry; the same payment id with a
    different payload is refused, because that means two systems disagree about a payment.
    The entry, its lines and its Ed25519 signature are written in the same transaction.
    """
    conn.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": LEDGER_LOCK_KEY})

    fingerprint = req.fingerprint()
    existing = conn.execute(
        select(journal_entries.c.id, journal_entries.c.seq, journal_entries.c.request_hash).where(
            journal_entries.c.source_ref == req.source_ref
        )
    ).one_or_none()
    if existing is not None:
        if existing.request_hash != fingerprint:
            raise LedgerError(
                409, "conflicting_duplicate", "This payment was already posted with different details"
            )
        return PostResult(existing.id, existing.seq, created=False)

    lines = build_lines(conn, req)
    last = conn.execute(
        select(journal_entries.c.seq, journal_entries.c.hash).order_by(journal_entries.c.seq.desc()).limit(1)
    ).one_or_none()
    entry = EntryData(
        id=uuid7(),
        seq=(last.seq + 1) if last else 1,
        source="PAYMENT",
        source_ref=req.source_ref,
        transaction_id=req.transaction_id,
        order_id=req.order_id,
        order_number=req.order_number,
        payment_reference=req.payment_reference,
        description=f"Ticket sale {req.order_number} by {req.method} ({req.payment_reference})",
        currency=req.currency,
        occurred_at=req.occurred_at.astimezone(UTC),
        posted_at=(now or datetime.now(UTC)).astimezone(UTC),
        prev_hash=last.hash if last else GENESIS_HASH,
        lines=lines,
    )
    digest = entry_hash(entry)
    conn.execute(
        journal_entries.insert().values(
            id=entry.id,
            seq=entry.seq,
            source=entry.source,
            source_ref=entry.source_ref,
            request_hash=fingerprint,
            transaction_id=entry.transaction_id,
            order_id=entry.order_id,
            order_number=entry.order_number,
            payment_reference=entry.payment_reference,
            description=entry.description,
            currency=entry.currency,
            occurred_at=entry.occurred_at,
            posted_at=entry.posted_at,
            prev_hash=entry.prev_hash,
            hash=digest,
        )
    )
    conn.execute(
        journal_lines.insert(),
        [
            {
                "entry_id": entry.id,
                "line_no": ln.line_no,
                "account_code": ln.account_code,
                "side": ln.side,
                "amount_minor": ln.amount_minor,
            }
            for ln in lines
        ],
    )
    conn.execute(
        journal_signatures.insert().values(
            entry_id=entry.id,
            algorithm=ALGORITHM,
            key_id=signer.key_id,
            signature=signer.sign(entry.seq, digest),
            signed_at=entry.posted_at,
        )
    )
    return PostResult(entry.id, entry.seq, created=True)
