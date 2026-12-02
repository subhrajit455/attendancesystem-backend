const { env } = require('../config/env');

/**
 * Build cookie flags compatible with local HTTP dev/test and cross-site HTTPS production.
 */
function getCookieOptions({ httpOnly = true, maxAge } = {}) {
  const isProd = env.NODE_ENV === 'production';
  const options = {
    httpOnly,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
    path: '/',
  };
  if (maxAge !== undefined) {
    options.maxAge = maxAge;
  }
  return options;
}

module.exports = { getCookieOptions };
