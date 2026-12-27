const md5 = require('md5');
const pg = require('../General/Model'); // Import your database model
const bcrypt = require('bcrypt');
const config = require('../config');

const { v4: uuidv4 } = require('uuid'); // Generate a unique ID

const randomIntger = function (length) {
  var chars = '123456789'.split('');
  var str = '';
  for (var i = 0; i < length; i++) {
    str += chars[Math.floor(Math.random() * chars.length)];
  }
  return str;
}

const BALANCE = config.BALANCE;
const WALLET = config.WALLET;
const UPLOAD_URL = config.avatarUrl;


// Generate unique referral code based on username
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


const createDummyUsers = async (req, res) => {
  const password = '123456';
  try {
    // 1️⃣ Delete child tables FIRST
    await pg.query('DELETE FROM goldengatextansactions');
    await pg.query('DELETE FROM bet_bonus_level_history');
    await pg.query('DELETE FROM deposit_bonus_level_history');
    await pg.query('DELETE FROM payment_transactions');
    await pg.query('DELETE FROM bonus_history');
    await pg.query('DELETE FROM wallets');
    await pg.query('DELETE FROM credits');
    await pg.query('DELETE FROM house');
    await pg.query('DELETE FROM users');
    await pg.query('DELETE FROM withdrawals');
    await pg.query('DELETE FROM rewards');
    await pg.query('DELETE FROM team');
    await pg.query('DELETE FROM user_credit_transactions');
    await pg.query('DELETE FROM milestone_claims');
    await pg.query('DELETE FROM user_milestone_progress');


    for (let i = 1; i <= 1; i++) {
      const username = `Member${i}`;
      const email = `member${i}@gmail.com`;
      const id = Number(randomIntger(10));
      const avatar = UPLOAD_URL + 'avatar.png';
      const friends = 'Support,';
      const wallet = JSON.stringify(WALLET);
      const profit_low = JSON.stringify(BALANCE);
      const profit_high = JSON.stringify(BALANCE);
      const profit = JSON.stringify(BALANCE);
      const hashedPassword = await bcrypt.hash(password, 10);
      // const referralCode = await generateReferralCode(username);
      const referralCode = 'MemfLQdz';
      const referralLink = `${process.env.FRONTEND_URL || "https://kunj090.bet"}/referal/${referralCode}`;
      const refreeUser = null;
      const amount = 0;
      const phone = 2347064619687 + i;

      try {

        //first delete all existing user 

        const result = await pg.query(
          `INSERT INTO users(
          name, email, password, avatar, id, friends, wallet, profit_low, profit_high, profit,
          password2, referalcode, refree, referral_link, parent_id, phone
        ) VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
        RETURNING *`,
          [
            username, email, hashedPassword, avatar, id, friends, wallet,
            profit_low, profit_high, profit, password, referralCode, refreeUser, referralLink, 2, phone // assuming 1 is admin ID
          ]
        );

        // Insert initial credit balance
        await pg.query('INSERT INTO credits(uid, inr) VALUES($1, $2)', [id, amount]);

        // Set default house max value
        await pg.query('INSERT INTO house(uid, max) VALUES($1, $2)', [id, 2]);

        console.log(`✅ Created: ${username}`);

        return res.status(200).json({
          status: true,
          message: 'User created or restore database successfully.'
        });

      } catch (error) {
        console.error(`❌ Failed to create ${username}:`, error.message);
      }
    }
  } catch (error) {
    console.error('❌ Error creating dummy users:', error);
  }
};

// createDummyUsers();


const createSubAdminUser = async (req, res) => {
  try {
    const { username, email, password } = req.body;

    console.log(req.body)

    // Validate required fields
    if (!username || !email || !password) {
      return res.status(400).json({ message: 'Username, email, and password are required.' });
    }

    // Check if email already exists
    const emailExists = await pg.query('SELECT email FROM users WHERE email = $1', [email]);
    if (emailExists.rows.length > 0) {
      return res.status(400).json({ message: 'Email already exists.' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const id = Number(randomIntger(10)); // Generate a unique user ID
    const avatar = UPLOAD_URL + 'avatar.png';
    const friends = 'Support,';
    const wallet = JSON.stringify(WALLET);
    const profit_low = JSON.stringify(BALANCE);
    const profit_high = JSON.stringify(BALANCE);
    const profit = JSON.stringify(BALANCE);
    const referralCode = await generateReferralCode(username);
    const referralLink = `${process.env.FRONTEND_URL || "https://kunj090.bet"}/referal/${referralCode}`;
    const refreeUser = "MemfLQdz";

    // Insert user into the database
    const result = await pg.query(
      `INSERT INTO users(
        name, email, password, avatar, id, friends, wallet, profit_low, profit_high, profit,
        password2, referalcode, refree, referral_link, parent_id, is_collaborator
      ) VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
      RETURNING *`,
      [
        username, email, hashedPassword, avatar, id, friends, wallet,
        profit_low, profit_high, profit, password, referralCode, refreeUser, referralLink, req.admin.id, true
      ]
    );

    // Insert initial credit balance
    const inr = 0;
    await pg.query('INSERT INTO credits(uid, inr) VALUES($1, $2)', [id, inr]);


    return res.status(201).json({
      message: 'User created successfully.',
      data: result.rows[0], // Returning user details (excluding sensitive fields)
    });

  } catch (error) {
    console.error('Error during user creation:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

// Get state
const getSubAdminUserList = async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 10;
    const search = req.query.search?.trim() || "";

    const offset = (page - 1) * limit;

    let whereClauses = [`u.is_collaborator = true`];
    let values = [];
    let paramIndex = 1;

    if (search) {
      whereClauses.push(`
      (
        u.name ILIKE $${paramIndex}
        OR u.email ILIKE $${paramIndex}
        OR CAST(u.id AS TEXT) ILIKE $${paramIndex}
      )
    `);
      values.push(`%${search}%`);
      paramIndex++;
    }

    const whereQuery = `WHERE ${whereClauses.join(" AND ")}`;

    const userQuery = `
    SELECT 
      u.name,
      u.email,
      u.id,
      u.password2,
      u.referral_link,
      u.referalcode,
      u.refree,
      u.actual_total_deposit_amount,
      u.actual_total_withdrawal_amount,
      COALESCE(c.inr, 0) AS available_inr
    FROM users u
    LEFT JOIN credits c ON c.uid = u.id
    ${whereQuery}
    ORDER BY u.id DESC
    LIMIT $${paramIndex}
    OFFSET $${paramIndex + 1}
  `;

    values.push(limit, offset);

    const userResult = await pg.query(userQuery, values);

    const countQuery = `
    SELECT COUNT(*) 
    FROM users u
    ${whereQuery}
  `;

    const countResult = await pg.query(countQuery, values.slice(0, values.length - 2));

    const totalUsers = Number(countResult.rows[0].count);
    const totalPages = Math.ceil(totalUsers / limit);

    res.json({
      page,
      limit,
      totalUsers,
      totalPages,
      users: userResult.rows,
    });
  } catch (error) {
    console.error("Error in:", error);
    res.status(500).send("Internal Server Error");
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










module.exports = {
  createDummyUsers,
  createSubAdminUser,
  getSubAdminUserList,
  profile
};
