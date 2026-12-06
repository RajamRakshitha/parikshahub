
import amqp from "amqplib";
import express from "express";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

const app = express();
app.use(express.json());

const port = Number(process.env.PORT ?? 3005);
const exchangeName = "parikshahub.events";
const queueName = "results.exam.events.v1";

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://pariksha:local_dev_change_me@localhost:5432/results_db",
});

type AnswerMap = Record<string, string | string[]>;

function normaliseAnswer(value: string | string[]): string[] {
  const values = Array.isArray(value) ? value : [value];

  return [...new Set(values.map((item) => item.trim().toUpperCase()))].sort();
}

function sameAnswers(
  submitted: string | string[],
  accepted: string | string[]
): boolean {
  const left = normaliseAnswer(submitted);
  const right = normaliseAnswer(accepted);

  return (
    left.length === right.length &&
    left.every((answer, index) => answer === right[index])
  );
}

function calculateScore(
  submitted: AnswerMap,
  key: AnswerMap,
  droppedQuestions: number[]
) {
  const dropped = new Set(droppedQuestions);
  const questionNumbers = new Set([
    ...Object.keys(key),
    ...droppedQuestions.map(String),
  ]);

  let correct = 0;
  let wrong = 0;
  let blank = 0;
  let score = 0;

  for (const question of questionNumbers) {
    if (dropped.has(Number(question))) {
      correct += 1;
      score += 1;
      continue;
    }

    const submittedAnswer = submitted[question];
    const acceptedAnswer = key[question];

    if (
      submittedAnswer === undefined ||
      submittedAnswer === null ||
      submittedAnswer === ""
    ) {
      blank += 1;
    } else if (
      acceptedAnswer !== undefined &&
      sameAnswers(submittedAnswer, acceptedAnswer)
    ) {
      correct += 1;
      score += 1;
    } else {
      wrong += 1;
      score -= 0.25;
    }
  }

  return {
    score: Number(score.toFixed(2)),
    correct,
    wrong,
    blank,
  };
}

async function initialiseDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS processed_events (
      event_id UUID PRIMARY KEY,
      processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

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

    CREATE TABLE IF NOT EXISTS scores (
      exam_id VARCHAR(100) NOT NULL,
      candidate_id VARCHAR(100) NOT NULL,
      score NUMERIC(10,2) NOT NULL,
      correct INTEGER NOT NULL,
      wrong INTEGER NOT NULL,
      blank INTEGER NOT NULL,
      key_version INTEGER NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (exam_id, candidate_id)
    );

    CREATE TABLE IF NOT EXISTS score_revisions (
      id UUID PRIMARY KEY,
      exam_id VARCHAR(100) NOT NULL,
      candidate_id VARCHAR(100) NOT NULL,
      old_score NUMERIC(10,2) NOT NULL,
      new_score NUMERIC(10,2) NOT NULL,
      old_key_version INTEGER NOT NULL,
      new_key_version INTEGER NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

async function scoreCandidate(
  client: any,
  examId: string,
  candidateId: string,
  submittedAnswers: AnswerMap,
  keyVersion: number,
  keyAnswers: AnswerMap,
  droppedQuestions: number[],
  reason: string
) {
  const calculated = calculateScore(
    submittedAnswers,
    keyAnswers,
    droppedQuestions
  );

  const previous = await client.query(
    `SELECT score, key_version
     FROM scores
     WHERE exam_id = $1 AND candidate_id = $2
     FOR UPDATE`,
    [examId, candidateId]
  );

  if ((previous.rowCount ?? 0) > 0) {
    const oldScore = Number(previous.rows[0].score);
    const oldVersion = Number(previous.rows[0].key_version);

    if (oldVersion !== keyVersion) {
      await client.query(
        `INSERT INTO score_revisions
         (id, exam_id, candidate_id, old_score, new_score,
          old_key_version, new_key_version, reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          randomUUID(),
          examId,
          candidateId,
          oldScore,
          calculated.score,
          oldVersion,
          keyVersion,
          reason,
        ]
      );
    }
  }

  await client.query(
    `INSERT INTO scores
     (exam_id, candidate_id, score, correct, wrong, blank, key_version)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (exam_id, candidate_id)
     DO UPDATE SET
       score = EXCLUDED.score,
       correct = EXCLUDED.correct,
       wrong = EXCLUDED.wrong,
       blank = EXCLUDED.blank,
       key_version = EXCLUDED.key_version,
       updated_at = NOW()`,
    [
      examId,
      candidateId,
      calculated.score,
      calculated.correct,
      calculated.wrong,
      calculated.blank,
      keyVersion,
    ]
  );
}

async function processEvent(message: any) {
  const event = JSON.parse(message.content.toString());
  const eventId = event.eventId;
  const data = event.data;

  if (
    typeof eventId !== "string" ||
    !data ||
    typeof data.examId !== "string"
  ) {
    throw new Error("Invalid event envelope.");
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const alreadyProcessed = await client.query(
      `SELECT event_id FROM processed_events WHERE event_id = $1`,
      [eventId]
    );

    if ((alreadyProcessed.rowCount ?? 0) > 0) {
      await client.query("COMMIT");
      return;
    }

    if (event.eventType === "answer_key.published.v1") {
      const version = Number(data.version);

      if (
        !Number.isInteger(version) ||
        version < 1 ||
        !data.answers ||
        typeof data.answers !== "object"
      ) {
        throw new Error("Invalid answer key event.");
      }

      await client.query(
        `INSERT INTO answer_keys
         (exam_id, version, answers, dropped_questions, reason)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (exam_id, version) DO NOTHING`,
        [
          data.examId,
          version,
          JSON.stringify(data.answers),
          data.droppedQuestions ?? [],
          data.reason ?? "Answer key published",
        ]
      );

      // Use the highest available key version. Older events must not
      // roll a candidate's score backwards.
      const latestKey = await client.query(
        `SELECT version, answers, dropped_questions, reason
         FROM answer_keys
         WHERE exam_id = $1
         ORDER BY version DESC
         LIMIT 1`,
        [data.examId]
      );

      const sheets = await client.query(
        `SELECT candidate_id, answers
         FROM answer_sheets
         WHERE exam_id = $1`,
        [data.examId]
      );

      for (const sheet of sheets.rows) {
        await scoreCandidate(
          client,
          data.examId,
          sheet.candidate_id,
          sheet.answers,
          Number(latestKey.rows[0].version),
          latestKey.rows[0].answers,
          latestKey.rows[0].dropped_questions,
          latestKey.rows[0].reason ?? "Answer key revised"
        );
      }
    } else if (event.eventType === "answer_sheet.submitted.v1") {
      if (
        typeof data.candidateId !== "string" ||
        !data.answers ||
        typeof data.answers !== "object"
      ) {
        throw new Error("Invalid answer sheet event.");
      }

      await client.query(
        `INSERT INTO answer_sheets (exam_id, candidate_id, answers)
         VALUES ($1,$2,$3)
         ON CONFLICT (exam_id, candidate_id) DO NOTHING`,
        [data.examId, data.candidateId, JSON.stringify(data.answers)]
      );

      const latestKey = await client.query(
        `SELECT version, answers, dropped_questions, reason
         FROM answer_keys
         WHERE exam_id = $1
         ORDER BY version DESC
         LIMIT 1`,
        [data.examId]
      );

      if (latestKey.rows.length > 0) {
        await scoreCandidate(
          client,
          data.examId,
          data.candidateId,
          data.answers,
          Number(latestKey.rows[0].version),
          latestKey.rows[0].answers,
          latestKey.rows[0].dropped_questions,
          latestKey.rows[0].reason ?? "Answer key published"
        );
      }
    } else {
      throw new Error(`Unsupported event type: ${event.eventType}`);
    }

    await client.query(
      `INSERT INTO processed_events (event_id) VALUES ($1)`,
      [eventId]
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function startConsumer() {
  while (true) {
    let connection: any;

    try {
      connection = await amqp.connect(
        process.env.RABBITMQ_URL ??
          "amqp://pariksha:local_dev_change_me@localhost:5672"
      );

      connection.on("error", (error: Error) => {
        console.error("Results RabbitMQ connection error:", error.message);
      });

      const channel = await connection.createChannel();

      await channel.assertExchange(exchangeName, "topic", {
        durable: true,
      });

      await channel.assertQueue(queueName, { durable: true });

      await channel.bindQueue(
        queueName,
        exchangeName,
        "answer_key.published.v1"
      );

      await channel.bindQueue(
        queueName,
        exchangeName,
        "answer_sheet.submitted.v1"
      );

      await channel.prefetch(1);

      console.log("Results Service subscribed to exam events.");

      await channel.consume(queueName, async (message: any) => {
        if (!message) return;

        try {
          await processEvent(message);
          channel.ack(message);
        } catch (error) {
          console.error("Results event processing failed:", error);
          // Requeue for transient failures. A poison message needs
          // operational handling/DLQ in a production implementation.
          channel.nack(message, false, true);
        }
      });

      await new Promise<void>((resolve) => {
        connection.once("close", resolve);
      });
    } catch (error) {
      console.error("Results consumer connection error:", error);
    }

    try {
      await connection?.close();
    } catch {
      // Connection may already be closed.
    }

    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

app.get("/health", async (_request, response) => {
  try {
    await pool.query("SELECT 1");
    response.json({ service: "results-service", status: "ok" });
  } catch {
    response.status(503).json({
      service: "results-service",
      status: "unavailable",
    });
  }
});

app.get("/api/results/:examId/:candidateId", async (request, response) => {
  const result = await pool.query(
    `SELECT exam_id, candidate_id, score, correct, wrong, blank,
            key_version, updated_at
     FROM scores
     WHERE exam_id = $1 AND candidate_id = $2`,
    [request.params.examId, request.params.candidateId]
  );

  if (result.rowCount === 0) {
    return response.status(404).json({ error: "Score not available yet." });
  }

  return response.json({ result: result.rows[0] });
});

app.get(
  "/api/results/:examId/:candidateId/revisions",
  async (request, response) => {
    const result = await pool.query(
      `SELECT old_score, new_score, old_key_version, new_key_version,
              reason, created_at
       FROM score_revisions
       WHERE exam_id = $1 AND candidate_id = $2
       ORDER BY created_at`,
      [request.params.examId, request.params.candidateId]
    );

    response.json({ revisions: result.rows });
  }
);

initialiseDatabase()
  .then(() => {
    void startConsumer();

    app.listen(port, () => {
      console.log(`Results Service running on http://localhost:${port}`);
    });
  })
  .catch((error) => {
    console.error("Results Service startup failed:", error);
    process.exit(1);
  });
