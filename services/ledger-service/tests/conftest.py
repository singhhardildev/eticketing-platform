import base64
import json
import os
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import jwt
import psycopg
import pytest
from alembic import command
from alembic.config import Config
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine

from ledger.app import create_app
from ledger.config import Settings
from ledger.security import sign

ADMIN_URL = os.environ.get("TEST_DATABASE_ADMIN_URL", "postgres://postgres:postgres@localhost:55432/postgres")
DB_NAME = "ledger_test"
APP_ROLE = "ledger_app"
APP_PASSWORD = "ledger-app-test-password"
CLIENT_ID = "payment-service"
SECRET = "s" * 40
ROOT = Path(__file__).resolve().parents[1]


def _url(base: str, user: str | None = None, password: str | None = None, db: str = DB_NAME) -> str:
    rest = base.split("://", 1)[1]
    creds, host_db = rest.rsplit("@", 1)
    host = host_db.split("/", 1)[0]
    if user is None:
        return f"postgresql+psycopg://{creds}@{host}/{db}"
    return f"postgresql+psycopg://{user}:{password}@{host}/{db}"


@pytest.fixture(scope="session")
def owner_url() -> str:
    with psycopg.connect(ADMIN_URL, autocommit=True) as conn:
        conn.execute(f"DROP DATABASE IF EXISTS {DB_NAME} WITH (FORCE)")
        conn.execute(f"CREATE DATABASE {DB_NAME}")
        exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (APP_ROLE,)).fetchone()
        if not exists:
            conn.execute(f"CREATE ROLE {APP_ROLE} LOGIN PASSWORD '{APP_PASSWORD}'")
        else:
            conn.execute(f"ALTER ROLE {APP_ROLE} LOGIN PASSWORD '{APP_PASSWORD}'")
    url = _url(ADMIN_URL)
    os.environ["LEDGER_MIGRATIONS_DB_URL"] = url
    os.environ["LEDGER_APP_ROLE"] = APP_ROLE
    command.upgrade(Config(str(ROOT / "alembic.ini")), "head")
    return url


@pytest.fixture(scope="session")
def owner_engine(owner_url: str) -> Iterator[Engine]:
    engine = create_engine(owner_url)
    yield engine
    engine.dispose()


@pytest.fixture(scope="session")
def app_engine(owner_url: str) -> Iterator[Engine]:
    engine = create_engine(_url(ADMIN_URL, APP_ROLE, APP_PASSWORD))
    yield engine
    engine.dispose()


@pytest.fixture(scope="session")
def jwt_keys() -> tuple[ec.EllipticCurvePrivateKey, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    return key, base64.b64encode(pem).decode()


@pytest.fixture(scope="session")
def signing_key() -> Ed25519PrivateKey:
    return Ed25519PrivateKey.generate()


def pem_b64(key: Ed25519PrivateKey) -> str:
    pem = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )
    return base64.b64encode(pem).decode()


@pytest.fixture(scope="session")
def client(
    app_engine: Engine, jwt_keys: tuple[ec.EllipticCurvePrivateKey, str], signing_key: Ed25519PrivateKey
) -> TestClient:
    settings = Settings(
        ledger_db_url="unused://",
        internal_clients=f"{CLIENT_ID}:{SECRET}",
        admin_jwt_public_key=jwt_keys[1],
        ledger_signing_key=pem_b64(signing_key),
    )
    return TestClient(create_app(settings, app_engine))


@pytest.fixture(autouse=True)
def clean_journal(owner_engine: Engine) -> None:
    # The journal refuses TRUNCATE; tests reset it as superuser with triggers suspended.
    with owner_engine.begin() as conn:
        conn.exec_driver_sql("SET LOCAL session_replication_role = replica")
        conn.exec_driver_sql("TRUNCATE journal_signatures, journal_lines, journal_entries")


def admin_token(key: ec.EllipticCurvePrivateKey, role: str = "admin") -> str:
    now = datetime.now(UTC)
    return jwt.encode(
        {
            "sub": str(uuid4()),
            "email": "admin@example.test",
            "role": role,
            "iss": "eticketing-ticket-service",
            "aud": "eticketing-admin",
            "iat": now,
            "exp": now + timedelta(hours=1),
        },
        key,
        algorithm="ES256",
    )


def sale(source_ref: UUID | None = None, **overrides: object) -> dict[str, object]:
    body: dict[str, object] = {
        "sourceRef": str(source_ref or uuid4()),
        "transactionId": str(uuid4()),
        "orderId": str(uuid4()),
        "orderNumber": "ET-20261127-ABC123",
        "paymentReference": "PAY-20261127-7K3F9QXM",
        "method": "CARD",
        "occurredAt": "2026-11-27T10:00:00.123456Z",
        "currency": "AED",
        "amountMinor": 70000,
        "lines": [
            {"ticketCode": "GOLD", "quantity": 2, "amountMinor": 20000},
            {"ticketCode": "VIP", "quantity": 1, "amountMinor": 50000},
        ],
    }
    body.update(overrides)
    return body


def signed_post(client: TestClient, body: dict[str, object], secret: str = SECRET, ts: int | None = None):  # type: ignore[no-untyped-def]
    raw = json.dumps(body).encode()
    stamp = str(ts if ts is not None else int(time.time()))
    path = "/internal/journal-entries"
    return client.post(
        path,
        content=raw,
        headers={
            "content-type": "application/json",
            "x-client-id": CLIENT_ID,
            "x-timestamp": stamp,
            "x-signature": sign(secret, "POST", path, stamp, raw),
        },
    )
