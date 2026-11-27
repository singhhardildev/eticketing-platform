"""Configuration from environment variables, validated once at startup."""

import base64
from functools import lru_cache

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(case_sensitive=False, extra="ignore")

    # Runtime connection: the ledger_app role, which may only SELECT and INSERT.
    ledger_db_url: str = Field(min_length=1)
    # "client-id:secret,other:secret" - callers allowed to post entries (HMAC-signed requests).
    internal_clients: str = Field(min_length=1)
    # Base64-encoded PEM public key of the ticket service's admin session signer (ES256).
    admin_jwt_public_key: str = Field(min_length=1)
    # Base64-encoded PEM Ed25519 private key that signs every journal entry. Only this service has it.
    ledger_signing_key: str = Field(min_length=1)
    log_level: str = "INFO"

    @field_validator("admin_jwt_public_key")
    @classmethod
    def decode_pem(cls, value: str) -> str:
        pem = base64.b64decode(value).decode("utf-8")
        if "-----BEGIN PUBLIC KEY-----" not in pem:
            raise ValueError("must be a base64-encoded PEM public key")
        return pem

    @field_validator("ledger_signing_key")
    @classmethod
    def decode_signing_key(cls, value: str) -> str:
        pem = base64.b64decode(value).decode("utf-8")
        if "PRIVATE KEY" not in pem:
            raise ValueError("must be a base64-encoded PEM Ed25519 private key")
        return pem

    @field_validator("internal_clients")
    @classmethod
    def check_clients(cls, value: str) -> str:
        for pair in filter(None, (p.strip() for p in value.split(","))):
            client_id, sep, secret = pair.partition(":")
            if not client_id or not sep or len(secret) < 32:
                raise ValueError("INTERNAL_CLIENTS entries must look like 'client-id:<secret of 32+ chars>'")
        return value

    def clients(self) -> dict[str, str]:
        out: dict[str, str] = {}
        for pair in filter(None, (p.strip() for p in self.internal_clients.split(","))):
            client_id, _, secret = pair.partition(":")
            out[client_id] = secret
        return out


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
