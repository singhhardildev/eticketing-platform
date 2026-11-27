# Design decisions

Short records of the choices that shape the system: what was decided, why, and what it costs.

## 1. Transactional outbox instead of calling the ledger inline

**Decision.** A successful payment and its two follow-ups (post to the ledger, confirm the order) are
written in one database transaction. A worker delivers the follow-ups and retries them until they
succeed.

**Why.** Calling the ledger and ticket services inside the payment request means one of three things
on a failure: lose the ledger entry, charge without issuing tickets, or roll back a payment that
already happened. With the outbox, a crash or an outage only delays the follow-ups. They cannot be
lost or applied twice, because both receivers are idempotent.

**Cost.** Tickets appear a moment after the payment (the success page polls). Delivery is
at-least-once, so every receiver has to be idempotent, and both are.

## 2. Money as integers in minor units

**Decision.** Every amount is a `BIGINT` count of fils (1 AED = 100 fils), in all three services and
in the API (`amountMinor`).

**Why.** Binary floating point cannot represent 0.1 exactly. Integers make sums exact and the
balance check (`debits = credits`) a plain equality.

## 3. One database per service, one Postgres server

**Decision.** `tickets`, `payments` and `ledger` are separate databases with separate logins. A
service can only reach its own database.

**Why.** Each service owns its data, and no service can join into another's tables or change them
behind its back. One server keeps memory low on a single VM. Moving a database to its own server is
a connection-string change.

## 4. The ledger is enforced by the database, not only the code

**Decision.** A deferred constraint trigger rejects any entry that is unbalanced or has fewer than
two lines. Triggers reject `UPDATE`, `DELETE` and `TRUNCATE`. The runtime role has only `SELECT` and
`INSERT`.

**Why.** Code has bugs, and people run SQL by hand. Rules that hold even when the application is
bypassed are the ones auditors trust.

## 5. Hash-chained journal

**Decision.** Each entry stores `prev_hash` and `hash = sha256(canonical entry + lines + prev_hash)`.
Entries are posted one at a time under an advisory lock, so `seq` has no gaps.
`/api/ledger/admin/verify` recomputes the chain.

**Why.** Append-only stops changes through the application. The chain also makes a change made
directly on disk, or by a superuser, detectable, and the check reports exactly where it happened.

**Cost.** Postings are serialised. At this scale that is microseconds. At high volume the fix is one
chain per partition (per day or per account group), with each chain anchored in the next.

## 6. HMAC-signed service-to-service calls

**Decision.** The payment service signs every internal request with a per-pair ClientID/ClientSecret:
`HMAC-SHA256(secret, METHOD \n path \n timestamp \n sha256(body))`.

**Why.** It meets the brief's ClientID/ClientSecret requirement without sending the secret, it covers
the body (no tampering), and it limits replay to 5 minutes. It works the same in C#, TypeScript and
Python with only standard libraries. Mutual TLS or a service mesh would be the next step on a larger
cluster.

## 7. Idempotency keys that reserve the payment id

**Decision.** The first request with a key stores the request fingerprint and a freshly generated
payment id. The final response is stored when the request finishes. A retry after a crash takes over
the key after a 30-second lease and continues with the same payment id.

**Why.** "Same key, same result" must hold across retries, crashes and concurrent duplicates. Reusing
the payment id means a half-finished attempt and its retry converge on one payment, because the
ticket service's `begin-payment` is idempotent for that id.

## 8. Stock holds with counters and a CHECK constraint

**Decision.** `ticket_types` has `quota`, `reserved` and `sold`. Creating an order runs
`UPDATE … SET reserved = reserved + n WHERE sold + reserved + n <= quota`, and
`CHECK (sold + reserved <= quota)` backs it up. Rows are always locked in the same order (by id), so
two baskets cannot deadlock.

**Why.** One atomic statement per line, with no read-then-write race. A test runs 120 concurrent
buyers for 100 seats and gets exactly 100 orders.

## 9. QR settlement driven by a database timestamp

**Decision.** A QR payment is stored `PENDING` with `settles_at = now + 8s`. A worker settles due
payments with `FOR UPDATE SKIP LOCKED`.

**Why.** A `setTimeout` would be lost on restart and would fire once per replica. A timestamp in the
database survives restarts, and `SKIP LOCKED` lets several replicas share the work safely. This is
also how a real asynchronous payment (a webhook arriving later) would be handled.

## 10. Payment methods behind an interface and a registry

**Decision.** Each method extends `PaymentMethodHandler` (name, zod schema for its details,
`start()`). The API request schema, Swagger and the checkout tabs are generated from the registry.

**Why.** Adding Wallet, Bank Transfer or Crypto touches one new file, one registry line and one
ledger mapping row. Nothing in the payment flow changes.

## 11. K3s, run with k3d, on the shared VM

**Decision.** The brief prefers K3s. The VM already runs other production containers, so K3s runs
inside Docker (k3d), with its API and ingress bound to `127.0.0.1`. The public entry is a Cloudflare
tunnel: a `cloudflared` pod dials out to Cloudflare, which serves the app over HTTPS on a
`*.trycloudflare.com` address.

**Why.** Real Kubernetes objects (Deployments, StatefulSet, Ingress, NetworkPolicies, Pod Security)
without changing the host's networking or firewall, and no inbound port or domain is needed. The same
manifests run on any cluster; a named tunnel or a normal ingress gives a permanent address.

## 12. Backoffice session: ES256 JWT in an httpOnly cookie

**Decision.** The ticket service signs sessions with a P-256 private key. The other services verify
them with the public key. The cookie is `httpOnly`, `Secure` and `SameSite=Strict`, and the CSRF
token is a claim inside the JWT.

**Why.** JavaScript can never read the session token, so an XSS bug cannot steal it. The asymmetric
key means only one service can create sessions, and binding CSRF to the signed session means a
planted cookie cannot pass the check.

## 13. Ed25519 signatures on every journal entry

**Decision.** The ledger service signs `eticketing-ledger:v1:<seq>:<hash>` for every entry with an Ed25519
key that only it holds, in the same transaction as the entry. The public key is published, and a signed
export plus a standalone verifier let anyone check the books offline.

**Why.** The hash chain proves nothing was changed after the fact, but someone with database access
could rewrite the whole chain consistently. A signature ties every entry to a key the database never
sees, so a rewritten chain no longer verifies. It is the same model as certificate transparency logs.

**Cost.** One signature per posting (microseconds). Key rotation needs a new `key_id` and a verifier that
accepts the old key for older entries; the `key_id` column is there for that.

## 14. No row-level security

**Decision.** Postgres row-level security is not used.

**Why.** RLS isolates tenants that share tables (`tenant_id` on every row). This system has one owner of
all its data, so RLS would protect nothing. The isolation that matters is already in place: one database
and one login per service, and a ledger runtime role that can only `SELECT` and `INSERT`. If the platform
became multi-tenant (several event organisers), every tenant table would get `tenant_id` and forced RLS.
