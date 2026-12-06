
import amqp from "amqplib";
import express from "express";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

const app = express();
app.use(express.json());

const port = Number(process.env.PORT ?? 3001);

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://pariksha:local_dev_change_me@localhost:5432/candidate_db",
});

async function initialiseDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS candidates (
      id UUID PRIMARY KEY,
      full_name VARCHAR(150) NOT NULL,
      email VARCHAR(255) NOT NULL UNIQUE,
      date_of_birth DATE NOT NULL,
      district_preferences JSONB NOT NULL,
      needs_ground_floor BOOLEAN NOT NULL DEFAULT FALSE,
      needs_scribe BOOLEAN NOT NULL DEFAULT FALSE,
      fee_waiver BOOLEAN NOT NULL DEFAULT FALSE,
      application_fee INTEGER NOT NULL DEFAULT 500,
      application_status VARCHAR(30) NOT NULL DEFAULT 'SUBMITTED',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS outbox_events (
      id UUID PRIMARY KEY,
      aggregate_id UUID NOT NULL,
      event_type VARCHAR(100) NOT NULL,
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      published_at TIMESTAMPTZ
    );
  `);
}

// Publishes committed outbox events to RabbitMQ.
async function publishOutboxEvents() {
  let connection: any;
  let channel: any;

  while (true) {
    try {
      if (!connection) {
        connection = await amqp.connect(
          process.env.RABBITMQ_URL ??
            "amqp://pariksha:local_dev_change_me@localhost:5672"
        );

        connection.on("error", () => {
          connection = undefined;
          channel = undefined;
        });

        connection.on("close", () => {
          connection = undefined;
          channel = undefined;
        });
      }

      if (!channel) {
        channel = await connection.createConfirmChannel();

        await channel.assertExchange("parikshahub.events", "topic", {
          durable: true,
        });
      }

      const result = await pool.query(`
        SELECT id, aggregate_id, event_type, payload
        FROM outbox_events
        WHERE published_at IS NULL
        ORDER BY created_at
        LIMIT 50
      `);

      for (const event of result.rows) {
        channel.publish(
          "parikshahub.events",
          "application.submitted.v1",
          Buffer.from(
            JSON.stringify({
              eventId: event.id,
              eventType: event.event_type,
              version: 1,
              candidateId: event.aggregate_id,
              data: event.payload,
            })
          ),
          {
            persistent: true,
            messageId: event.id,
            type: event.event_type,
          }
        );
      }

      if (result.rows.length > 0) {
        await channel.waitForConfirms();

        for (const event of result.rows) {
          await pool.query(
            `UPDATE outbox_events
             SET published_at = NOW()
             WHERE id = $1 AND published_at IS NULL`,
            [event.id]
          );
        }

        console.log(
          `Published ${result.rows.length} outbox event(s).`
        );
      }

      await new Promise((resolve) => setTimeout(resolve, 1000));
    } catch (error) {
      console.error("Outbox publisher error:", error);

      try {
        await connection?.close();
      } catch {
        // Connection may already be closed.
      }

      connection = undefined;
      channel = undefined;

      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "healthy", service: "candidate-service" });
  } catch {
    res.status(503).json({ status: "unhealthy" });
  }
});

app.post("/api/candidates", async (req, res) => {
  const {
    fullName,
    email,
    dateOfBirth,
    districtPreferences,
    needsGroundFloor = false,
    needsScribe = false,
    feeWaiver = false,
  } = req.body;

  if (
    !fullName ||
    !email ||
    !dateOfBirth ||
    !Array.isArray(districtPreferences) ||
    districtPreferences.length !== 3 ||
    new Set(districtPreferences).size !== 3
  ) {
    return res.status(400).json({
      error:
        "Provide fullName, email, dateOfBirth and exactly three unique district preferences.",
    });
  }

  const client = await pool.connect();
  const candidateId = randomUUID();
  const fee = feeWaiver ? 0 : 500;

  try {
    await client.query("BEGIN");

    const candidate = await client.query(
      `INSERT INTO candidates (
        id, full_name, email, date_of_birth,
        district_preferences, needs_ground_floor,
        needs_scribe, fee_waiver, application_fee
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      RETURNING *`,
      [
        candidateId,
        fullName,
        email,
        dateOfBirth,
        JSON.stringify(districtPreferences),
        needsGroundFloor,
        needsScribe,
        feeWaiver,
        fee,
      ]
    );

    await client.query(
      `INSERT INTO outbox_events (id, aggregate_id, event_type, payload)
       VALUES ($1,$2,$3,$4)`,
      [
        randomUUID(),
        candidateId,
        "application.submitted",
        JSON.stringify({
          candidateId,
          email,
          applicationFee: fee,
          feeWaiver,
          districtPreferences,
          needsGroundFloor,
          needsScribe,
          dateOfBirth,
        }),
      ]
    );

    await client.query("COMMIT");

    return res.status(201).json({
      message: "Application submitted successfully",
      candidate: candidate.rows[0],
    });
  } catch (error: any) {
    await client.query("ROLLBACK");

    if (error.code === "23505") {
      return res.status(409).json({ error: "Email already registered." });
    }

    console.error(error);
    return res.status(500).json({ error: "Could not submit application." });
  } finally {
    client.release();
  }
});

app.get("/api/candidates/:id", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM candidates WHERE id = $1",
      [req.params.id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Candidate not found." });
    }

    return res.json(result.rows[0]);
  } catch {
    return res.status(500).json({ error: "Could not retrieve candidate." });
  }
});

initialiseDatabase()
  .then(() => {
    void publishOutboxEvents();

    app.listen(port, () => {
      console.log(`Candidate Service running on http://localhost:${port}`);
    });
  })
  .catch((error) => {
    console.error("Candidate Service startup failed:", error);
    process.exit(1);
  });
