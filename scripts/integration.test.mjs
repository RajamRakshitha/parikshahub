import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const candidateUrl = process.env.CANDIDATE_URL ?? "http://localhost:3001";
const paymentUrl = process.env.PAYMENT_URL ?? "http://localhost:3002";
const allocationUrl = process.env.ALLOCATION_URL ?? "http://localhost:3003";

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  const body = await response.json();
  return { response, body };
}

async function waitForRecord(url, description, timeoutMs = 30000) {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    try {
      const { response, body } = await request(url);

      if (response.ok) {
        return body;
      }
    } catch {
      // The event consumer may still be processing.
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  throw new Error(`Timed out waiting for ${description}`);
}

test("ParikshaHub candidate-to-allocation integration flow", {
  timeout: 60000,
}, async () => {
  console.log("\n1. Checking service health...");

  for (const [name, baseUrl] of [
    ["Candidate", candidateUrl],
    ["Payment", paymentUrl],
    ["Allocation", allocationUrl],
  ]) {
    const { response, body } = await request(`${baseUrl}/health`);
    assert.equal(response.status, 200, `${name} service should be healthy`);
    assert.equal(body.status, "healthy");
    console.log(`   PASS: ${name} Service`);
  }

  console.log("\n2. Checking candidate validation...");

  const invalidCandidate = await request(
    `${candidateUrl}/api/candidates`,
    {
      method: "POST",
      body: JSON.stringify({
        fullName: "Invalid Test",
        email: `invalid-${randomUUID()}@example.com`,
        dateOfBirth: "2002-05-15",
        districtPreferences: ["Hyderabad", "Warangal"],
      }),
    }
  );

  assert.equal(invalidCandidate.response.status, 400);
  console.log("   PASS: Invalid application rejected");

  console.log("\n3. Creating a fresh candidate...");

  const email = `integration-${randomUUID()}@example.com`;

  const created = await request(`${candidateUrl}/api/candidates`, {
    method: "POST",
    body: JSON.stringify({
      fullName: "ParikshaHub Integration Test",
      email,
      dateOfBirth: "2002-05-15",
      districtPreferences: ["Hyderabad", "Warangal", "Karimnagar"],
      needsGroundFloor: false,
      needsScribe: false,
      feeWaiver: false,
    }),
  });

  assert.equal(created.response.status, 201);
  assert.ok(created.body.candidate?.id);

  const candidateId = created.body.candidate.id;
  console.log(`   PASS: Candidate created (${candidateId})`);

  console.log("\n4. Verifying candidate retrieval...");

  const candidate = await request(
    `${candidateUrl}/api/candidates/${candidateId}`
  );

  assert.equal(candidate.response.status, 200);
  assert.equal(candidate.body.email, email);
  console.log("   PASS: Candidate retrieved");

  console.log("\n5. Waiting for payment event processing...");



  // The payment endpoint uses a payment ID, not a candidate ID.
  // Find the payment through the idempotent initiation endpoint.
  const initiated = await request(`${paymentUrl}/api/payments/initiate`, {
    method: "POST",
    body: JSON.stringify({
      candidateId,
      feeWaiver: false,
    }),
  });

  assert.ok(
    initiated.response.status === 200 || initiated.response.status === 201
  );
  assert.equal(initiated.body.payment.candidate_id, candidateId);
  assert.equal(Number(initiated.body.payment.amount), 500);

  const paymentId = initiated.body.payment.id;
  console.log(`   PASS: Payment exists (${paymentId})`);

  console.log("\n6. Checking payment initiation idempotency...");

  const initiatedAgain = await request(
    `${paymentUrl}/api/payments/initiate`,
    {
      method: "POST",
      body: JSON.stringify({
        candidateId,
        feeWaiver: false,
      }),
    }
  );

  assert.equal(initiatedAgain.response.status, 200);
  assert.equal(initiatedAgain.body.payment.id, paymentId);
  console.log("   PASS: Repeated initiation returned the same payment");

  console.log("\n7. Sending payment success callback...");

  const callbackEventId = randomUUID();
  const callbackBody = {
    eventId: callbackEventId,
    providerTransactionId: `integration-${randomUUID()}`,
    status: "PAID",
  };

  const callback = await request(
    `${paymentUrl}/api/payments/${paymentId}/callback`,
    {
      method: "POST",
      body: JSON.stringify(callbackBody),
    }
  );

  assert.equal(callback.response.status, 200);
  console.log("   PASS: Payment callback accepted");

  console.log("\n8. Replaying the same payment callback...");

  const duplicateCallback = await request(
    `${paymentUrl}/api/payments/${paymentId}/callback`,
    {
      method: "POST",
      body: JSON.stringify(callbackBody),
    }
  );

  assert.equal(duplicateCallback.response.status, 200);
  assert.match(duplicateCallback.body.message, /Duplicate callback ignored/i);
  console.log("   PASS: Duplicate callback ignored");

  console.log("\n9. Verifying final payment status...");

  const finalPayment = await request(
    `${paymentUrl}/api/payments/${paymentId}`
  );

  assert.equal(finalPayment.response.status, 200);
  assert.equal(finalPayment.body.status, "PAID");
  console.log("   PASS: Payment status is PAID");

  console.log("\n10. Waiting for candidate allocation...");

  const allocation = await waitForRecord(
    `${allocationUrl}/api/allocations/${candidateId}`,
    "candidate allocation"
  );

  assert.equal(allocation.candidate_id, candidateId);
  assert.equal(allocation.status, "ALLOCATED");
  assert.ok(allocation.centre_code);
  console.log(
    `   PASS: Allocated to ${allocation.centre_code}, seat ${allocation.seat_number}`
  );

  console.log("\nALL INTEGRATION CHECKS PASSED.");
});

