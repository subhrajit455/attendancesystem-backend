const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { env } = require('./env');
const {
  attachInMemoryMongoose,
  detectTcpLoopbackSupport,
} = require('../utils/inMemoryMongoAdapter');

let memoryServer = null;
let inMemoryDb = null;

function resolveCachedMongodBinary() {
  const candidates = [
    process.env.MONGOMS_SYSTEM_BINARY,
    path.resolve(
      __dirname,
      '../../../../younora/node_modules/.cache/mongodb-memory-server/mongod-x64-win32-7.0.24.exe'
    ),
    path.resolve(
      __dirname,
      '../../../node_modules/.cache/mongodb-memory-server/mongod-x64-win32-7.0.24.exe'
    ),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function maskMongoUri(uri = '') {
  return String(uri).replace(/:\/\/([^:@/]+):([^@/]+)@/, '://$1:***@');
}

function isLocalMongoUri(uri = '') {
  return /^mongodb:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(
    String(uri).trim()
  );
}

async function ensureModelIndexes() {
  const modelNames = mongoose.modelNames();
  await Promise.all(
    modelNames.map((name) =>
      mongoose
        .model(name)
        .createIndexes()
        .catch(() => {})
    )
  );
}

async function createEmbeddedMongo() {
  const os = require('os');
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const systemBinary = resolveCachedMongodBinary();
  const dbPath = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-mongod-'));
  const opts = {
    instance: {
      dbPath,
      args: ['--wiredTigerCacheSizeGB', '0.25'],
    },
    ...(systemBinary ? { binary: { systemBinary } } : {}),
  };
  const server = await MongoMemoryServer.create(opts);
  return server;
}

async function connectDB(customUri = null) {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  const targetUri = customUri || env.MONGODB_URI;
  const maskedUri = maskMongoUri(targetUri);
  const canConnectTcp = await detectTcpLoopbackSupport();

  if (canConnectTcp) {
    const selectionTimeoutMs = isLocalMongoUri(targetUri) ? 3000 : 12000;
    try {
      await mongoose.connect(targetUri, {
        serverSelectionTimeoutMS: selectionTimeoutMs,
      });
      console.info(`[DB] Connected to MongoDB at ${maskedUri}`);
      return mongoose.connection;
    } catch (err) {
      if (
        customUri ||
        env.NODE_ENV === 'production' ||
        !env.ALLOW_MEMORY_DB_FALLBACK
      ) {
        throw err;
      }

      console.warn(
        `[DB] Primary MongoDB (${maskedUri}) unreachable (${err.message}). Attempting local fallback...`
      );
      try {
        memoryServer = await createEmbeddedMongo();
        const fallbackUri = memoryServer.getUri('attendance_system');
        await mongoose.connect(fallbackUri);
        console.info(`[DB] Connected to embedded MongoDB at ${fallbackUri}`);
        return mongoose.connection;
      } catch (memErr) {
        console.warn(
          `[DB] Embedded mongod binary failed on this host (${memErr.message}). Falling back to pure-JS in-memory Mongoose adapter.`
        );
        inMemoryDb = attachInMemoryMongoose(
          mongoose.connection,
          'attendance_system'
        );
        await ensureModelIndexes();
        return mongoose.connection;
      }
    }
  }

  if (env.NODE_ENV === 'production' || !env.ALLOW_MEMORY_DB_FALLBACK) {
    throw new Error(
      'TCP socket connections are blocked in this environment and memory DB fallback is disabled.'
    );
  }

  console.warn(
    '[DB] TCP loopback blocked by OS sandbox; using in-process Mongoose collection adapter.'
  );
  inMemoryDb = attachInMemoryMongoose(mongoose.connection, 'attendance_system');
  await ensureModelIndexes();
  return mongoose.connection;
}

async function disconnectDB() {
  if (inMemoryDb) {
    inMemoryDb.clearAll();
    inMemoryDb = null;
    mongoose.connection.readyState = 0;
    return;
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
}

module.exports = {
  connectDB,
  disconnectDB,
  createEmbeddedMongo,
  resolveCachedMongodBinary,
};
