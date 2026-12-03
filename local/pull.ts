/**
 * Runs the real ingest Lambda handler (apps/ingest/src/handler.ts) on a timer, the way
 * EventBridge does in AWS: it reads the real CloudWatch log group with your AWS profile and
 * writes into local DynamoDB. AWS_ENDPOINT_URL_DYNAMODB sends only the DynamoDB calls to the
 * local table; CloudWatch calls still go to AWS.
 *
 * The handler itself decides whether a pull is due, from the pull setting in the portal's
 * Settings page (pause and interval work here too).
 */
const { handler } = await import('../apps/ingest/src/handler');

const EVERY_MS = 30_000;
const context = { getRemainingTimeInMillis: () => 60_000 };

for (;;) {
  try {
    const results = await handler({}, context);
    for (const r of results) {
      console.log(
        r.pulled
          ? `${r.events} events (${r.invalid} invalid, ${r.newSteps} new steps) from ${r.groups.map((g) => g.group).join(', ')}`
          : `skipped: ${r.reason}`,
      );
    }
  } catch (e) {
    // Expired AWS session, missing log group, no permission: say so and keep trying.
    console.error(`failed: ${(e as Error).name}: ${(e as Error).message}`);
  }
  await new Promise((r) => setTimeout(r, EVERY_MS));
}
