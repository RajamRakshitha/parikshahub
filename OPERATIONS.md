# ParikshaHub --- Local Operations Guide

This guide describes how to start the local infrastructure, create the
service databases, run the backend services and frontend, and execute
the available verification commands.

## 1. Local environment

The project was developed and verified in a Windows environment using:

-   Windows 10/11
-   PowerShell
-   Docker Desktop with WSL 2
-   Node.js 22
-   npm
-   Git

Run repository commands from the project root unless a step says
otherwise.

## 2. Start infrastructure

Start the Docker Compose services:

``` powershell
docker compose up -d
docker compose ps
```

The local infrastructure includes PostgreSQL, RabbitMQ, Redis and an
S3-compatible object-storage container.

To inspect recent logs:

``` powershell
docker compose logs --tail 100
```

## 3. Create service databases

The backend services use separate PostgreSQL databases:

  Service      Database
  ------------ -----------------
  Candidate    `candidate_db`
  Payment      `payment_db`
  Allocation   `allocation_db`
  Exam         `exam_db`
  Results      `results_db`

Create the databases:

``` powershell
docker exec parikshahub-postgres createdb -U pariksha candidate_db
docker exec parikshahub-postgres createdb -U pariksha payment_db
docker exec parikshahub-postgres createdb -U pariksha allocation_db
docker exec parikshahub-postgres createdb -U pariksha exam_db
docker exec parikshahub-postgres createdb -U pariksha results_db
```

If a database already exists, PostgreSQL reports that it exists. This is
expected on a previously configured machine. Keep the existing database
rather than deleting it to repeat setup.

## 4. Start backend services

Start Docker infrastructure before starting the application services.

Open five separate PowerShell terminals at the repository root. Keep
each service running in its own terminal.

### Terminal 1 --- Candidate Service

``` powershell
$env:PORT = "3001"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/candidate_db"
npm run dev --workspace=@parikshahub/candidate-service
```

### Terminal 2 --- Payment Service

``` powershell
$env:PORT = "3002"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/payment_db"
npm run dev --workspace=@parikshahub/payment-service
```

### Terminal 3 --- Allocation Service

``` powershell
$env:PORT = "3003"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/allocation_db"
npm run dev --workspace=@parikshahub/allocation-service
```

### Terminal 4 --- Exam Service

``` powershell
$env:PORT = "3004"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/exam_db"
$env:RABBITMQ_URL = "amqp://pariksha:local_dev_change_me@localhost:5672"
npm run dev --workspace=@parikshahub/exam-service
```

### Terminal 5 --- Results Service

``` powershell
$env:PORT = "3005"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/results_db"
$env:RABBITMQ_URL = "amqp://pariksha:local_dev_change_me@localhost:5672"
npm run dev --workspace=@parikshahub/results-service
```

## 5. Start the frontend

Open another PowerShell terminal:

``` powershell
Set-Location .\frontend
npm install
npm run dev
```

Open the local portal:

<http://localhost:5173/>

The Vite development server proxies the frontend API requests to the
local backend services.

## 6. Health checks

From the repository root, run:

``` powershell
npm run health
```

The root health-check script checks:

-   Candidate Service on port 3001
-   Payment Service on port 3002
-   Allocation Service on port 3003

Check Exam and Results separately:

``` powershell
Invoke-RestMethod http://localhost:3004/health
Invoke-RestMethod http://localhost:3005/health
```

Individual health endpoints:

-   http://localhost:3001/health
-   http://localhost:3002/health
-   http://localhost:3003/health
-   http://localhost:3004/health
-   http://localhost:3005/health

## 7. Run automated integration tests

Run from the repository root, with the required infrastructure and
Candidate, Payment and Allocation services running:

``` powershell
npm test
```

The integration test verifies the Candidate-to-Payment-to-Allocation
path. It checks service health, candidate validation, candidate creation
and retrieval, payment event processing, payment initiation idempotency,
successful callback handling, duplicate callback handling and final
allocation.

The test creates a fresh candidate so it can be run more than once
against the local environment.

## 8. Build and lint checks

Build the Exam Service:

``` powershell
npm run build --workspace=@parikshahub/exam-service
```

Build the Results Service:

``` powershell
npm run build --workspace=@parikshahub/results-service
```

Build the frontend:

``` powershell
Set-Location .\frontend
npm run build
```

Run frontend lint:

``` powershell
npm run lint
```

Return to the repository root when finished:

``` powershell
Set-Location ..
```

The Exam and Results score-revision workflow has also been exercised
manually using API requests. The root automated test currently covers
the Candidate, Payment and Allocation integration path.

## 9. Useful API endpoints

  ---------------------------------------------------------------------------------------------------
  Service                 Method and path                                     Purpose
  ----------------------- --------------------------------------------------- -----------------------
  Candidate               `GET /health`                                       Health check

  Candidate               `POST /api/candidates`                              Register candidate

  Candidate               `GET /api/candidates/:id`                           Retrieve candidate

  Payment                 `GET /health`                                       Health check

  Payment                 `POST /api/payments/initiate`                       Initiate payment

  Payment                 `POST /api/payments/:id/callback`                   Process callback

  Payment                 `GET /api/payments/:id`                             Retrieve payment

  Allocation              `GET /health`                                       Health check

  Allocation              `GET /api/allocations/:candidateId`                 Retrieve allocation

  Allocation              `GET /api/centres`                                  List demo centres

  Exam                    `GET /health`                                       Health check

  Exam                    `POST /api/exams/:examId/answer-keys`               Publish answer-key
                                                                              version

  Exam                    `GET /api/exams/:examId/answer-keys`                Retrieve answer-key
                                                                              information

  Exam                    `POST /api/exams/:examId/sheets`                    Submit answer sheet

  Results                 `GET /health`                                       Health check

  Results                 `GET /api/results/:examId/:candidateId`             Retrieve score

  Results                 `GET /api/results/:examId/:candidateId/revisions`   Retrieve score revision
                                                                              history
  ---------------------------------------------------------------------------------------------------

Use the request fields expected by the corresponding service when
calling the POST endpoints.

## 10. RabbitMQ inspection

Open the RabbitMQ management interface:

<http://localhost:15672>

Use the credentials configured in the local Docker Compose
configuration. The management interface can be used to inspect
exchanges, queues, bindings and message activity during the local
demonstration.

## 11. Stop the application

Stop the frontend and each backend service using `Ctrl+C` in their
respective terminals.

From the repository root, stop the Docker infrastructure:

``` powershell
docker compose down
```

Do not use `docker compose down -v` unless you intentionally want to
delete the persistent local database and infrastructure volumes.

## 12. Local configuration and repository safety

The `.env` file contains local environment configuration and should
remain untracked. Do not commit passwords, access tokens, real candidate
information or production secrets.

The connection strings shown in this guide use local development
placeholder credentials. They are intended only for the local
environment.
