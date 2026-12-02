const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { env } = require('../config/env');
const { AppError } = require('./errors');

// Excludes 0, O, 1, I, l to prevent paper handover misreads
const UNAMBIGUOUS_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateTemporaryPassword() {
  const pick = (len) => {
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += UNAMBIGUOUS_ALPHABET[crypto.randomInt(0, UNAMBIGUOUS_ALPHABET.length)];
    }
    return out;
  };
  return `${pick(4)}-${pick(4)}`;
}

async function hashPassword(plainPassword) {
  return bcrypt.hash(String(plainPassword), env.BCRYPT_SALT_ROUNDS);
}

async function verifyPassword(plainPassword, passwordHash) {
  if (!plainPassword || !passwordHash) return false;
  return bcrypt.compare(String(plainPassword), passwordHash);
}

function validateNewPasswordPolicy(newPassword, minLength = 8) {
  if (typeof newPassword !== 'string' || !newPassword.trim()) {
    throw new AppError(
      400,
      'INVALID_PASSWORD',
      'Please enter a valid new password.',
      `Choose a password with at least ${minLength} characters.`
    );
  }
  if (newPassword.length < minLength) {
    throw new AppError(
      400,
      'PASSWORD_TOO_SHORT',
      `New password must be at least ${minLength} characters long.`,
      `Enter a stronger password of ${minLength} or more characters.`
    );
  }
  if (newPassword.length > 128) {
    throw new AppError(
      400,
      'PASSWORD_TOO_LONG',
      'New password must not exceed 128 characters.',
      'Enter a password between 8 and 128 characters.'
    );
  }
}

module.exports = {
  generateTemporaryPassword,
  hashPassword,
  verifyPassword,
  validateNewPasswordPolicy,
};
