const { now } = require('../utils/time');

function notFoundHandler(req, res) {
  res.status(404).json({
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: `Endpoint ${req.method} ${req.originalUrl} not found.`,
      nextStep: 'Check the URL or return to the home screen.',
    },
    serverTime: now(),
  });
}

function errorHandler(err, _req, res, _next) {
  if (err && err.name === 'AppError') {
    return res.status(err.statusCode || 400).json({
      success: false,
      error: {
        code: err.code || 'ERROR',
        message: err.message,
        nextStep: err.nextStep || 'Please try again.',
        details: err.details || null,
      },
      serverTime: now(),
    });
  }

  if (err && err.name === 'ValidationError') {
    return res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: err.message,
        nextStep: 'Review the entered fields and try again.',
      },
      serverTime: now(),
    });
  }

  if (err && err.code === 11000) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'DUPLICATE_RECORD',
        message: 'A record with the same unique identifier already exists.',
        nextStep: 'Check for existing records before submitting again.',
      },
      serverTime: now(),
    });
  }

  console.error('[UnhandledError]', err);
  return res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Something went wrong on the server. Nothing was saved.',
      nextStep: 'Please try again or inform the administrator.',
    },
    serverTime: now(),
  });
}

module.exports = {
  notFoundHandler,
  errorHandler,
};
