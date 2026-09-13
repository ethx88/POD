import path from 'node:path';
import { startServer } from './index.mjs';

const instance = await startServer({
  host: '127.0.0.1',
  port: Number(process.env.PORT || 4318),
  dataDir: process.env.POD_STUDIO_DATA_DIR || path.resolve('.pod-studio-data'),
  staticDir: process.env.POD_STUDIO_STATIC_DIR
});

console.log(`POD Studio API ready at http://127.0.0.1:${instance.port}`);

async function shutdown() {
  await instance.close();
  process.exit(0);
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

