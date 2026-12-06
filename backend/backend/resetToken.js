const crypto = require('crypto');

/**
 * Generate a secure reset token
 * @returns {string} - Reset token
 */
const generateResetToken = () => {
  return crypto.randomBytes(32).toString('hex');
};

/**
 * Calculate token expiry time (1 hour from now)
 * @returns {Date} - Expiry date
 */
const getTokenExpiry = () => {
  const expiry = new Date();
  expiry.setHours(expiry.getHours() + 1);
  return expiry;
};

/**
 * Validate if token is expired
 * @param {Date} expiryDate - Token expiry date
 * @returns {boolean} - True if expired
 */
const isTokenExpired = (expiryDate) => {
  return new Date() > new Date(expiryDate);
};

module.exports = {
  generateResetToken,
  getTokenExpiry,
  isTokenExpired,
};