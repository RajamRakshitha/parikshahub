
import amqp from "amqplib";
import express from "express";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

const app = express();
app.use(express.json({ limit: "2mb" }));

const port = Number(process.env.PORT ?? 3004);
const exchangeName = "parikshahub.events";

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://pariksha:local_dev_change_me@localhost:5432/exam_db",
});

async function initialiseDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS answer_keys (
      exam_id VARCHAR(100) NOT NULL,
      version INTEGER NOT NULL,
      answers JSONB NOT NULL,
      dropped_questions INTEGER[] NOT NULL DEFAULT '{}',
      reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (exam_id, version)
    );

    CREATE TABLE IF NOT EXISTS answer_sheets (
      exam_id VARCHAR(100) NOT NULL,
      candidate_id VARCHAR(100) NOT NULL,
      answers JSONB NOT NULL,
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (exam_id, candidate_id)
    );

    CREATE TABLE IF NOT EXISTS outbox_events (
      id UUID PRIMARY KEY,
      routing_key VARCHAR(150) NOT NULL,
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      published_at TIMESTAMPTZ
    );
  `);
}

async function publishOutboxEvents() {
  while (true) {
    let connection: any;

    try {
      connection = await amqp.connect(
        process.env.RABBITMQ_URL ??
          "amqp://pariksha:local_dev_change_me@localhost:5672"
      );

      const channel = await connection.createConfirmChannel();

      await channel.assertExchange(exchangeName, "topic", {
        durable: true,
      });

      console.log("Exam Service outbox publisher connected.");

      while (true) {
        const result = await pool.query(`
          SELECT id, routing_key, payload
          FROM outbox_events
          WHERE published_at IS NULL
          ORDER BY created_at, id
          LIMIT 50
        `);

        for (const event of result.rows) {
          channel.publish(
            exchangeName,
            event.routing_key,
            Buffer.from(
              JSON.stringify({
                eventId: event.id,
                eventType: event.routing_key,
                version: 1,
                data: event.payload,
              })
            ),
            { persistent: true }
          );

          await channel.waitForConfirms();

          await pool.query(
            `UPDATE outbox_events
             SET published_at = NOW()
             WHERE id = $1 AND published_at IS NULL`,
            [event.id]
          );

          console.log(`Published ${event.routing_key}: ${event.id}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    } catch (error) {
      console.error("Exam outbox publisher error:", error);
      try {
        await connection?.close();
      } catch {
        // Connection may already be closed.
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

function isValidAnswers(value: unknown): value is Record<string, string | string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  return Object.entries(value).every(
    ([question, answer]) =>
      /^\d+$/.test(question) &&
      (typeof answer === "string" ||
        (Array.isArray(answer) &&
          answer.length > 0 &&
          answer.every((item) => typeof item === "string")))
  );
}

app.get("/health", async (_request, response) => {
  try {
    await pool.query("SELECT 1");
    response.json({ service: "exam-service", status: "ok" });
  } catch {
    response.status(503).json({ service: "exam-service", status: "unavailable" });
  }
});

app.post("/api/exams/:examId/answer-keys", async (request, response) => {
  const { examId } = request.params;
  const { answers, droppedQuestions = [], reason = "Initial answer key" } =
    request.body ?? {};

  if (!isValidAnswers(answers)) {
    return response.status(400).json({
      error: "answers must be an object of question numbers and accepted answer(s).",
    });
  }

  if (
    !Array.isArray(droppedQuestions) ||
    !droppedQuestions.every(
      (question: unknown) =>
        Number.isInteger(question) && Number(question) > 0
    )
  ) {
    return response.status(400).json({
      error: "droppedQuestions must be an array of positive question numbers.",
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Serialise key version creation for this exam.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      [examId]
    );

    const versionResult = await client.query(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
       FROM answer_keys WHERE exam_id = $1`,
      [examId]
    );

    const version = Number(versionResult.rows[0].next_version);
    const eventId = randomUUID();

    await client.query(
      `INSERT INTO answer_keys
       (exam_id, version, answers, dropped_questions, reason)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        examId,
        version,
        JSON.stringify(answers),
        droppedQuestions,
        String(reason),
      ]
    );

    const eventPayload = {
      examId,
      version,
      answers,
      droppedQuestions,
      reason: String(reason),
    };

    await client.query(
      `INSERT INTO outbox_events (id, routing_key, payload)
       VALUES ($1, $2, $3)`,
      [
        eventId,
        "answer_key.published.v1",
        JSON.stringify(eventPayload),
      ]
    );

    await client.query("COMMIT");

    return response.status(201).json({
      message: "Answer key version created.",
      examId,
      version,
      eventId,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Answer key creation failed:", error);
    return response.status(500).json({ error: "Could not create answer key." });
  } finally {
    client.release();
  }
});

app.get("/api/exams/:examId/answer-keys", async (request, response) => {
  const result = await pool.query(
    `SELECT exam_id, version, answers, dropped_questions, reason, created_at
     FROM answer_keys
     WHERE exam_id = $1
     ORDER BY version`,
    [request.params.examId]
  );

  response.json({ answerKeys: result.rows });
});

app.post("/api/exams/:examId/sheets", async (request, response) => {
  const { examId } = request.params;
  const { candidateId, answers } = request.body ?? {};

  if (
    typeof candidateId !== "string" ||
    candidateId.trim().length === 0 ||
    !isValidAnswers(answers)
  ) {
    return response.status(400).json({
      error: "candidateId and a valid answers object are required.",
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const eventId = randomUUID();

    const inserted = await client.query(
      `INSERT INTO answer_sheets (exam_id, candidate_id, answers)
       VALUES ($1, $2, $3)
       ON CONFLICT (exam_id, candidate_id) DO NOTHING
       RETURNING candidate_id`,
      [examId, candidateId.trim(), JSON.stringify(answers)]
    );

    if (inserted.rowCount === 0) {
      await client.query("ROLLBACK");
      return response.status(409).json({
        error: "An answer sheet already exists for this candidate and exam.",
      });
    }

    await client.query(
      `INSERT INTO outbox_events (id, routing_key, payload)
       VALUES ($1, $2, $3)`,
      [
        eventId,
        "answer_sheet.submitted.v1",
        JSON.stringify({
          examId,
          candidateId: candidateId.trim(),
          answers,
        }),
      ]
    );

    await client.query("COMMIT");

    return response.status(201).json({
      message: "Answer sheet submitted.",
      examId,
      candidateId: candidateId.trim(),
      eventId,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Answer sheet submission failed:", error);
    return response.status(500).json({ error: "Could not submit answer sheet." });
  } finally {
    client.release();
  }
});

initialiseDatabase()
  .then(() => {
    void publishOutboxEvents();

    app.listen(port, () => {
      console.log(`Exam Service running on http://localhost:${port}`);
    });
  })
  .catch((error) => {
    console.error("Exam Service startup failed:", error);
    process.exit(1);
  });
