"""Tamper-evident hash chain over journal entries.

Each entry's hash covers its own content plus the previous entry's hash, so changing any stored
entry (or deleting one) breaks every hash after it. `verify` recomputes the chain from the start.
"""

import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

GENESIS_HASH = "0" * 64


def iso(ts: datetime) -> str:
    """Fixed timestamp format (UTC, microseconds) so a value always hashes the same way."""
    if ts.tzinfo is None:
        raise ValueError("timestamps must be timezone-aware")
    return ts.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


@dataclass(frozen=True)
class LineData:
    line_no: int
    account_code: str
    side: str
    amount_minor: int


@dataclass(frozen=True)
class EntryData:
    id: UUID
    seq: int
    source: str
    source_ref: UUID
    transaction_id: UUID
    order_id: UUID
    order_number: str
    payment_reference: str
    description: str
    currency: str
    occurred_at: datetime
    posted_at: datetime
    prev_hash: str
    lines: tuple[LineData, ...]


def body(entry: EntryData) -> dict[str, object]:
    """Every field the hash covers, in export form. The offline verifier rebuilds exactly this."""
    return {
        "id": str(entry.id),
        "seq": entry.seq,
        "source": entry.source,
        "sourceRef": str(entry.source_ref),
        "transactionId": str(entry.transaction_id),
        "orderId": str(entry.order_id),
        "orderNumber": entry.order_number,
        "paymentReference": entry.payment_reference,
        "description": entry.description,
        "currency": entry.currency,
        "occurredAt": iso(entry.occurred_at),
        "postedAt": iso(entry.posted_at),
        "prevHash": entry.prev_hash,
        "lines": [
            {
                "lineNo": ln.line_no,
                "account": ln.account_code,
                "side": ln.side,
                "amountMinor": ln.amount_minor,
            }
            for ln in sorted(entry.lines, key=lambda x: x.line_no)
        ],
    }


def canonical(entry: EntryData) -> str:
    return json.dumps(body(entry), sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def entry_hash(entry: EntryData) -> str:
    return hashlib.sha256(canonical(entry).encode("utf-8")).hexdigest()
