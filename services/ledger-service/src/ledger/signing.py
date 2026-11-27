"""Ed25519 signatures over journal entries.

The hash chain makes changes detectable; signatures make the chain *attributable*: only the holder of
the ledger's private key can produce a valid entry, and anyone with the public key can check every
entry offline, without database access or any shared secret.
"""

import base64
import hashlib
from dataclasses import dataclass

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

ALGORITHM = "Ed25519"
DOMAIN = "eticketing-ledger:v1"


def message(seq: int, entry_hash: str) -> bytes:
    """What is signed: a domain tag, the sequence number and the entry hash (which covers everything else)."""
    return f"{DOMAIN}:{seq}:{entry_hash}".encode()


def key_id_for(public_key: Ed25519PublicKey) -> str:
    raw = public_key.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return hashlib.sha256(raw).hexdigest()[:16]


@dataclass(frozen=True)
class Verifier:
    public_key: Ed25519PublicKey
    key_id: str

    @property
    def public_pem(self) -> str:
        return self.public_key.public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        ).decode()

    def valid(self, seq: int, entry_hash: str, signature_b64: str) -> bool:
        try:
            self.public_key.verify(base64.b64decode(signature_b64, validate=True), message(seq, entry_hash))
        except InvalidSignature, ValueError:
            return False
        return True


@dataclass(frozen=True)
class Signer:
    ed25519: Ed25519PrivateKey
    verifier: Verifier

    @classmethod
    def from_pem(cls, pem: str) -> Signer:
        key = serialization.load_pem_private_key(pem.encode(), password=None)
        if not isinstance(key, Ed25519PrivateKey):
            raise ValueError("LEDGER_SIGNING_KEY must be an Ed25519 private key")
        public = key.public_key()
        return cls(key, Verifier(public, key_id_for(public)))

    @property
    def key_id(self) -> str:
        return self.verifier.key_id

    def sign(self, seq: int, entry_hash: str) -> str:
        return base64.b64encode(self.ed25519.sign(message(seq, entry_hash))).decode()
