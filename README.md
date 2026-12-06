# ParikshaHub

ParikshaHub is an event-driven examination management prototype developed for the Algohire Software Engineer Full Stack take-home assessment. It brings together candidate registration, payment processing, centre allocation, examination data submission and result scoring through a set of independently organised backend services.

The project demonstrates service-owned databases, asynchronous communication through RabbitMQ, transactional outbox publishing, idempotent event processing, versioned answer keys and score revision history. A React-based candidate portal provides the user-facing registration and allocation lookup experience.

## Technology stack

- **Backend:** Node.js, TypeScript and Express
- **Frontend:** React and Vite
- **Database:** PostgreSQL, with a separate database for each backend service
- **Messaging:** RabbitMQ topic exchange and durable queues
- **Local infrastructure:** Docker Compose, PostgreSQL, RabbitMQ, Redis and an S3-compatible object-storage service
- **Testing and tooling:** Node.js test runner, TypeScript compiler, Vite and Oxlint

## Services and responsibilities

| Component | Port | Responsibility |
|---|---:|---|
| Candidate Service | 3001 | Candidate registration, validation, retrieval and application event publishing |
| Payment Service | 3002 | Payment initiation, payment callbacks, status retrieval and duplicate callback handling |
| Allocation Service | 3003 | Demo centre data, preference-based allocation and seat assignment |
| Exam Service | 3004 | Versioned answer-key publishing and answer-sheet submission |
| Results Service | 3005 | Event-driven scoring, score retrieval and score revision history |
| React frontend | 5173 | Candidate registration, preference selection and allocation lookup |

Each backend service owns its own PostgreSQL database: `candidate_db`, `payment_db`, `allocation_db`, `exam_db` and `results_db`.

## How the system works

The application is organised around events rather than direct database access between backend services.

### Candidate application workflow

1. A candidate enters personal details, date of birth, three district preferences and accessibility requirements in the React portal.
2. The Candidate Service validates the request and stores the candidate record.
3. In the same database transaction, it creates an outbox event describing the application submission.
4. The Candidate Service's publisher sends the event to the RabbitMQ topic exchange.
5. The Payment and Allocation services receive the event through their own queues and process it independently.
6. The Payment Service creates the payment record. The Allocation Service checks the candidate's preferences and the seeded centre data before assigning a seat or recording a waitlisted outcome.
7. The frontend can retrieve the candidate's allocation using the candidate ID.

### Payment workflow

The Payment Service exposes endpoints to initiate a payment, receive a payment callback and retrieve payment status. Payment initiation is idempotent for the implemented request path. Callback processing records callback information and protects the tested workflow against replay of the same callback. The accepted callback statuses are `PAID` and `FAILED`.

### Examination and result workflow

1. The Exam Service accepts an answer key for an exam and stores it with a version number.
2. The service records an answer-key event in its outbox as part of the same database transaction.
3. The Exam Service also accepts answer-sheet submissions and prevents a second sheet from being inserted for the same exam and candidate.
4. The Results Service consumes answer-key and answer-sheet events through RabbitMQ.
5. It stores the received data in its own database and calculates a score when both the relevant answer key and answer sheet are available.
6. When a newer answer-key version arrives, the Results Service recalculates scores for stored answer sheets.
7. Previous and revised scores, their key versions and the revision reason are retained in score revision history.

## Implemented functionality

### Candidate Service

- Validates candidate registration fields, including name, email and date of birth.
- Requires exactly three unique district preferences.
- Stores fee-waiver and accessibility selections.
- Persists candidate data and the corresponding application event in one transaction.
- Publishes pending outbox events to RabbitMQ using publisher confirms.
- Provides candidate creation and retrieval APIs.

### Payment Service

- Consumes application-submission events independently of the Allocation Service.
- Creates payment records for candidates.
- Supports payment initiation and payment-status retrieval.
- Processes `PAID` and `FAILED` callbacks.
- Uses processed-event and callback records to protect implemented paths against duplicate processing.
- Returns the existing payment for repeated payment-initiation requests in the tested flow.

### Allocation Service

- Maintains a seeded set of demo examination centres.
- Stores centre district, capacity and accessibility attributes.
- Checks district preferences in the order supplied by the candidate.
- Considers ground-floor and scribe requirements when selecting an eligible centre.
- Assigns a seat and records the allocation against the candidate.
- Uses a unique candidate allocation and processed-event records to prevent duplicate allocation records in the tested event-processing path.
- Exposes allocation lookup and centre-listing APIs.

### Exam Service

- Publishes answer keys using exam ID and incrementing key versions.
- Stores answer-key answers, dropped-question information and a revision reason.
- Accepts candidate answer sheets.
- Prevents duplicate answer-sheet submissions for the same exam and candidate.
- Uses a transactional outbox to publish answer-key and answer-sheet events.

### Results Service

- Consumes answer-key and answer-sheet events from RabbitMQ.
- Stores answer keys and sheets in its own database.
- Calculates correct, incorrect, blank and dropped-question marks.
- Uses +1 for a correct answer, −0.25 for an incorrect answer, 0 for a blank answer and +1 for a dropped question.
- Recalculates stored candidate scores when a newer answer-key version is processed.
- Preserves previous and new scores, key versions, revision reason and timestamp.
- Exposes score and score-revision retrieval APIs.

For multiple accepted answers, the current implementation compares the submitted and accepted answers as sets. This describes the implemented comparison behaviour rather than every possible examination-specific multiple-correct marking rule.

### Frontend

The React/Vite portal provides:

- Candidate registration.
- Entry of three unique district preferences.
- Ground-floor and scribe requirement selections.
- Fee-waiver selection.
- Display of the created candidate ID.
- Allocation lookup using a candidate ID.
- A list of demo examination centres.

## Demonstrated score revision

A manual local API demonstration used exam `DEMO-2026-01` and candidate `CANDIDATE-REVISION-001`.

| Measure | Answer key v1 | Answer key v2 |
|---|---:|---:|
| Correct | 2 | 4 |
| Incorrect | 2 | 0 |
| Blank | 1 | 1 |
| Score | 1.50 | 4.00 |

The second key corrected one answer and marked another question as dropped. The Results Service recalculated the score from 1.50 to 4.00. The revision endpoint retained the old score, new score, old and new key versions, reason and timestamp.

## Repository layout

```text
parikshahub/
├── frontend/                    # React and Vite candidate portal
├── services/
│   ├── candidate-service/       # Candidate API and application outbox
│   ├── payment-service/         # Payment API and event consumer
│   ├── allocation-service/      # Centre allocation API and consumer
│   ├── exam-service/            # Answer keys and answer sheets
│   └── results-service/         # Scoring and revision history
├── scripts/
│   ├── health-check.mjs         # Candidate, Payment and Allocation health checks
│   ├── integration.test.mjs     # Candidate-to-allocation integration test
│   └── replay-event.mjs         # Duplicate application-event replay utility
├── docker-compose.yml
├── .env.example
├── README.md
├── SOLUTION.md
├── OPERATIONS.md
└── PROJECT_HANDOVER.md
```

## Prerequisites

- Windows 10/11 with WSL 2
- Docker Desktop with its engine running
- Node.js 22 and npm
- Git
- PowerShell

## First-time setup

Run these commands from the repository root:

```powershell
Copy-Item .env.example .env
npm install
docker compose up -d
```

Create the five service databases:

```powershell
docker exec parikshahub-postgres createdb -U pariksha candidate_db
docker exec parikshahub-postgres createdb -U pariksha payment_db
docker exec parikshahub-postgres createdb -U pariksha allocation_db
docker exec parikshahub-postgres createdb -U pariksha exam_db
docker exec parikshahub-postgres createdb -U pariksha results_db
```

If a database already exists, PostgreSQL reports that it exists. Keep the existing database; do not delete it to repeat setup.

The local `.env` file is ignored by Git and should not be committed.

## Starting the backend

Start Docker infrastructure first:

```powershell
docker compose up -d
```

Open five separate PowerShell terminals at the repository root.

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

**Terminal 4 — Exam Service**

```powershell
$env:PORT = "3004"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/exam_db"
$env:RABBITMQ_URL = "amqp://pariksha:local_dev_change_me@localhost:5672"
npm run dev --workspace=@parikshahub/exam-service
```

**Terminal 5 — Results Service**

```powershell
$env:PORT = "3005"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/results_db"
$env:RABBITMQ_URL = "amqp://pariksha:local_dev_change_me@localhost:5672"
npm run dev --workspace=@parikshahub/results-service
```

Keep all five terminals running during the demonstration.

## Starting the frontend

Open another PowerShell terminal:

```powershell
Set-Location .\frontend
npm install
npm run dev
```

Open [http://localhost:5173/](http://localhost:5173/).

## Health checks

From the repository root:

```powershell
npm run health
```

This script checks Candidate, Payment and Allocation services.

Check Exam and Results separately:

```powershell
Invoke-RestMethod http://localhost:3004/health
Invoke-RestMethod http://localhost:3005/health
```

## Tests and builds

Run the root integration test from the repository root, with infrastructure and the relevant services running:

```powershell
npm test
```

The automated integration test covers candidate validation and creation, candidate retrieval, payment event processing, payment initiation idempotency, successful callback processing, duplicate callback handling and allocation.

Build Exam and Results:

```powershell
npm run build --workspace=@parikshahub/exam-service
npm run build --workspace=@parikshahub/results-service
```

Build and lint the frontend:

```powershell
Set-Location .\frontend
npm run build
npm run lint
Set-Location ..
```

The Exam and Results score-revision example has been manually verified through API requests. The root automated integration test currently focuses on the Candidate, Payment and Allocation workflow.

## API reference

| Service | Method and path | Purpose |
|---|---|---|
| Candidate | `POST /api/candidates` | Register a candidate |
| Candidate | `GET /api/candidates/:id` | Retrieve candidate details |
| Payment | `POST /api/payments/initiate` | Initiate payment |
| Payment | `POST /api/payments/:id/callback` | Process payment callback |
| Payment | `GET /api/payments/:id` | Retrieve payment status |
| Allocation | `GET /api/allocations/:candidateId` | Retrieve allocation |
| Allocation | `GET /api/centres` | List demo centres |
| Exam | `POST /api/exams/:examId/answer-keys` | Publish an answer-key version |
| Exam | `GET /api/exams/:examId/answer-keys` | Retrieve answer-key information |
| Exam | `POST /api/exams/:examId/sheets` | Submit an answer sheet |
| Results | `GET /api/results/:examId/:candidateId` | Retrieve a candidate score |
| Results | `GET /api/results/:examId/:candidateId/revisions` | Retrieve score revision history |

## Local infrastructure

Inspect containers and logs:

```powershell
docker compose ps
docker compose logs --tail 100
```

RabbitMQ management interface:

[http://localhost:15672](http://localhost:15672)

Stop the application services with `Ctrl+C` in their terminals. Stop the infrastructure from the repository root:

```powershell
docker compose down
```

Avoid `docker compose down -v` unless you intentionally want to remove local persistent data.

## Project scope

ParikshaHub is a local prototype demonstrating the implemented service workflows described above. The demo centre data and candidate/exam records are test data. The project is not presented as a production deployment or as a full-scale examination platform.

## Repository safety

Do not commit `.env`, credentials, real candidate information or production secrets. Keep `.env.example` limited to non-production placeholder configuration.
