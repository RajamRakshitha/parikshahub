# ParikshaHub — Solution Design

## 1. Project overview
ParikshaHub is structured as a set of backend services that cooperate through asynchronous events. The implemented workflow covers candidate registration, payment processing, centre allocation, examination answer-key and answer-sheet management, and result scoring with revision history.

The design separates service responsibilities and data ownership. Each backend service maintains its own PostgreSQL database, while RabbitMQ carries events between services. The React/Vite frontend provides candidate-facing registration and allocation lookup.

## 2. Service boundaries

**Candidate Service**
The Candidate Service owns candidate registration and candidate records. It validates incoming application details, including required personal fields and exactly three unique district preferences. The request also captures fee-waiver selection and accessibility requirements such as ground-floor access and a scribe.

When an application is accepted, the service writes the candidate and an application-submission outbox record in one database transaction. This means the application record and the intent to publish its event are committed together.

The service exposes:
- GET /health
- POST /api/candidates
- GET /api/candidates/:id
  
**Payment Service**
The Payment Service owns payment records and callback processing. It consumes application-submission events through its own RabbitMQ queue and creates the corresponding payment record.

Its API supports payment initiation, callback processing and payment retrieval. The callback endpoint accepts **PAID** and **FAILED** statuses. The implemented processing path stores callback information and tracks processed event IDs so a replay of the same callback does not repeat the payment state change.

Payment initiation is idempotent in the tested workflow: repeating the initiation request for the same candidate returns the existing payment rather than creating another payment record.

The service exposes:
- GET /health
- POST /api/payments/initiate
- POST /api/payments/:id/callback
- GET /api/payments/:id
  
**Allocation Service**
The Allocation Service owns centre information and candidate allocation records. It seeds three local demonstration centres with district, capacity and accessibility attributes.

When an application-submission event arrives, the service checks the candidate's district preferences in their supplied order. It considers centre capacity and the candidate's ground-floor and scribe requirements when selecting an eligible centre. It then assigns a seat and stores the allocation. If a suitable seat is not available in the demo data, the service can record a waitlisted outcome.

The allocation record has a unique candidate constraint, and processed event IDs are recorded to protect the implemented event path from duplicate deliveries.

The service exposes:
- GET /health
- GET /api/allocations/:candidateId
- GET /api/centres
  
**Exam Service**
The Exam Service owns answer-key versions and submitted answer sheets.

An answer key is identified by exam ID and version. Publishing a key validates and stores the answers, dropped-question information and revision reason. Version creation is protected by a transaction-level advisory lock so concurrent key publications for the same exam do not independently select the same next version.

Answer-sheet submission validates the exam and candidate identifiers and the answer payload. A database uniqueness constraint on exam ID and candidate ID prevents a second sheet from being accepted for the same candidate and exam.

Both answer-key publication and answer-sheet submission create outbox events in the same database transaction as their business records. The service publishes:
- answer_key.published.v1
- answer_sheet.submitted.v1

The service exposes:
- GET /health
- POST /api/exams/:examId/answer-keys
- GET /api/exams/:examId/answer-keys
- POST /api/exams/:examId/sheets
  
**Results Service**
The Results Service owns its local copies of answer-key and answer-sheet data, processed-event records, current scores and score revision history.

It consumes answer-key and answer-sheet events from a dedicated RabbitMQ queue. It records each event ID so the same event is not applied twice in the implemented processing path.

If an answer sheet arrives before an answer key, the service stores the sheet and waits until a key is available. If a key arrives after sheets have already been stored, the service scores those sheets. When a newer key version is received, the service uses the latest stored version and recalculates scores for the available sheets.

The scoring rules implemented are:
- Correct answer: +1
- Incorrect answer: −0.25
- Blank answer: 0
- Dropped question: +1
Answer values are normalised for comparison by trimming and converting to uppercase. Multiple values are compared as sorted, deduplicated sets. A score record stores the key version used for its calculation.

When recalculation changes an existing score, the service inserts a revision record containing the old score, new score, old key version, new key version, reason and timestamp. It then updates the current score.

The service exposes:
- GET /health
- GET /api/results/:examId/:candidateId
- GET /api/results/:examId/:candidateId/revisions
  
## 3. System architecture
                       React / Vite
                            |
                  Candidate-facing portal
                            |
                            v
                      Candidate API
                            |
                    Candidate Database
                       + Outbox
                            |
                            v
                    RabbitMQ Exchange
                       /         \
                      v           v
               Payment Queue  Allocation Queue
                      |           |
                      v           v
               Payment Service  Allocation Service
                      |           |
                Payment DB   Allocation DB


                       Exam API
                          |
                          v
                      Exam Database
                         + Outbox
                          |
                          v
                    RabbitMQ Exchange
                          |
              +-----------+-----------+
              |                       |
              v                       v
       Answer-key event        Answer-sheet event
              |                       |
              +-----------+-----------+
                          |
                          v
                    Results Queue
                          |
                          v
                    Results Service
                          |
                          v
                    Results Database
The frontend calls backend APIs. Backend services exchange domain events through RabbitMQ and do not directly query another service's database.

## 4. Event publishing and transactional outbox
The Candidate and Exam services use the transactional outbox pattern.

For candidate registration, the candidate row and application-submission outbox row are written in one PostgreSQL transaction. For the Exam Service, answer-key or answer-sheet data and the corresponding outbox event are written together.

A background publisher reads pending outbox rows and publishes persistent messages to the durable RabbitMQ topic exchange. Publisher confirms are used before the service marks an outbox row as published.

This approach protects against the failure window in which a business record is committed but the process stops before attempting to publish its event. A message may still be delivered more than once if the publisher receives broker confirmation and stops before updating the outbox row. For this reason, consumers also implement idempotency.

## 5. Consumer idempotency
Payment, Allocation and Results maintain processed-event records in their own databases.

For the implemented consumer paths, event processing and the processed-event record are handled within the same database transaction. If the same event ID is received again after successful processing, the consumer can recognise it and avoid repeating the business operation.

A duplicate application event was manually replayed using its original event ID. Database inspection showed one payment record and one allocation record for the tested candidate, with one processed-event record in each relevant service.

The Payment integration test also repeated a callback and verified that the duplicate was ignored and the payment remained **PAID**.

These checks demonstrate idempotency for the tested paths; they are not a claim that every possible failure mode has exactly-once delivery semantics.

## 6. Allocation decision flow
The Allocation Service receives candidate details from the application event, including district preferences, date of birth and accessibility flags.

The service evaluates preferences in order and checks whether a centre in the preferred district is active, has available capacity and supports the required accessibility options. When a suitable centre is found, a seat is assigned and the allocation is stored.

The local seed data contains Hyderabad, Warangal and Karimnagar demonstration centres. The implementation is useful for demonstrating preference evaluation, capacity checks, accessibility checks and seat assignment with a small dataset.

## 7. Answer-key versioning and score revision
Answer keys are stored with an exam ID and version number rather than being overwritten in place. The revision reason is retained with the key.

The Results Service processes key and sheet events independently. It can therefore store either event first and score once the required pair of records is available. When a later key version arrives, the service chooses the latest stored version and recalculates scores for stored answer sheets.

The current score table represents the latest calculated result. The score-revision table preserves the previous and new score values, their key versions, the reason and the time of the revision.

## Manual verification example
The local demonstration used:
- Exam: **DEMO-2026-01**
- Candidate: **CANDIDATE-REVISION-001**
With key version 1, the sheet produced 2 correct, 2 incorrect and 1 blank answer, for a score of 1.50.

Key version 2 corrected one answer and dropped another question. The recalculated result contained 4 correct, 0 incorrect and 1 blank answer, for a score of 4.00. The revision endpoint returned the previous and new scores, both key versions and the revision reason.

A second submission for the same exam and candidate was rejected. A result lookup for a candidate without an available score returned a not-found response.

## 8. Frontend integration
The React/Vite frontend provides the candidate application interface. It collects the candidate's name, email, date of birth, three district preferences, fee-waiver selection and accessibility requirements.

After successful registration, the interface displays the candidate ID. That ID can be used to retrieve the allocation. The frontend also displays the seeded demonstration centres.

Vite development-server proxy rules route candidate, payment, allocation and centre API paths to their respective local backend ports. The payment callback and exam/result workflows are currently demonstrated through API requests rather than a complete user-facing payment or examination interface.

## 9. Verification record
The following checks have been performed during local development:
Area	Verification
Candidate, Payment and Allocation health	All three health endpoints passed
Exam and Results health	Both endpoints returned healthy status
Candidate validation	Invalid application rejected
Candidate registration	Candidate created and retrieved
Payment event processing	Payment record created from application event
Payment initiation	Repeated initiation returned the same payment
Payment callback	Successful callback accepted
Duplicate callback	Duplicate callback ignored
Allocation	Candidate allocated to a demo centre and seat
Duplicate application event	Replay did not create a second payment or allocation record
Exam Service	TypeScript build passed
Results Service	TypeScript build passed
Score revision	Manual API demonstration changed score from 1.50 to 4.00 and retained revision history
Duplicate answer sheet	Second sheet submission rejected
Frontend	Lint completed with zero warnings and zero errors
Frontend build	Production build completed successfully


The root automated integration test covers the Candidate-to-Payment-to-Allocation path. The Exam and Results score-revision demonstration was manually verified through API requests.

## 10. Engineering summary
The implementation brings together service-owned data, asynchronous RabbitMQ messaging, transactional outbox publishing, idempotent event consumers, preference-based allocation, versioned answer keys and auditable score revisions.

The main design choice is to keep each service responsible for its own data and expose changes to other services through events. This makes the service boundaries visible in the code and provides a foundation for extending the examination workflow.
