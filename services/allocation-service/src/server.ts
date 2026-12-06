
import amqp from "amqplib";
import express from "express";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

const app = express();
app.use(express.json());

const port = Number(process.env.PORT ?? 3003);
const exchangeName = "parikshahub.events";
const routingKey = "application.submitted.v1";
const allocationQueue = "allocation.application.submitted.v1";
const shiftId = "DAY_1_SHIFT_1";

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgresql://pariksha:local_dev_change_me@localhost:5432/allocation_db",
});

async function initialiseDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS centres (
      id UUID PRIMARY KEY,
      centre_code VARCHAR(30) NOT NULL UNIQUE,
      centre_name VARCHAR(150) NOT NULL,
      district_name VARCHAR(100) NOT NULL,
      capacity INTEGER NOT NULL CHECK (capacity > 0),
      ground_floor_available BOOLEAN NOT NULL DEFAULT false,
      scribe_available BOOLEAN NOT NULL DEFAULT false,
      active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE IF NOT EXISTS allocations (
      id UUID PRIMARY KEY,
      candidate_id UUID NOT NULL UNIQUE,
      centre_id UUID REFERENCES centres(id),
      shift_id VARCHAR(50) NOT NULL,
      seat_number INTEGER,
      district_preference_rank INTEGER,
      status VARCHAR(20) NOT NULL,
      needs_ground_floor BOOLEAN NOT NULL DEFAULT false,
      needs_scribe BOOLEAN NOT NULL DEFAULT false,
      date_of_birth DATE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE UNIQUE INDEX IF NOT EXISTS unique_centre_shift_seat
      ON allocations (centre_id, shift_id, seat_number)
      WHERE centre_id IS NOT NULL AND seat_number IS NOT NULL;

    CREATE TABLE IF NOT EXISTS processed_events (
      event_id VARCHAR(150) PRIMARY KEY,
      processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Small demo dataset. Replace with the board's actual 450 centres
  // and capacities when importing the complete examination data.
  await pool.query(`
    INSERT INTO centres (
      id, centre_code, centre_name, district_name, capacity,
      ground_floor_available, scribe_available
    )
    VALUES
      ('10000000-0000-4000-8000-000000000001',
       'HYD-001', 'Hyderabad Demo Centre', 'Hyderabad', 100, true, true),
      ('10000000-0000-4000-8000-000000000002',
       'WGL-001', 'Warangal Demo Centre', 'Warangal', 100, true, true),
      ('10000000-0000-4000-8000-000000000003',
       'KRM-001', 'Karimnagar Demo Centre', 'Karimnagar', 100, true, true)
    ON CONFLICT (centre_code) DO NOTHING;
  `);
}

async function allocateCandidate(event: any) {
  const candidateId = event.candidateId;
  const eventId = event.eventId;
  const data = event.data;

  const validCandidateId =
    typeof candidateId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      candidateId
    );

  const preferences = data?.districtPreferences;

  if (
    event.eventType !== "application.submitted" ||
    event.version !== 1 ||
    typeof eventId !== "string" ||
    !validCandidateId ||
    !Array.isArray(preferences) ||
    preferences.length !== 3 ||
    preferences.some((value: unknown) => typeof value !== "string") ||
    new Set(preferences.map((value: string) => value.toLowerCase())).size !== 3 ||
    typeof data.needsGroundFloor !== "boolean" ||
    typeof data.needsScribe !== "boolean"
  ) {
    throw new Error("Invalid application event or allocation preferences.");
  }

  const client = await pool.connect();

  try {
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
      return "duplicate";
    }

    // A candidate must never receive a second seat if a different
    // event ID is delivered for the same application.
    const existing = await client.query(
      "SELECT id FROM allocations WHERE candidate_id = $1",
      [candidateId]
    );

    if ((existing.rowCount ?? 0) > 0) {
      await client.query("COMMIT");
      return "already-allocated";
    }

    let selectedCentre: any = null;
    let selectedRank: number | null = null;
    let selectedSeat: number | null = null;

    // Try district preferences in the order submitted by the candidate.
    for (let index = 0; index < preferences.length; index++) {
      const district = preferences[index];

      const centres = await client.query(
        `SELECT *
         FROM centres
         WHERE LOWER(district_name) = LOWER($1)
           AND active = true
           AND ($2 = false OR ground_floor_available = true)
           AND ($3 = false OR scribe_available = true)
         ORDER BY centre_code
         FOR UPDATE`,
        [district, data.needsGroundFloor, data.needsScribe]
      );

      for (const centre of centres.rows) {
        const seatResult = await client.query(
          `SELECT
             COUNT(*)::INTEGER AS occupied,
             COALESCE(MAX(seat_number), 0)::INTEGER + 1 AS next_seat
           FROM allocations
           WHERE centre_id = $1 AND shift_id = $2`,
          [centre.id, shiftId]
        );

        const occupied = seatResult.rows[0].occupied;

        if (occupied < centre.capacity) {
          selectedCentre = centre;
          selectedRank = index + 1;
          selectedSeat = seatResult.rows[0].next_seat;
          break;
        }
      }

      if (selectedCentre) break;
    }

    if (selectedCentre) {
      await client.query(
        `INSERT INTO allocations (
          id, candidate_id, centre_id, shift_id, seat_number,
          district_preference_rank, status,
          needs_ground_floor, needs_scribe, date_of_birth
        )
        VALUES ($1, $2, $3, $4, $5, $6, 'ALLOCATED', $7, $8, $9)`,
        [
          randomUUID(),
          candidateId,
          selectedCentre.id,
          shiftId,
          selectedSeat,
          selectedRank,
          data.needsGroundFloor,
          data.needsScribe,
          data.dateOfBirth ?? null,
        ]
      );
    } else {
      await client.query(
        `INSERT INTO allocations (
          id, candidate_id, centre_id, shift_id, seat_number,
          district_preference_rank, status,
          needs_ground_floor, needs_scribe, date_of_birth
        )
        VALUES ($1, $2, NULL, $3, NULL, NULL, 'WAITLISTED', $4, $5, $6)`,
        [
          randomUUID(),
          candidateId,
          shiftId,
          data.needsGroundFloor,
          data.needsScribe,
          data.dateOfBirth ?? null,
        ]
      );
    }

    await client.query("COMMIT");

    if (selectedCentre) {
      console.log(
        `Allocated ${candidateId} to ${selectedCentre.centre_code}, seat ${selectedSeat}, preference ${selectedRank}`
      );
      return "allocated";
    }

    console.log(`Candidate ${candidateId} added to allocation waitlist.`);
    return "waitlisted";
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function startAllocationConsumer() {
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

      await channel.assertQueue(allocationQueue, {
        durable: true,
      });

      await channel.bindQueue(
        allocationQueue,
        exchangeName,
        routingKey
      );

      // Process one event at a time to avoid competing seat assignments.
      await channel.prefetch(1);

      console.log(
        `Allocation Service subscribed to ${exchangeName} (${routingKey})`
      );

      await channel.consume(
        allocationQueue,
        async (message: any) => {
          if (!message) return;

          try {
            const event = JSON.parse(message.content.toString());
            const result = await allocateCandidate(event);

            console.log(`Allocation event ${event.eventId}: ${result}`);
            channel.ack(message);
          } catch (error) {
            console.error("Allocation event processing failed:", error);

            // Requeue for retry. A production version should route
            // repeatedly failing messages to a dead-letter queue.
            channel.nack(message, false, true);
          }
        },
        { noAck: false }
      );

      await new Promise<void>((resolve) => {
        connection.once("close", resolve);
      });
    } catch (error) {
      console.error("Allocation consumer error:", error);
    } finally {
      try {
        await connection?.close();
      } catch {
        // Connection may already be closed.
      }
    }

    console.log("Retrying allocation consumer in 3 seconds...");
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "healthy", service: "allocation-service" });
  } catch {
    res.status(503).json({ status: "unhealthy" });
  }
});

app.get("/api/allocations/:candidateId", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         a.candidate_id,
         a.status,
         a.shift_id,
         a.seat_number,
         a.district_preference_rank,
         a.needs_ground_floor,
         a.needs_scribe,
         c.centre_code,
         c.centre_name,
         c.district_name
       FROM allocations a
       LEFT JOIN centres c ON c.id = a.centre_id
       WHERE a.candidate_id = $1`,
      [req.params.candidateId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Allocation not found." });
    }

    return res.json(result.rows[0]);
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Could not retrieve allocation." });
  }
});

app.get("/api/centres", async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         c.centre_code,
         c.centre_name,
         c.district_name,
         c.capacity,
         COUNT(a.id)::INTEGER AS occupied_seats,
         c.capacity - COUNT(a.id)::INTEGER AS available_seats
       FROM centres c
       LEFT JOIN allocations a
         ON a.centre_id = c.id AND a.shift_id = $1
       GROUP BY c.id
       ORDER BY c.district_name, c.centre_code`,
      [shiftId]
    );

    return res.json(result.rows);
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Could not retrieve centres." });
  }
});

initialiseDatabase()
  .then(() => {
    void startAllocationConsumer();

    app.listen(port, () => {
      console.log(`Allocation Service running on http://localhost:${port}`);
    });
  })
  .catch((error) => {
    console.error("Allocation Service startup failed:", error);
    process.exit(1);
  });
