"""Read side: entries, account balances, trial balance and chain verification."""

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import Connection, case, func, select

from ledger.hashing import GENESIS_HASH, EntryData, LineData, body, entry_hash
from ledger.signing import ALGORITHM, DOMAIN, Verifier
from ledger.tables import accounts, journal_entries, journal_lines, journal_signatures


def list_entries(
    conn: Connection, page: int, page_size: int, order_id: UUID | None
) -> tuple[list[dict[str, object]], int]:
    where = journal_entries.c.order_id == order_id if order_id else None
    count_q = select(func.count()).select_from(journal_entries)
    rows_q = (
        select(journal_entries, journal_signatures.c.key_id, journal_signatures.c.signature)
        .select_from(
            journal_entries.outerjoin(
                journal_signatures, journal_signatures.c.entry_id == journal_entries.c.id
            )
        )
        .order_by(journal_entries.c.seq.desc())
        .limit(page_size)
        .offset((page - 1) * page_size)
    )
    if where is not None:
        count_q = count_q.where(where)
        rows_q = rows_q.where(where)
    total = int(conn.execute(count_q).scalar_one())
    entries = conn.execute(rows_q).all()
    ids = [e.id for e in entries]
    lines_by_entry: dict[UUID, list[dict[str, object]]] = {i: [] for i in ids}
    if ids:
        line_rows = conn.execute(
            select(journal_lines, accounts.c.name.label("account_name"))
            .join(accounts, accounts.c.code == journal_lines.c.account_code)
            .where(journal_lines.c.entry_id.in_(ids))
            .order_by(journal_lines.c.entry_id, journal_lines.c.line_no)
        ).all()
        for ln in line_rows:
            lines_by_entry[ln.entry_id].append(
                {
                    "lineNo": ln.line_no,
                    "accountCode": ln.account_code,
                    "accountName": ln.account_name,
                    "side": ln.side,
                    "amountMinor": ln.amount_minor,
                }
            )
    items: list[dict[str, object]] = [
        {
            "id": e.id,
            "seq": e.seq,
            "source": e.source,
            "sourceRef": e.source_ref,
            "transactionId": e.transaction_id,
            "orderId": e.order_id,
            "orderNumber": e.order_number,
            "paymentReference": e.payment_reference,
            "description": e.description,
            "currency": e.currency,
            "occurredAt": e.occurred_at,
            "postedAt": e.posted_at,
            "prevHash": e.prev_hash,
            "hash": e.hash,
            "keyId": e.key_id,
            "signature": e.signature,
            "lines": lines_by_entry[e.id],
        }
        for e in entries
    ]
    return items, total


def account_balances(conn: Connection) -> list[dict[str, object]]:
    debit = func.coalesce(func.sum(case((journal_lines.c.side == "DEBIT", journal_lines.c.amount_minor))), 0)
    credit = func.coalesce(
        func.sum(case((journal_lines.c.side == "CREDIT", journal_lines.c.amount_minor))), 0
    )
    rows = conn.execute(
        select(
            accounts.c.code,
            accounts.c.name,
            accounts.c.type,
            accounts.c.normal_side,
            debit.label("debits"),
            credit.label("credits"),
        )
        .select_from(accounts.outerjoin(journal_lines, journal_lines.c.account_code == accounts.c.code))
        .group_by(accounts.c.code)
        .order_by(accounts.c.code)
    ).all()
    return [
        {
            "code": r.code,
            "name": r.name,
            "type": r.type,
            "normalSide": r.normal_side,
            "debitsMinor": int(r.debits),
            "creditsMinor": int(r.credits),
            # Balance on the account's normal side: assets grow with debits, revenue with credits.
            "balanceMinor": int(r.debits - r.credits)
            if r.normal_side == "DEBIT"
            else int(r.credits - r.debits),
        }
        for r in rows
    ]


def trial_balance(conn: Connection) -> dict[str, object]:
    balances = account_balances(conn)
    debits = sum(int(str(b["debitsMinor"])) for b in balances)
    credits = sum(int(str(b["creditsMinor"])) for b in balances)
    entries = int(conn.execute(select(func.count()).select_from(journal_entries)).scalar_one())
    return {
        "totalDebitsMinor": debits,
        "totalCreditsMinor": credits,
        "balanced": debits == credits,
        "entries": entries,
        "accounts": balances,
    }


@dataclass(frozen=True)
class VerifyResult:
    valid: bool
    entries_checked: int
    head_hash: str
    key_id: str
    broken_at_seq: int | None = None
    reason: str | None = None


def _entries_with_lines(
    conn: Connection, after_seq: int, batch: int
) -> list[tuple[EntryData, str, str | None, str | None]]:
    """Entries after `after_seq` with their lines, stored hash and signature (key id, signature)."""
    entries = conn.execute(
        select(journal_entries, journal_signatures.c.key_id, journal_signatures.c.signature)
        .select_from(
            journal_entries.outerjoin(
                journal_signatures, journal_signatures.c.entry_id == journal_entries.c.id
            )
        )
        .where(journal_entries.c.seq > after_seq)
        .order_by(journal_entries.c.seq)
        .limit(batch)
    ).all()
    if not entries:
        return []
    line_rows = conn.execute(
        select(journal_lines).where(journal_lines.c.entry_id.in_([e.id for e in entries]))
    ).all()
    lines: dict[UUID, list[LineData]] = {}
    for ln in line_rows:
        lines.setdefault(ln.entry_id, []).append(
            LineData(ln.line_no, ln.account_code, ln.side, ln.amount_minor)
        )
    out = []
    for e in entries:
        data = EntryData(
            id=e.id,
            seq=e.seq,
            source=e.source,
            source_ref=e.source_ref,
            transaction_id=e.transaction_id,
            order_id=e.order_id,
            order_number=e.order_number,
            payment_reference=e.payment_reference,
            description=e.description,
            currency=e.currency,
            occurred_at=e.occurred_at,
            posted_at=e.posted_at,
            prev_hash=e.prev_hash,
            lines=tuple(sorted(lines.get(e.id, []), key=lambda x: x.line_no)),
        )
        out.append((data, e.hash, e.key_id, e.signature))
    return out


def verify_chain(conn: Connection, verifier: Verifier, batch: int = 500) -> VerifyResult:
    """Recomputes every hash from the first entry and checks sequence, linkage, balance and signatures."""
    expected_prev = GENESIS_HASH
    expected_seq = 1
    checked = 0
    while True:
        rows = _entries_with_lines(conn, expected_seq - 1, batch)
        if not rows:
            return VerifyResult(True, checked, expected_prev, verifier.key_id)

        for data, stored_hash, key_id, signature in rows:
            reason = _problem(
                data,
                stored_hash=stored_hash,
                key_id=key_id,
                signature=signature,
                expected_seq=expected_seq,
                expected_prev=expected_prev,
                verifier=verifier,
            )
            if reason is not None:
                return VerifyResult(False, checked, expected_prev, verifier.key_id, data.seq, reason)
            expected_prev = stored_hash
            expected_seq += 1
            checked += 1


def _problem(
    data: EntryData,
    *,
    stored_hash: str,
    key_id: str | None,
    signature: str | None,
    expected_seq: int,
    expected_prev: str,
    verifier: Verifier,
) -> str | None:
    """Why this entry breaks the chain, or None when it is sound."""
    if data.seq != expected_seq:
        return f"sequence gap: expected {expected_seq}"
    if data.prev_hash != expected_prev:
        return "previous-hash link broken"
    debits = sum(x.amount_minor for x in data.lines if x.side == "DEBIT")
    credits = sum(x.amount_minor for x in data.lines if x.side == "CREDIT")
    if len(data.lines) < 2 or debits != credits:
        return "entry is not balanced"
    if entry_hash(data) != stored_hash:
        return "content does not match its hash"
    if signature is None:
        return "signature missing"
    if key_id != verifier.key_id or not verifier.valid(data.seq, stored_hash, signature):
        return "signature does not verify"
    return None


def export_ledger(conn: Connection, verifier: Verifier) -> dict[str, object]:
    """Every entry with what is needed to verify it offline: content, hash, signature and the public key."""
    entries: list[dict[str, object]] = []
    after = 0
    while True:
        rows = _entries_with_lines(conn, after, 500)
        if not rows:
            break
        for data, stored_hash, key_id, signature in rows:
            entries.append({**body(data), "hash": stored_hash, "keyId": key_id, "signature": signature})
            after = data.seq
    return {
        "format": "eticketing-ledger-export/v1",
        "algorithm": ALGORITHM,
        "keyId": verifier.key_id,
        "publicKeyPem": verifier.public_pem,
        "signedMessage": f"{DOMAIN}:<seq>:<hash>",
        "entries": entries,
    }
