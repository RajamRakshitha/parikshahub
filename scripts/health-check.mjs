const endpoints = [
  ["Candidate Service", "http://localhost:3001/health"],
  ["Payment Service", "http://localhost:3002/health"],
  ["Allocation Service", "http://localhost:3003/health"],
];

let failed = false;

for (const [name, url] of endpoints) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(4000),
    });

    const body = await response.text();

    if (!response.ok) {
      failed = true;
      console.log(`[FAIL] ${name}: HTTP ${response.status} - ${body}`);
    } else {
      console.log(`[OK]   ${name}: ${body}`);
    }
  } catch (error) {
    failed = true;
    console.log(`[FAIL] ${name}: ${error.message}`);
  }
}

if (failed) {
  console.error("\nOne or more services are unavailable.");
  process.exitCode = 1;
} else {
  console.log("\nAll implemented services passed their health checks.");
}
