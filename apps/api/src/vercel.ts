/**
 * Runs the portal as a Vercel Function. This file and scripts/build-vercel.mjs are the only
 * Vercel-specific code: delete both to leave Vercel, and run main.ts or the Dockerfile instead.
 *
 * Vercel signs in to AWS with a short-lived token per request, so no AWS key is stored anywhere.
 */
import { awsCredentialsProvider } from '@vercel/oidc-aws-credentials-provider';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnv } from './env';
import { createPortal } from './portal';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function start(): Promise<Handler> {
  const roleArn = process.env.AWS_ROLE_ARN;
  if (!roleArn) throw new Error('AWS_ROLE_ARN is not set');
  // Real data on a public address: always the real store, always behind the sign-in.
  const env = loadEnv({ ...process.env, NODE_ENV: 'production', STORE: 'dynamo', DEMO: '0', AUTH_DISABLED: '0' });
  return createPortal(env, { credentials: awsCredentialsProvider({ roleArn }) });
}

const portal = start().catch((e: Error) => {
  console.error(`The portal can't start: ${e.message}`);
  return null;
});

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await portal;
  if (app) return app(req, res);
  res.statusCode = 503;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ error: 'The portal is not set up yet. Its settings are missing on the host.' }));
}
