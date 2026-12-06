# ParikshaHub — Operations Guide

## 1. Local requirements

- Docker Desktop running with WSL 2 backend
- Node.js 22 and npm
- Git
- PowerShell

## 2. Start infrastructure

From the repository root:

```powershell
docker compose up -d
docker compose ps
```

The local infrastructure includes PostgreSQL, Redis, RabbitMQ and an S3-compatible object-storage container.

## 3. Databases

The application currently uses three PostgreSQL databases:

- candidate_db
- payment_db
- allocation_db

Create them if needed:

```powershell
docker exec parikshahub-postgres createdb -U pariksha candidate_db
docker exec parikshahub-postgres createdb -U pariksha payment_db
docker exec parikshahub-postgres createdb -U pariksha allocation_db
```

## 4. Start application services

Run each command in its own PowerShell terminal from the repository root.

Candidate:

```powershell
$env:PORT = "3001"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/candidate_db"
npm run dev --workspace=@parikshahub/candidate-service
```

Payment:

```powershell
$env:PORT = "3002"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/payment_db"
npm run dev --workspace=@parikshahub/payment-service
```

Allocation:

```powershell
$env:PORT = "3003"
$env:DATABASE_URL = "postgresql://pariksha:local_dev_change_me@localhost:5432/allocation_db"
npm run dev --workspace=@parikshahub/allocation-service
```

## 5. Health verification

```powershell
npm run health
```

Individual endpoints:

- http://localhost:3001/health
- http://localhost:3002/health
- http://localhost:3003/health

## 6. Infrastructure inspection

```powershell
docker compose ps
docker compose logs --tail 100
```

RabbitMQ management UI:

http://localhost:15672

## 7. Stop services

Stop each application service with Ctrl+C in its terminal.

Stop infrastructure:

```powershell
docker compose down
```

Do not use `docker compose down -v` unless intentionally deleting local persistent data.

## 8. Current operational limitations

- Exam and Results services are not operational.
- There are no independent worker deployment units yet.
- No production deployment or autoscaling configuration has been validated.
- No load-test capacity figures are available.
- Object-storage upload and download behaviour has not been verified.
- Local development credentials are placeholders only and must never be used in production.
