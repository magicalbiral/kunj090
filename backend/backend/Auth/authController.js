const md5 = require('md5');
const pg = require('../General/Model'); // Import your database model
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const _ = require("lodash");
const { WALLET, BALANCE } = require('../config');
const H = require("../General/Helper");

const { generateResetToken, getTokenExpiry, isTokenExpired } = require('../resetToken');
const { sendResetEmail, sendOtpEmail } = require('../Email');
const { SendOtpLess } = require('../helpers/SendOtpLess');
const { VerifyOtpLess } = require('../helpers/VerifyOtpLess');
const {
  checkDeviceLoginStatus,
  verifyCaptchaChallenge,
  recordSuccessfulLogin,
  generateCaptchaChallenge
} = require('./deviceSecurity');
const { getClientIp, saveUserIpAndGeo } = require('../helpers/ipGeo');

let avatarUrl = (process.env.APP_BASE_URL || "https://api.kunj090.bet") + "/uploads/";

let emailOtpTableEnsured = false;
async function ensureEmailOtpTable() {
  if (emailOtpTableEnsured) return;
  await pg.query(`
    CREATE TABLE IF NOT EXISTS email_otps (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) NOT NULL,
      otp VARCHAR(10) NOT NULL,
      purpose VARCHAR(50) NOT NULL,
      expires_at TIMESTAMP NOT NULL,
      used BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  emailOtpTableEnsured = true;
}

/**
 * Handles admin login.
 * 
 * 
 */

async function generateReferralCode(name) {
  let result = name.substring(0, 3); // Use first 3 letters of the name
  const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const charactersLength = characters.length;

  for (let i = 0; i < 5; i++) {
    result += characters.charAt(Math.floor(Math.random() * charactersLength));
  }

  // Ensure referral code is unique
  let isUnique = false;
  while (!isUnique) {
    const referralCheck = await pg.query('SELECT 1 FROM users WHERE referalcode = $1', [result]);
    if (referralCheck.rowCount === 0) {
      isUnique = true;  // Code is unique
    } else {
      // If not unique, generate a new random part
      result = name.substring(0, 3);
      for (let i = 0; i < 5; i++) {
        result += characters.charAt(Math.floor(Math.random() * charactersLength));
      }
    }
  }
  return result;
}

function generateUniqueNumberCodeByDigit(digit) {
  const timestamp = new Date().getTime().toString();
  const randomNum = _.random(1e12).toString();
  const combined = timestamp + randomNum;
  return _.padStart(combined.slice(-digit), digit, "0");
}


exports.userLogin = async (req, res) => {
  try {
    const { email, password, deviceId, fingerprint, captchaToken, captchaAnswer } = req.body;

    // Validate input fields
    if (!email || !password) {
      return res.status(400).json({ message: 'Email/Username/Phone and password are required.' });
    }

    // Cookie fallback helper
    const getCookie = (name) => {
      const cookieHeader = req.headers.cookie;
      if (!cookieHeader) return null;
      const cookies = cookieHeader.split(';').reduce((acc, c) => {
        const [key, ...val] = c.trim().split('=');
        acc[key] = val.join('=');
        return acc;
      }, {});
      return cookies[name] || null;
    };
    const finalDeviceId = deviceId || getCookie('device_id');

    // Query the users table for the given identifier (email, username, or phone number)
    const user = await pg.query(
      'SELECT * FROM users WHERE email = $1 OR name = $1 OR phone = $1',
      [email]  // 'email' parameter now works as a flexible identifier
    );

    const userData = user.rows[0];
    const usernameToCheck = userData ? userData.name : email;

    // Check device login rate limits
    const checkResult = await checkDeviceLoginStatus(finalDeviceId, fingerprint, usernameToCheck);
    if (checkResult.verification_required) {
      if (!captchaToken || !captchaAnswer) {
        return res.status(200).json({
          status: false,
          verification_required: true,
          message: "Additional verification required."
        });
      }

      const isCaptchaValid = await verifyCaptchaChallenge(captchaToken, captchaAnswer);
      if (!isCaptchaValid) {
        return res.status(200).json({
          status: false,
          verification_required: true,
          message: "Additional verification required."
        });
      }
    }

    // Check if user exists
    if (user.rows.length === 0) {
      return res.status(401).json({ message: 'Invalid credentials or password.' });
    }

    if (userData?.is_blocked) {
      return res.status(403).json({
        message: `Your account has been blocked. Reason: ${userData?.block_reason || "Contact support."}`,
      });
    }
    // Compare provided password with stored hashed password
    const isPasswordValid = await bcrypt.compare(password, userData.password);
    if (!isPasswordValid) {
      return res.status(401).json({ message: 'Invalid credentials or password.' });
    }

    // Generate JWT token
    const timeNow = Date.now();
    const accessToken = jwt.sign(
      {
        id: userData.id,
        email: userData.email,
        username: userData.username,
        timeNow: timeNow,
      },
      process.env.JWT_ACCESS_TOKEN,
      { expiresIn: '1d' }
    );

    // Update the token in the database
    await pg.query(
      'UPDATE users SET token = $1 WHERE id = $2',
      [md5(accessToken), userData.id]
    );

    // Record successful login & capture IP + geolocation
    const ipAddress = getClientIp(req);
    await recordSuccessfulLogin(finalDeviceId, fingerprint, userData.name, ipAddress);
    saveUserIpAndGeo(userData.id, ipAddress);

    // Set secure cookie for device ID if present
    if (finalDeviceId) {
      res.cookie('device_id', finalDeviceId, {
        maxAge: 365 * 24 * 60 * 60 * 1000, // 1 year
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax'
      });
    }

    // Return the token and success response
    return res.status(200).json({
      message: 'Login Successfully!',
      status: true,
      token: accessToken,
      data: {
        status: true,
        uid: userData.id,
        token: accessToken,
        name: userData.name,
        email: userData.email,
        username: userData.username,
        phone_no: userData.phone_no,
        credit: userData.balance,
        friends: userData.friends,
        avatar: userData.avatar,
      },
      value: md5(accessToken),
    });
  } catch (error) {
    console.error('Error during user login:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

/**
 * Creates a new admin user.
 */

exports.userRegister = async (req, res) => {
  try {
    let { phone, username, password, email, refree } = req.body;

    // --------------------
    // 1️⃣ BASIC VALIDATION (Phone & Password mandatory, Email optional)
    // --------------------
    if (!phone || !String(phone).trim()) {
      return res.status(400).json({
        status: false,
        message: "Phone number is required",
      });
    }
    phone = String(phone).trim();

    if (!password) {
      return res.status(400).json({
        status: false,
        message: "Password is required",
      });
    }

    const hasProvidedEmail = Boolean(email && String(email).trim());
    if (hasProvidedEmail) {
      email = String(email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({
          status: false,
          message: "Please enter a valid email address",
        });
      }
    } else {
      email = `Member${generateUniqueNumberCodeByDigit(8)}@noemail.local`;
    }

    if (!username) username = "Member" + generateUniqueNumberCodeByDigit(5);
    if (!refree) refree = "MemfLQdz"; // Default referral code if not provided

    // --------------------
    // 2️⃣ DUPLICATE CHECKS
    // --------------------
    if (hasProvidedEmail) {
      const emailCheck = await pg.query(
        "SELECT id FROM users WHERE LOWER(email) = LOWER($1)",
        [email]
      );
      if (emailCheck.rows.length) {
        return res.status(409).json({
          status: false,
          message: "Email already taken",
        });
      }
    }

    const usernameCheck = await pg.query(
      "SELECT id FROM users WHERE name = $1",
      [username]
    );
    if (usernameCheck.rows.length) {
      return res.status(409).json({
        status: false,
        message: "Username already taken",
      });
    }

    const phoneCheck = await pg.query(
      "SELECT id FROM users WHERE phone = $1",
      [phone]
    );
    if (phoneCheck.rows.length) {
      return res.status(409).json({
        status: false,
        message: "Phone already taken",
      });
    }

    // --------------------
    // 4️⃣ PASSWORD HASH
    // --------------------
    const hash = await bcrypt.hash(password, 10);

    const uid = Number(H.randomIntger(8));
    const avatar = avatarUrl + "avatar.png";
    const friends = "Support,";
    const wallet = JSON.stringify(WALLET);
    const profit = JSON.stringify(BALANCE);

    // --------------------
    // 5️⃣ REFERRAL + BONUS
    // --------------------
    const referalCode = await generateReferralCode(username);
    const referralLink = `${process.env.FRONTEND_URL || "https://kunj090.bet"}/referal/${referalCode}`;

    const bonusRes = await pg.query(
      "SELECT invitee_amount, aff_amount FROM payment_settings WHERE id = 3"
    );

    const signupBonus = Number(bonusRes.rows[0]?.invitee_amount || 0);
    const affiliateBonus = Number(bonusRes.rows[0]?.aff_amount || 0);

    let referrerId = null;
    if (refree) {
      const refUser = await pg.query(
        "SELECT id FROM users WHERE referalcode = $1",
        [refree]
      );

      if (refUser.rows.length) {
        referrerId = refUser.rows[0].id;
      }
    }

    // --------------------
    // 6️⃣ TRANSACTION START
    // --------------------
    await pg.query("BEGIN");

    await pg.query(
      `
      INSERT INTO users
      (id, name, email, password, password2, avatar, friends, wallet,
       profit_low, profit_high, profit, referalcode, refree,
       referral_link, total_signup_bonus_amount, phone, referred_by)
      VALUES
      ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, $17)
      `,
      [
        uid,
        username,
        email,
        hash,
        password,
        avatar,
        friends,
        wallet,
        profit,
        profit,
        profit,
        referalCode,
        refree ?? "MemfLQdz",
        referralLink,
        signupBonus,
        phone,
        referrerId
      ]
    );

    const { rows: check_code } = await pg.query(
      "SELECT id FROM users WHERE refree = $1",
      [refree ?? "MemfLQdz"]
    );

    if (check_code.length > 0) {
      const levels = [2, 5, 8, 11, 14, 17]; // max 6 levels
      let user_level = 0;

      for (let i = 0; i < levels.length; i++) {
        if (check_code.length < levels[i]) {
          break;
        }
        user_level = i + 1;
      }

      // Ensure max level = 6
      user_level = Math.min(user_level, 6);

      console.log("user_level", user_level)

      await pg.query(
        "UPDATE users SET user_level = $1 WHERE referalcode = $2",
        [user_level, refree ?? "MemfLQdz"]
      );
    }


    // ✅ Signup bonus credit
    await pg.query(
      "INSERT INTO credits(uid, inr) VALUES($1, $2)",
      [uid, signupBonus]
    );

    await pg.query(
      `
        INSERT INTO bonus_history (
          uid,
          bonus_type,
          source,
          reference_id,
          bonus_percent,
          bonus_amount
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        `,
      [
        uid,
        "signup",
        "system",
        uid,
        signupBonus,
        signupBonus
      ]
    );

    // ✅ Default house limit
    await pg.query(
      "INSERT INTO house(uid, max) VALUES($1, $2)",
      [uid, 2]
    );

    // ✅ Referral reward logic
    if (refree) {
      const refUser = await pg.query(
        "SELECT id, name FROM users WHERE referalcode = $1",
        [refree]
      );

      if (refUser.rows.length) {
        const owner = refUser.rows[0];

        // Team entry
        await pg.query(
          `INSERT INTO team
          (ownername, membername, "referalCode", "createdAt", "updatedAt")
          VALUES ($1, $2, $3, NOW(), NOW())`,
          [owner.name, username, refree]
        );

        // Rewards entry
        await pg.query(
          `INSERT INTO rewards
          (ownername, membername, "referalCode", amount, coin, "createdAt", "updatedAt")
          VALUES ($1, $2, $3, $4, 'inr', NOW(), NOW())`,
          [owner.name, username, refree, affiliateBonus]
        );

        // Credit referrer
        await pg.query(
          "UPDATE credits SET inr = inr + $1 WHERE uid = $2",
          [affiliateBonus, owner.id]
        );

        await pg.query(
          `
        INSERT INTO bonus_history (
          uid,
          bonus_type,
          source,
          reference_id,
          bonus_percent,
          bonus_amount
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        `,
          [
            owner.id,
            "signup_referral",
            "system",
            uid,
            affiliateBonus,
            affiliateBonus
          ]
        );

        await pg.query(
          `
          UPDATE users
          SET total_referral_reward = COALESCE(total_referral_reward, 0) + $1
          WHERE id = $2
          `,
          [Number(affiliateBonus), owner.id]
        );

      }
    }


    const adminRes = await pg.query(
      "SELECT * FROM users WHERE id = $1",
      [uid]
    );
    const adminData = adminRes.rows[0];

    // --------------------
    // 9️⃣ COMMIT
    // --------------------
    await pg.query("COMMIT");

    // Capture signup IP + geolocation asynchronously
    const signupIp = getClientIp(req);
    saveUserIpAndGeo(uid, signupIp);

    // Generate JWT token
    const timeNow = Date.now();
    const accessToken = jwt.sign(
      {
        id: adminData.id, email: adminData.email,
        timeNow: timeNow,
      },
      process.env.JWT_ACCESS_TOKEN,
      { expiresIn: '1d' }
    );

    // Update the token in the database
    await pg.query(
      'UPDATE users SET token = $1 WHERE email = $2',
      [md5(accessToken), email]
    );



    // --------------------
    // 🔟 RESPONSE (LIKE LOGIN)
    // --------------------
    return res.status(200).json({
      message: 'Registration Successfully!',
      status: true,
      token: accessToken,
      data: {
        status: true,
        uid: adminData.id,
        token: accessToken,
        name: adminData.name,
        email: adminData.email,
        credit: adminData.balance,
        friends: adminData.friends,
        avatar: adminData.avatar,
      },
      value: md5(accessToken),
    });

  } catch (err) {
    console.error("REGISTER ERROR:", err);
    await pg.query("ROLLBACK");

    return res.status(500).json({
      status: false,
      message: "Internal server error",
    });
  }
};


exports.requestPasswordReset = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        status: false,
        message: 'Email is required'
      });
    }

    // Check if user exists
    const user = await pg.query(
      'SELECT id, name, email FROM users WHERE email = $1',
      [email]
    );

    if (user.rows.length === 0) {
      // For security, don't reveal that email doesn't exist
      return res.status(200).json({
        status: true,
        message: 'If your email is registered, you will receive a password reset link'
      });
    }

    const userData = user.rows[0];

    // Generate reset token
    const resetToken = generateResetToken();
    const tokenExpiry = getTokenExpiry();

    // Store token in database
    await pg.query(
      'UPDATE users SET reset_token = $1, reset_token_expiry = $2 WHERE id = $3',
      [resetToken, tokenExpiry, userData.id]
    );

    // Create reset link
    const resetLink = `${process.env.FRONTEND_URL || 'https://kunj090.bet'}/reset-password?token=${resetToken}&email=${encodeURIComponent(email)}`;

    console.log(resetLink)

    // Send email
    await sendResetEmail(email, resetLink);

    return res.status(200).json({
      status: true,
      message: 'If your email is registered, you will receive a password reset link'
    });

  } catch (error) {
    console.error('Error in password reset request:', error);
    return res.status(500).json({
      status: false,
      message: 'Internal server error'
    });
  }
};

/**
 * Verify reset token and reset password
 */
exports.resetPassword = async (req, res) => {
  try {
    const { token, email, newPassword } = req.body;

    // Validate inputs
    if (!token || !email || !newPassword) {
      return res.status(400).json({
        status: false,
        message: 'Token, email, and new password are required'
      });
    }

    // Check password strength (optional)
    if (newPassword.length < 6) {
      return res.status(400).json({
        status: false,
        message: 'Password must be at least 6 characters long'
      });
    }

    // Find user with valid token
    const user = await pg.query(
      'SELECT id, reset_token_expiry FROM users WHERE email = $1 AND reset_token = $2',
      [email, token]
    );

    if (user.rows.length === 0) {
      return res.status(400).json({
        status: false,
        message: 'Invalid or expired reset token'
      });
    }

    const userData = user.rows[0];

    // Check if token is expired
    if (isTokenExpired(userData.reset_token_expiry)) {
      return res.status(400).json({
        status: false,
        message: 'Reset token has expired. Please request a new one.'
      });
    }

    // Hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // Update password and clear reset token
    await pg.query(
      'UPDATE users SET password = $1, reset_token = NULL, reset_token_expiry = NULL, token = NULL WHERE id = $2',
      [hashedPassword, userData.id]
    );

    // Optional: Send confirmation email
    // await sendPasswordChangedConfirmation(email);

    return res.status(200).json({
      status: true,
      message: 'Password has been reset successfully. You can now login with your new password.'
    });

  } catch (error) {
    console.error('Error resetting password:', error);
    return res.status(500).json({
      status: false,
      message: 'Internal server error'
    });
  }
};

/**
 * Send 6-digit Email OTP for registration or forgot-password
 */
exports.sendEmailOtp = async (req, res) => {
  try {
    const { email, purpose = "register" } = req.body;
    if (!email || !String(email).trim()) {
      return res.status(400).json({ status: false, message: "Email is required." });
    }

    const trimmedEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      return res.status(400).json({ status: false, message: "Please enter a valid email address." });
    }

    const normalizedPurpose = purpose === "forgot_password" ? "forgot_password" : "register";

    const existingUser = await pg.query(
      "SELECT id FROM users WHERE LOWER(email) = LOWER($1)",
      [trimmedEmail]
    );

    if (normalizedPurpose === "register" && existingUser.rows.length > 0) {
      return res.status(409).json({ status: false, message: "Email is already registered." });
    }

    if (normalizedPurpose === "forgot_password" && existingUser.rows.length === 0) {
      return res.status(404).json({ status: false, message: "No account found with this email." });
    }

    await ensureEmailOtpTable();

    const otp = String(Math.floor(100000 + Math.random() * 900000));

    await pg.query(
      `UPDATE email_otps SET used = TRUE
       WHERE LOWER(email) = LOWER($1) AND purpose = $2 AND used = FALSE`,
      [trimmedEmail, normalizedPurpose]
    );

    await pg.query(
      `INSERT INTO email_otps (email, otp, purpose, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '10 minutes')`,
      [trimmedEmail, otp, normalizedPurpose]
    );

    await sendOtpEmail(trimmedEmail, otp, normalizedPurpose);

    return res.status(200).json({
      status: true,
      success: true,
      message: "OTP sent to your email. Please check your inbox.",
    });
  } catch (error) {
    console.error("Error sending email OTP:", error);
    return res.status(500).json({
      status: false,
      message: "Failed to send OTP email. Please check email configuration.",
    });
  }
};

/**
 * Send SMS OTP for forgot-password via Otpless
 */
exports.sendSmsForgotOtp = async (req, res) => {
  try {
    const { phone } = req.body;
    if (!phone || !String(phone).trim()) {
      return res.status(400).json({ status: false, message: "Phone number is required." });
    }

    const rawPhone = String(phone).trim();
    const digitsOnly = rawPhone.replace(/[^0-9]/g, "");
    const localDigits = digitsOnly.startsWith("880") ? digitsOnly.slice(3) : digitsOnly;
    const withPlus880 = `+880${localDigits}`;

    const userRes = await pg.query(
      `SELECT id, phone FROM users
       WHERE phone = $1 OR phone = $2 OR phone = $3
       LIMIT 1`,
      [rawPhone, withPlus880, localDigits]
    );

    if (userRes.rows.length === 0) {
      return res.status(404).json({
        status: false,
        message: "No account found with this phone number.",
      });
    }

    const targetPhone = userRes.rows[0].phone;
    const otpResponse = await SendOtpLess(targetPhone);

    if (otpResponse && otpResponse.requestId) {
      return res.status(200).json({
        status: true,
        success: true,
        requestId: otpResponse.requestId,
        phone: targetPhone,
        message: "OTP sent to your phone via SMS.",
      });
    }

    return res.status(400).json({
      status: false,
      message: otpResponse?.message || "Failed to send SMS OTP. Please try again.",
    });
  } catch (error) {
    console.error("Error sending SMS OTP:", error);
    return res.status(500).json({
      status: false,
      message: "Failed to send SMS OTP.",
    });
  }
};

/**
 * Reset password using Email OTP or SMS OTP
 */
exports.resetPasswordWithOtp = async (req, res) => {
  try {
    const { email, phone, requestId, otp, newPassword } = req.body;

    if (!otp || !newPassword || (!email && !phone)) {
      return res.status(400).json({
        status: false,
        message: "Email or phone, OTP, and new password are required.",
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        status: false,
        message: "Password must be at least 6 characters long.",
      });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // SMS OTP flow
    if (phone && !email) {
      if (!requestId) {
        return res.status(400).json({
          status: false,
          message: "OTP verification session expired. Please request a new SMS OTP.",
        });
      }

      const verifyRes = await VerifyOtpLess(requestId, String(otp).trim());
      if (!verifyRes?.isOTPVerified) {
        return res.status(400).json({
          status: false,
          message: verifyRes?.description || "Invalid or expired SMS OTP.",
        });
      }

      const rawPhone = String(phone).trim();
      const digitsOnly = rawPhone.replace(/[^0-9]/g, "");
      const localDigits = digitsOnly.startsWith("880") ? digitsOnly.slice(3) : digitsOnly;
      const withPlus880 = `+880${localDigits}`;

      const updateRes = await pg.query(
        `UPDATE users
         SET password = $1, password2 = $2, reset_token = NULL, reset_token_expiry = NULL, token = NULL
         WHERE phone = $3 OR phone = $4 OR phone = $5
         RETURNING id`,
        [hashedPassword, newPassword, rawPhone, withPlus880, localDigits]
      );

      if (updateRes.rowCount === 0) {
        return res.status(404).json({ status: false, message: "Account not found." });
      }

      return res.status(200).json({
        status: true,
        success: true,
        message: "Password has been reset successfully. You can now login.",
      });
    }

    // Email OTP flow
    const trimmedEmail = String(email).trim().toLowerCase();
    await ensureEmailOtpTable();

    const otpRes = await pg.query(
      `SELECT id FROM email_otps
       WHERE LOWER(email) = LOWER($1)
         AND otp = $2
         AND purpose = 'forgot_password'
         AND used = FALSE
         AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1`,
      [trimmedEmail, String(otp).trim()]
    );

    if (otpRes.rows.length === 0) {
      return res.status(400).json({
        status: false,
        message: "Invalid or expired OTP.",
      });
    }

    const updateRes = await pg.query(
      `UPDATE users
       SET password = $1, password2 = $2, reset_token = NULL, reset_token_expiry = NULL, token = NULL
       WHERE LOWER(email) = LOWER($3)
       RETURNING id`,
      [hashedPassword, newPassword, trimmedEmail]
    );

    if (updateRes.rowCount === 0) {
      return res.status(404).json({ status: false, message: "Account not found." });
    }

    await pg.query("UPDATE email_otps SET used = TRUE WHERE id = $1", [otpRes.rows[0].id]);

    return res.status(200).json({
      status: true,
      success: true,
      message: "Password has been reset successfully. You can now login.",
    });
  } catch (error) {
    console.error("Error resetting password with OTP:", error);
    return res.status(500).json({ status: false, message: "Internal server error." });
  }
};

/**
 * Verify if reset token is valid
 */
exports.verifyResetToken = async (req, res) => {
  try {
    const { token, email } = req.query;

    if (!token || !email) {
      return res.status(400).json({
        status: false,
        message: 'Token and email are required'
      });
    }

    const user = await pg.query(
      'SELECT reset_token_expiry FROM users WHERE email = $1 AND reset_token = $2',
      [email, token]
    );

    if (user.rows.length === 0) {
      return res.status(400).json({
        status: false,
        message: 'Invalid reset token'
      });
    }

    const userData = user.rows[0];

    if (isTokenExpired(userData.reset_token_expiry)) {
      return res.status(400).json({
        status: false,
        message: 'Reset token has expired'
      });
    }

    return res.status(200).json({
      status: true,
      message: 'Token is valid'
    });

  } catch (error) {
    console.error('Error verifying reset token:', error);
    return res.status(500).json({
      status: false,
      message: 'Internal server error'
    });
  }
};


exports.getMilestones = async (req, res) => {
  try {
    // Get system status
    const settingsQuery = `
      SELECT enabled FROM milestone_settings WHERE id = 1;
    `;
    const settingsResult = await pg.query(settingsQuery);

    const enabled = settingsResult.rows[0]?.enabled || false;

    // Get milestones
    const milestonesQuery = `
      SELECT id, required_referrals, reward, sort_order
      FROM milestones
      WHERE is_active = TRUE
      ORDER BY sort_order ASC;
    `;

    const milestonesResult = await pg.query(milestonesQuery);

    return res.status(200).json({
      status: true,
      enabled,
      milestones: milestonesResult.rows,
    });

  } catch (error) {
    console.error("Error fetching milestones:", error);
    return res.status(500).json({
      status: false,
      message: "Internal server error",
    });
  }
};

exports.getUserMilestones = async (req, res) => {
  try {
    const userId = req.user.id;

    /* ================= CHECK SYSTEM ENABLED ================= */
    const settingsRes = await pg.query(
      `SELECT enabled FROM milestone_settings WHERE id = 1`
    );

    const enabled = settingsRes.rows[0]?.enabled || false;

    if (!enabled) {
      return res.json({
        status: true,
        enabled: false,
        message: "Milestone system disabled",
        milestones: [],
      });
    }

    /* ================= GET USER PROGRESS ================= */
    let progressRes = await pg.query(
      `SELECT * FROM user_milestone_progress WHERE user_id = $1`,
      [userId]
    );

    let progress = progressRes.rows[0];

    // Auto-create if not exists
    if (!progress) {
      const insertRes = await pg.query(
        `INSERT INTO user_milestone_progress (user_id)
         VALUES ($1)
         RETURNING *`,
        [userId]
      );
      progress = insertRes.rows[0];
    }

    /* ================= GET MILESTONES ================= */
    const milestonesRes = await pg.query(
      `SELECT id, required_referrals, reward, sort_order
       FROM milestones
       WHERE is_active = TRUE
       ORDER BY sort_order ASC`
    );

    const milestones = milestonesRes.rows;

    /* ================= BUILD RESPONSE ================= */
    const formatted = milestones.map((m) => {
      let status = "locked";

      if (progress.total_referrals >= m.required_referrals) {
        if (m.id <= progress.last_claimed_milestone) {
          status = "claimed";
        } else {
          status = "claimable";
        }
      }

      return {
        id: m.id,
        required_referrals: m.required_referrals,
        reward: m.reward,
        status,
      };
    });

    return res.json({
      status: true,
      enabled: true,
      total_referrals: progress.total_referrals,
      last_claimed_milestone: progress.last_claimed_milestone,
      milestones: formatted,
    });

  } catch (error) {
    console.error("Error fetching user milestones:", error);

    return res.status(500).json({
      status: false,
      message: "Internal server error",
    });
  }
};

exports.claimMilestone = async (req, res) => {

  try {
    const userId = req.user.id;
    const { milestone_id } = req.body;

    await pg.query("BEGIN");

    // Get milestone
    const milestoneRes = await pg.query(
      `SELECT * FROM milestones WHERE id = $1 AND is_active = TRUE`,
      [milestone_id]
    );

    if (milestoneRes.rowCount === 0) {
      throw new Error("Milestone not found");
    }

    const milestone = milestoneRes.rows[0];

    // Get user progress
    const progressRes = await pg.query(
      `SELECT * FROM user_milestone_progress WHERE user_id = $1`,
      [userId]
    );

    const progress = progressRes.rows[0];

    if (!progress) throw new Error("Progress not found");

    if (progress.total_referrals < milestone.required_referrals) {
      throw new Error("Not eligible");
    }

    if (milestone.id <= progress.last_claimed_milestone) {
      throw new Error("Already claimed");
    }

    // Get previous milestone
    // const prevRes = await pg.query(
    //   `SELECT reward FROM milestones 
    //    WHERE sort_order = $1`,
    //   [milestone.sort_order - 1]
    // );

    // const prevReward = prevRes.rows[0]?.reward || 0;

    const reward = milestone.reward;

    // Insert claim
    await pg.query(
      `INSERT INTO milestone_claims (user_id, milestone_id, reward_given)
       VALUES ($1, $2, $3)`,
      [userId, milestone.id, reward]
    );

    await pg.query(
      `UPDATE credits SET inr = inr + $1 WHERE uid = $2`,
      [reward, userId]
    );

    await pg.query(
      `
        INSERT INTO bonus_history (
          uid,
          bonus_type,
          source,
          reference_id,
          bonus_percent,
          bonus_amount
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        `,
      [
        userId,
        "milestone",
        "system",
        milestone.id,
        reward,
        reward
      ]
    );

    // Update progress
    await pg.query(
      `UPDATE user_milestone_progress
       SET last_claimed_milestone = $1,
           updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $2`,
      [milestone.id, userId]
    );

    await pg.query("COMMIT");

    // Capture signup IP + geolocation asynchronously
    const signupIp = getClientIp(req);
    saveUserIpAndGeo(uid, signupIp);

    return res.json({
      status: true,
      reward,
      message: "Reward claimed successfully",
    });

  } catch (err) {
    await pg.query("ROLLBACK");
    console.error("Claim Milestone Error:", err);
    return res.status(400).json({ status: false, message: err.message });
  }
};

//withdrawal_password set and update logic can be implemented similarly to the reset password flow, with appropriate changes to the database schema and API endpoints.

exports.setWithdrawalPassword = async (req, res) => {
  try {
    const userId = req.user.id;
    const { newPassword } = req.body;

    if (!newPassword) {
      return res.status(400).json({
        status: false,
        message: 'New password is required'
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        status: false,
        message: 'Password must be at least 6 characters long'
      });
    }

    // const hashedPassword = await bcrypt.hash(newPassword, 10);

    await pg.query(
      'UPDATE users SET withdrawal_password = $1 WHERE id = $2',
      [newPassword, userId]
    );

    return res.status(200).json({
      status: true,
      message: 'Withdrawal password has been set successfully.'
    });

  } catch (error) {
    console.error('Error setting withdrawal password:', error);
    return res.status(500).json({
      status: false,
      message: 'Internal server error'
    });
  }
};

exports.checkWithdrawalPassword = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await pg.query(
      'SELECT withdrawal_password FROM users WHERE id = $1',
      [userId]
    );

    const isPasswordSet = !!result.rows[0]?.withdrawal_password;

    return res.status(200).json({
      status: true,
      isPasswordSet
    });

  } catch (error) {
    console.error('Error checking withdrawal password:', error);
    return res.status(500).json({
      status: false,
      message: 'Internal server error'
    });
  }
};

exports.getCaptcha = async (req, res) => {
  try {
    const challenge = await generateCaptchaChallenge();
    return res.status(200).json({
      status: true,
      ...challenge
    });
  } catch (error) {
    console.error("❌ Error generating captcha:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};
