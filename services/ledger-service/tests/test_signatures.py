import base64
import json

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.exc import DBAPIError

from ledger.offline_verify import verify_export
from ledger.posting import seal_unsigned
from ledger.signing import Signer

from .conftest import admin_token, pem_b64, sale, signed_post


def admin(jwt_keys: tuple[object, str]) -> dict[str, str]:
    return {"cookie": "admin_session=" + admin_token(jwt_keys[0])}  # type: ignore[arg-type]


def test_public_key_is_published_without_auth(client: TestClient) -> None:
    res = client.get("/api/ledger/public-key")
    assert res.status_code == 200
    body = res.json()
    assert body["algorithm"] == "Ed25519"
    assert len(body["keyId"]) == 16
    assert "PUBLIC KEY" in body["publicKeyPem"]


def test_every_entry_is_signed_and_the_export_verifies_offline(
    client: TestClient, jwt_keys: tuple[object, str]
) -> None:
    for _ in range(3):
        assert signed_post(client, sale()).status_code == 201
    export = client.get("/api/ledger/admin/export", headers=admin(jwt_keys)).json()
    assert len(export["entries"]) == 3
    assert all(len(e["signature"]) == 88 for e in export["entries"])
    pem = client.get("/api/ledger/public-key").json()["publicKeyPem"]
    assert verify_export(export, pem) == (
        True,
        3,
        f"all 3 entries verified; head {export['entries'][-1]['hash']}",
    )


def test_offline_verifier_catches_edits_reordering_and_the_wrong_key(
    client: TestClient, jwt_keys: tuple[object, str]
) -> None:
    for _ in range(3):
        signed_post(client, sale())
    export = client.get("/api/ledger/admin/export", headers=admin(jwt_keys)).json()
    pem = export["publicKeyPem"]

    edited = json.loads(json.dumps(export))
    edited["entries"][1]["lines"][0]["amountMinor"] += 100
    edited["entries"][1]["lines"][1]["amountMinor"] += 100
    assert verify_export(edited, pem)[0] is False

    rehashed = json.loads(json.dumps(export))
    rehashed["entries"][1]["description"] = "forged"
    assert "hash" in verify_export(rehashed, pem)[2]

    dropped = json.loads(json.dumps(export))
    del dropped["entries"][1]
    assert verify_export(dropped, pem)[0] is False

    other = Signer.from_pem(_pem(Ed25519PrivateKey.generate())).verifier.public_pem
    valid, _, message = verify_export(export, other)
    assert valid is False
    assert "signature" in message


def _pem(key: Ed25519PrivateKey) -> str:
    return base64.b64decode(pem_b64(key)).decode()


def test_chain_check_fails_when_a_signature_is_missing_and_sealing_repairs_it(
    client: TestClient,
    owner_engine: Engine,
    app_engine: Engine,
    signing_key: Ed25519PrivateKey,
    jwt_keys: tuple[object, str],
) -> None:
    for _ in range(2):
        signed_post(client, sale())
    with owner_engine.begin() as conn:
        conn.exec_driver_sql("SET LOCAL session_replication_role = replica")
        conn.execute(
            text(
                "DELETE FROM journal_signatures"
                " WHERE entry_id = (SELECT id FROM journal_entries WHERE seq = 2)"
            )
        )
    result = client.get("/api/ledger/admin/verify", headers=admin(jwt_keys)).json()
    assert (result["valid"], result["brokenAtSeq"], result["reason"]) == (False, 2, "signature missing")

    with app_engine.begin() as conn:
        assert seal_unsigned(conn, Signer.from_pem(_pem(signing_key))) == 1
    assert client.get("/api/ledger/admin/verify", headers=admin(jwt_keys)).json()["valid"] is True


def test_signatures_are_append_only(client: TestClient, owner_engine: Engine, app_engine: Engine) -> None:
    signed_post(client, sale())
    with pytest.raises(DBAPIError) as owner_err, owner_engine.begin() as conn:
        conn.execute(text("UPDATE journal_signatures SET signature = repeat('A', 88)"))
    assert "append-only" in str(owner_err.value)
    with pytest.raises(DBAPIError) as app_err, app_engine.begin() as conn:
        conn.execute(text("DELETE FROM journal_signatures"))
    assert "permission denied" in str(app_err.value)


def test_entries_list_shows_each_signature(client: TestClient, jwt_keys: tuple[object, str]) -> None:
    signed_post(client, sale())
    page = client.get("/api/ledger/admin/entries", headers=admin(jwt_keys)).json()
    entry = page["items"][0]
    assert len(entry["signature"]) == 88
    assert entry["keyId"] == client.get("/api/ledger/public-key").json()["keyId"]
