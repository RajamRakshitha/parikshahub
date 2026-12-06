
import amqp from "amqplib";
import express from "express";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

const app = express();
app.use(express.json());

const port = Number(process.env.PORT ?? 3002);
const applicationQueue = "payment.application.submitted.v1";
const exchangeName = "parikshahub.events";
const routingKey = "application.submitted.v1";

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://pariksha:local_dev_change_me@localhost:5432/payment_db",
});

async function initialiseDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS payments (
      id UUID PRIMARY KEY,
      candidate_id UUID NOT NULL UNIQUE,
      amount INTEGER NOT NULL CHECK (amount >= 0),
      status VARCHAR(20) NOT NULL,
      provider_transaction_id VARCHAR(150) UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS payment_callbacks (
      id UUID PRIMARY KEY,
      event_id VARCHAR(150) NOT NULL UNIQUE,
      payment_id UUID NOT NULL REFERENCES payments(id),
      callback_status VARCHAR(20) NOT NULL,
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS outbox_events (
      id UUID PRIMARY KEY,
      aggregate_id UUID NOT NULL,
      event_type VARCHAR(100) NOT NULL,
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      published_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS processed_events (
      event_id VARCHAR(150) PRIMARY KEY,
      processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

async function startApplicationConsumer() {
  while (true) {
    let connection: any;

    try {
      connection = await amqp.connect(
        process.env.RABBITMQ_URL ??
          "amqp://pariksha:local_dev_change_me@localhost:5672"
      );

      connection.on("error", (error: Error) => {
        console.error("RabbitMQ connection error:", error.message);
      });

      const channel = await connection.createChannel();

      await channel.assertExchange(exchangeName, "topic", {
        durable: true,
      });

      await channel.assertQueue(applicationQueue, {
        durable: true,
      });

      await channel.bindQueue(
        applicationQueue,
        exchangeName,
        routingKey
      );

      await channel.prefetch(10);

      console.log(
        `Payment Service subscribed to ${exchangeName} (${routingKey})`
      );

      await channel.consume(
        applicationQueue,
        async (message: any) => {
          if (!message) return;

          let client: any;

          try {
            const event = JSON.parse(message.content.toString());
            const candidateId = event.candidateId;
            const eventId = event.eventId;
            const data = event.data;

            const validCandidateId =
              typeof candidateId === "string" &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
                candidateId
              );

            if (
              event.eventType !== "application.submitted" ||
              event.version !== 1 ||
              typeof eventId !== "string" ||
              !validCandidateId ||
              !data ||
              typeof data.feeWaiver !== "boolean" ||
              data.applicationFee !== (data.feeWaiver ? 0 : 500)
            ) {
              console.error("Invalid application event:", event);
              channel.ack(message);
              return;
            }

            client = await pool.connect();
            await client.query("BEGIN");

            const processed = await client.query(
              `INSERT INTO processed_events (event_id)
               VALUES ($1)
               ON CONFLICT (event_id) DO NOTHING
               RETURNING event_id`,
              [eventId]
            );

            if (processed.rowCount === 0) {
              await client.query("COMMIT");
              console.log(`Duplicate event ignored: ${eventId}`);
              channel.ack(message);
              return;
            }

            const amount = data.feeWaiver ? 0 : 500;
            const status = data.feeWaiver ? "WAIVED" : "PENDING";

            const paymentResult = await client.query(
              `INSERT INTO payments (id, candidate_id, amount, status)
               VALUES ($1, $2, $3, $4)
               ON CONFLICT (candidate_id) DO NOTHING
               RETURNING *`,
              [randomUUID(), candidateId, amount, status]
            );

            if (paymentResult.rowCount === 1 && data.feeWaiver) {
              const payment = paymentResult.rows[0];

              await client.query(
                `INSERT INTO outbox_events
                   (id, aggregate_id, event_type, payload)
                 VALUES ($1, $2, $3, $4)`,
                [
                  randomUUID(),
                  payment.id,
                  "payment.waived",
                  JSON.stringify({
                    paymentId: payment.id,
                    candidateId,
                    amount: 0,
                    status: "WAIVED",
                  }),
                ]
              );
            }

            await client.query("COMMIT");
            channel.ack(message);

            console.log(
              paymentResult.rowCount === 1
                ? `Payment created for ${candidateId}: ${status}, INR ${amount}`
                : `Payment already exists for ${candidateId}`
            );
          } catch (error) {
            if (client) {
              try {
                await client.query("ROLLBACK");
              } catch (rollbackError) {
                console.error("Rollback failed:", rollbackError);
              }
            }

            console.error("Could not process application event:", error);

            try {
              channel.nack(message, false, true);
            } catch (nackError) {
              console.error("RabbitMQ nack failed:", nackError);
            }
          } finally {
            client?.release();
          }
        },
        { noAck: false }
      );

      await new Promise<void>((resolve) => {
        connection.once("close", resolve);
      });
    } catch (error) {
      console.error("RabbitMQ consumer error:", error);
    } finally {
      try {
        await connection?.close();
      } catch {
        // Connection may already be closed.
      }
    }

    console.log("Retrying RabbitMQ connection in 3 seconds...");
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "healthy", service: "payment-service" });
  } catch {
    res.status(503).json({ status: "unhealthy" });
  }
});

app.post("/api/payments/initiate", async (req, res) => {
  const { candidateId, feeWaiver = false } = req.body;

  if (
    typeof candidateId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidateId) ||
    typeof feeWaiver !== "boolean"
  ) {
    return res.status(400).json({
      error: "A valid candidateId and boolean feeWaiver are required.",
    });
  }

  const amount = feeWaiver ? 0 : 500;
  const status = feeWaiver ? "WAIVED" : "PENDING";
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `INSERT INTO payments (id, candidate_id, amount, status)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (candidate_id) DO NOTHING
       RETURNING *`,
      [randomUUID(), candidateId, amount, status]
    );

    let payment;

    if (result.rowCount === 1) {
      payment = result.rows[0];

      if (feeWaiver) {
        await client.query(
          `INSERT INTO outbox_events
             (id, aggregate_id, event_type, payload)
           VALUES ($1, $2, $3, $4)`,
          [
            randomUUID(),
            payment.id,
            "payment.waived",
            JSON.stringify({
              paymentId: payment.id,
              candidateId,
              amount: 0,
              status: "WAIVED",
            }),
          ]
        );
      }
    } else {
      const existing = await client.query(
        "SELECT * FROM payments WHERE candidate_id = $1",
        [candidateId]
      );
      payment = existing.rows[0];
    }

    await client.query("COMMIT");

    return res.status(result.rowCount === 1 ? 201 : 200).json({
      message:
        result.rowCount === 1
          ? "Payment record created."
          : "Payment already exists; existing record returned.",
      payment,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    return res.status(500).json({ error: "Could not initiate payment." });
  } finally {
    client.release();
  }
});

app.post("/api/payments/:id/callback", async (req, res) => {
  const { eventId, providerTransactionId, status } = req.body;
  const paymentId = req.params.id;

  if (
    typeof eventId !== "string" ||
    typeof providerTransactionId !== "string" ||
    !["PAID", "FAILED"].includes(status)
  ) {
    return res.status(400).json({
      error: "eventId, providerTransactionId and status (PAID or FAILED) are required.",
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const paymentResult = await client.query(
      "SELECT * FROM payments WHERE id = $1 FOR UPDATE",
      [paymentId]
    );

    if (paymentResult.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Payment not found." });
    }

    const payment = paymentResult.rows[0];

    if (payment.status === "WAIVED") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: "A waived payment cannot receive a gateway callback.",
      });
    }

    const duplicate = await client.query(
      "SELECT id FROM payment_callbacks WHERE event_id = $1",
      [eventId]
    );

    if ((duplicate.rowCount ?? 0) > 0) {
      await client.query("COMMIT");
      return res.json({
        message: "Duplicate callback ignored.",
        payment,
      });
    }

    if (payment.status === "PAID") {
      await client.query("COMMIT");
      return res.json({
        message: "Payment was already completed; no second update applied.",
        payment,
      });
    }

    if (payment.status !== "PENDING") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: "Payment is not in a state that accepts callbacks.",
      });
    }

    await client.query(
      `INSERT INTO payment_callbacks
         (id, event_id, payment_id, callback_status)
       VALUES ($1, $2, $3, $4)`,
      [randomUUID(), eventId, paymentId, status]
    );

    const updated = await client.query(
      `UPDATE payments
       SET status = $1,
           provider_transaction_id = $2,
           updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [status, providerTransactionId, paymentId]
    );

    await client.query(
      `INSERT INTO outbox_events
         (id, aggregate_id, event_type, payload)
       VALUES ($1, $2, $3, $4)`,
      [
        randomUUID(),
        paymentId,
        status === "PAID" ? "payment.completed" : "payment.failed",
        JSON.stringify({
          paymentId,
          candidateId: payment.candidate_id,
          amount: payment.amount,
          status,
          providerTransactionId,
        }),
      ]
    );

    await client.query("COMMIT");

    return res.json({
      message: "Payment callback processed.",
      payment: updated.rows[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    return res.status(500).json({
      error: "Could not process payment callback.",
    });
  } finally {
    client.release();
  }
});

app.get("/api/payments/:id", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM payments WHERE id = $1",
      [req.params.id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Payment not found." });
    }

    return res.json(result.rows[0]);
  } catch {
    return res.status(500).json({
      error: "Could not retrieve payment.",
    });
  }
});

initialiseDatabase()
  .then(() => {
    void startApplicationConsumer();

    app.listen(port, () => {
      console.log(`Payment Service running on http://localhost:${port}`);
    });
  })
  .catch((error) => {
    console.error("Payment Service startup failed:", error);
    process.exit(1);
  });
