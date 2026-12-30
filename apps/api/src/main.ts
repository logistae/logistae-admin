import { loadEnv } from './env';
import { createPortal } from './portal';

// The standard Node server: laptop, container or any host that runs Node.
const env = loadEnv();
const app = await createPortal(env);
app.listen(env.port, () => {
  console.log(`Complao action log API on http://localhost:${env.port}  (store: ${env.store}${env.demo ? ', demo data' : ''}${env.authDisabled ? ', AUTH DISABLED' : ''})`);
});
