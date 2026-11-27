from datetime import UTC, datetime, timedelta, timezone
from uuid import uuid4

import pytest
from pydantic import ValidationError

from ledger.hashing import GENESIS_HASH, EntryData, LineData, canonical, entry_hash, iso
from ledger.posting import PostEntryRequest

from .conftest import sale


def entry(**overrides: object) -> EntryData:
    base: dict[str, object] = {
        "id": uuid4(),
        "seq": 1,
        "source": "PAYMENT",
        "source_ref": uuid4(),
        "transaction_id": uuid4(),
        "order_id": uuid4(),
        "order_number": "ET-1",
        "payment_reference": "PAY-1",
        "description": "sale",
        "currency": "AED",
        "occurred_at": datetime(2026, 11, 27, 10, tzinfo=UTC),
        "posted_at": datetime(2026, 11, 27, 10, 0, 1, tzinfo=UTC),
        "prev_hash": GENESIS_HASH,
        "lines": (LineData(1, "1100", "DEBIT", 100), LineData(2, "4000", "CREDIT", 100)),
    }
    base.update(overrides)
    return EntryData(**base)  # type: ignore[arg-type]


def test_iso_is_utc_with_microseconds() -> None:
    dubai = timezone(timedelta(hours=4))
    assert iso(datetime(2026, 11, 27, 14, 0, tzinfo=dubai)) == "2026-11-27T10:00:00.000000Z"
    with pytest.raises(ValueError):
        iso(datetime(2026, 11, 27))  # noqa: DTZ001


def test_hash_is_deterministic_and_covers_every_field() -> None:
    e = entry()
    assert entry_hash(e) == entry_hash(e)
    lines_reordered = entry(**{**e.__dict__, "lines": tuple(reversed(e.lines))})
    assert entry_hash(lines_reordered) == entry_hash(e)
    for change in (
        {"seq": 2},
        {"prev_hash": "1" * 64},
        {"currency": "USD"},
        {"lines": (LineData(1, "1100", "DEBIT", 101), LineData(2, "4000", "CREDIT", 101))},
    ):
        assert entry_hash(entry(**{**e.__dict__, **change})) != entry_hash(e)
    assert '"prevHash"' in canonical(e)


def test_request_must_add_up_and_be_timezone_aware() -> None:
    PostEntryRequest.model_validate(sale())
    with pytest.raises(ValidationError):
        PostEntryRequest.model_validate(sale(amountMinor=1))
    with pytest.raises(ValidationError):
        PostEntryRequest.model_validate(sale(occurredAt="2026-11-27T10:00:00"))
    with pytest.raises(ValidationError):
        PostEntryRequest.model_validate(
            sale(lines=[{"ticketCode": "GOLD", "quantity": 1, "amountMinor": -5}])
        )
    with pytest.raises(ValidationError):
        PostEntryRequest.model_validate({**sale(), "unexpected": 1})


def test_fingerprint_ignores_nothing_that_matters() -> None:
    a = PostEntryRequest.model_validate(sale())
    b = PostEntryRequest.model_validate(
        {**a.model_dump(mode="json", by_alias=True), "orderNumber": "ET-OTHER"}
    )
    assert a.fingerprint() != b.fingerprint()
