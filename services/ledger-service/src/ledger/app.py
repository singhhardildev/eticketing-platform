"""HTTP API of the ledger service."""

import json
import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import asynccontextmanager
from typing import Annotated
from uuid import UUID

from fastapi import Depends, FastAPI, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import Connection, Engine, create_engine, text

from ledger.config import Settings
from ledger.posting import LedgerError, PostEntryRequest, post_entry, seal_unsigned
from ledger.reports import account_balances, export_ledger, list_entries, trial_balance, verify_chain
from ledger.schemas import (
    AccountBalance,
    ChainVerification,
    Entry,
    EntryPage,
    PostedEntry,
    PublicKey,
    TrialBalance,
)
from ledger.security import verify_admin, verify_signature
from ledger.signing import ALGORITHM, DOMAIN, Signer

log = logging.getLogger("ledger")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        data: dict[str, object] = {
            "time": self.formatTime(record, "%Y-%m-%dT%H:%M:%S"),
            "level": record.levelname.lower(),
            "logger": record.name,
            "msg": record.getMessage(),
        }
        extra = getattr(record, "fields", None)
        if isinstance(extra, dict):
            data.update(extra)
        if record.exc_info:
            data["error"] = self.formatException(record.exc_info)
        return json.dumps(data, default=str)


def configure_logging(level: str) -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level.upper())
    logging.getLogger("uvicorn.access").disabled = True


def problem(status: int, code: str, title: str, detail: str | None = None, **extra: object) -> JSONResponse:
    body: dict[str, object] = {
        "type": f"https://eticketing.dev/problems/{code}",
        "title": title,
        "status": status,
        "code": code,
    }
    if detail is not None:
        body["detail"] = detail
    body.update(extra)
    return JSONResponse(body, status_code=status, media_type="application/problem+json")


def create_app(settings: Settings, engine: Engine | None = None) -> FastAPI:
    engine = engine or create_engine(settings.ledger_db_url, pool_pre_ping=True, pool_size=5, max_overflow=5)
    clients = settings.clients()
    admin_key = settings.admin_jwt_public_key
    signer = Signer.from_pem(settings.ledger_signing_key)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        # Entries posted before signing existed get their signature once, at startup.
        with engine.begin() as conn:
            sealed = seal_unsigned(conn, signer)
        if sealed:
            log.info("sealed unsigned entries", extra={"fields": {"count": sealed, "keyId": signer.key_id}})
        yield

    app = FastAPI(
        lifespan=lifespan,
        title="Ledger Service",
        version="1.0.0",
        description=(
            "Append-only, hash-chained double-entry ledger. Entries are posted by the payment service "
            "with an "
            "HMAC-signed request; backoffice reads need the admin session cookie."
        ),
        docs_url="/api/ledger/docs",
        openapi_url="/api/ledger/openapi.json",
        redoc_url=None,
    )

    def read_conn() -> Iterator[Connection]:
        with engine.connect() as conn:
            yield conn

    async def internal_caller(request: Request) -> str:
        return await verify_signature(request, clients)

    def admin(request: Request) -> str:
        return verify_admin(request, admin_key)

    # Dependency aliases (type-style names, as FastAPI documents them).
    Db = Annotated[Connection, Depends(read_conn)]  # noqa: N806
    Admin = Annotated[str, Depends(admin)]  # noqa: N806

    @app.middleware("http")
    async def request_context(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        incoming = request.headers.get("x-request-id", "")
        request_id = (
            incoming
            if 0 < len(incoming) <= 128 and incoming.replace("-", "").isalnum()
            else str(uuid.uuid4())
        )
        start = time.perf_counter()
        response = await call_next(request)
        response.headers["x-request-id"] = request_id
        if request.url.path not in ("/healthz", "/readyz"):
            log.info(
                "request",
                extra={
                    "fields": {
                        "requestId": request_id,
                        "method": request.method,
                        "path": request.url.path,
                        "status": response.status_code,
                        "ms": round((time.perf_counter() - start) * 1000, 1),
                    }
                },
            )
        return response

    @app.exception_handler(LedgerError)
    async def ledger_error(_request: Request, err: LedgerError) -> JSONResponse:
        return problem(err.status, err.code, err.title, err.detail)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_request: Request, err: RequestValidationError) -> JSONResponse:
        errors = [
            {"path": "/".join(str(p) for p in e["loc"]), "message": str(e["msg"])} for e in err.errors()
        ]
        return problem(400, "validation_failed", "The request is not valid", errors=errors)

    @app.get("/healthz", include_in_schema=False)
    def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/readyz", include_in_schema=False)
    def readyz(conn: Db) -> dict[str, str]:
        conn.execute(text("SELECT 1"))
        return {"status": "ready"}

    @app.post(
        "/internal/journal-entries",
        tags=["Internal (service-to-service)"],
        response_model=PostedEntry,
        responses={200: {"description": "Already posted (idempotent replay)"}},
    )
    def post(
        body: PostEntryRequest, response: Response, caller: Annotated[str, Depends(internal_caller)]
    ) -> PostedEntry:
        """Post the double-entry journal entry for a successful payment. Idempotent on `sourceRef`."""
        with engine.begin() as conn:
            result = post_entry(conn, body, signer)
        response.status_code = 201 if result.created else 200
        log.info(
            "journal entry posted" if result.created else "journal entry replayed",
            extra={
                "fields": {
                    "entryId": str(result.entry_id),
                    "seq": result.seq,
                    "sourceRef": str(body.source_ref),
                    "caller": caller,
                }
            },
        )
        return PostedEntry(id=result.entry_id, seq=result.seq, created=result.created)

    @app.get("/api/ledger/admin/entries", tags=["Backoffice"], response_model=EntryPage)
    def entries(
        conn: Db,
        _admin: Admin,
        page: Annotated[int, Query(ge=1)] = 1,
        page_size: Annotated[int, Query(ge=1, le=100, alias="pageSize")] = 20,
        order_id: Annotated[UUID | None, Query(alias="orderId")] = None,
    ) -> EntryPage:
        """Journal entries with their lines, newest first. Filter by order to trace one sale."""
        items, total = list_entries(conn, page, page_size, order_id)
        return EntryPage(
            items=[Entry.model_validate(i) for i in items], page=page, page_size=page_size, total=total
        )

    @app.get("/api/ledger/admin/accounts", tags=["Backoffice"], response_model=list[AccountBalance])
    def accounts(conn: Db, _admin: Admin) -> list[AccountBalance]:
        """Chart of accounts with debit and credit totals and the balance on each account's normal side."""
        return [AccountBalance.model_validate(a) for a in account_balances(conn)]

    @app.get("/api/ledger/admin/trial-balance", tags=["Backoffice"], response_model=TrialBalance)
    def trial(conn: Db, _admin: Admin) -> TrialBalance:
        """Total debits must equal total credits across the whole ledger."""
        return TrialBalance.model_validate(trial_balance(conn))

    @app.get("/api/ledger/admin/verify", tags=["Backoffice"], response_model=ChainVerification)
    def verify(conn: Db, _admin: Admin) -> ChainVerification:
        """Recompute the chain from the first entry, check every signature, report the first break."""
        r = verify_chain(conn, signer.verifier)
        return ChainVerification(
            valid=r.valid,
            entries_checked=r.entries_checked,
            head_hash=r.head_hash,
            key_id=r.key_id,
            broken_at_seq=r.broken_at_seq,
            reason=r.reason,
        )

    @app.get("/api/ledger/admin/export", tags=["Backoffice"])
    def export(conn: Db, _admin: Admin) -> JSONResponse:
        """Every entry with its hash and Ed25519 signature, for offline verification
        (`python -m ledger.offline_verify export.json --public-key ledger.pub`)."""
        return JSONResponse(
            export_ledger(conn, signer.verifier),
            headers={"content-disposition": 'attachment; filename="ledger-export.json"'},
        )

    @app.get("/api/ledger/public-key", tags=["Ledger"], response_model=PublicKey)
    def public_key() -> PublicKey:
        """The key that verifies every journal entry's signature. Public by design."""
        return PublicKey(
            algorithm=ALGORITHM,
            key_id=signer.key_id,
            public_key_pem=signer.verifier.public_pem,
            signed_message=f"{DOMAIN}:<seq>:<hash>",
        )

    return app
