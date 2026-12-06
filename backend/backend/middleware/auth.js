const jwt = require("jsonwebtoken");
const md5 = require("md5");
const pg = require("../General/Model");

const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({ message: "No token provided" });
    }

    const token = authHeader.split(" ")[1]; // Bearer token

    if (!token) {
      return res.status(401).json({ message: "Invalid token format" });
    }

    const decoded = jwt.verify(token, process.env.JWT_ACCESS_TOKEN);

    // Verify if the token matches the active session token in the database
    const userRes = await pg.query("SELECT token FROM users WHERE id = $1", [decoded.id]);
    
    if (userRes.rows.length === 0) {
      return res.status(401).json({ message: "User not found" });
    }

    const dbToken = userRes.rows[0].token;
    
    // If the token in DB doesn't match the request token's MD5 hash, user logged in elsewhere
    if (dbToken !== md5(token)) {
      return res.status(401).json({ message: "Session expired. You logged in on another device." });
    }

    req.user = decoded; // attach user info to request
    next();

  } catch (error) {
    console.error("Token verification error:", error.message || error);
    return res.status(401).json({ message: "Unauthorized" });
  }
};

module.exports = verifyToken;