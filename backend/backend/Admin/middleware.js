const md5 = require('md5');
const pg = require('../General/Model'); // Import your database model
const jwt = require('jsonwebtoken');


const authenticateAdmin = async (req, res, next) => {
  try {
    const token = req.headers.authorization;

    if (!token) {
      return res.status(401).json({ message: 'Access denied. No token provided.' });
    }

    // Verify JWT token
    const decoded = jwt.verify(token, "98@@hhjkfsna$pebetJwtAccesstoken");

    // Check if token exists in the database and account is active
    const hashedToken = md5(token);
    const admin = await pg.query('SELECT * FROM admin WHERE token = $1 AND is_active = TRUE', [hashedToken]);

    if (admin.rows.length === 0) {
      return res.status(401).json({ message: 'Invalid or expired token.' });
    }

    req.admin = admin.rows[0]; // Attach admin data to request object
    next(); // Proceed to the next middleware
  } catch (error) {
    console.error('JWT Authentication Error:', error);
    return res.status(401).json({ message: 'Invalid or expired token.' });
  }
};

const requireMainAdmin = (req, res, next) => {
  if (!req.admin || req.admin.role !== 'admin') {
    return res.status(403).json({
      status: false,
      message: 'Access denied. Main Admin privileges required.',
    });
  }
  return next();
};

module.exports = authenticateAdmin;
module.exports.requireMainAdmin = requireMainAdmin;
