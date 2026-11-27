# E-Ticketing & Payment Simulation Platform

Buy Gold, Premium and VIP tickets, pay by card or QR, and watch every payment land in a
double-entry ledger. Three microservices in three languages, a React SPA, Postgres, Kubernetes (K3s)
and CI.

**Live demo:** https://statement-bride-habitat-classroom.trycloudflare.com
· Backoffice: https://statement-bride-habitat-classroom.trycloudflare.com/admin (credentials shared separately)
· Swagger: [Tickets](https://statement-bride-habitat-classroom.trycloudflare.com/api/tickets/swagger/) ·
[Payments](https://statement-bride-habitat-classroom.trycloudflare.com/api/payments/docs/) ·
[Ledger](https://statement-bride-habitat-classroom.trycloudflare.com/api/ledger/docs)

The demo is served through a Cloudflare quick tunnel, so the address is random. It stays the same while
the tunnel runs; if it ever changes, the current one is in the submission email.

Test card: `4242 4242 4242 4242`, any future expiry, any 3-digit CVC. Any Luhn-valid number succeeds.
QR payments complete by themselves 8 seconds after the code is shown.

---

## Contents

1. [Architecture](#architecture)
2. [Service responsibilities](#service-responsibilities)
3. [Payment and ledger flow](#payment-and-ledger-flow)
4. [Database design](#database-design)
5. [Security](#security)
6. [Run locally](#run-locally)
7. [Deploy](#deploy)
8. [Environment variables](#environment-variables)
9. [API examples](#api-examples)
10. [Design](#design)
11. [Tests and CI/CD](#tests-and-cicd)
12. [Adding a payment method](#adding-a-payment-method)
13. [Assumptions and trade-offs](#assumptions-and-trade-offs)

---

## Architecture

```mermaid
flowchart LR
    B[Browser<br/>React SPA] -->|HTTPS| CF[Cloudflare edge<br/>TLS, DDoS protection]
    CF -->|quick tunnel, outbound only| CD[cloudflared<br/>pod in the cluster]
    CD --> TR[Traefik ingress<br/>K3s]
    TR -->|/| WEB[web<br/>nginx, static SPA]
    TR -->|/api/tickets, /api/auth| TS[ticket-service<br/>C# .NET 10]
    TR -->|/api/payments| PS[payment-service<br/>Node 24 + TypeScript]
    TR -->|/api/ledger| LS[ledger-service<br/>Python 3.14 + FastAPI]
    PS -->|HMAC-signed REST<br/>/internal/orders| TS
    PS -->|HMAC-signed REST<br/>/internal/journal-entries| LS
    TS --> DB1[(tickets DB)]
    PS --> DB2[(payments DB)]
    LS --> DB3[(ledger DB)]
    subgraph PG[Postgres 18, one server]
      DB1
      DB2
      DB3
    end
```

- **One origin.** The SPA and all three APIs sit behind one host, routed by path, so there is no CORS.
- **One database per service.** Each service has its own login and can only reach its own database.
  The ledger has two roles: `ledger` owns the schema, `ledger_app` (used at runtime) can only `SELECT`
  and `INSERT`.
- **`/internal/*` is never routed** by the ingress, and every internal call is HMAC-signed as well.
- **Kubernetes:** K3s (run with k3d) on a single VM. Restricted Pod Security, non-root containers,
  read-only root filesystems, dropped capabilities, default-deny NetworkPolicies, migrations in init
  containers. Manifests: [`deploy/k8s`](deploy/k8s).

## Service responsibilities

| Service             | Language                                       | Owns                                                               | Public API                                                                                                                         | Internal API                                                                                                  |
| ------------------- | ---------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **ticket-service**  | C# .NET 10, ASP.NET Core minimal APIs, EF Core | ticket types and stock, orders, holds, e-tickets, backoffice login | `GET /api/tickets/ticket-types`, `POST /api/tickets/orders`, `GET /api/tickets/orders/{id}`, `/api/auth/*`, `/api/tickets/admin/*` | `GET /internal/orders/{id}`, `POST /internal/orders/{id}/begin-payment`, `POST /internal/orders/{id}/confirm` |
| **payment-service** | Node 24, TypeScript, Fastify, Drizzle          | payments, idempotency keys, outbox                                 | `GET /api/payments/methods`, `POST /api/payments`, `GET /api/payments/{id}`, `/api/payments/admin/*`                               | none (it is the caller)                                                                                       |
| **ledger-service**  | Python 3.14, FastAPI, SQLAlchemy Core          | chart of accounts, journal entries and lines                       | `/api/ledger/admin/*` (entries, balances, trial balance, chain verification)                                                       | `POST /internal/journal-entries`                                                                              |
| **web**             | React 19, Vite, TypeScript, plain CSS          | the customer SPA and the backoffice                                | static files                                                                                                                       | none                                                                                                          |

- **ticket-service** prices orders on the server and holds stock for 10 minutes (an atomic
  `UPDATE … WHERE sold + reserved + n <= quota`, backed by a `CHECK` constraint). A background sweep
  expires unpaid holds. `begin-payment` locks an order for exactly one payment, and `confirm` turns
  the hold into sold stock and issues one e-ticket per seat. It also issues the backoffice session.
- **payment-service** takes the amount from the order (never from the browser). It runs the chosen
  payment method, then writes the payment and its follow-up messages in one transaction. A worker
  delivers those messages to the ledger and ticket services, with retries.
- **ledger-service** turns each successful payment into one balanced journal entry. The journal is
  append-only and hash-chained.

## Payment and ledger flow

### Card

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant T as ticket-service
    participant P as payment-service
    participant L as ledger-service
    B->>T: POST /api/tickets/orders (Idempotency-Key)
    T-->>B: 201 order PENDING_PAYMENT, total computed by server, stock held 10 min
    B->>P: POST /api/payments {orderId, method: CARD, details} (Idempotency-Key)
    P->>P: claim idempotency key (reserves the payment id)
    P->>T: GET /internal/orders/{id}  (HMAC)
    T-->>P: order, total, lines
    P->>P: CardHandler validates (Luhn, expiry, CVC), keeps brand + last 4 only
    P->>T: POST /internal/orders/{id}/begin-payment {paymentId}  (HMAC)
    T-->>P: PAYMENT_IN_PROGRESS (order can no longer expire)
    P->>P: one transaction: payment SUCCEEDED (transaction id, reference, timestamp) + 2 outbox rows + stored response
    P-->>B: 201 payment
    par outbox worker, retried until delivered
        P->>L: POST /internal/journal-entries (HMAC, idempotent on payment id)
        L-->>P: 201 entry #n
    and
        P->>T: POST /internal/orders/{id}/confirm (HMAC, idempotent)
        T-->>P: PAID, e-tickets issued
    end
    B->>T: GET /api/tickets/orders/{id} (polls until PAID)
```

### QR (UPI / QRIS)

Same as the card flow up to step 7. The QR handler then creates the payment as `PENDING`, with
`settles_at = now + 8s`, and the API returns `202` with the QR payload. A settler worker
(`SELECT … FOR UPDATE SKIP LOCKED` every second) marks it `SUCCEEDED` when that time comes, in the
same transaction as the two outbox messages. The browser shows a countdown and polls
`GET /api/payments/{id}`. The 8 seconds live in the database, not in a timer, so a restart during
those seconds loses nothing.

### Ledger entry

Each sale is one journal entry. It debits the clearing account of the payment method and credits
revenue per ticket type:

| Account                              |  Debit | Credit |
| ------------------------------------ | -----: | -----: |
| 1100 Payment Gateway Clearing – Card | 700.00 |        |
| 4000 Ticket Sales Revenue – Gold     |        | 200.00 |
| 4020 Ticket Sales Revenue – VIP      |        | 500.00 |

_(2 × Gold + 1 × VIP paid by card. A QR payment debits 1110 Payment Gateway Clearing – QR.)_

The rules are enforced in code **and** in the database:

- Amounts are integers in minor units (fils, `BIGINT`), never floats.
- Every entry has 2 or more lines, and debits equal credits. A deferred constraint trigger checks
  this at `COMMIT`.
- **Append-only.** Triggers reject `UPDATE`, `DELETE` and `TRUNCATE`, and the runtime role has no such
  privileges. A correction would be a new reversing entry.
- **Tamper-evident.** `hash = sha256(canonical JSON of the entry and its lines, including prev_hash)`.
  Entries are posted under a transaction-scoped advisory lock, so the sequence has no gaps.
  `GET /api/ledger/admin/verify` recomputes the whole chain and reports the first break.
- **Signed.** Every entry is signed with the ledger's Ed25519 key in the same transaction
  (`journal_signatures`, append-only too). The public key is published at `GET /api/ledger/public-key`,
  and `GET /api/ledger/admin/export` downloads every entry with its hash and signature. Anyone can check
  the books offline with only the public key:
  `python -m ledger.offline_verify ledger-export.json --public-key ledger.pub`
  (one standalone file: standard library plus `cryptography`).
- **Idempotent.** The same payment id posted twice returns the first entry. The same id with
  different details is refused (`409`), because that means two systems disagree about a payment.
- **Pluggable.** Which account a payment method or ticket type posts to is data (`account_map`), so a
  new method needs a clearing account and one row, with no code change.

## Database design

**tickets**

```mermaid
erDiagram
    ticket_types ||--o{ order_items : "priced from"
    orders ||--|{ order_items : contains
    orders ||--o{ tickets : issues
    ticket_types ||--o{ tickets : "of type"
    orders ||--o{ order_events : "history of"
    ticket_types {
        smallint id PK
        varchar code UK
        bigint price_minor "CHECK > 0"
        int quota
        int reserved
        int sold "CHECK sold + reserved <= quota"
    }
    orders {
        uuid id PK
        varchar order_number UK
        varchar status "PENDING_PAYMENT | PAYMENT_IN_PROGRESS | PAID | EXPIRED"
        bigint total_minor
        varchar idempotency_key UK
        char request_hash
        uuid payment_id UK
        uuid transaction_id
        timestamptz expires_at "index (status, expires_at)"
        timestamptz paid_at
    }
    order_items {
        uuid order_id PK, FK
        smallint ticket_type_id PK, FK
        int quantity "1..10"
        bigint unit_price_minor "price snapshot"
        bigint line_total_minor "CHECK = unit x qty"
    }
    tickets {
        uuid id PK
        uuid order_id FK
        varchar code UK
    }
    order_events {
        bigint id PK
        uuid order_id FK
        varchar from_status
        varchar to_status
        varchar actor
    }
```

**payments**

```mermaid
erDiagram
    payments ||--|{ outbox : "follow-ups"
    payments ||--o{ payment_events : "history of"
    payments {
        uuid id PK
        uuid order_id UK "one payment per order"
        varchar method
        varchar status "PENDING | SUCCEEDED"
        bigint amount_minor "CHECK > 0, taken from the order"
        uuid transaction_id UK
        varchar payment_reference UK
        jsonb details "brand + last4, or QR payload; never the full card number"
        jsonb line_items "order snapshot for the ledger"
        timestamptz settles_at "partial index WHERE status = PENDING"
        timestamptz succeeded_at
    }
    idempotency_keys {
        varchar client_id PK
        varchar key PK
        char request_hash "HMAC of the request"
        uuid payment_id "reserved at first claim"
        varchar status "IN_PROGRESS | COMPLETED"
        int response_status
        jsonb response_body
        timestamptz locked_until "crash-recovery lease"
    }
    outbox {
        uuid id PK
        uuid payment_id FK
        varchar topic "ledger.post_entry | ticket.confirm_order, UNIQUE (payment_id, topic)"
        jsonb payload
        int attempts
        timestamptz next_attempt_at
        timestamptz delivered_at
        timestamptz dead_at
        text last_error
    }
    payment_events {
        bigint id PK
        uuid payment_id FK
        varchar from_status
        varchar to_status
    }
```

**ledger**

```mermaid
erDiagram
    accounts ||--o{ journal_lines : "posted to"
    accounts ||--o{ account_map : "target of"
    journal_entries ||--|{ journal_lines : "2+ balanced lines"
    accounts {
        varchar code PK
        varchar name
        varchar type "ASSET | LIABILITY | EQUITY | REVENUE | EXPENSE"
        varchar normal_side "DEBIT | CREDIT"
    }
    account_map {
        varchar kind PK "PAYMENT_METHOD | TICKET_TYPE"
        varchar key PK
        varchar account_code FK
    }
    journal_entries {
        uuid id PK
        bigint seq UK "gapless"
        uuid source_ref UK "payment id, idempotency"
        uuid transaction_id
        uuid order_id
        timestamptz occurred_at
        timestamptz posted_at
        char prev_hash
        char hash UK
    }
    journal_lines {
        bigint id PK
        uuid entry_id FK
        smallint line_no
        varchar account_code FK
        varchar side "DEBIT | CREDIT"
        bigint amount_minor "CHECK > 0"
    }
```

**Audit trail across services.** Every row carries the `order_id`, `payment_id` and `transaction_id`
it belongs to, and status changes are kept in `order_events` and `payment_events`. One sale can be
traced from the order, through the payment and its outbox deliveries, to its journal entry.

## Security

| Concern             | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Browser → API       | Publishable key in `X-Api-Key` (identifies the app; it is not a secret, because it ships in the SPA). Pricing on the server, input validation, idempotency and per-IP rate limits do the real protecting.                                                                                                                                                                                                                                                                            |
| Service → service   | ClientID + ClientSecret per pair of services. The caller signs `METHOD \n path \n timestamp \n sha256(body)` with HMAC-SHA256. The secret never travels, the body cannot be altered, and a 5-minute window limits replay (the internal endpoints are idempotent anyway). Implemented identically in C#, TypeScript and Python.                                                                                                                                                       |
| Backoffice          | Admin password hashed with PBKDF2 (ASP.NET Core Identity hasher). Login is rate-limited and locks for 15 minutes after 5 failures, and an unknown email takes the same time as a wrong password. The session is an ES256 JWT in an `httpOnly`, `Secure`, `SameSite=Strict` cookie. The CSRF token is a claim inside the JWT and must be echoed in `X-CSRF-Token` on mutations. The payment and ledger services verify the session with the public key only, so they cannot mint one. |
| Payment idempotency | `Idempotency-Key` header is required. Same key + same request replays the stored response; same key + different request is `422`; a key still in flight is `409`. The request fingerprint is a keyed HMAC, because it covers a card number. A unique index allows one payment per order, and the ticket service's `begin-payment` admits one payment per order.                                                                                                                      |
| Card data           | The full number and CVC are validated, then dropped. Only the brand, last 4 and expiry are stored, and request bodies are never logged.                                                                                                                                                                                                                                                                                                                                              |
| Validation          | Explicit request validation in .NET (field errors as `ValidationProblem`), zod in Node, Pydantic in Python. Unknown fields are rejected or stripped. Errors are RFC 7807 `application/problem+json` everywhere.                                                                                                                                                                                                                                                                      |
| Secrets             | Only `.env.example` (names, no values) is in git. Real values are generated by `scripts/generate-secrets.sh` and stored in a Kubernetes Secret. gitleaks scans the full history in CI.                                                                                                                                                                                                                                                                                               |
| Edge                | Cloudflare terminates TLS. The public entry is a Cloudflare tunnel: `cloudflared` runs in the cluster and connects out to Cloudflare, so the server opens no inbound port for the app, and the cluster's API and ingress ports are bound to `127.0.0.1`. The visitor's IP comes from `CF-Connecting-IP`, which Cloudflare sets and overwrites. CSP (`script-src 'self'`), `frame-ancestors 'none'` and `nosniff` are set.                                                            |

## Run locally

Requirements: Docker with Compose. Node, .NET, Python and uv are needed only to run the tests outside containers.

```bash
./scripts/generate-secrets.sh .env      # random passwords, keys and an admin login (mode 600)
docker compose up --build -d            # Postgres, 3 migrations, 3 services, web, gateway (GATEWAY_PORT=8088 if :8080 is taken)
open http://localhost:8080               # backoffice login: ADMIN_EMAIL / ADMIN_PASSWORD from .env
docker compose down                      # stop (add -v to delete the database volume)
```

Swagger locally: http://localhost:8080/api/tickets/swagger/ ·
http://localhost:8080/api/payments/docs/ · http://localhost:8080/api/ledger/docs

Developing one service:

```bash
pnpm install                                                     # TypeScript packages
pnpm --filter @eticketing/web dev                                # SPA on :5173, proxies /api to :8080
docker run -d --rm --name etk-test-pg -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55432:5432 postgres:18-alpine
pnpm --filter @eticketing/payment-service test                   # unit + integration (Postgres on :55432)
(cd services/ledger-service && uv run pytest)                    # unit + integration (Postgres on :55432)
(cd services/ticket-service && dotnet test TicketService.slnx)   # unit + integration (Testcontainers)
E2E_ADMIN_EMAIL=… E2E_ADMIN_PASSWORD=… pnpm --filter @eticketing/e2e test   # browser tests vs :8080
```

## Deploy

The demo runs on **K3s** (via [k3d](https://k3d.io), K3s in Docker) on a single Ubuntu VM. It is
published through a **Cloudflare quick tunnel** (`deploy/k8s/overlays/prod/tunnel.yaml`), which gives a
random `*.trycloudflare.com` HTTPS address with no domain or open port needed.

**One-time server setup**

```bash
# on the server: install k3d and kubectl (checksum-verified), then create the cluster
k3d cluster create eticketing --api-port 127.0.0.1:16443 -p "127.0.0.1:18480:80@loadbalancer" \
  --servers-memory 2560m --k3s-arg "--disable=metrics-server@server:0" --wait
```

**Every deploy** (from a clean checkout):

```bash
./scripts/generate-secrets.sh deploy/k8s/overlays/prod/secrets.env   # first time only (gitignored)
deploy/deploy.sh <ssh-host> deploy/k8s/overlays/prod/secrets.env
```

[`deploy/deploy.sh`](deploy/deploy.sh) builds the four images locally, so the shared server never
compiles anything. It streams them over SSH, imports them into the cluster, applies the Secret and the
Kustomize overlay pinned to the commit, waits for every rollout, and prints the public tunnel address.
Kubernetes runs migrations in init containers before each new pod starts.

For a permanent address, replace the quick tunnel with a named Cloudflare tunnel on your own domain
(`cloudflared tunnel create` plus one DNS route); nothing else changes.

CI also builds and pushes every image to GHCR
(`ghcr.io/singhhardildev/eticketing-platform/<service>:<sha>`) on each push to `main`.

## Environment variables

Generated values live in `.env` / `secrets.env` (see [`.env.example`](.env.example)). Per service:

| Variable                                                                                                           | Service               | Purpose                                                         |
| ------------------------------------------------------------------------------------------------------------------ | --------------------- | --------------------------------------------------------------- |
| `TICKETS_DB_CONNECTION`                                                                                            | ticket                | Npgsql connection string (tickets DB, `tickets` role)           |
| `PUBLIC_API_KEYS`                                                                                                  | ticket, payment       | Comma-separated publishable keys accepted on public endpoints   |
| `INTERNAL_CLIENTS`                                                                                                 | ticket, ledger        | `client-id:secret` pairs allowed to call `/internal/*` (HMAC)   |
| `ADMIN_JWT_PRIVATE_KEY`                                                                                            | ticket                | Base64 PEM, P-256 private key that signs admin sessions         |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`                                                                                    | ticket (migrate step) | Backoffice admin, created or rotated on every migration run     |
| `ORDER_HOLD_MINUTES`, `EXPIRY_SWEEP_SECONDS`                                                                       | ticket                | Hold length (10) and sweep interval (30 s)                      |
| `PAYMENTS_DB_URL`                                                                                                  | payment               | Postgres URL (payments DB, `payments` role)                     |
| `IDEMPOTENCY_HMAC_KEY`                                                                                             | payment               | Key for request fingerprints                                    |
| `TICKET_SERVICE_URL`, `TICKET_SERVICE_CLIENT_ID`, `TICKET_SERVICE_CLIENT_SECRET`                                   | payment               | Signed calls to the ticket service                              |
| `LEDGER_SERVICE_URL`, `LEDGER_SERVICE_CLIENT_ID`, `LEDGER_SERVICE_CLIENT_SECRET`                                   | payment               | Signed calls to the ledger service                              |
| `ADMIN_JWT_PUBLIC_KEY`                                                                                             | payment, ledger       | Base64 PEM public key that verifies admin sessions              |
| `LEDGER_SIGNING_KEY`                                                                                               | ledger                | Base64 PEM Ed25519 private key that signs every journal entry   |
| `QR_SETTLE_SECONDS`, `QR_PAYEE`, `WORKER_POLL_MS`, `LOG_LEVEL`                                                     | payment               | QR delay (8), payee, worker poll interval, log level            |
| `LEDGER_DB_URL`                                                                                                    | ledger                | SQLAlchemy URL as `ledger_app` (SELECT + INSERT only)           |
| `LEDGER_MIGRATIONS_DB_URL`, `LEDGER_APP_ROLE`                                                                      | ledger (migrate step) | Schema owner URL, and the role to grant runtime rights to       |
| `PUBLIC_API_KEY`                                                                                                   | web                   | Written into `/config.js` at container start                    |
| `POSTGRES_PASSWORD`, `TICKETS_DB_PASSWORD`, `PAYMENTS_DB_PASSWORD`, `LEDGER_OWNER_PASSWORD`, `LEDGER_APP_PASSWORD` | postgres              | Superuser and per-service role passwords (created by `db/init`) |

Every service validates its configuration at startup and refuses to start if anything is missing or malformed.

## API examples

```bash
BASE=https://statement-bride-habitat-classroom.trycloudflare.com
KEY=$(curl -s $BASE/config.js | sed -E 's/.*apiKey: "([^"]+)".*/\1/')   # the publishable key

# Catalogue
curl -s $BASE/api/tickets/ticket-types -H "X-Api-Key: $KEY"
# [{"code":"GOLD","name":"Gold","priceMinor":10000,"currency":"AED","quota":100,"available":97}, ...]

# Create an order (holds the stock for 10 minutes)
curl -s -X POST $BASE/api/tickets/orders -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" -d '{"items":[{"code":"GOLD","quantity":2},{"code":"VIP","quantity":1}]}'
# {"id":"<orderId>","orderNumber":"ET-20261127-7K3F9Q","status":"PENDING_PAYMENT","totalMinor":70000, ...}

# Pay by card (201, succeeded at once)
curl -s -X POST $BASE/api/payments -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"orderId":"<orderId>","method":"CARD","details":{"number":"4242 4242 4242 4242","expMonth":12,"expYear":2030,"cvc":"123","holderName":"Jane Doe"}}'
# {"id":"<paymentId>","status":"SUCCEEDED","amountMinor":70000,"transactionId":"…","paymentReference":"PAY-20261127-W7735B7F",
#  "succeededAt":"2026-11-27T15:00:00.000Z","details":{"type":"CARD","brand":"VISA","last4":"4242",...}}

# Or pay by QR (202 PENDING, then poll)
curl -s -X POST $BASE/api/payments -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" -d '{"orderId":"<orderId>","method":"QR","details":{"scheme":"UPI"}}'
curl -s $BASE/api/payments/<paymentId> -H "X-Api-Key: $KEY"     # SUCCEEDED after 8 seconds

# Order with e-tickets
curl -s $BASE/api/tickets/orders/<orderId> -H "X-Api-Key: $KEY"

# Backoffice (cookie session)
curl -s -c jar -X POST $BASE/api/auth/login -H "Content-Type: application/json" -d '{"email":"…","password":"…"}'
curl -s -b jar "$BASE/api/payments/admin/transactions?page=1&pageSize=20"
curl -s -b jar "$BASE/api/ledger/admin/entries?orderId=<orderId>"
curl -s -b jar $BASE/api/ledger/admin/trial-balance
curl -s -b jar $BASE/api/ledger/admin/verify
curl -s -b jar $BASE/api/tickets/admin/availability
```

Errors use one shape everywhere:

```json
{
  "type": "https://eticketing.dev/problems/sold_out",
  "title": "Not enough VIP tickets left",
  "status": 409,
  "code": "sold_out",
  "detail": "Requested 3, available 1."
}
```

## Design

Two themes from one system. Buyers see **Night Marquee**: a dark "venue at night" palette with amber
marquee-light accents, tickets drawn as perforated stubs, and an order bar that stays in reach. The
backoffice is **Ledger paper**: warm paper, dark ink and the same amber, built for dense tables. Both
use Bricolage Grotesque (display), Inter (text) and JetBrains Mono (codes, IDs and hashes), self-hosted
so the strict `script-src 'self'` / `font-src 'self'` CSP holds. Every screen has loading, empty and
error states, real buttons, inputs and labels, visible focus, and works at phone width. Backoffice
pages are loaded on demand, so buyers never download them.

## Tests and CI/CD

| Suite                                                          | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ticket-service** (xUnit + Testcontainers Postgres, 21 tests) | 120 concurrent buyers for 100 VIP seats → exactly 100 orders; the `CHECK` constraint blocks oversell even if the code is bypassed; same Idempotency-Key → one order; expiry returns stock; an order locked for payment never expires; confirm is idempotent; internal calls reject unsigned, tampered and stale requests; httpOnly/Secure/SameSite session, CSRF on logout, lockout after 5 failures.                                                                                                                             |
| **payment-service** (vitest + real Postgres, 39 tests)         | Luhn, brands, expiry and CVC rules; a new payment method plugs in without other changes; client-sent amounts are ignored; replay, 422 on key reuse, 20 parallel requests → 1 payment; one payment per order; 404/409 answers are stored; 503 and a retry keep the same payment id; QR settles at 8 seconds and only once; outbox delivery, backoff on 5xx, dead-letter on 4xx; admin JWT checks (role, issuer).                                                                                                                   |
| **ledger-service** (pytest + real Postgres, 20 tests)          | Balanced posting with the right accounts; idempotent on payment id, 409 on conflicting duplicates; 25 concurrent postings → gapless sequence and a valid chain; the database rejects an unbalanced entry at commit; `UPDATE`/`DELETE` blocked by trigger (owner) and by privileges (app role); tampering is detected at the right sequence number; every entry is signed, the export verifies offline, and an edited, reordered or re-signed export fails; a missing signature fails the chain check; signatures are append-only. |
| **web** (vitest)                                               | Money formatting and the Luhn check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **e2e** (Playwright, real browser, 5 tests)                    | Card purchase end to end (receipt with transaction id, reference and timestamp, 3 e-tickets); QR purchase with the 8-second wait; backoffice sign-in, balanced trial balance and an intact, signed hash chain; invalid API key refused; a full purchase on a phone-sized screen with no horizontal overflow. Runs in CI against the full compose stack.                                                                                                                                                                           |

**CI** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)), on every push and PR, as parallel jobs:

- format check;
- lint (ESLint strict-type-checked, `dotnet format`, ruff) and typecheck (tsc, mypy strict);
- unit and integration tests with coverage reports for each service;
- Docker image builds (one runner per image, layer cache), pushed to GHCR from `main`;
- the Playwright suite against the whole system in containers.

**Security** ([`.github/workflows/security.yml`](.github/workflows/security.yml)), on push, PR and
weekly: gitleaks over the full git history, and Trivy for vulnerable dependencies, secrets and
misconfiguration (Dockerfiles and Kubernetes manifests).

Runtime images contain build output only: compiled .NET assemblies on a chiseled image, a single
esbuild bundle for Node, and a static SPA on unprivileged nginx. All run as non-root.

## Adding a payment method

1. Write a handler in `services/payment-service/src/payment-methods/` by extending
   `PaymentMethodHandler`. Give it a `method` name, a zod `detailsSchema` and a `start()` that
   returns `succeeded` or `pending`.
2. Register it in `src/app.ts`: `new PaymentMethodRegistry([new CardHandler(), new QrHandler(…), new WalletHandler()])`.
3. Add its clearing account and mapping in the ledger (one migration):
   `INSERT INTO accounts … ('1120', 'Payment Gateway Clearing - Wallet', 'ASSET', 'DEBIT')` and
   `INSERT INTO account_map VALUES ('PAYMENT_METHOD', 'WALLET', '1120')`.

The request schema, Swagger docs and checkout tabs are built from the registry, so nothing else
changes. A unit test registers a fake `WALLET` handler to prove it.

## Assumptions and trade-offs

- **Payments always succeed** (as specified), so there are no failure, refund or chargeback flows. The
  ledger is ready for them: a refund is a reversing entry, never an edit.
- **Single currency (AED)**, and prices include VAT. No VAT lines are posted.
- **The publishable API key is public by design.** It identifies the app; the server prices orders
  and enforces idempotency and rate limits. Private credentials (ClientID/ClientSecret, the JWT
  private key) never reach the browser.
- **Polling, not push.** QR status and ticket issuance are polled once per second. Server-Sent Events
  or WebSockets would cut the delay, but polling is simpler to run behind any proxy.
- **Outbox over a message broker.** REST is what the brief asks for between services. The
  transactional outbox gives at-least-once delivery without running RabbitMQ or Kafka. The receivers
  are idempotent, so at-least-once is safe.
- **One Postgres server, three databases.** Separate logins and databases give real isolation at a
  fraction of the memory. In production each would be its own managed instance.
- **Quick tunnel, not a named one.** It needs no domain or account, which suits a demo, but the random
  address changes if the tunnel pod restarts. Production would use a named tunnel or an ingress on a
  real domain.
- **Single-node K3s on a shared VM.** It is not highly available, which is fine for a demo. The
  manifests are standard and run unchanged on a multi-node cluster (scale the Deployments; the
  workers use `SKIP LOCKED`, so replicas cooperate).
- **Orders stuck after a crash.** If the payment service crashes between locking an order and saving
  the payment, a retry with the same Idempotency-Key finishes the job, because the payment id was
  reserved at the first attempt. If the customer never retries, the order stays held; a reconciliation
  job would release it in production.
- **Quota is global per ticket type.** There is one event, with no dates or seat maps. A hold lasts
  10 minutes and a customer can buy at most 10 tickets per tier per order.
- **The Python image ships source.** Python is interpreted; the .NET and Node images ship compiled
  output only.
- **SonarQube is not wired in.** Coverage is reported in CI. SonarCloud needs an account linked to
  the repository and can be added as one workflow step.
