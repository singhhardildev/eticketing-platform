import time
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.exc import DBAPIError

from .conftest import admin_token, sale, signed_post


def test_posts_a_balanced_entry(client: TestClient) -> None:
    res = signed_post(client, sale())
    assert res.status_code == 201
    assert res.json()["seq"] == 1
    assert res.json()["created"] is True


def test_rejects_unsigned_wrong_secret_and_stale_requests(client: TestClient) -> None:
    assert client.post("/internal/journal-entries", json=sale()).status_code == 401
    assert signed_post(client, sale(), secret="x" * 40).status_code == 401
    assert signed_post(client, sale(), ts=int(time.time()) - 3600).status_code == 401


def test_posting_is_idempotent_on_the_payment_id(client: TestClient) -> None:
    body = sale()
    first = signed_post(client, body)
    again = signed_post(client, body)
    assert again.status_code == 200
    assert again.json()["id"] == first.json()["id"]
    assert again.json()["created"] is False

    conflicting = signed_post(client, {**body, "orderNumber": "ET-DIFFERENT"})
    assert conflicting.status_code == 409
    assert conflicting.json()["code"] == "conflicting_duplicate"


def test_rejects_totals_that_do_not_add_up_and_unmapped_methods(client: TestClient) -> None:
    bad = signed_post(client, sale(amountMinor=1))
    assert bad.status_code == 400
    assert bad.headers["content-type"].startswith("application/problem+json")
    unmapped = signed_post(client, sale(method="CRYPTO"))
    assert unmapped.status_code == 422
    assert unmapped.json()["code"] == "no_account_mapping"


def test_concurrent_postings_get_a_gapless_sequence_and_a_valid_chain(
    client: TestClient, owner_engine: Engine, jwt_keys: tuple[object, str]
) -> None:
    with ThreadPoolExecutor(max_workers=10) as pool:
        codes = list(pool.map(lambda _: signed_post(client, sale()).status_code, range(25)))
    assert codes == [201] * 25
    with owner_engine.connect() as conn:
        seqs = [r[0] for r in conn.execute(text("SELECT seq FROM journal_entries ORDER BY seq"))]
    assert seqs == list(range(1, 26))

    cookie = {"cookie": "admin_session=" + admin_token(jwt_keys[0])}  # type: ignore[arg-type]
    verify = client.get("/api/ledger/admin/verify", headers=cookie).json()
    assert verify["valid"] is True
    assert verify["entriesChecked"] == 25
    trial = client.get("/api/ledger/admin/trial-balance", headers=cookie).json()
    assert trial["balanced"] is True
    assert trial["totalDebitsMinor"] == trial["totalCreditsMinor"] == 25 * 70000


def test_card_sale_debits_card_clearing_and_credits_revenue_per_ticket_type(
    client: TestClient, jwt_keys: tuple[object, str]
) -> None:
    order_id = str(uuid4())
    signed_post(client, sale(orderId=order_id))
    signed_post(
        client,
        sale(
            method="QR",
            amountMinor=20000,
            lines=[{"ticketCode": "PREMIUM", "quantity": 1, "amountMinor": 20000}],
        ),
    )
    cookie = {"cookie": "admin_session=" + admin_token(jwt_keys[0])}  # type: ignore[arg-type]

    page = client.get(f"/api/ledger/admin/entries?orderId={order_id}", headers=cookie).json()
    assert page["total"] == 1
    lines = [(ln["accountCode"], ln["side"], ln["amountMinor"]) for ln in page["items"][0]["lines"]]
    assert lines == [("1100", "DEBIT", 70000), ("4000", "CREDIT", 20000), ("4020", "CREDIT", 50000)]

    balances = {
        a["code"]: a["balanceMinor"] for a in client.get("/api/ledger/admin/accounts", headers=cookie).json()
    }
    assert balances == {"1100": 70000, "1110": 20000, "4000": 20000, "4010": 20000, "4020": 50000}


def test_admin_endpoints_need_an_admin_session(client: TestClient, jwt_keys: tuple[object, str]) -> None:
    assert client.get("/api/ledger/admin/entries").status_code == 401
    viewer = {"cookie": "admin_session=" + admin_token(jwt_keys[0], role="viewer")}  # type: ignore[arg-type]
    assert client.get("/api/ledger/admin/entries", headers=viewer).status_code == 401
    assert (
        client.get("/api/ledger/admin/entries", headers={"cookie": "admin_session=garbage"}).status_code
        == 401
    )


def test_database_rejects_an_unbalanced_entry_at_commit(owner_engine: Engine) -> None:
    entry_id = uuid4()
    with pytest.raises(DBAPIError) as err, owner_engine.begin() as conn:
        conn.execute(
            text("""
            INSERT INTO journal_entries (id, seq, source, source_ref, request_hash, transaction_id, order_id,
              order_number, payment_reference, description, currency, occurred_at, posted_at, prev_hash, hash)
            VALUES (:id, 999, 'TEST', :ref, repeat('0', 64), :ref, :ref, 'X', 'X', 'x', 'AED', now(), now(),
              repeat('0', 64), repeat('a', 64))"""),
            {"id": entry_id, "ref": uuid4()},
        )
        conn.execute(
            text("""INSERT INTO journal_lines (entry_id, line_no, account_code, side, amount_minor)
            VALUES (:id, 1, '1100', 'DEBIT', 100), (:id, 2, '4000', 'CREDIT', 99)"""),
            {"id": entry_id},
        )
    assert "not balanced" in str(err.value)


def test_history_cannot_be_rewritten(client: TestClient, owner_engine: Engine, app_engine: Engine) -> None:
    signed_post(client, sale())
    # Even the owner hits the append-only trigger.
    with pytest.raises(DBAPIError) as owner_err, owner_engine.begin() as conn:
        conn.execute(text("UPDATE journal_lines SET amount_minor = 1"))
    assert "append-only" in str(owner_err.value)
    # The app role has no UPDATE/DELETE privilege at all.
    for statement in ("UPDATE journal_entries SET description = 'x'", "DELETE FROM journal_lines"):
        with pytest.raises(DBAPIError) as app_err, app_engine.begin() as conn:
            conn.execute(text(statement))
        assert "permission denied" in str(app_err.value)


def test_verify_detects_tampering(
    client: TestClient, owner_engine: Engine, jwt_keys: tuple[object, str]
) -> None:
    for _ in range(3):
        signed_post(client, sale())
    with owner_engine.begin() as conn:
        conn.exec_driver_sql("SET LOCAL session_replication_role = replica")
        conn.execute(
            text(
                "UPDATE journal_lines SET amount_minor = amount_minor + 1 "
                "WHERE entry_id = (SELECT id FROM journal_entries WHERE seq = 2)"
            )
        )
    cookie = {"cookie": "admin_session=" + admin_token(jwt_keys[0])}  # type: ignore[arg-type]
    result = client.get("/api/ledger/admin/verify", headers=cookie).json()
    assert result["valid"] is False
    assert result["brokenAtSeq"] == 2
