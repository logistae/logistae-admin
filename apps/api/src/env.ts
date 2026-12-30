export interface Env {
  port: number;
  store: 'dynamo' | 'memory';
  tableName: string;
  tableNameDev?: string;
  dynamoEndpoint?: string;
  /** Where the tables are. ACTION_LOG_REGION wins, because some hosts set AWS_REGION to their own region. */
  awsRegion?: string;
  demo: boolean;
  authDisabled: boolean;
  adminEmail: string;
  adminPasswordHash: string;
  totpSecret: string;
  sessionSecret: string;
  sessionHours: number;
  userLookupUrl?: string;
  /** Name of the lookup Lambda that reads names from RDS (takes precedence over the URL). */
  userLookupFunction?: string;
  userLookupFunctionDev?: string;
  userLookupToken?: string;
  production: boolean;
  webDist?: string;
}

export function loadEnv(e: NodeJS.ProcessEnv = process.env): Env {
  const production = e.NODE_ENV === 'production';
  const env: Env = {
    port: Number(e.PORT ?? 8787),
    store: e.STORE === 'memory' ? 'memory' : 'dynamo',
    tableName: e.TABLE_NAME ?? 'complao-action-log',
    tableNameDev: e.TABLE_NAME_DEV || undefined,
    dynamoEndpoint: e.DYNAMODB_ENDPOINT || undefined,
    awsRegion: e.ACTION_LOG_REGION || e.AWS_REGION || undefined,
    demo: e.DEMO === '1',
    authDisabled: e.AUTH_DISABLED === '1',
    adminEmail: (e.ADMIN_EMAIL ?? 'admin@complao.com').toLowerCase(),
    adminPasswordHash: (e.ADMIN_PASSWORD_HASH ?? '').replace(/^(['"])(.*)\1$/, '$2'), // some hosts keep a .env file's quotes
    totpSecret: e.ADMIN_TOTP_SECRET ?? '',
    sessionSecret: e.SESSION_SECRET ?? '',
    sessionHours: Number(e.SESSION_HOURS ?? 12),
    userLookupUrl: e.USER_LOOKUP_URL || undefined,
    userLookupFunction: e.USER_LOOKUP_FUNCTION || undefined,
    userLookupFunctionDev: e.USER_LOOKUP_FUNCTION_DEV || undefined,
    userLookupToken: e.USER_LOOKUP_TOKEN || undefined,
    production,
    webDist: e.WEB_DIST || undefined,
  };

  if (env.authDisabled && production) throw new Error('AUTH_DISABLED is not allowed when NODE_ENV=production (R13)');
  if (!env.authDisabled) {
    const missing = [
      !env.adminPasswordHash && 'ADMIN_PASSWORD_HASH',
      !env.totpSecret && 'ADMIN_TOTP_SECRET',
      env.sessionSecret.length < 32 && 'SESSION_SECRET (32+ chars)',
    ].filter(Boolean);
    if (missing.length) throw new Error(`Missing auth settings: ${missing.join(', ')}. Run "npm run setup:admin" to generate them.`);
  }
  return env;
}
