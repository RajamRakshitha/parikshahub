# ParikshaHub

Event-driven examination management platform built for the Algohire Software Engineer take-home assessment.

## Implemented and verified

The current prototype contains three independently running backend services:

| Service | Port | Responsibility |
|---|---:|---|
| Candidate Service | 3001 | Candidate registration and application event publishing |
| Payment Service | 3002 | Payment records and application-event consumption |
| Allocation Service | 3003 | Centre/seat allocation and application-event consumption |

Infrastructure is provisioned with Docker Compose:

- PostgreSQL with separate databases for Candidate, Payment and Allocation services
- RabbitMQ topic exchange for event delivery
- Redis
- S3-compatible object-storage container (integration not yet verified)

### Verified end-to-end behaviour

- Candidate registration creates a candidate and an outbox event in one database transaction.
- Candidate Service publishes application events through RabbitMQ.
- Payment and Allocation services independently consume the event using separate queues.
- Both consumers maintain processed-event records to prevent processing the same event ID twice.
- Candidate 002 was successfully registered, received a payment record and was allocated a demo centre.
- Replaying the original application event produced exactly one payment and one allocation record.

This is a local prototype, not a production-ready examination platform.

## Prerequisites

- Windows 10/11 with WSL 2
- Docker Desktop with its engine running
- Node.js 22 and npm
- Git
- PowerShell

## First-time setup

From the repository root:

```powershell
Copy-Item .env.example .env
npm install
docker compose up -d
```

The `.env` file is local configuration and must not be committed.

Create the service databases if they do not already exist:

```powershell
docker exec parikshahub-postgres createdb -U pariksha candidate_db
docker exec parikshahub-postgres createdb -U pariksha payment_db
docker exec parikshahub-postgres createdb -U pariksha allocation_db
```

If a database already exists, PostgreSQL will report that it exists; that is harmless.

## Run the services

Open three separate PowerShell terminals at the repository root.

**Terminal 1 — Candidate Service**

```powershell
$env:PORT = "3001"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/candidate_db"
npm run dev --workspace=@parikshahub/candidate-service
```

**Terminal 2 — Payment Service**

```powershell
$env:PORT = "3002"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/payment_db"
npm run dev --workspace=@parikshahub/payment-service
```

**Terminal 3 — Allocation Service**

```powershell
$env:PORT = "3003"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/allocation_db"
npm run dev --workspace=@parikshahub/allocation-service
```

## Health checks

With all three services running:

```powershell
npm run health
```

Individual endpoints:

- http://localhost:3001/health
- http://localhost:3002/health
- http://localhost:3003/health

## Infrastructure management

```powershell
docker compose ps
docker compose logs -f
docker compose down
```

RabbitMQ management interface: http://localhost:15672

## Current limitations

The following assessment requirements are not yet implemented or verified:

- Exam and Results services
- Frontend and candidate-facing user interface
- Full-scale centre and shift allocation for the assessment's stated capacity
- Deterministic allocation ordering by application submission time
- Centre cancellation and reallocation workflows
- Admit-card generation and QR validation
- Answer-sheet upload, scoring, objections and result normalisation
- Result publication scheduling and department notifications
- Independent worker processes, dead-letter queues and retry policies
- Payment-provider, SMS, WhatsApp, scanning and department simulators
- Automated scenario suite, load testing and deployment

The three implemented services and the duplicate-event test should not be interpreted as completion of all 18 assessment scenarios.

## Repository safety

Never commit `.env`, credentials, personal candidate information or production secrets. Use `.env.example` only for non-production placeholder configuration.
