import { DynamoStore, MemoryStore, type ActionStore } from '@complao/core';
import { createApp } from './app';
import { loadEnv } from './env';
import { httpResolver, idResolver, type NameResolver } from './names';
import { lambdaResolver } from './names-lambda';

const env = loadEnv();
const stores: Partial<Record<'production' | 'dev', ActionStore>> = {};
const names: Partial<Record<'production' | 'dev', NameResolver>> = {};
names.production = env.userLookupFunction
  ? lambdaResolver(env.userLookupFunction)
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
  stores.production = env.store === 'memory'
    ? new MemoryStore()
    : new DynamoStore({ tableName: env.tableName, endpoint: env.dynamoEndpoint });
  if (env.tableNameDev) {
    stores.dev = env.store === 'memory'
      ? new MemoryStore()
      : new DynamoStore({ tableName: env.tableNameDev, endpoint: env.dynamoEndpoint });
    names.dev = env.userLookupFunctionDev ? lambdaResolver(env.userLookupFunctionDev) : idResolver;
  }
}

const app = createApp(env, stores, names);
app.listen(env.port, () => {
  console.log(`Complao action log API on http://localhost:${env.port}  (store: ${env.store}${env.demo ? ', demo data' : ''}${env.authDisabled ? ', AUTH DISABLED' : ''})`);
});
