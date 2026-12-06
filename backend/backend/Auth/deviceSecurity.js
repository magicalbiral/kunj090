const pg = require('../General/Model');
const crypto = require('crypto');
const config = require('../config');

const MAX_DEVICE_LOGINS = config.MAX_DEVICE_LOGINS || 3;
const DEVICE_LOGIN_WINDOW_HOURS = config.DEVICE_LOGIN_WINDOW_HOURS || 24;

/**
 * Initialize the required database tables if they do not exist.
 */
async function initDeviceSecurityTables() {
  try {
    // device_logins tracks successful logins per device
    await pg.query(`
      CREATE TABLE IF NOT EXISTS device_logins (
        id SERIAL PRIMARY KEY,
        device_id VARCHAR(255) NOT NULL,
        fingerprint VARCHAR(255) NOT NULL,
        username VARCHAR(255) NOT NULL,
        login_time TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        ip_address VARCHAR(45) NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_device_logins_device_id ON device_logins(device_id);
      CREATE INDEX IF NOT EXISTS idx_device_logins_fingerprint ON device_logins(fingerprint);
      CREATE INDEX IF NOT EXISTS idx_device_logins_time ON device_logins(login_time);
    `);

    // captcha_challenges stores captcha answers with UUIDs and expiry
    await pg.query(`
      CREATE TABLE IF NOT EXISTS captcha_challenges (
        id VARCHAR(255) PRIMARY KEY,
        answer VARCHAR(255) NOT NULL,
        expires_at TIMESTAMP WITH TIME ZONE NOT NULL
      );
    `);
    console.log("✅ Device security tables initialized successfully.");
  } catch (error) {
    console.error("❌ Error initializing device security tables:", error.message);
  }
}

// Automatically initialize tables when script loads
initDeviceSecurityTables();

/**
 * Generates an SVG string representation of alphanumeric CAPTCHA text.
 * @param {string} text 
 * @returns {string} SVG xml
 */
function generateSvgCaptcha(text) {
  const width = 150;
  const height = 50;
  
  // Generate random lines for noise
  let noiseLines = '';
  for (let i = 0; i < 5; i++) {
    const x1 = Math.floor(Math.random() * width);
    const y1 = Math.floor(Math.random() * height);
    const x2 = Math.floor(Math.random() * width);
    const y2 = Math.floor(Math.random() * height);
    noiseLines += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#888" stroke-width="1.5" opacity="0.5" />`;
  }

  // Generate text characters with random rotation and positioning
  let textElements = '';
  const letters = text.split('');
  const startX = 15;
  const stepX = (width - 30) / letters.length;
  
  for (let i = 0; i < letters.length; i++) {
    const char = letters[i];
    const x = startX + i * stepX + (Math.random() * 6 - 3);
    const y = height / 2 + 10 + (Math.random() * 8 - 4);
    const angle = (Math.random() * 40 - 20); // -20 to 20 degrees
    const fontSizes = [24, 26, 28, 30];
    const fontSize = fontSizes[Math.floor(Math.random() * fontSizes.length)];
    const colors = ['#ff5252', '#3f51b5', '#4caf50', '#ffeb3b', '#00bcd4', '#e91e63'];
    const color = colors[Math.floor(Math.random() * colors.length)];
    
    textElements += `<text x="${x}" y="${y}" fill="${color}" font-size="${fontSize}" font-family="monospace" font-weight="bold" transform="rotate(${angle} ${x} ${y})">${char}</text>`;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="background-color: #012b27; border: 1px solid #075A51; border-radius: 6px;">
    ${noiseLines}
    ${textElements}
  </svg>`;

  return svg;
}

/**
 * Creates a new CAPTCHA challenge, stores it in the database, and returns the SVG image + token.
 */
async function generateCaptchaChallenge() {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
  let answer = '';
  for (let i = 0; i < 5; i++) {
    answer += chars.charAt(Math.floor(Math.random() * chars.length));
  }

  const id = crypto.randomBytes(16).toString('hex');
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes validity

  await pg.query(
    'INSERT INTO captcha_challenges (id, answer, expires_at) VALUES ($1, $2, $3)',
    [id, answer.toLowerCase(), expiresAt]
  );

  const svg = generateSvgCaptcha(answer);
  const base64Svg = Buffer.from(svg).toString('base64');
  const captchaImage = `data:image/svg+xml;base64,${base64Svg}`;

  return {
    captcha_token: id,
    captcha_image: captchaImage
  };
}

/**
 * Validates a CAPTCHA response. Single-use: challenge is deleted after verification attempt.
 */
async function verifyCaptchaChallenge(token, answer) {
  if (!token || !answer) {
    return false;
  }

  try {
    const res = await pg.query(
      'SELECT answer, expires_at FROM captcha_challenges WHERE id = $1',
      [token]
    );

    if (res.rows.length === 0) {
      return false;
    }

    const challenge = res.rows[0];
    
    // Single-use: delete it immediately to prevent replay attacks
    await pg.query('DELETE FROM captcha_challenges WHERE id = $1', [token]);

    // Check expiry
    if (new Date() > new Date(challenge.expires_at)) {
      return false;
    }

    return challenge.answer === answer.trim().toLowerCase();
  } catch (error) {
    console.error("❌ Error verifying captcha challenge:", error);
    return false;
  }
}

/**
 * Checks if the device threshold has been exceeded and requires CAPTCHA verification.
 */
async function checkDeviceLoginStatus(deviceId, fingerprint, username) {
  // If neither deviceId nor fingerprint is provided, skip check
  if (!deviceId && !fingerprint) {
    return { verification_required: false };
  }

  try {
    // Count distinct usernames that logged in successfully from this device/browser
    const res = await pg.query(
      `SELECT DISTINCT username 
       FROM device_logins 
       WHERE (
         (device_id != '' AND device_id = $1) 
         OR (fingerprint != '' AND fingerprint = $2)
       ) 
       AND login_time > NOW() - ($3 || ' Hour')::INTERVAL`,
      [deviceId || '', fingerprint || '', DEVICE_LOGIN_WINDOW_HOURS]
    );

    const loggedInUsers = res.rows.map(r => r.username);
    const distinctUsersCount = loggedInUsers.length;

    // Check threshold conditions
    if (distinctUsersCount >= MAX_DEVICE_LOGINS) {
      // If the attempting user is not in the set of users who successfully logged in
      if (!loggedInUsers.includes(username)) {
        return {
          verification_required: true,
          message: "Additional verification required."
        };
      }
      
      // If the limit is strictly exceeded (e.g. > MAX_DEVICE_LOGINS), require it for everyone on this device
      if (distinctUsersCount > MAX_DEVICE_LOGINS) {
        return {
          verification_required: true,
          message: "Additional verification required."
        };
      }
    }

    return { verification_required: false };
  } catch (error) {
    console.error("❌ Error checking device login status:", error);
    return { verification_required: false }; // fail-safe: allow logins if check errors
  }
}

/**
 * Records a successful login and cleans up expired data.
 */
async function recordSuccessfulLogin(deviceId, fingerprint, username, ipAddress) {
  if (!deviceId && !fingerprint) {
    return;
  }

  try {
    // Record login
    await pg.query(
      `INSERT INTO device_logins (device_id, fingerprint, username, ip_address) 
       VALUES ($1, $2, $3, $4)`,
      [deviceId || '', fingerprint || '', username, ipAddress || '']
    );

    // Prune old logs & captchas to keep DB tidy
    await pg.query(
      `DELETE FROM device_logins WHERE login_time < NOW() - ($1 || ' Hour')::INTERVAL`,
      [DEVICE_LOGIN_WINDOW_HOURS]
    );
    await pg.query(
      `DELETE FROM captcha_challenges WHERE expires_at < NOW()`
    );
  } catch (error) {
    console.error("❌ Error recording login history:", error);
  }
}

module.exports = {
  generateCaptchaChallenge,
  verifyCaptchaChallenge,
  checkDeviceLoginStatus,
  recordSuccessfulLogin
};
