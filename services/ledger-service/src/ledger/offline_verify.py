"""Verify a ledger export offline, with nothing but the public key.

    python -m ledger.offline_verify export.json [--public-key ledger.pub]

Standalone on purpose (standard library + `cryptography`): an auditor can copy this one file, download
the export, and check every entry without database access, credentials or trust in this service.
Pass --public-key with a key obtained separately, so a forged export cannot vouch for itself.
"""

import argparse
import base64
import hashlib
import json
import sys

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

GENESIS_HASH = "0" * 64
HASHED_FIELDS = (
    "id",
    "seq",
    "source",
    "sourceRef",
    "transactionId",
    "orderId",
    "orderNumber",
    "paymentReference",
    "description",
    "currency",
    "occurredAt",
    "postedAt",
    "prevHash",
    "lines",
)


def verify_export(export: dict[str, object], public_key_pem: str | None = None) -> tuple[bool, int, str]:
    """Returns (valid, entries_checked, message)."""
    pem = public_key_pem or str(export.get("publicKeyPem", ""))
    key = serialization.load_pem_public_key(pem.encode())
    if not isinstance(key, Ed25519PublicKey):
        return False, 0, "public key is not Ed25519"
    entries = export.get("entries")
    if not isinstance(entries, list):
        return False, 0, "export has no entries list"

    prev, checked = GENESIS_HASH, 0
    for expected_seq, entry in enumerate(entries, start=1):
        if not isinstance(entry, dict):
            return False, checked, f"entry {expected_seq} is malformed"
        seq = entry.get("seq")
        if seq != expected_seq:
            return False, checked, f"sequence gap at {expected_seq}"
        if entry.get("prevHash") != prev:
            return False, checked, f"#{seq}: previous-hash link broken"
        lines = entry.get("lines")
        if not isinstance(lines, list) or len(lines) < 2:
            return False, checked, f"#{seq}: fewer than two lines"
        debits = sum(int(ln["amountMinor"]) for ln in lines if ln.get("side") == "DEBIT")
        credits = sum(int(ln["amountMinor"]) for ln in lines if ln.get("side") == "CREDIT")
        if debits != credits:
            return False, checked, f"#{seq}: debits {debits} != credits {credits}"
        canonical = json.dumps(
            {k: entry[k] for k in HASHED_FIELDS}, sort_keys=True, separators=(",", ":"), ensure_ascii=False
        )
        digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        if digest != entry.get("hash"):
            return False, checked, f"#{seq}: content does not match its hash"
        signature = entry.get("signature")
        if not isinstance(signature, str):
            return False, checked, f"#{seq}: signature missing"
        try:
            key.verify(
                base64.b64decode(signature, validate=True), f"eticketing-ledger:v1:{seq}:{digest}".encode()
            )
        except InvalidSignature, ValueError:
            return False, checked, f"#{seq}: signature does not verify"
        prev, checked = digest, checked + 1
    return True, checked, f"all {checked} entries verified; head {prev}"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("export")
    parser.add_argument("--public-key", help="PEM file with the ledger public key, obtained separately")
    args = parser.parse_args()
    with open(args.export, encoding="utf-8") as fh:
        export = json.load(fh)
    pem = None
    if args.public_key:
        with open(args.public_key, encoding="utf-8") as fh:
            pem = fh.read()
    valid, _, message = verify_export(export, pem)
    print(("VALID: " if valid else "INVALID: ") + message)
    return 0 if valid else 1


if __name__ == "__main__":
    sys.exit(main())
