# CRM Canvas — Backend

A multi-tenant **sales CRM & billing platform** for a digital-agency group: it takes a paid
ad lead all the way to settled cash, and then attributes that cash back to the rep, the team
and the brand that earned it.

Built with **NestJS 11 + MongoDB (Mongoose)**, real-time **Socket.IO** notifications,
**Firebase Cloud Messaging** push, multi-currency revenue with live FX, and three live payment
gateways — **PayPal**, **Authorize.Net (Accept Hosted)** and **EasyPay**.

> **This repository is a public clone/mirror kept for portfolio and reference purposes.**
> See [A note on this repository](#-a-note-on-this-repository) at the bottom.

---

## Table of contents

- [The idea](#the-idea)
- [System architecture](#system-architecture)
- [The core workflow — lead to cash to commission](#the-core-workflow--lead--cash--commission)
- [Invoice payment flow (3 gateways, one lifecycle)](#invoice-payment-flow-3-gateways-one-lifecycle)
- [Multi-currency & revenue attribution](#multi-currency--revenue-attribution)
- [Lead lifecycle](#lead-lifecycle)
- [Team targets & the monthly cycle](#team-targets--the-monthly-cycle)
- [Roles & permissions](#roles--permissions)
- [Module map](#module-map)
- [Real-time & notifications](#real-time--notifications)
- [Tech stack](#tech-stack)
- [Getting started](#getting-started)
- [Environment variables](#environment-variables)
- [Deployment](#deployment)
- [A note on this repository](#-a-note-on-this-repository)

---

## The idea

An agency group runs **several brands**, each spending money on **paid ads** (Google, Meta, Bing)
and on **SEO**. That spend produces **leads**. Leads get distributed to **sales teams**, worked by
**frontsell** reps, and — when they convert — turned into **clients** and **invoices**. Invoices are
paid online through whichever **merchant/gateway** the brand is set up with, sometimes in a foreign
currency, sometimes in several partial payments, and sometimes later **refunded or charged back**.

The hard question every agency has is: **"which of that money is real, and who earned it?"**

This backend answers exactly that. Every payment event is normalised into USD at the rate of the day,
reduced by refunds and chargebacks, split between the reps who actually worked the deal, rolled up
into team targets and brand ROI, and surfaced through role-scoped dashboards and a live leaderboard.

**In one line:** *ad spend → leads → clients → invoices → payments → USD-normalised revenue →
attribution → dashboards, targets and ROI.*

---

## System architecture

```mermaid
flowchart TB
    subgraph clients_layer["Clients"]
        WEB["CRM Web App<br/>(React / Vite)"]
        PAYER["Invoice payer<br/>(hosted pay page)"]
    end

    subgraph edge["Edge"]
        NGINX["Nginx + TLS"]
        PM2["PM2 process manager"]
    end

    subgraph api["NestJS API — global prefix /crm-backend"]
        direction TB
        MW["Helmet · CORS · LoggerMiddleware<br/>ValidationPipe · TransformInterceptor<br/>AllExceptionsFilter"]
        GUARDS["JwtAuthGuard → RolesGuard → PasswordUpdateGuard"]
        subgraph domain["Domain modules"]
            SALES["Leads · Clients · Brands<br/>Teams · TeamMonths · Users"]
            MONEY["Invoices · Packages · Merchants<br/>CommissionSplits · Refunds/Chargebacks"]
            INSIGHT["Dashboards · Leaderboard<br/>BrandROI · Budgets · PPC Dashboard"]
        end
        WS["Socket.IO gateway"]
        CRON["@nestjs/schedule cron jobs"]
    end

    subgraph data["Data & integrations"]
        MONGO[("MongoDB<br/>Mongoose ODM")]
        PAYPAL["PayPal REST"]
        AUTHNET["Authorize.Net<br/>Accept Hosted"]
        EASYPAY["EasyPay"]
        FX["exchangerate-api.com"]
        FCM["Firebase Cloud Messaging"]
        SMTP["SMTP / Nodemailer"]
        FILES["/uploads static assets"]
    end

    WEB -->|"REST + JWT"| NGINX
    WEB <-->|"WebSocket"| NGINX
    PAYER --> PAYPAL
    PAYER --> AUTHNET
    PAYER --> EASYPAY
    NGINX --> PM2 --> MW --> GUARDS --> domain
    domain --> MONGO
    domain --> WS
    CRON --> domain
    MONEY --> PAYPAL & AUTHNET & EASYPAY & FX
    PAYPAL -.->|"webhook (HMAC verified)"| MW
    AUTHNET -.->|"webhook (HMAC-SHA512 over raw body)"| MW
    WS --> WEB
    domain --> FCM & SMTP & FILES
```

**Layering.** Every domain module follows the same shape, so any module is readable once you have
read one:

```
module/
├── controllers/   HTTP surface — routing, guards, role decorators
├── services/      business rules, money math, external gateways
├── repositories/  all Mongoose access (aggregation pipelines live here)
├── schemas/       Mongoose schemas + declared indexes (+ index unit tests)
└── dto/           class-validator request contracts
```

---

## The core workflow — lead → cash → commission

This is the spine of the product. Everything else hangs off it.

```mermaid
flowchart LR
    A["Brand ad spend<br/>(Budgets module)"] --> B["Lead captured<br/>google · meta · bing · seo · website"]
    B --> C{"PPC / Admin<br/>distributes"}
    C -->|"assign to team"| D["TeamLead queue"]
    D -->|"assign to rep"| E["Frontsell rep works the lead"]
    E -->|"status: paid"| F["Client created"]
    E -->|"lost / not interested"| X["Closed — still counted in ROI"]
    F --> G["Invoice raised<br/>services · discount · tax · currency"]
    G --> H["Pay link generated<br/>per brand's merchant"]
    H --> I{"Payment settles"}
    I -->|"webhook / capture"| J["paymentHistory entry<br/>+ FX snapshot → USD"]
    J --> K["Invoice status<br/>partially_paid → paid"]
    K --> L["Commission split applied<br/>repA % / repB %"]
    L --> M["Revenue attribution"]
    M --> N1["User & TeamLead dashboards"]
    M --> N2["Team month targets"]
    M --> N3["Leaderboard"]
    M --> N4["Brand ROI vs ad spend"]
    K -.->|"money returned"| R["Refund / Chargeback"]
    R -.->|"reduces"| M
```

The key design decision: **revenue is derived, never stored as a single number.** Each payment
event carries its own amount, currency and FX rate; splits are stored as percentages; refunds and
chargebacks are separate documents. Every dashboard figure is recomputed from those primitives with
aggregation pipelines, so a late refund or an edited split corrects *every* report at once.

---

## Invoice payment flow (3 gateways, one lifecycle)

A brand is configured with one or more merchants. The invoice exposes the same "Pay Now" contract
regardless of which gateway is behind it, and all three converge on the same `paymentHistory` write.

```mermaid
sequenceDiagram
    autonumber
    actor Rep as Sales rep
    participant API as NestJS API
    participant DB as MongoDB
    participant GW as Gateway<br/>(PayPal / Authorize.Net / EasyPay)
    actor Payer as Client

    Rep->>API: POST /invoices  (services, currency, brand)
    API->>DB: create invoice INV-0001 (status: draft)
    Rep->>API: POST /invoices/:id/payment-link
    API->>Payer: email invoice + pay link (SMTP)

    Payer->>API: "Pay Now" (GET :id/paypal-link | authnet-link | easypay-link)
    API->>GW: create order / hosted token
    GW-->>API: orderId | formToken | tokenId + formUrl
    API->>DB: persist gateway reference + token history
    API-->>Payer: redirect / POST to hosted page

    Payer->>GW: card / account details (never touch our servers)

    par Async settlement
        GW-->>API: webhook (signature verified over raw body)
    and Sync confirmation
        Payer->>API: return-URL confirm → capture / verify
    end

    API->>API: idempotency check on transactionId
    API->>API: convert amount → USD (FX rate of the day)
    API->>DB: push paymentHistory entry, bump amountPaid
    API->>DB: status = partially_paid | paid
    API-->>Rep: Socket.IO event + FCM push "Invoice paid"
```

Details that matter in production and are reflected in the code:

| Concern | How it is handled |
| --- | --- |
| **Webhook authenticity** | Nest is bootstrapped with `rawBody: true` so Authorize.Net's HMAC-SHA512 can be verified over the exact received bytes; PayPal events are verified against `PAYPAL_WEBHOOK_ID`. |
| **Double-credit** | Every settlement is keyed on the gateway `transactionId`, which is indexed — a webhook and a return-URL confirm for the same payment credit the invoice once. |
| **Expiring tokens** | Authorize.Net hosted tokens (~15 min) are regenerated on every "Pay Now" and never served stale; full token history is kept per invoice with its outcome. |
| **Partial payments** | `paymentHistory[]` is append-only; `amountPaid` and status are derived from it, so instalment plans work without special-casing. |
| **Reconciliation** | A cron job every 30 minutes re-checks invoices still holding a pending PayPal order against PayPal, so a dropped webhook self-heals instead of leaving a paid invoice unpaid; abandoned orders are detached. A manual `POST /invoices/:id/reconcile` does the same on demand. |
| **Provider naming** | One `PaymentProvider` enum plus a `normalizeProviderName()` helper reconciles `"Authorize.Net"` from the merchants collection with the `authorizenet` code used on invoices/brands. |

---

## Multi-currency & revenue attribution

```mermaid
flowchart TB
    P1["Payment: £1,000 GBP<br/>2026-03-04"] --> FX{"CurrencyService"}
    FX -->|"fxRate = 1.3365 USD per GBP"| U1["amountUsd = 1,336.50<br/>rate snapshotted on the row"]
    FX -.->|"FX API unreachable"| U2["amountUsd = amount, fxRate = null<br/>payment is never blocked; row flagged for backfill"]
    U1 --> SPLIT{"Commission split<br/>on this invoice?"}
    SPLIT -->|"no"| A1["100% → invoice creator"]
    SPLIT -->|"yes"| A2["repA 60% / repB 40%<br/>applied per payment event"]
    A1 & A2 --> AGG["Revenue aggregation"]
    RC["Refunds & chargebacks"] -->|"subtracted"| AGG
    AGG --> D1["User dashboard"]
    AGG --> D2["Team lead dashboard"]
    AGG --> D3["Billing dashboard"]
    AGG --> D4["Leaderboard"]
    AGG --> D5["Team month targets"]
    AGG --> D6["Brand ROI = revenue ÷ ad spend"]
```

- **FX rate is snapshotted per payment**, not per invoice — a partial payment in March and another
  in May are each valued at their own day's rate.
- **Splits are stored as percentages** (even when the user enters fixed USD amounts, they are
  converted at save time). Because the percentage is applied *per payment event*, a split created
  after a first instalment still attributes later instalments correctly — it is FX-proof and
  "follows the money".
- **At most one active split per invoice**, enforced by a partial unique index rather than by
  application-level checking.
- **Degradation is deliberate:** if the FX provider is down, the payment still records with
  `fxRate: null` so cash is never lost — the row is simply marked for backfill.

---

## Lead lifecycle

Leads carry a full **status history** (who changed what, when), which is what makes distribution
fair and disputes resolvable.

```mermaid
stateDiagram-v2
    [*] --> new: ingested from ad platform / website
    new --> assign_to_lead: PPC assigns to a team
    assign_to_lead --> assigned: TeamLead assigns to a rep
    assigned --> overdue: not actioned in time (daily cron 10:00)
    assigned --> contactInitiated
    contactInitiated --> inContact
    inContact --> strongFollowup
    strongFollowup --> paid: converts → Client + Invoice
    inContact --> schedule
    contactInitiated --> noContact
    assigned --> openForAll: released back to the pool
    openForAll --> assigned
    inContact --> notInterested
    inContact --> lost
    new --> duplicate
    new --> invalid
    new --> fakeLead
    paid --> refunded: money returned
    paid --> [*]
    lost --> [*]
    notInterested --> [*]
```

System statuses (`new`, `assign_to_lead`, `assigned`, `overdue`, `submitted`) are set by PPC/Admin;
the long tail of CRM statuses is reserved for **frontsell** users and rejected from anyone else —
so pipeline reporting stays trustworthy.

---

## Team targets & the monthly cycle

```mermaid
flowchart LR
    S1["TeamLead opens a team month<br/>label · start · end"] --> S2["Set team target<br/>+ per-user targets"]
    S2 --> S3["Month runs — revenue accrues<br/>from attributed payments"]
    S3 --> S4["Live: achieved % per user,<br/>team progress, leaderboard rank"]
    S4 --> S5{"Close month"}
    S5 --> S6["Snapshot userResults[]<br/>revenue · achieved % · target met"]
    S6 --> S7["Frozen historical record<br/>(closedBy, closedAt)"]
```

Closing a month **snapshots** results rather than leaving them derived — historical performance
stays stable even as later refunds adjust current figures.

---

## Roles & permissions

Authentication is JWT (Passport), with a server-side token blacklist so logout actually revokes. Three guards
run in order on protected routes: `JwtAuthGuard` → `RolesGuard` → `PasswordUpdateGuard` (the last
forces a first-login password change before anything else is reachable).

| Role | What it can do |
| --- | --- |
| **Admin** | Full access — users, brands, teams, merchants, packages, every dashboard. |
| **SubAdmin** | Delegated admin over day-to-day operations. |
| **TeamLead** | Own team: assign leads, set targets, create commission splits, team dashboard. |
| **User** (sales) | Own leads, clients and invoices; own dashboard and leaderboard standing. |
| **Billing** | Invoices, payments, refunds and chargebacks; billing dashboard. |
| **PPC** | Ad budgets, lead ingestion & distribution, PPC dashboard, brand ROI. |
| **Management** | **Read-only across everything** — a GET-only bypass in `RolesGuard`, so leadership can inspect any dashboard without any write path. |

Data scoping is enforced in the repository layer, not just at the route: a `User` querying invoices
gets a pipeline already narrowed to their own records.

---

## Module map

| Module | Responsibility |
| --- | --- |
| `auth` | JWT login/logout with token blacklist, forgot/verify/reset password, guards, role decorators, forced password update |
| `users` | Accounts, `UserRole` / `JobRole` (frontsell, upsell, PM, PPC, billing, seoPpc), positions |
| `teams`, `team-months` | Team composition; monthly targets, live progress and closed-month snapshots |
| `brands` | Agency brands, their merchants and configuration |
| `clients` | Converted customers, contact and billing details |
| `leads` | Ingestion, distribution, status machine, status history, daily overdue cron |
| `packages`, `categories` | Reusable service/pricing catalogue used to build invoices |
| `merchants` | Payment-provider registry shared by brands and invoices |
| `invoices` | Invoice lifecycle, all three gateways, webhooks, payment history, Excel export |
| `commission-splits` | Percentage-based revenue reattribution between two reps |
| `refunds-chargebacks` | Money-out events that reduce attributed revenue |
| `budgets` | Per-brand, per-month ad spend: assigned vs used vs charged |
| `brand-roi` | Revenue ÷ ad spend per brand — the "is this brand working?" view |
| `ppc-dashboard` | Lead-source performance, cost per lead, conversion (see `PPC_API_DOCS.md`) |
| `dashboard` | Role-scoped dashboards: user, team-lead, billing, global |
| `leaderboard` | Rankings and announcements |
| `currency` | Live USD conversion with graceful degradation |
| `notifications` | Socket.IO gateway + persisted notification feed |
| `firebase` | FCM push delivery |
| `health`, `common` | Health probe, interceptors, filters, HTTP client, slow-query observability |

---

## Real-time & notifications

```mermaid
flowchart LR
    EV["Domain event<br/>invoice paid · lead assigned<br/>target hit · refund logged"] --> NS["NotificationsService"]
    NS --> DB[("persisted feed<br/>read/unread")]
    NS --> GW["Socket.IO gateway"]
    NS --> FCM["Firebase Cloud Messaging"]
    GW -->|"room per user / team"| UI["Open browser tab — instant toast"]
    FCM --> MOB["Device push — app closed"]
    DB --> BELL["Notification bell — history"]
```

---

## Tech stack

| Layer | Choice |
| --- | --- |
| Runtime | Node.js, TypeScript 5.7 |
| Framework | NestJS 11 (modular DI, guards, interceptors, filters) |
| Database | MongoDB + Mongoose 9, aggregation-pipeline reporting, declared indexes |
| Auth | Passport JWT, bcrypt, token blacklist |
| Real-time | Socket.IO 4 via `@nestjs/platform-socket.io` |
| Scheduling | `@nestjs/schedule` (payment reconciliation, overdue leads) |
| Payments | PayPal REST · Authorize.Net Accept Hosted · EasyPay |
| Integrations | Firebase Admin (FCM), Nodemailer (SMTP), exchangerate-api.com |
| Files/exports | Multer uploads, ExcelJS report exports |
| Hardening | Helmet, strict CORS allow-list, global `ValidationPipe` (`whitelist` + `transform`) |
| Quality | Jest unit tests (money math, gateways, schema indexes), ESLint, Prettier |
| Ops | PM2, GitHub Actions deploy, graceful shutdown hooks, slow-query logging |

---

## Getting started

**Prerequisites:** Node.js 20+, a MongoDB instance (local or Atlas), and sandbox credentials for
any gateway you want to exercise.

```bash
# 1. install
npm install

# 2. configure
cp .env.example .env      # then fill in the values

# 3. run
npm run start:dev         # watch mode, http://localhost:8080/crm-backend
```

```bash
npm run test              # unit tests
npm run test:cov          # coverage
npm run lint              # eslint --fix
npm run format            # prettier
```

**Conventions worth knowing:**

- Every route is served under the global prefix **`/crm-backend`**.
- Uploaded files are served from **`/crm-backend/uploads/`**.
- All responses are wrapped by a global `TransformInterceptor` into a consistent envelope, and all
  errors by `AllExceptionsFilter`.
- `FRONTEND_URL` is a **host only** (no scheme) — `main.ts` derives the http/https and `www` CORS
  origins from it.
- Health probe: `GET /crm-backend/health`.

---

## Environment variables

Copy `.env.example` and fill it in. Real `.env*` files, the Firebase service-account key and the
Postman collections are **git-ignored on purpose** — they contain live credentials.

| Group | Keys |
| --- | --- |
| Runtime | `PORT`, `NODE_ENV`, `FRONTEND_URL`, `BACKEND_URL` |
| Database | `MONGODB_URI` |
| Auth | `JWT_SECRET` |
| PayPal | `PAYPAL_MODE`, `PAYPAL_CLIENT_ID`, `PAYPAL_SECRET_KEY`, `PAYPAL_WEBHOOK_ID` |
| Authorize.Net | `AUTHNET_MODE`, `AUTHNET_API_LOGIN_ID`, `AUTHNET_TRANSACTION_KEY`, `AUTHNET_SIGNATURE_KEY` |
| EasyPay | `EASYPAY_PUBLIC_KEY`, `EASYPAY_PRIVATE_KEY` |
| FX | `EXCHANGE_RATE_API_KEY` |
| Mail | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` |
| Push | Firebase service-account JSON (path, file git-ignored) |

---

## Deployment

```mermaid
flowchart LR
    DEV["Developer push → main"] --> GHA["GitHub Actions<br/>deploy workflow"]
    GHA -->|"SSH (repo secrets)"| VPS["Staging VPS"]
    VPS --> STEPS["git reset --hard origin/main<br/>npm ci → npm run build<br/>pm2 restart --update-env"]
    STEPS --> APP["NestJS under PM2<br/>graceful shutdown hooks"]
    APP --> MONGO[("MongoDB")]
```

The build step selects the environment file (`npm run build` → staging, `npm run build:prod` →
production) and PM2 runs `dist/main.js`. Deploys are serialised with a concurrency group so a newer
push cancels an in-flight one, and `enableShutdownHooks()` lets in-flight requests and the Mongoose
connection close cleanly on restart instead of being killed mid-flight.

> The PM2 process file, the deploy workflow and the DB index scripts are **excluded from this public
> mirror** (see `.gitignore`) because they describe the live hosts.

---

## 🔒 A note on this repository

**This is a public *clone* of the project, published for portfolio, review and reference purposes
only.** The same system that is described here runs in **production**, and that repository is kept
**private**.

What that means in practice:

- No credentials, environment files, service-account keys, API collections, infrastructure configs
  or customer data are present here — they are git-ignored and live only in the private repository.
- This mirror may lag behind production and does not receive the production commit history,
  branches, issues or deployment pipeline.
- Nothing here is intended to be deployed as-is or used as a hosted service.

If you would like to talk through the architecture, the money-attribution model, or any of the
workflows above, please reach out — happy to walk through it.
