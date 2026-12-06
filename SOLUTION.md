# ParikshaHub — Solution Design

## 1. Problem understanding

ParikshaHub is intended to support a large public recruitment examination process involving candidate applications, fee collection or waivers, district preferences, centre allocation, admit cards, answer-sheet processing, merit generation and result publication.

The assessment describes a system for approximately 900,000 applicants, 450 centres, 30 districts and multiple examination shifts. Correctness under retries, duplicate events, failures and high traffic is central to the design.

## 2. Current implementation

The current prototype implements three backend services:

- Candidate Service: candidate registration, validation and transactional outbox creation.
- Payment Service: payment records and application-submission event consumption.
- Allocation Service: demo centre data, seat allocation and application-submission event consumption.

Each service owns a separate PostgreSQL database. The services do not directly query another service's database.

## 3. Architecture

```text
                 Candidate API
                      |
                      v
              Candidate Database
                + Outbox Event
                      |
                      v
                RabbitMQ Exchange
                 /            \
                v              v
       Payment Queue      Allocation Queue
              |                 |
              v                 v
       Payment Service    Allocation Service
              |                 |
              v                 v
       Payment Database   Allocation Database
```

The Candidate Service writes the candidate and outbox event in one database transaction. Its publisher sends events to a durable RabbitMQ topic exchange.

Payment and Allocation services use separate queues bound to the application-submission routing key. This allows both services to receive the same event independently.

## 4. Important design decisions

### Service-owned databases

Candidate, Payment and Allocation each use a separate database. This avoids direct cross-service database dependencies.

### Transactional outbox

Candidate creation and event recording happen in one database transaction. This prevents a successful candidate write from being separated from its event record by an application crash.

The publisher uses RabbitMQ publisher confirms. A crash after broker confirmation but before marking the outbox record as published can cause a duplicate delivery. Consumers therefore need idempotency.

### Consumer idempotency

Payment and Allocation each record processed event IDs in a database table. The event-processing transaction records the event and its business effect together.

The same event was deliberately replayed during local testing. Database queries confirmed one payment, one allocation and one processed-event record in each service for that event.

### Allocation

The current prototype uses three seeded demo centres and a simple preference-based allocation process. It is not yet a complete implementation of the assessment's full-scale capacity, shift, accessibility and deterministic ordering requirements.

## 5. Verification performed

A local candidate application was submitted and consumed by both Payment and Allocation services.

The same event was then replayed using its original event ID.

Observed database counts:

| Verification | Result |
|---|---:|
| Payment records for test candidate | 1 |
| Payment processed-event records | 1 |
| Allocation records for test candidate | 1 |
| Allocation processed-event records | 1 |

This verifies duplicate-event protection for the tested event and local execution path. It does not prove correctness under every concurrency or failure scenario.

## 6. Known gaps and risks

1. Exam and Results services are scaffolds, not implemented workflows.
2. Allocation currently uses demo centres and does not cover the complete examination scale.
3. Allocation ordering is based on event processing order, not a globally enforced application-submission ordering.
4. Dead-letter handling and bounded retry policies are incomplete.
5. Payment callback edge cases require further testing.
6. There are no complete scoring, normalisation, objection, result-publication or notification workflows.
7. There is no complete frontend, load test or production deployment.
8. Object-storage integration has not been verified.

## 7. Next engineering priorities

1. Add automated tests for candidate creation, payment event consumption and allocation idempotency.
2. Improve event failure handling with retry limits and a dead-letter queue.
3. Persist and use application submission time for deterministic allocation.
4. Implement examination and results workflows with versioned keys and auditable scoring.
5. Add scenario tests, load tests, operational monitoring and deployment documentation.

## 8. Engineering judgement

The current implementation intentionally focuses on a small end-to-end event-driven path rather than claiming that all assessment requirements have been solved.

The strongest verified property so far is that two independent consumers can receive the same application event and avoid duplicate business records when that event is replayed with the same event ID.
