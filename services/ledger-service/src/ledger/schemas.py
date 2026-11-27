"""Response models (they also document the API in Swagger)."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class Out(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, serialize_by_alias=True)


class PostedEntry(Out):
    id: UUID
    seq: int
    created: bool


class Line(Out):
    line_no: int
    account_code: str
    account_name: str
    side: str
    amount_minor: int


class Entry(Out):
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
    hash: str
    key_id: str | None
    signature: str | None
    lines: list[Line]


class EntryPage(Out):
    items: list[Entry]
    page: int
    page_size: int
    total: int


class AccountBalance(Out):
    code: str
    name: str
    type: str
    normal_side: str
    debits_minor: int
    credits_minor: int
    balance_minor: int


class TrialBalance(Out):
    total_debits_minor: int
    total_credits_minor: int
    balanced: bool
    entries: int
    accounts: list[AccountBalance]


class ChainVerification(Out):
    valid: bool
    entries_checked: int
    head_hash: str
    key_id: str
    broken_at_seq: int | None
    reason: str | None


class PublicKey(Out):
    algorithm: str
    key_id: str
    public_key_pem: str
    signed_message: str
