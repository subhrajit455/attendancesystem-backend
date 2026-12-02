class AppError extends Error {
  constructor(statusCode, code, message, nextStep = '', details = null) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.nextStep =
      nextStep || 'Please try again or contact the entrance administrator.';
    this.details = details;
  }
}

function asyncHandler(fn) {
  return function wrappedHandler(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = { AppError, asyncHandler };
