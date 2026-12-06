# ParikshaHub — Project Handover

## 1. Project identity

- **Project:** ParikshaHub
- **Purpose:** Event-driven examination management prototype
- **Assessment:** Algohire Software Engineer Full Stack take-home assessment
- **Repository:** https://github.com/RajamRakshitha/parikshahub
- **Local project path:** `C:\Users\raksh\parikshahub\parikshahub`
- **Backend:** Node.js, TypeScript, Express
- **Frontend:** React, Vite
- **Database:** PostgreSQL
- **Messaging:** RabbitMQ
- **Local infrastructure:** Docker Compose

This handover records the architecture, implemented workflows, important project paths, run commands and verification already performed.

## 2. Repository structure

```text
parikshahub/
├── frontend/
│   ├── src/
│   │   └── App.tsx
│   ├── vite.config.ts
│   └── package.json
├── services/
│   ├── candidate-service/
│   │   └── src/server.ts
│   ├── payment-service/
│   │   └── src/server.ts
│   ├── allocation-service/
│   │   └── src/server.ts
│   ├── exam-service/
│   │   └── src/server.ts
│   └── results-service/
│       └── src/server.ts
├── scripts/
│   ├── health-check.mjs
│   ├── integration.test.mjs
│   └── replay-event.mjs
├── docker-compose.yml
├── .env.example
├── .gitignore
├── package.json
├── package-lock.json
├── README.md
├── SOLUTION.md
├── OPERATIONS.md
└── PROJECT_HANDOVER.md
```

The root npm workspaces include `services/*`. The frontend is maintained in its own directory and its commands should be run from `frontend`.

## 3. Local ports and databases

| Component | Port | Database |
|---|---:|---|
| Candidate Service | 3001 | `candidate_db` |
| Payment Service | 3002 | `payment_db` |
| Allocation Service | 3003 | `allocation_db` |
| Exam Service | 3004 | `exam_db` |
| Results Service | 3005 | `results_db` |
| Vite frontend | 5173 | — |
| PostgreSQL | 5432 | Shared local PostgreSQL container |
| S3-compatible object storage | 9000 / 9001 | Local infrastructure |
| Redis | 6379 | Local infrastructure |
| RabbitMQ AMQP | 5672 | Local infrastructure |
| RabbitMQ management | 15672 | Local infrastructure |

The five application databases are separate logical databases in the local PostgreSQL container.

## 4. Service implementation notes

### Candidate Service

**Main file:** `services/candidate-service/src/server.ts`

**Responsibilities:**

- Validate candidate application fields.
- Require three unique district preferences.
- Store fee-waiver and accessibility flags.
- Create candidate records.
- Create application-submission outbox events in the same database transaction.
- Publish pending outbox events to RabbitMQ.
- Retrieve candidate records.

| Property | Value |
|---|---|
| Port | 3001 |
| Database | `candidate_db` |
| Event | `application.submitted.v1` |

### Payment Service

**Main file:** `services/payment-service/src/server.ts`

**Responsibilities:**

- Consume application-submission events.
- Create payment records.
- Initiate payment idempotently in the implemented flow.
- Process `PAID` and `FAILED` callbacks.
- Store callback and processed-event information.
- Retrieve payment status.

| Property | Value |
|---|---|
| Port | 3002 |
| Database | `payment_db` |
| Input event | `application.submitted.v1` |

### Allocation Service

**Main file:** `services/allocation-service/src/server.ts`

**Responsibilities:**

- Seed local demo centres.
- Store centre capacity and accessibility attributes.
- Consume application-submission events.
- Check district preferences in order.
- Consider ground-floor and scribe requirements.
- Assign a seat or record a waitlisted outcome.
- Prevent duplicate allocation records for the tested event path.
- Retrieve allocations and list centres.

| Property | Value |
|---|---|
| Port | 3003 |
| Database | `allocation_db` |
| Input event | `application.submitted.v1` |

The demo seed data includes Hyderabad, Warangal and Karimnagar centres. The local allocation example uses `DAY_1_SHIFT_1`.

### Exam Service

**Main file:** `services/exam-service/src/server.ts`

**Responsibilities:**

- Publish answer keys with exam ID and version.
- Store dropped-question information and revision reason.
- Accept answer-sheet submissions.
- Reject duplicate sheets for the same exam and candidate.
- Persist answer-key and answer-sheet events in a transactional outbox.
- Publish events to RabbitMQ.

| Property | Value |
|---|---|
| Port | 3004 |
| Database | `exam_db` |

**Events:**

- `answer_key.published.v1`
- `answer_sheet.submitted.v1`

### Results Service

**Main file:** `services/results-service/src/server.ts`

**Responsibilities:**

- Consume answer-key and answer-sheet events.
- Store received exam data in its own database.
- Track processed event IDs.
- Calculate candidate scores.
- Recalculate scores when a newer answer-key version is processed.
- Preserve score revision history.
- Provide current score and revision lookup endpoints.

| Property | Value |
|---|---|
| Port | 3005 |
| Database | `results_db` |
| Queue | `results.exam.events.v1` |

**Scoring rules in the implementation:**

- Correct: +1
- Incorrect: −0.25
- Blank: 0
- Dropped question: +1

For multiple accepted answers, the current comparison treats submitted and accepted values as sets.

## 5. Event-driven architecture

The Candidate Service publishes `application.submitted.v1` through the RabbitMQ topic exchange. Payment and Allocation each bind their own queue to receive the event independently.

The Exam Service publishes answer-key and answer-sheet events. The Results Service consumes both event types through its results queue.

The Candidate and Exam services use transactional outbox tables. Business data and the corresponding event record are committed together. A publisher then sends pending events to RabbitMQ using publisher confirms.

Payment, Allocation and Results track processed event IDs in their own databases. The implemented event-processing transactions combine the business effect with the processed-event record to protect against duplicate delivery of the same event.

## 6. Frontend notes

**Main file:** `frontend/src/App.tsx`  
**Proxy configuration:** `frontend/vite.config.ts`

The candidate portal supports:

- Candidate name, email and date-of-birth input.
- Three district preferences.
- Ground-floor requirement.
- Scribe requirement.
- Fee-waiver selection.
- Candidate ID display after registration.
- Allocation lookup.
- Demo-centre listing.

The Vite proxy forwards API paths to the local backend services. Run frontend commands from the frontend directory, not from the root workspace.

## 7. Important verification history

### Candidate, Payment and Allocation integration

The automated integration test has verified:

- Health checks for Candidate, Payment and Allocation.
- Invalid candidate application rejection.
- Candidate creation and retrieval.
- Payment record creation after application event processing.
- Payment initiation idempotency.
- Successful payment callback.
- Duplicate callback ignored.
- Final payment status `PAID`.
- Candidate allocation to a demo centre and seat.

A previous successful run reported one test passed and zero failures. The test creates a fresh candidate each time.

### Duplicate application-event replay

A previously processed application event was replayed using its original event ID. Database inspection showed one payment and one allocation for that candidate, and one processed-event record in each consumer database.

This is evidence for the tested replay path.

### Exam and Results score revision

A manual API test used:

- **Exam ID:** `DEMO-2026-01`
- **Candidate ID:** `CANDIDATE-REVISION-001`

The initial key version produced:

- Correct: 2
- Incorrect: 2
- Blank: 1
- Score: 1.50

The revised key corrected one answer and dropped another question. The new score was:

- Correct: 4
- Incorrect: 0
- Blank: 1
- Score: 4.00

The revision endpoint retained the previous and new scores, old and new key versions, reason and timestamp. Duplicate answer-sheet submission was rejected.

### Build and lint checks

The following checks have passed in the recorded local verification:

- `npm run build --workspace=@parikshahub/exam-service`
- `npm run build --workspace=@parikshahub/results-service`
- Frontend `npm run lint` — zero warnings and zero errors.
- Frontend `npm run build` — TypeScript and Vite production build completed.
- Root `npm test` — Candidate-to-Allocation integration test passed.

## 8. Start-up command reference

Start infrastructure from the root:

```powershell
docker compose up -d
```

Create databases if they do not already exist:

```powershell
docker exec parikshahub-postgres createdb -U pariksha candidate_db
docker exec parikshahub-postgres createdb -U pariksha payment_db
docker exec parikshahub-postgres createdb -U pariksha allocation_db
docker exec parikshahub-postgres createdb -U pariksha exam_db
docker exec parikshahub-postgres createdb -U pariksha results_db
```

Start each backend in a separate PowerShell terminal from the repository root.

### Candidate Service

```powershell
$env:PORT = "3001"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/candidate_db"
npm run dev --workspace=@parikshahub/candidate-service
```

### Payment Service

```powershell
$env:PORT = "3002"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/payment_db"
npm run dev --workspace=@parikshahub/payment-service
```

### Allocation Service

```powershell
$env:PORT = "3003"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/allocation_db"
npm run dev --workspace=@parikshahub/allocation-service
```

### Exam Service

```powershell
$env:PORT = "3004"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/exam_db"
$env:RABBITMQ_URL = "amqp://pariksha:local_dev_change_me@localhost:5672"
npm run dev --workspace=@parikshahub/exam-service
```

### Results Service

```powershell
$env:PORT = "3005"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/results_db"
$env:RABBITMQ_URL = "amqp://pariksha:local_dev_change_me@localhost:5672"
npm run dev --workspace=@parikshahub/results-service
```

Start the frontend in another terminal:

```powershell
Set-Location .\frontend
npm install
npm run dev
```

Open http://localhost:5173/.

## 9. Verification command reference

From the repository root:

```powershell
npm run health
npm test
npm run build --workspace=@parikshahub/exam-service
npm run build --workspace=@parikshahub/results-service
```

For frontend checks:

```powershell
Set-Location .\frontend
npm run lint
npm run build
Set-Location ..
```

Exam and Results health:

```powershell
Invoke-RestMethod http://localhost:3004/health
Invoke-RestMethod http://localhost:3005/health
```

## 10. Git and local configuration

The public repository is:

https://github.com/RajamRakshitha/parikshahub

The local `.env` file is ignored by Git. Before committing, inspect:

```powershell
git status --short
git check-ignore .env
git diff --check
```

Do not commit `.env`, passwords, access tokens, real candidate records or production secrets.

## 11. Handover summary

The current repository contains five backend services, a React candidate portal, Docker-based local infrastructure, event-driven communication, an automated Candidate-to-Payment-to-Allocation integration test, and a manually verified Exam-to-Results scoring revision workflow.

The README describes how to use the project, SOLUTION explains its design and implementation, and OPERATIONS contains the local runbook. This file is the consolidated technical handover for continuing development.
