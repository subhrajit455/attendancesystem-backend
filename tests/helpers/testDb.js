const net = require('net');
const supertest = require('supertest');
const mongoose = require('mongoose');
const { createEmbeddedMongo } = require('../../src/config/db');
const {
  attachInMemoryMongoose,
  createPipeRequester,
} = require('./inProcessMongoFallback');
const Attendance = require('../../src/models/Attendance');
const Staff = require('../../src/models/Staff');
const QrToken = require('../../src/models/QrToken');
const ScanPass = require('../../src/models/ScanPass');
const Admin = require('../../src/models/Admin');
const AuditLog = require('../../src/models/AuditLog');
const Settings = require('../../src/models/Settings');

let mongod = null;
let memDb = null;
let tcpLoopbackBlocked = false;

async function detectTcpLoopbackSupport() {
  return new Promise((resolve) => {
    const srv = net.createServer((c) => c.end());
    srv.on('error', () => resolve(false));
    srv.listen(0, '127.0.0.1', () => {
      const client = net.connect(srv.address().port, '127.0.0.1', () => {
        client.destroy();
        srv.close(() => resolve(true));
      });
      client.on('error', () => {
        srv.close(() => resolve(false));
      });
    });
  });
}

async function initAllModels() {
  await Promise.all([
    Admin.createIndexes(),
    Staff.createIndexes(),
    QrToken.createIndexes(),
    ScanPass.createIndexes(),
    Attendance.createIndexes(),
    AuditLog.createIndexes(),
    Settings.createIndexes(),
  ]);
}

async function startTestDb() {
  const canConnectTcp = await detectTcpLoopbackSupport();

  if (canConnectTcp) {
    tcpLoopbackBlocked = false;
    try {
      mongod = await createEmbeddedMongo();
      const uri = mongod.getUri('attendance_test');
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      await mongoose.connect(uri);
      await initAllModels();
      return uri;
    } catch {
      // Embedded mongod binary failed (e.g. Windows fassert); use pure-JS in-memory Mongoose while keeping real HTTP supertest
      memDb = attachInMemoryMongoose(mongoose.connection);
      await initAllModels();
      return 'inmemory://attendance_test';
    }
  }

  // Fallback for Windows AppContainer sandboxes that block 127.0.0.1 WSAConnect with EACCES
  tcpLoopbackBlocked = true;
  memDb = attachInMemoryMongoose(mongoose.connection);
  await initAllModels();
  return 'inmemory://attendance_test';
}

async function clearTestDb() {
  if (memDb) {
    memDb.clearAll();
    return;
  }
  if (mongoose.connection.readyState === 1) {
    const collections = mongoose.connection.collections;
    for (const key of Object.keys(collections)) {
      await collections[key].deleteMany({});
    }
  }
}

async function stopTestDb() {
  if (memDb) {
    memDb.clearAll();
    memDb = null;
    mongoose.connection.readyState = 0;
    return;
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (mongod) {
    await mongod.stop();
    mongod = null;
  }
}

function apiRequest(app) {
  if (tcpLoopbackBlocked) {
    return createPipeRequester(app);
  }
  return supertest(app);
}

module.exports = {
  startTestDb,
  clearTestDb,
  stopTestDb,
  apiRequest,
};
