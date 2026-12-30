import { createApp } from './app.js';
import { getDataDir } from './config.js';

const PORT = Number.parseInt(process.env.PORT ?? '3001', 10);
const app = createApp();

app.listen(PORT, '127.0.0.1', () => {
  console.log(`SonorReel server running at http://127.0.0.1:${PORT}`);
  console.log(`Data directory: ${getDataDir()}`);
});
