const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { env } = require('./config/env');
const { now } = require('./utils/time');
const staffRoutes = require('./routes/staffRoutes');
const adminRoutes = require('./routes/adminRoutes');
const { AppError } = require('./utils/errors');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const morgan = require('morgan')

const app = express();
app.set('trust proxy', 1);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

const ALLOWED_PAGES_ORIGIN_PATTERN =
  /^https:\/\/([a-z0-9-]+\.)?attendancesystem-frontend-(admin|staff)\.pages\.dev$/i;

function isCorsOriginAllowed(origin) {
  if (!origin || env.NODE_ENV !== 'production') {
    return true;
  }
  const normalized = origin.replace(/\/+$/, '');
  return (
    env.CORS_ORIGINS.includes(normalized) ||
    ALLOWED_PAGES_ORIGIN_PATTERN.test(normalized)
  );
}

const corsOptions = {
  origin(origin, callback) {
    // Allow requests with no origin (mobile apps, curl, supertest) or configured/dev/Pages origins
    if (isCorsOriginAllowed(origin)) {
      return callback(null, true);
    }
    return callback(
      new AppError(
        403,
        'CORS_ORIGIN_FORBIDDEN',
        'Origin not allowed by CORS.',
        'Open the application from the configured Staff or Admin frontend URL.'
      )
    );
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Device-Id',
    'X-Scan-Pass',
  ],
  optionsSuccessStatus: 204,
};

app.use(cors(corsOptions));

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
if(env.NODE_ENV==="development"){
  app.use(morgan("dev"))
}

app.get('/api/health', (_req, res) => {
  res.json({
    success: true,
    status: 'ok',
    serverTime: now(),
  });
});

app.use('/api/staff', staffRoutes);
app.use('/api/admin', adminRoutes);

// Serve built Admin & Staff React frontends in single-server/production mode when dist folders exist
const adminDistDir = path.resolve(__dirname, '../../frontend-admin/dist');
const adminDistIndex = path.join(adminDistDir, 'index.html');
const staffDistDir = path.resolve(__dirname, '../../frontend-staff/dist');
const staffDistIndex = path.join(staffDistDir, 'index.html');

app.use('/admin', express.static(adminDistDir));
app.use(express.static(adminDistDir, { index: false }));
app.use(express.static(staffDistDir));

app.use((req, res, next) => {
  if (
    req.method !== 'GET' ||
    req.path.startsWith('/api') ||
    req.path.startsWith('/assets/')
  ) {
    return next();
  }
  if (
    (req.path === '/admin' || req.path.startsWith('/admin/')) &&
    fs.existsSync(adminDistIndex)
  ) {
    return res.sendFile(adminDistIndex);
  }
  if (
    req.path !== '/admin' &&
    !req.path.startsWith('/admin/') &&
    fs.existsSync(staffDistIndex)
  ) {
    return res.sendFile(staffDistIndex);
  }
  return next();
});

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
