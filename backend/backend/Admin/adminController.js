const md5 = require('md5');
const pg = require('../General/Model'); // Import your database model
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const { findGameByUID } = require('../helpers/Game');
const { sendOtpEmail } = require('../Email');

let adminEmailOtpTableEnsured = false;
async function ensureAdminEmailOtpTable() {
  if (adminEmailOtpTableEnsured) return;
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
  adminEmailOtpTableEnsured = true;
}
/**
 * Handles admin login.
 * 
 * 
 */
const adminLogin = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Validate input fields
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required.' });
    }

    // Query the admin table for the given email
    const admin = await pg.query(
      'SELECT * FROM admin WHERE email = $1 AND is_active = TRUE',
      [email]
    );

    // Check if admin exists
    if (admin.rows.length === 0) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const adminData = admin.rows[0];

    // Compare provided password with stored hashed password
    const isPasswordValid = await bcrypt.compare(password, adminData.password);
    if (!isPasswordValid) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    // Generate JWT token
    const timeNow = Date.now();
    const accessToken = jwt.sign(
      {
        user: { id: adminData.id, email: adminData.email },
        timeNow: timeNow,
      },
      "98@@hhjkfsna$pebetJwtAccesstoken",
      { expiresIn: '1d' }
    );

    // Update the token in the database
    await pg.query(
      'UPDATE admin SET token = $1 WHERE email = $2',
      [md5(accessToken), email]
    );

    // Return the token and success response
    return res.status(200).json({
      message: 'Login Successfully!',
      status: true,
      token: accessToken,
      data: {
        id: adminData.id,
        username: adminData.username,
        email: adminData.email,
        role: adminData.role,
      },
      value: md5(accessToken),
    });
  } catch (error) {
    console.error('Error during admin login:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};
/**
 * Creates a new admin user.
 */

const createAdmin = async (req, res) => {
  try {
    const { username, email, password, role } = req.body;

    // Validate required fields
    if (!username || !email || !password) {
      return res.status(400).json({
        status: false,
        message: 'Username, email, and password are required.',
      });
    }

    const allowedRoles = ['admin', 'subadmin', 'staff'];
    const targetRole = allowedRoles.includes(role) ? role : 'staff';

    // Check if email already exists
    const emailExists = await pg.query('SELECT id FROM admin WHERE LOWER(email) = LOWER($1)', [email.trim()]);
    if (emailExists.rows.length > 0) {
      return res.status(400).json({ status: false, message: 'Email already exists.' });
    }

    // Hash the password before storing
    const hashedPassword = await bcrypt.hash(password, 10);

    // Insert new admin/staff into the database
    const result = await pg.query(
      `INSERT INTO admin (username, email, password, role, is_active, created_at, updated_at) 
       VALUES ($1, $2, $3, $4, TRUE, NOW(), NOW())
       RETURNING id, username, email, role, is_active, created_at`,
      [username.trim(), email.trim(), hashedPassword, targetRole]
    );

    return res.status(201).json({
      status: true,
      message: `${targetRole === 'admin' ? 'Admin' : 'Staff / Sub-Admin'} account created successfully.`,
      data: result.rows[0],
    });
  } catch (error) {
    console.error('Error during admin creation:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

/**
 * Send 6-digit Email OTP for admin forgot password
 */
const sendForgotPasswordOtp = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || !String(email).trim()) {
      return res.status(400).json({ status: false, message: 'Email is required.' });
    }

    const trimmedEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      return res.status(400).json({ status: false, message: 'Please enter a valid email address.' });
    }

    const adminRes = await pg.query(
      'SELECT id, email FROM admin WHERE LOWER(email) = LOWER($1) AND is_active = TRUE',
      [trimmedEmail]
    );
    if (adminRes.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'No active admin account found with this email.' });
    }

    await ensureAdminEmailOtpTable();

    const otp = String(Math.floor(100000 + Math.random() * 900000));

    await pg.query(
      `UPDATE email_otps SET used = TRUE
       WHERE LOWER(email) = LOWER($1) AND purpose = 'admin_forgot_password' AND used = FALSE`,
      [trimmedEmail]
    );

    await pg.query(
      `INSERT INTO email_otps (email, otp, purpose, expires_at)
       VALUES ($1, $2, 'admin_forgot_password', NOW() + INTERVAL '10 minutes')`,
      [trimmedEmail, otp]
    );

    await sendOtpEmail(trimmedEmail, otp, 'admin_forgot_password');

    return res.status(200).json({
      status: true,
      message: 'OTP sent to your email. Please check your inbox.',
    });
  } catch (error) {
    console.error('Error sending admin forgot password OTP:', error);
    return res.status(500).json({
      status: false,
      message: 'Failed to send OTP email. Please check email configuration.',
    });
  }
};

/**
 * Handles forgot password functionality with Email OTP verification.
 */
const forgotPassword = async (req, res) => {
  try {
    const { email, otp, password, newPassword } = req.body;
    const finalPassword = password || newPassword;

    if (!email || !otp || !finalPassword) {
      return res.status(400).json({
        status: false,
        message: 'Email, OTP, and new password are required.',
      });
    }

    if (String(finalPassword).length < 6) {
      return res.status(400).json({
        status: false,
        message: 'Password must be at least 6 characters long.',
      });
    }

    const trimmedEmail = String(email).trim().toLowerCase();
    await ensureAdminEmailOtpTable();

    const otpRes = await pg.query(
      `SELECT id FROM email_otps
       WHERE LOWER(email) = LOWER($1)
         AND otp = $2
         AND purpose = 'admin_forgot_password'
         AND used = FALSE
         AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1`,
      [trimmedEmail, String(otp).trim()]
    );

    if (otpRes.rows.length === 0) {
      return res.status(400).json({
        status: false,
        message: 'Invalid or expired OTP.',
      });
    }

    const admin = await pg.query(
      'SELECT id FROM admin WHERE LOWER(email) = LOWER($1) AND is_active = TRUE',
      [trimmedEmail]
    );
    if (admin.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'Admin not found.' });
    }

    const hashedPassword = await bcrypt.hash(finalPassword, 10);
    await pg.query(
      `UPDATE admin SET password = $1, updated_at = NOW() WHERE id = $2`,
      [hashedPassword, admin.rows[0].id]
    );

    await pg.query('UPDATE email_otps SET used = TRUE WHERE id = $1', [otpRes.rows[0].id]);

    return res.status(200).json({
      status: true,
      message: 'Password updated successfully. You can now log in.',
    });
  } catch (error) {
    console.error('Error during forgot password:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

/**
 * Handles password change functionality.
 */

const changePassword = async (req, res) => {
  try {
    const { token, oldPassword, newPassword } = req.body;

    // Validate input fields
    if (!token || !oldPassword || !newPassword) {
      return res.status(400).json({
        message: 'Token, old password, and new password are required.',
      });
    }

    console.log(md5(token))

    // Fetch the admin record using the token
    const admin = await pg.query(
      'SELECT password FROM admin WHERE token = $1',
      [md5(token)]
    );

    if (admin.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'Admin not found or invalid token.' });
    }

    const storedPassword = admin.rows[0].password;

    // Verify old password
    const isPasswordValid = await bcrypt.compare(oldPassword, storedPassword);
    if (!isPasswordValid) {
      return res.status(401).json({ status: false, message: 'Old password is incorrect.' });
    }

    // Hash the new password
    const hashedNewPassword = await bcrypt.hash(newPassword, 10);

    // Update the password in the database
    await pg.query(
      'UPDATE admin SET password = $1, updated_at = NOW() WHERE token = $2',
      [hashedNewPassword, md5(token)]
    );

    return res.status(200).json({ status: true, message: 'Password changed successfully.' });
  } catch (error) {
    console.error('Error during password change:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

/**
 * Updates the logged-in admin's login email after verifying their current password.
 */
const changeEmail = async (req, res) => {
  try {
    const { newEmail, currentPassword } = req.body;
    const adminId = req.admin?.id;

    if (!adminId || !newEmail || !currentPassword) {
      return res.status(400).json({
        status: false,
        message: 'New email and current password are required.',
      });
    }

    const trimmedEmail = String(newEmail).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      return res.status(400).json({ status: false, message: 'Please enter a valid email address.' });
    }

    const adminRes = await pg.query('SELECT id, email, password FROM admin WHERE id = $1', [adminId]);
    if (adminRes.rowCount === 0) {
      return res.status(404).json({ status: false, message: 'Admin not found.' });
    }

    const isPasswordValid = await bcrypt.compare(currentPassword, adminRes.rows[0].password);
    if (!isPasswordValid) {
      return res.status(401).json({ status: false, message: 'Current password is incorrect.' });
    }

    const duplicate = await pg.query(
      'SELECT id FROM admin WHERE LOWER(email) = $1 AND id <> $2',
      [trimmedEmail, adminId]
    );
    if (duplicate.rowCount > 0) {
      return res.status(400).json({ status: false, message: 'That email is already used by another account.' });
    }

    await pg.query(
      'UPDATE admin SET email = $1, token = NULL, updated_at = NOW() WHERE id = $2',
      [trimmedEmail, adminId]
    );

    return res.status(200).json({
      status: true,
      message: 'Email updated successfully. Please log in with your new email.',
    });
  } catch (error) {
    console.error('Error during email change:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

const adminList = async (req, res) => {
  try {
    const query = `
      SELECT id, username, email, role, is_active, created_at, updated_at
      FROM admin
      ORDER BY id ASC;
    `;
    const result = await pg.query(query);

    return res.status(200).json({
      status: true,
      message: 'Admin list fetched successfully.',
      data: result.rows,
    });
  } catch (error) {
    console.error('Error fetching admin list:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

/**
 * Enable or disable a Sub-Admin / Staff account.
 * Disabling clears the stored session token immediately.
 */
const toggleStaffStatus = async (req, res) => {
  try {
    const targetId = parseInt(req.params.id, 10);
    if (isNaN(targetId)) {
      return res.status(400).json({ status: false, message: 'Invalid account ID.' });
    }
    if (targetId === req.admin.id || targetId === 1) {
      return res.status(400).json({ status: false, message: 'Cannot disable the primary admin or your own account.' });
    }

    const { is_active } = req.body;
    const nextStatus = Boolean(is_active);

    const result = await pg.query(
      `UPDATE admin
       SET is_active = $1,
           token = CASE WHEN $1 = FALSE THEN NULL ELSE token END,
           updated_at = NOW()
       WHERE id = $2
       RETURNING id, username, email, role, is_active`,
      [nextStatus, targetId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ status: false, message: 'Account not found.' });
    }

    return res.status(200).json({
      status: true,
      message: `Account ${nextStatus ? 'enabled' : 'disabled'} successfully.`,
      data: result.rows[0],
    });
  } catch (error) {
    console.error('Error toggling staff status:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

/**
 * Reset password for a Sub-Admin / Staff account.
 */
const resetStaffPassword = async (req, res) => {
  try {
    const targetId = parseInt(req.params.id, 10);
    const { newPassword } = req.body;

    if (isNaN(targetId) || !newPassword || newPassword.length < 6) {
      return res.status(400).json({
        status: false,
        message: 'Valid account ID and password (min 6 characters) are required.',
      });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    const result = await pg.query(
      `UPDATE admin
       SET password = $1, token = NULL, updated_at = NOW()
       WHERE id = $2
       RETURNING id, username, email, role`,
      [hashedPassword, targetId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ status: false, message: 'Account not found.' });
    }

    return res.status(200).json({
      status: true,
      message: 'Password reset successfully.',
      data: result.rows[0],
    });
  } catch (error) {
    console.error('Error resetting staff password:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

/**
 * Delete a Sub-Admin / Staff account.
 */
const deleteStaff = async (req, res) => {
  try {
    const targetId = parseInt(req.params.id, 10);
    if (isNaN(targetId)) {
      return res.status(400).json({ status: false, message: 'Invalid account ID.' });
    }
    if (targetId === req.admin.id || targetId === 1) {
      return res.status(400).json({ status: false, message: 'Cannot delete the primary admin or your own account.' });
    }

    const result = await pg.query('DELETE FROM admin WHERE id = $1 RETURNING id, email', [targetId]);
    if (result.rowCount === 0) {
      return res.status(404).json({ status: false, message: 'Account not found.' });
    }

    return res.status(200).json({
      status: true,
      message: 'Staff account deleted successfully.',
    });
  } catch (error) {
    console.error('Error deleting staff account:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

/**
 * Transfer the logged-in Main Admin's credentials to Admin ID #1
 * and remove the old duplicate/developer account so only the owner holds ID #1.
 */
const handoverPrimaryAdmin = async (req, res) => {
  try {
    const currentAdmin = req.admin;
    if (!currentAdmin || currentAdmin.role !== 'admin') {
      return res.status(403).json({ status: false, message: 'Only a Main Admin can perform primary handover.' });
    }
    if (currentAdmin.id === 1) {
      return res.status(400).json({ status: false, message: 'You are already Admin ID #1.' });
    }

    await pg.query('BEGIN');
    try {
      // Remove current admin's duplicate row first to avoid UNIQUE(email) conflicts on id=1
      await pg.query('DELETE FROM admin WHERE id = $1', [currentAdmin.id]);

      const existingPrimary = await pg.query('SELECT id FROM admin WHERE id = 1');
      if (existingPrimary.rowCount > 0) {
        await pg.query(
          `UPDATE admin
           SET username = $1,
               email = $2,
               password = $3,
               role = 'admin',
               is_active = TRUE,
               token = NULL,
               updated_at = NOW()
           WHERE id = 1`,
          [currentAdmin.username, currentAdmin.email, currentAdmin.password]
        );
      } else {
        await pg.query(
          `INSERT INTO admin (id, username, email, password, role, is_active, created_at, updated_at)
           VALUES (1, $1, $2, $3, 'admin', TRUE, NOW(), NOW())`,
          [currentAdmin.username, currentAdmin.email, currentAdmin.password]
        );
      }

      // Reset sequence so future staff accounts continue cleanly after max(id)
      await pg.query(`SELECT setval(pg_get_serial_sequence('admin', 'id'), COALESCE((SELECT MAX(id) FROM admin), 1))`);

      await pg.query('COMMIT');
    } catch (txErr) {
      await pg.query('ROLLBACK');
      throw txErr;
    }

    return res.status(200).json({
      status: true,
      message: 'Primary Admin ID #1 handed over to your account. Please log in again.',
    });
  } catch (error) {
    console.error('Error handing over primary admin:', error);
    return res.status(500).json({ status: false, message: 'Failed to hand over primary admin.' });
  }
};

const adminUpdateSubAdminCredit = async (req, res) => {
  try {
    const { id, amount, type } = req.body; // Get subadmin ID, amount, and type (credit/debit)

    if (!id || !amount || isNaN(amount) || (type !== "credit" && type !== "debit")) {
      return res.status(400).json({ status: false, message: "Invalid request parameters." });
    }

    let query;
    if (type === "credit") {
      query = `UPDATE admin SET available_credit = available_credit + $1 WHERE id = $2 AND role = 'subadmin' RETURNING *;`;
    } else {
      // Ensure sufficient balance before debiting
      const balanceCheckQuery = `SELECT available_credit FROM admin WHERE id = $1 AND role = 'subadmin';`;
      const balanceResult = await pg.query(balanceCheckQuery, [id]);

      if (balanceResult.rowCount === 0) {
        return res.status(404).json({ status: false, message: "Subadmin not found or role mismatch." });
      }

      if (balanceResult.rows[0].available_credit < amount) {
        return res.status(400).json({ status: false, message: "Insufficient balance for debit." });
      }

      query = `UPDATE admin SET available_credit = available_credit - $1 WHERE id = $2 AND role = 'subadmin' RETURNING *;`;
    }

    const result = await pg.query(query, [amount, id]);

    if (result.rowCount === 0) {
      return res.status(404).json({ status: false, message: "Subadmin not found or role mismatch." });
    }

    return res.status(200).json({ status: true, message: `Subadmin ${type} successful.`, data: result.rows[0] });

  } catch (error) {
    console.error("Error updating subadmin credit:", error);
    return res.status(500).json({ status: false, message: "Internal server error." });
  }
};


const profile = async (req, res) => {
  try {

    return res.status(200).json({ status: false, message: 'Profile fetched successfully.', data: req.admin });
  } catch (error) {
    console.error('Error fetching state:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

// Create a new deposit bonus
const createDepositBonus = async (req, res) => {
  try {
    const { deposit_no, minimum_deposit, bonus_percent } = req.body;

    if (!deposit_no || !minimum_deposit || !bonus_percent) {
      return res.status(400).json({ status: false, message: 'All fields are required.' });
    }

    // Check if deposit_no already exists
    const checkQuery = `
      SELECT 1 FROM depositBonus WHERE deposit_no = $1;
    `;
    const checkResult = await pg.query(checkQuery, [deposit_no]);

    if (checkResult.rowCount > 0) {
      return res.status(409).json({ status: false, message: 'Deposit number already exists.' });
    }

    // Insert new record if deposit_no does not exist
    const insertQuery = `
      INSERT INTO depositBonus (deposit_no, minimum_deposit, bonus_percent)
      VALUES ($1, $2, $3)
      RETURNING *;
    `;

    const values = [deposit_no, minimum_deposit, bonus_percent];
    const result = await pg.query(insertQuery, values);

    return res.status(201).json({ status: true, message: 'Deposit bonus created successfully.', data: result.rows[0] });
  } catch (error) {
    console.error('Error during deposit bonus creation:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

// Get all deposit bonuses
const getDepositBonus = async (req, res) => {
  try {
    const query = `SELECT * FROM depositBonus;`;
    const result = await pg.query(query);

    return res.status(200).json({ status: false, message: 'Deposit bonuses fetched successfully.', data: result.rows });
  } catch (error) {
    console.error('Error fetching deposit bonuses:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

// Update a deposit bonus
const updateDepositBonus = async (req, res) => {
  try {
    const { id } = req.params;
    const { minimum_deposit, bonus_percent } = req.body;

    const query = `
      UPDATE depositBonus
      SET minimum_deposit = COALESCE($1, minimum_deposit),
          bonus_percent = COALESCE($2, bonus_percent)
      WHERE deposit_no = $3
      RETURNING *;
    `;

    const values = [minimum_deposit, bonus_percent, id];
    const result = await pg.query(query, values);

    if (result.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'Deposit bonus not found.' });
    }

    return res.status(200).json({ status: true, message: 'Deposit bonus updated successfully.', data: result.rows[0] });
  } catch (error) {
    console.error('Error updating deposit bonus:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

// Delete a deposit bonus
const deleteDepositBonus = async (req, res) => {
  try {
    const { id } = req.params;

    const query = `
      DELETE FROM depositBonus
      WHERE deposit_no >= $1
      RETURNING *;
    `;

    const result = await pg.query(query, [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'Deposit bonus not found.' });
    }

    return res.status(200).json({ status: true, message: 'Deposit bonus deleted successfully.' });
  } catch (error) {
    console.error('Error deleting deposit bonus:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};




//DepositCommissionLevel
const createLevelDepositCommission = async (req, res) => {
  try {
    const { level, f1, f2, f3, f4, f5, f6, f7 } = req.body;

    console.log(req.body);

    // Check if any of the required fields is missing or undefined
    if (
      level === undefined || f1 === undefined || f2 === undefined || f3 === undefined ||
      f4 === undefined || f5 === undefined || f6 === undefined || f7 === undefined
    ) {
      return res.status(400).json({ status: false, message: 'All fields are required.' });
    }

    // Check if level already exists
    const checkQuery = `
      SELECT 1 FROM deposit_commission_level WHERE level = $1;
    `;
    const checkResult = await pg.query(checkQuery, [level]);

    if (checkResult.rowCount > 0) {
      return res.status(409).json({ status: false, message: 'Level already exists.' });
    }

    // Insert new record if level does not exist (ID is auto-generated)
    const insertQuery = `
      INSERT INTO deposit_commission_level (level, f1, f2, f3, f4, f5, f6, f7)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *;
    `;

    const values = [level, f1, f2, f3, f4, f5, f6, f7];
    const result = await pg.query(insertQuery, values);

    return res.status(201).json({ status: true, message: 'Level created successfully.', data: result.rows[0] });
  } catch (error) {
    console.error('Error during level creation:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

// Get all levels
const getLevelDepositCommission = async (req, res) => {
  try {
    const query = `SELECT * FROM deposit_commission_level;`;
    const result = await pg.query(query);

    return res.status(200).json({ status: true, message: 'Levels fetched successfully.', data: result.rows });
  } catch (error) {
    console.error('Error fetching levels:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

// Update a level
const updateLevelDepositCommission = async (req, res) => {
  try {
    const { id } = req.params;
    const { level, f1, f2, f3, f4, f5, f6, f7 } = req.body;

    const query = `
      UPDATE deposit_commission_level
      SET level = COALESCE($1, level),
          f1 = COALESCE($2, f1),
          f2 = COALESCE($3, f2),
          f3 = COALESCE($4, f3),
          f4 = COALESCE($5, f4),
          f5 = COALESCE($6, f5),
          f6 = COALESCE($7, f6),
          f7 = COALESCE($8, f7)
      WHERE id = $9
      RETURNING *;
    `;

    const values = [level, f1, f2, f3, f4, f5, f6, f7, id];
    const result = await pg.query(query, values);

    if (result.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'Level not found.' });
    }

    return res.status(200).json({ status: true, message: 'Level updated successfully.', data: result.rows[0] });
  } catch (error) {
    console.error('Error updating level:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

// Delete a level
const deleteLevelDepositCommission = async (req, res) => {
  try {
    const { id } = req.params;

    const query = `
      DELETE FROM deposit_commission_level
      WHERE level >= $1
      RETURNING *;
    `;

    const result = await pg.query(query, [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'Level not found.' });
    }

    return res.status(200).json({ status: true, message: 'Level deleted successfully.' });
  } catch (error) {
    console.error('Error deleting level:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

//___________________________________________________________

//BetCommissionLevel
const createLevelBetCommission = async (req, res) => {
  try {
    const { level, f1, f2, f3, f4, f5, f6, f7 } = req.body;

    console.log(req.body);

    // Check if any of the required fields is missing or undefined
    if (
      level === undefined || f1 === undefined || f2 === undefined || f3 === undefined ||
      f4 === undefined || f5 === undefined || f6 === undefined || f7 === undefined
    ) {
      return res.status(400).json({ status: false, message: 'All fields are required.' });
    }

    // Check if level already exists
    const checkQuery = `
      SELECT 1 FROM bet_commission_level WHERE level = $1;
    `;
    const checkResult = await pg.query(checkQuery, [level]);

    if (checkResult.rowCount > 0) {
      return res.status(409).json({ status: false, message: 'Level already exists.' });
    }

    // Insert new record if level does not exist (ID is auto-generated)
    const insertQuery = `
      INSERT INTO bet_commission_level (level, f1, f2, f3, f4, f5, f6, f7)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *;
    `;

    const values = [level, f1, f2, f3, f4, f5, f6, f7];
    const result = await pg.query(insertQuery, values);

    return res.status(201).json({ status: true, message: 'Level created successfully.', data: result.rows[0] });
  } catch (error) {
    console.error('Error during level creation:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

// Get all levels
const getLevelBetCommission = async (req, res) => {
  try {
    const query = `SELECT * FROM bet_commission_level;`;
    const result = await pg.query(query);

    return res.status(200).json({ status: true, message: 'Levels fetched successfully.', data: result.rows });
  } catch (error) {
    console.error('Error fetching levels:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

// Update a level
const updateLevelBetCommission = async (req, res) => {
  try {
    const { id } = req.params;
    const { level, f1, f2, f3, f4, f5, f6, f7 } = req.body;

    const query = `
      UPDATE bet_commission_level
      SET level = COALESCE($1, level),
          f1 = COALESCE($2, f1),
          f2 = COALESCE($3, f2),
          f3 = COALESCE($4, f3),
          f4 = COALESCE($5, f4),
          f5 = COALESCE($6, f5),
          f6 = COALESCE($7, f6),
          f7 = COALESCE($8, f7)
      WHERE id = $9
      RETURNING *;
    `;

    const values = [level, f1, f2, f3, f4, f5, f6, f7, id];
    const result = await pg.query(query, values);

    if (result.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'Level not found.' });
    }

    return res.status(200).json({ status: true, message: 'Level updated successfully.', data: result.rows[0] });
  } catch (error) {
    console.error('Error updating level:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

// Delete a level
const deleteLevelBetCommission = async (req, res) => {
  try {
    const { id } = req.params;

    const query = `
      DELETE FROM bet_commission_level
      WHERE level >= $1
      RETURNING *;
    `;

    const result = await pg.query(query, [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'Level not found.' });
    }

    return res.status(200).json({ status: true, message: 'Level deleted successfully.' });
  } catch (error) {
    console.error('Error deleting level:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};


// Create a new deposit bonus
const createLevel = async (req, res) => {
  try {
    const { level, total_bet_amt } = req.body;

    if (!level || !total_bet_amt) {
      return res.status(400).json({ status: false, message: 'All fields are required.' });
    }

    // Check if deposit_no already exists
    const checkQuery = `
      SELECT 1 FROM level WHERE level = $1;
    `;
    const checkResult = await pg.query(checkQuery, [level]);

    if (checkResult.rowCount > 0) {
      return res.status(409).json({ status: false, message: 'Level number already exists.' });
    }

    // Insert new record if deposit_no does not exist
    const insertQuery = `
      INSERT INTO level (level, total_bet_amt)
      VALUES ($1, $2)
      RETURNING *;
    `;

    const values = [level, total_bet_amt];
    const result = await pg.query(insertQuery, values);

    return res.status(201).json({ status: true, message: 'Level  created successfully.', data: result.rows[0] });
  } catch (error) {
    console.error('Error during level creation:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

// Get all deposit bonuses
const getLevel = async (req, res) => {
  try {
    const query = `SELECT * FROM level;`;
    const result = await pg.query(query);

    return res.status(200).json({ status: false, message: 'Level fetched successfully.', data: result.rows });
  } catch (error) {
    console.error('Error fetching level:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

// Update a deposit bonus
const updateLevel = async (req, res) => {
  try {
    const { id } = req.params;
    const { level, total_bet_amt } = req.body;

    const query = `
      UPDATE level
      SET level = COALESCE($1, level),
          total_bet_amt = COALESCE($2, total_bet_amt)
      WHERE level = $3
      RETURNING *;
    `;

    const values = [level, total_bet_amt, id];
    const result = await pg.query(query, values);

    if (result.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'Level  not found.' });
    }

    return res.status(200).json({ status: true, message: 'Level updated successfully.', data: result.rows[0] });
  } catch (error) {
    console.error('Error updating deposit bonus:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

// Delete a deposit bonus
const deleteLevel = async (req, res) => {
  try {
    const { id } = req.params;

    // SQL query to delete levels greater than or equal to the given level id
    const query = `
      DELETE FROM level
      WHERE level >= $1
      RETURNING *;
    `;

    const result = await pg.query(query, [id]);

    // If no rows were deleted, it means no levels met the condition
    if (result.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'No levels found to delete.' });
    }

    return res.status(200).json({ status: true, message: 'Levels deleted successfully.' });
  } catch (error) {
    console.error('Error deleting levels:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

//state 
const getStatelist = async (req, res) => {
  try {
    const query = `SELECT * FROM state_restrictions;`;
    const result = await pg.query(query);

    return res.status(200).json({ status: false, message: 'State fetched successfully.', data: result.rows });
  } catch (error) {
    console.error('Error fetching state:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

const updateState = async (req, res) => {
  try {
    const { id } = req.params; // ID of the state to update
    const { state_name, state_code, allowed } = req.body; // Data to update

    // Validate input
    if (!state_name || !state_code || allowed === undefined) {
      return res.status(400).json({ status: false, message: 'Invalid input. Please provide state_name, state_code, and allowed.' });
    }

    // SQL query for updating the state
    const query = `
      UPDATE state_restrictions
      SET state_name = $1, state_code = $2, allowed = $3, last_updated = CURRENT_TIMESTAMP
      WHERE id = $4
      RETURNING *;
    `;

    const values = [state_name, state_code, allowed, id];

    // Execute the query
    const result = await pg.query(query, values);

    // Check if the state was updated
    if (result.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'State not found.' });
    }

    return res.status(200).json({ status: true, message: 'State updated successfully.', data: result.rows[0] });
  } catch (error) {
    console.error('Error updating state:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

const checkStateIsAllowed = async (req, res) => {
  try {
    const { country, region, city, zip, lat_lon, timezone, isp } = req.body;

    // Check that the country is India (IN) and the region (state) is provided
    if (country !== "IN" || !region) {
      return res.status(400).json({ status: false, message: "Invalid country or region" });
    }

    // Query your database to check if the state is allowed
    const query = 'SELECT allowed FROM state_restrictions WHERE state_name = $1';
    const values = [region];

    const result = await pg.query(query, values);

    if (result.rows.length === 0) {
      // If no state match is found in the database
      return res.status(404).json({ status: false, message: 'State not found in the database.' });
    }

    // If the state exists, return the allowed status
    const isAllowed = result.rows[0].allowed;

    return res.status(200).json({
      status: true,
      message: isAllowed ? 'Betting is allowed in this state.' : 'Betting is not allowed in this state.',
      allowed: isAllowed,
    });

  } catch (error) {
    console.error('Error fetching state:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

//country

// Get state 
const getCountrylist = async (req, res) => {
  try {
    const query = `SELECT * FROM countries;`;
    const result = await pg.query(query);

    return res.status(200).json({ status: false, message: 'Countries fetched successfully.', data: result.rows });
  } catch (error) {
    console.error('Error fetching state:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};

const updateCountry = async (req, res) => {
  try {
    const { id } = req.params; // ID of the state to update
    const { name, code2, allowed } = req.body; // Data to update

    // Validate input
    if (!name || !code2 || allowed === undefined) {
      return res.status(400).json({ status: false, message: 'Invalid input. Please provide state_name, state_code, and allowed.' });
    }

    // SQL query for updating the state
    const query = `
      UPDATE countries
      SET name = $1, code2 = $2, allowed = $3, last_updated = CURRENT_TIMESTAMP
      WHERE id = $4
      RETURNING *;
    `;

    const values = [name, code2, allowed, id];

    // Execute the query
    const result = await pg.query(query, values);

    // Check if the state was updated
    if (result.rows.length === 0) {
      return res.status(404).json({ status: false, message: 'Country not found.' });
    }

    return res.status(200).json({ status: true, message: 'Country updated successfully.', data: result.rows[0] });
  } catch (error) {
    console.error('Error updating state:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};


const checkCountryIsAllowed = async (req, res) => {
  try {
    const { country, region, city, zip, lat_lon, timezone, isp } = req.body;

    // Check that the country is India (IN) and the region (state) is provided
    // Query your database to check if the state is allowed
    const query = 'SELECT allowed FROM countries WHERE code2 = $1';
    const values = [country];

    const result = await pg.query(query, values);

    if (result.rows.length === 0) {
      // If no state match is found in the database
      return res.status(404).json({ status: false, message: 'State not found in the database.' });
    }

    // If the state exists, return the allowed status
    const isAllowed = result.rows[0].allowed;

    return res.status(200).json({
      status: true,
      message: isAllowed ? 'Betting is allowed in this Country.' : 'Betting is not allowed in this Country.',
      allowed: isAllowed,
    });

  } catch (error) {
    console.error('Error fetching state:', error);
    return res.status(500).json({ status: false, message: 'Internal server error.' });
  }
};






const getDashboardData = async (req, res) => {
  try {
    // Total Users
    const totalUsersQuery = `SELECT COUNT(*) AS total_users FROM users;`;
    const totalUsersResult = await pg.query(totalUsersQuery);
    const totalUsers = parseInt(totalUsersResult.rows[0].total_users, 10);

    // Total Deposits
    const totalDepositsQuery = `
      SELECT SUM(amount) AS total_deposits 
      FROM payment_transactions 
      WHERE req_type = 'deposit' AND status = 'accepted';
    `;
    const totalDepositsResult = await pg.query(totalDepositsQuery);
    const totalDeposits = parseFloat(totalDepositsResult.rows[0].total_deposits || 0);

    // Total Withdrawals
    const totalWithdrawalsQuery = `
      SELECT SUM(amount) AS total_withdrawals 
      FROM payment_transactions 
      WHERE req_type = 'withdrawal' AND status = 'accepted';
    `;
    const totalWithdrawalsResult = await pg.query(totalWithdrawalsQuery);
    const totalWithdrawals = parseFloat(totalWithdrawalsResult.rows[0].total_withdrawals || 0);

    // ✅ Today's Deposits (fixed)
    const todayDepositsQuery = `
      SELECT 
        COALESCE(
          SUM(
            CASE 
              WHEN payment_type = 'upi' THEN amount / 85
              ELSE amount
            END
          ), 
          0
        ) AS today_deposits
      FROM payment_transactions
      WHERE req_type = 'deposit' AND status = 'accepted'
        AND DATE(transaction_date) = CURRENT_DATE;
    `;

    const todayDepositsResult = await pg.query(todayDepositsQuery);
    const todayDeposits = parseFloat(todayDepositsResult.rows[0].today_deposits);


    // ✅ Today's Withdrawals (fixed)
    const todayWithdrawalsQuery = `
      SELECT SUM(amount) AS today_withdrawals 
      FROM payment_transactions 
      WHERE req_type = 'withdrawal' AND status = 'accepted'
      AND DATE(transaction_date) = CURRENT_DATE;
    `;
    const todayWithdrawalsResult = await pg.query(todayWithdrawalsQuery);
    const todayWithdrawals = parseFloat(todayWithdrawalsResult.rows[0].today_withdrawals || 0);

    const result = await pg.query(`
        SELECT 
          u.is_collaborator,
          COALESCE(c.inr, 0) AS wallet_balance
        FROM users u
        LEFT JOIN credits c ON c.uid = u.id
      `);

    let totalClientWalletBalance = 0;
    let totalAgentWalletBalance = 0;

    for (const row of result.rows) {
      const balance = parseFloat(row?.wallet_balance);

      if (row.is_collaborator === false) {
        totalClientWalletBalance += balance;
      } else {
        totalAgentWalletBalance += balance;
      }
    }

    console.log({
      totalClientWalletBalance,
      totalAgentWalletBalance,
    });

    // ✅ Deposit & Withdrawal Status Summary
    const statusSummaryQuery = `
      SELECT
        req_type,

        COUNT(*) FILTER (WHERE status = 'pending')   AS pending_count,
        COUNT(*) FILTER (WHERE status = 'accepted')  AS approved_count,
        COUNT(*) FILTER (WHERE status = 'rejected')  AS rejected_count,

        COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0)   AS pending_amount,
        COALESCE(SUM(amount) FILTER (WHERE status = 'accepted'), 0)  AS approved_amount,
        COALESCE(SUM(amount) FILTER (WHERE status = 'rejected'), 0)  AS rejected_amount
      FROM payment_transactions
      GROUP BY req_type;
    `;

    const statusSummaryResult = await pg.query(statusSummaryQuery);

    let deposits = {};
    let withdrawals = {};

    for (const row of statusSummaryResult.rows) {
      if (row.req_type === 'deposit') {
        deposits = row;
      } else if (row.req_type === 'withdrawal') {
        withdrawals = row;
      }
    }



    return res.status(200).json({
      success: true,
      data: {
        totalUsers,
        totalDeposits,
        totalWithdrawals,
        todayDeposits,
        todayWithdrawals,
        totalClientWalletBalance,
        totalAgentWalletBalance,

        deposits: {
          pendingCount: Number(deposits.pending_count || 0),
          approvedCount: Number(deposits.approved_count || 0),
          rejectedCount: Number(deposits.rejected_count || 0),
          pendingAmount: Number(deposits.pending_amount || 0),
          approvedAmount: Number(deposits.approved_amount || 0),
          rejectedAmount: Number(deposits.rejected_amount || 0),
        },

        withdrawals: {
          pendingCount: Number(withdrawals.pending_count || 0),
          approvedCount: Number(withdrawals.approved_count || 0),
          rejectedCount: Number(withdrawals.rejected_count || 0),
          pendingAmount: Number(withdrawals.pending_amount || 0),
          approvedAmount: Number(withdrawals.approved_amount || 0),
          rejectedAmount: Number(withdrawals.rejected_amount || 0),
        },
      },
    });

  } catch (error) {
    console.error("Error fetching dashboard data:", error);
    return res.status(500).json({ success: false, message: "Internal server error." });
  }
};

const getAllUsers = async (req, res) => {
  try {
    // Query params
    let {
      page = 1,
      limit = 10,
      search = "",
      sortBy = "id",
      order = "desc"
    } = req.query;

    page = parseInt(page);
    limit = parseInt(limit);

    const offset = (page - 1) * limit;

    // Validate sorting inputs to avoid SQL injection
    const allowedSortFields = ["id", "name", "email", "created"];
    if (!allowedSortFields.includes(sortBy)) sortBy = "id";

    order = order.toLowerCase() === "asc" ? "asc" : "desc";

    // Base WHERE clause
    let whereClause = "";
    let params = [];

    if (search) {
      whereClause = `WHERE name ILIKE $1 OR email ILIKE $1`;
      params.push(`%${search}%`);
    }

    // 1. Get total users count
    const totalQuery = `
      SELECT COUNT(*) AS total
      FROM users
      ${whereClause};
    `;
    const totalResult = await pg.query(totalQuery, params);
    const totalUsers = parseInt(totalResult.rows[0].total);

    // 2. Get paginated result
    const usersQuery = `
      SELECT id, name, email, avatar, created
      FROM users
      ${whereClause}
      ORDER BY ${sortBy} ${order}
      LIMIT $${params.length + 1}
      OFFSET $${params.length + 2};
    `;

    const usersResult = await pg.query(usersQuery, [
      ...params,
      limit,
      offset
    ]);

    const users = usersResult.rows;

    // 3. Add credits for each user
    const creditQuery = `SELECT inr FROM credits WHERE uid = $1`;

    for (let user of users) {
      const creds = await pg.query(creditQuery, [user.id]);
      user.credits = creds.rows.length ? parseFloat(creds.rows[0].inr) : 0;

      // OPTIONAL: Add status (you can modify based on your system)
      user.status = "active";
    }

    return res.status(200).json({
      status: true,
      message: "Users fetched successfully.",
      data: {
        users,
        total: totalUsers,
        page,
        limit
      }
    });

  } catch (error) {
    console.error("Error fetching users:", error);
    return res
      .status(500)
      .json({ status: false, message: "Internal server error." });
  }
};


// // admin user api bet history
// const getUserApiBetHistory = async (req, res) => {
//   const { page = 1, pageSize = 10 } = req.query;

//   const pageNum = parseInt(page, 10);
//   const pageSizeNum = parseInt(pageSize, 10);

//   if (isNaN(pageNum) || pageNum < 1) {
//     return res.status(400).json({ error: "Invalid page number" });
//   }
//   if (isNaN(pageSizeNum) || pageSizeNum < 1) {
//     return res.status(400).json({ error: "Invalid page size" });
//   }

//   const offset = (pageNum - 1) * pageSizeNum;

//   try {
//     // Fetch paginated data
//     const result = await pg.query(
//       `
//       SELECT *
//       FROM goldengatextansactions
//       ORDER BY bet_timestamp DESC
//       LIMIT $1 OFFSET $2
//       `,
//       [pageSizeNum, offset]
//     );

//     // Total record count
//     const countResult = await pg.query(
//       `SELECT COUNT(*) AS total FROM bet_history`
//     );
//     const totalRecords = parseInt(countResult.rows[0].total, 10);
//     const totalPages = Math.ceil(totalRecords / pageSizeNum);

//     // Summary stats
//     const summaryResult = await pg.query(
//       `
//       SELECT 
//         COALESCE(SUM(bet_amount), 0) AS total_bet_amount,
//         COALESCE(SUM(win_amount), 0) AS total_win_amount,
//         COALESCE(SUM(CASE WHEN win_amount < bet_amount THEN bet_amount - win_amount ELSE 0 END), 0) AS total_loss_amount
//       FROM goldengatextansactions
//       `
//     );

//     const summary = summaryResult.rows[0];

//     res.json({
//       data: result.rows,
//       summary: {
//         totalBetAmount: parseFloat(summary.total_bet_amount),
//         totalWinAmount: parseFloat(summary.total_win_amount),
//         totalLossAmount: parseFloat(summary.total_loss_amount),
//       },
//       pagination: {
//         currentPage: pageNum,
//         pageSize: pageSizeNum,
//         totalRecords,
//         totalPages,
//       },
//     });
//   } catch (error) {
//     console.error("Error fetching admin bet history:", error);
//     res.status(500).json({ error: "Failed to fetch bet history records" });
//   }
// };

const getUserApiBetHistory = async (req, res) => {
  const { page = 1, pageSize = 10 } = req.query;

  const pageNum = parseInt(page, 10);
  const pageSizeNum = parseInt(pageSize, 10);

  if (isNaN(pageNum) || pageNum < 1) {
    return res.status(400).json({ error: "Invalid page number" });
  }
  if (isNaN(pageSizeNum) || pageSizeNum < 1) {
    return res.status(400).json({ error: "Invalid page size" });
  }

  const offset = (pageNum - 1) * pageSizeNum;



  try {
    // Fetch paginated data
    const result = await pg.query(
      `
      SELECT *
      FROM bet_history
      ORDER BY bet_timestamp DESC
      LIMIT $1 OFFSET $2
      `,
      [pageSizeNum, offset]
    );

    const enrichedData = result.rows.map((row) => {
      const gameInfo = findGameByUID(row.game_uid);

      return {
        ...row,
        game_name: gameInfo?.game_name || null,
        category_name: gameInfo?.category_name || null,
      };
    });

    // Total record count
    const countResult = await pg.query(
      `SELECT COUNT(*) AS total FROM bet_history`
    );
    const totalRecords = parseInt(countResult.rows[0].total, 10);
    const totalPages = Math.ceil(totalRecords / pageSizeNum);

    // Summary stats
    const summaryResult = await pg.query(
      `
      SELECT 
        COALESCE(SUM(bet_amount), 0) AS total_bet_amount,
        COALESCE(SUM(win_amount), 0) AS total_win_amount,
        COALESCE(SUM(CASE WHEN win_amount < bet_amount THEN bet_amount - win_amount ELSE 0 END), 0) AS total_loss_amount
      FROM bet_history
      `
    );

    const summary = summaryResult.rows[0];

    res.json({
      data: enrichedData,
      summary: {
        totalBetAmount: parseFloat(summary.total_bet_amount),
        totalWinAmount: parseFloat(summary.total_win_amount),
        totalLossAmount: parseFloat(summary.total_loss_amount),
      },
      pagination: {
        currentPage: pageNum,
        pageSize: pageSizeNum,
        totalRecords,
        totalPages,
      },
    });
  } catch (error) {
    console.error("Error fetching admin bet history:", error);
    res.status(500).json({ error: "Failed to fetch bet history records" });
  }
};



const userCreditTransactions = async (req, res) => {
  try {
    const { page = 1, pageSize = 10 } = req.query;

    const pageNum = parseInt(page, 10);
    const pageSizeNum = parseInt(pageSize, 10);

    if (isNaN(pageNum) || pageNum < 1) {
      return res.status(400).json({ error: "Invalid page number" });
    }
    if (isNaN(pageSizeNum) || pageSizeNum < 1) {
      return res.status(400).json({ error: "Invalid page size" });
    }

    const offset = (pageNum - 1) * pageSizeNum;

    let query = "SELECT * FROM user_credit_transactions ORDER BY created_at DESC LIMIT $1 OFFSET $2";

    const result = await pg.query(query, [pageSizeNum, offset]);

    const countResult = await pg.query(
      `SELECT COUNT(*) AS total FROM user_credit_transactions`
    );
    const totalRecords = parseInt(countResult.rows[0].total, 10);
    const totalPages = Math.ceil(totalRecords / pageSizeNum);

    return res.status(200).json({
      status: true,
      message: "userCreditTransactions fetched successfully.",
      data: result.rows,
      pagination: {
        currentPage: pageNum,
        pageSize: pageSizeNum,
        totalRecords,
        totalPages,
      },
    });
  } catch (error) {
    console.error("Error fetching userCreditTransactions list:", error);
    return res.status(500).json({
      status: false,
      message: "Internal server error.",
    });
  }
};


const updateMilestones = async (req, res) => {
  try {
    const { enabled, milestones } = req.body;

    if (!Array.isArray(milestones)) {
      return res.status(400).json({
        status: false,
        message: "Milestones must be an array",
      });
    }

    await pg.query("BEGIN");

    /* ================= VALIDATION ================= */
    // for (let i = 1; i < milestones.length; i++) {
    //   if (
    //     milestones[i].required_referrals <=
    //       milestones[i - 1].required_referrals ||
    //     milestones[i].reward <= milestones[i - 1].reward
    //   ) {
    //     await pg.query("ROLLBACK");
    //     return res.status(400).json({
    //       status: false,
    //       message: "Milestones must be increasing",
    //     });
    //   }
    // }

    /* ================= UPDATE SETTINGS ================= */
    await pg.query(`
      INSERT INTO milestone_settings (id, enabled)
      VALUES (1, $1)
      ON CONFLICT (id)
      DO UPDATE SET enabled = EXCLUDED.enabled;
    `, [enabled]);

    /* ================= SOFT DELETE OLD ================= */
    await pg.query(`
      UPDATE milestones SET is_active = FALSE;
    `);

    /* ================= INSERT NEW ================= */
    for (let i = 0; i < milestones.length; i++) {
      const m = milestones[i];

      await pg.query(
        `
        INSERT INTO milestones 
        (required_referrals, reward, sort_order, is_active)
        VALUES ($1, $2, $3, TRUE)
      `,
        [m.required_referrals, m.reward, i + 1]
      );
    }

    await pg.query("COMMIT");

    return res.status(200).json({
      status: true,
      message: "Milestones updated successfully",
    });

  } catch (error) {
    await pg.query("ROLLBACK");
    console.error("Error updating milestones:", error);

    return res.status(500).json({
      status: false,
      message: "Internal server error",
    });
  }
};


const getMilestones = async (req, res) => {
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

const getIssue = async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 10;
    const report_status = req.query.report_status || 'pending';

    const offset = (page - 1) * limit;

    const issueResult = await pg.query(
      `
        SELECT *
        FROM support_reports
        WHERE report_status = $1
        ORDER BY submission_date DESC
        LIMIT $2 OFFSET $3
        `,
      [report_status, limit, offset]
    );

    const countResult = await pg.query(
      `SELECT COUNT(*) AS total FROM support_reports WHERE report_status = $1`,
      [report_status]
    );
    const totalRecords = parseInt(countResult.rows[0].total, 10);
    const totalPages = Math.ceil(totalRecords / limit);

    res.json({
      page,
      limit,
      totalPages,
      issues: issueResult.rows,
    });
  } catch (error) {
    console.error("Error in:", error);
    res.status(500).send("Internal Server Error");
  }
};

const updateIssue = async (req, res) => {
  try {
    const { id, report_status, report_answer } = req.body;
    const result = await pg.query(
      `UPDATE support_reports SET report_status = $1, report_answer = $2 WHERE id = $3 RETURNING *`,
      [report_status, report_answer, id]
    );
    return res.status(200).json({
      status: true,
      msg: "Issue updated successfully",
      data: result.rows[0],
    });
  } catch (err) {
    console.error("Error updating issue", err);
    return res.status(500).json({ message: "Internal Server Error" });
  }
};

const createRedenvelope = async (req, res) => {
  try {
    const { id_redenvelope, money, status, for_new_users, expire_date, max_claims = 100 } = req.body;

    if (
      !id_redenvelope ||
      money === undefined ||
      !status ||
      for_new_users === undefined ||
      !expire_date ||
      !max_claims
    ) {
      return res.status(400).json({
        status: false,
        msg: "All fields are required",
      });
    }

    const forNewUsersBool =
      for_new_users === true ||
      for_new_users === "true" ||
      for_new_users === 1 ||
      for_new_users === "1";

    // id_redenvelope should uniq
    const existingRedenvelope = await pg.query(
      `SELECT * FROM redenvelopes WHERE id_redenvelope = $1`,
      [id_redenvelope]
    );
    if (existingRedenvelope.rows.length > 0) {
      return res.status(400).json({
        status: false,
        msg: "Redenvelope already exists",
      });
    }

    const result = await pg.query(
      `INSERT INTO redenvelopes 
        (id_redenvelope, money, status, for_new_users, expire_date, max_claims) 
        VALUES ($1, $2, $3, $4, $5, $6) 
        RETURNING *`,
      [id_redenvelope, money, status, forNewUsersBool, expire_date, max_claims]
    );

    return res.status(200).json({
      status: true,
      msg: "Redenvelope created successfully",
      data: result.rows[0],
    });
  } catch (err) {
    console.error("Error creating redenvelope", err);
    return res.status(500).json({ message: "Internal Server Error" });
  }
};

const getRedenvelope = async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 10;
    const status = req.query.status || 1;

    const offset = (page - 1) * limit;

    const result = await pg.query(
      `
        SELECT *
        FROM redenvelopes
        WHERE status = $1
        ORDER BY time DESC
        LIMIT $2 OFFSET $3
        `,
      [status, limit, offset]
    );

    const countResult = await pg.query(
      `SELECT COUNT(*) AS total FROM redenvelopes WHERE status = $1`,
      [status]
    );
    const totalRecords = parseInt(countResult.rows[0].total, 10);
    const totalPages = Math.ceil(totalRecords / limit);

    console.log(result);

    res.json({
      page,
      limit,
      totalPages,
      redenvelopes: result.rows,
    });
  } catch (err) {
    console.error("Error fetching redenvelope", err);
    return res.status(500).json({ message: "Internal Server Error" });
  }
};

const updateRedenvelope = async (req, res) => {
  try {
    const { id, status } = req.body;
    const result = await pg.query(
      `UPDATE redenvelopes SET status = $1 WHERE id = $2 RETURNING *`,
      [status, id]
    );
    return res.status(200).json({
      status: true,
      msg: "Redenvelope updated successfully",
      data: result.rows[0],
    });
  } catch (err) {
    console.error("Error updating redenvelope", err);
    return res.status(500).json({ message: "Internal Server Error" });
  }
};


/**
 * Fetch pending admin action notifications (withdrawals, deposits, support issues)
 */
const getAdminNotifications = async (req, res) => {
  try {
    const [withdrawRes, depositRes, issueRes] = await Promise.all([
      pg.query(`
        SELECT pt.id, pt.amount, pt.payment_type, pt.transaction_date, u.name AS user_name, u.phone AS user_phone
        FROM payment_transactions pt
        LEFT JOIN users u ON u.id = pt.uid
        WHERE pt.req_type = 'withdrawal' AND pt.status = 'pending'
        ORDER BY pt.transaction_date DESC NULLS LAST, pt.id DESC
        LIMIT 5
      `),
      pg.query(`
        SELECT pt.id, pt.amount, pt.payment_type, pt.transaction_date, u.name AS user_name, u.phone AS user_phone
        FROM payment_transactions pt
        LEFT JOIN users u ON u.id = pt.uid
        WHERE pt.req_type = 'deposit' AND pt.status = 'pending'
        ORDER BY pt.transaction_date DESC NULLS LAST, pt.id DESC
        LIMIT 5
      `),
      pg.query(`
        SELECT id, uid, subject, description, submission_date
        FROM support_reports
        WHERE report_status = 'pending'
        ORDER BY submission_date DESC NULLS LAST, id DESC
        LIMIT 5
      `).catch(() => ({ rows: [] })),
    ]);

    const [withdrawCountRes, depositCountRes, issueCountRes] = await Promise.all([
      pg.query(`SELECT COUNT(*) AS count FROM payment_transactions WHERE req_type = 'withdrawal' AND status = 'pending'`),
      pg.query(`SELECT COUNT(*) AS count FROM payment_transactions WHERE req_type = 'deposit' AND status = 'pending'`),
      pg.query(`SELECT COUNT(*) AS count FROM support_reports WHERE report_status = 'pending'`).catch(() => ({ rows: [{ count: 0 }] })),
    ]);

    const withdrawalCount = parseInt(withdrawCountRes.rows[0]?.count || 0, 10);
    const depositCount = parseInt(depositCountRes.rows[0]?.count || 0, 10);
    const issueCount = parseInt(issueCountRes.rows[0]?.count || 0, 10);
    const totalCount = withdrawalCount + depositCount + issueCount;

    const notifications = [
      ...withdrawRes.rows.map((row) => ({
        id: `withdrawal-${row.id}`,
        type: 'withdrawal',
        title: 'New Withdrawal Request',
        description: `${row.user_name || row.user_phone || 'User'} requested ৳${Number(row.amount || 0).toLocaleString()}`,
        amount: Number(row.amount || 0),
        createdAt: row.transaction_date,
        link: '/withdrawal-list',
      })),
      ...depositRes.rows.map((row) => ({
        id: `deposit-${row.id}`,
        type: 'deposit',
        title: 'Pending Deposit Request',
        description: `${row.user_name || row.user_phone || 'User'} submitted ৳${Number(row.amount || 0).toLocaleString()}`,
        amount: Number(row.amount || 0),
        createdAt: row.transaction_date,
        link: '/recharge-list',
      })),
      ...issueRes.rows.map((row) => ({
        id: `issue-${row.id}`,
        type: 'issue',
        title: row.subject || 'Pending Support Issue',
        description: row.description ? String(row.description).slice(0, 80) : `Ticket #${row.id} awaiting response`,
        amount: null,
        createdAt: row.submission_date,
        link: '/pending-issues',
      })),
    ].sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

    return res.status(200).json({
      status: true,
      totalCount,
      counts: {
        withdrawals: withdrawalCount,
        deposits: depositCount,
        issues: issueCount,
      },
      notifications,
    });
  } catch (error) {
    console.error('Error fetching admin notifications:', error);
    return res.status(500).json({ status: false, message: 'Failed to load notifications.' });
  }
};

module.exports = {
  createRedenvelope,
  getRedenvelope,
  updateRedenvelope,

  userCreditTransactions,

  updateIssue,
  getIssue,


  getDashboardData,
  getUserApiBetHistory,
  getAllUsers,



  adminLogin,
  createAdmin,
  sendForgotPasswordOtp,
  forgotPassword,
  changePassword,
  changeEmail,

  createDepositBonus,
  getDepositBonus,
  updateDepositBonus,
  deleteDepositBonus,

  createLevelBetCommission,
  getLevelBetCommission,
  updateLevelBetCommission,
  deleteLevelBetCommission,


  createLevelDepositCommission,
  getLevelDepositCommission,
  updateLevelDepositCommission,
  deleteLevelDepositCommission,

  createLevel,
  getLevel,
  updateLevel,
  deleteLevel,

  getStatelist,
  updateState,

  checkStateIsAllowed,

  profile,
  adminList,
  toggleStaffStatus,
  resetStaffPassword,
  deleteStaff,
  handoverPrimaryAdmin,

  adminUpdateSubAdminCredit,

  updateCountry,
  getCountrylist,
  checkCountryIsAllowed,

  getMilestones,
  updateMilestones,
  getAdminNotifications

};
