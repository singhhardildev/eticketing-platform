"""Service-to-service HMAC signatures and backoffice session checks."""

import hashlib
import hmac
import time

import jwt
from fastapi import Request

from ledger.posting import LedgerError

MAX_SKEW_SECONDS = 300
SESSION_COOKIE = "admin_session"


def sign(secret: str, method: str, path_and_query: str, timestamp: str, body: bytes) -> str:
    canonical = "\n".join([method.upper(), path_and_query, timestamp, hashlib.sha256(body).hexdigest()])
    return hmac.new(secret.encode(), canonical.encode(), hashlib.sha256).hexdigest()


async def verify_signature(request: Request, clients: dict[str, str]) -> str:
    """Checks X-Client-Id / X-Timestamp / X-Signature. Returns the caller's client id."""
    client_id = request.headers.get("x-client-id", "")
    timestamp = request.headers.get("x-timestamp", "")
    signature = request.headers.get("x-signature", "")
    secret = clients.get(client_id)
    if secret is None or not timestamp.isdigit():
        raise LedgerError(401, "invalid_signature", "Request signature rejected")
    if abs(time.time() - int(timestamp)) > MAX_SKEW_SECONDS:
        raise LedgerError(401, "invalid_signature", "Request signature rejected")
    body = await request.body()
    path = request.url.path + (f"?{request.url.query}" if request.url.query else "")
    expected = sign(secret, request.method, path, timestamp, body)
    if not hmac.compare_digest(expected, signature.lower()):
        raise LedgerError(401, "invalid_signature", "Request signature rejected")
    return client_id


def verify_admin(request: Request, public_key_pem: str) -> str:
    """Verifies the ES256 admin session issued by the ticket service. Returns the admin email."""
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise LedgerError(401, "unauthenticated", "Sign in to the backoffice first")
    try:
        claims = jwt.decode(
            token,
            public_key_pem,
            algorithms=["ES256"],
            issuer="eticketing-ticket-service",
            audience="eticketing-admin",
            leeway=30,
            options={"require": ["exp", "iss", "aud", "sub"]},
        )
    except jwt.PyJWTError as err:
        raise LedgerError(401, "unauthenticated", "Sign in to the backoffice first") from err
    if claims.get("role") != "admin":
        raise LedgerError(401, "unauthenticated", "Sign in to the backoffice first")
    return str(claims.get("email", "admin"))
