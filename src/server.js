const http = require('http');
const app = require('./app');
const { env } = require('./config/env');
const { connectDB, disconnectDB } = require('./config/db');
const { ensureSeedAdminAndSettings } = require('./seed/seedDefaultAdmin');
const { startNightlyCron, stopNightlyCron } = require('./jobs/nightlyCron');

let server = null;

async function startServer() {
  await connectDB();
  await ensureSeedAdminAndSettings();
  startNightlyCron();

  server = http.createServer(app);
  await new Promise((resolve) => {
    server.listen(env.PORT, '0.0.0.0', () => {
      console.log(
        `[AttendanceServer] Listening on http://0.0.0.0:${env.PORT} (${env.NODE_ENV})`
      );
      resolve();
    });
  });
  return server;
}

async function shutdownServer() {
  stopNightlyCron();
  if (server) {
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
  await disconnectDB();
}

process.on('SIGINT', async () => {
  await shutdownServer();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await shutdownServer();
  process.exit(0);
});

if (require.main === module) {
  startServer().catch((err) => {
    console.error('[AttendanceServer] Startup error:', err);
    process.exit(1);
  });
}

module.exports = { startServer, shutdownServer };
