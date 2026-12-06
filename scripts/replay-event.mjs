import amqp from "amqplib";

const event = {
  eventId: "25698d9a-e10e-440c-aba2-7f24862954d9",
  eventType: "application.submitted",
  version: 1,
  candidateId: "7aaf37d8-b6a2-4a5f-b014-580b1bb63e1a",
  data: {
    email: "testcandidate002@example.com",
    feeWaiver: false,
    candidateId: "7aaf37d8-b6a2-4a5f-b014-580b1bb63e1a",
    dateOfBirth: "2002-05-15",
    needsScribe: false,
    applicationFee: 500,
    needsGroundFloor: false,
    districtPreferences: ["Hyderabad", "Warangal", "Karimnagar"]
  }
};

const connection = await amqp.connect(
  "amqp://pariksha:local_dev_change_me@localhost:5672"
);

try {
  const channel = await connection.createConfirmChannel();

  await channel.assertExchange("parikshahub.events", "topic", {
    durable: true
  });

  channel.publish(
    "parikshahub.events",
    "application.submitted.v1",
    Buffer.from(JSON.stringify(event)),
    {
      persistent: true,
      contentType: "application/json",
      messageId: event.eventId
    }
  );

  await channel.waitForConfirms();
  console.log("Original event replayed:", event.eventId);

  await channel.close();
} finally {
  await connection.close();
}
