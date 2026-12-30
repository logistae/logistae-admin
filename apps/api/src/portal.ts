import { DynamoStore, MemoryStore, type ActionStore, type DynamoStoreOptions } from '@complao/core';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { createApp } from './app';
import type { Env } from './env';
import { httpResolver, idResolver, type NameResolver } from './names';
import { lambdaResolver } from './names-lambda';

export interface HostOptions {
  /**
   * How this host signs in to AWS. Leave it out to use the AWS SDK's standard chain, which covers
   * a laptop profile, a container or an instance role. Only a host with a sign-in of its own
   * (see vercel.ts) needs to pass one.
   */
  credentials?: DynamoStoreOptions['credentials'];
}

/** The whole portal as an Express app: stores, name lookup, sign-in and routes. Knows nothing about its host. */
export async function createPortal(env: Env, host: HostOptions = {}) {
  const stores: Partial<Record<'production' | 'dev', ActionStore>> = {};
  const names: Partial<Record<'production' | 'dev', NameResolver>> = {};
  const lookup = (functionName: string) => lambdaResolver(functionName, new LambdaClient({ region: env.awsRegion, credentials: host.credentials }));
  names.production = env.userLookupFunction
    ? lookup(env.userLookupFunction)
    : env.userLookupUrl
      ? httpResolver(env.userLookupUrl, env.userLookupToken)
      : idResolver;

  if (env.demo) {
    const { createDemoRuntime } = await import('./demo/demo');
    const production = new MemoryStore();
    const dev = new MemoryStore();
    const productionDemo = createDemoRuntime('production');
    const devDemo = createDemoRuntime('dev');
    stores.production = production;
    stores.dev = dev;
    names.production = env.userLookupUrl || env.userLookupFunction ? names.production : productionDemo.names;
    names.dev = devDemo.names;
    await Promise.all([productionDemo.start(production), devDemo.start(dev)]);
  } else {
    const open = (tableName: string): ActionStore =>
      env.store === 'memory'
        ? new MemoryStore()
        : new DynamoStore({ tableName, endpoint: env.dynamoEndpoint, region: env.awsRegion, credentials: host.credentials });
    stores.production = open(env.tableName);
    if (env.tableNameDev) {
      stores.dev = open(env.tableNameDev);
      names.dev = env.userLookupFunctionDev ? lookup(env.userLookupFunctionDev) : idResolver;
    }
  }
  return createApp(env, stores, names);
}
