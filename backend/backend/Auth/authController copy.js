const md5 = require('md5');
const pg = require('../General/Model'); // Import your database model
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const _ = require("lodash");
const { WALLET, BALANCE } = require('../config');
const H = require("../General/Helper");

let avatarUrl = (process.env.APP_BASE_URL || "https://api.kunj090.bet") + "/uploads/";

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
    const { email, password } = req.body;

    // Validate input fields
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required.' });
    }

    // Query the admin table for the given email
    const admin = await pg.query(
      'SELECT * FROM users WHERE email = $1',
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
      process.env.JWT_ACCESS_TOKEN,
      { expiresIn: '1d' }
    );

    // Update the token in the database
    await pg.query(
      'UPDATE users SET token = $1 WHERE email = $2',
      [md5(accessToken), email]
    );

    // Return the token and success response
    return res.status(200).json({
      message: 'Login Successfully!',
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
  } catch (error) {
    console.error('Error during admin login:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

/**
 * Creates a new admin user.
 */

exports.userRegister = async (req, res) => {
  try {
    let { phone, username, password, email, refree, user_wallet_address } = req.body;

    // --------------------
    // 1️⃣ DEFAULT VALUES
    // --------------------

    if (!user_wallet_address) {
      return res.status(400).json({
        status: false,
        message: "User wallet address is required",
      });
    }

    const isUserExists = await pg.query(
      "SELECT * FROM users WHERE user_wallet_address = $1",
      [user_wallet_address]
    );
    const walletUser = isUserExists.rows[0];

    if (walletUser) {
      // Generate JWT token
      const timeNow = Date.now();
      const accessToken = jwt.sign(
        {
          user: { id: walletUser.id, email: walletUser.email },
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
        message: 'Login Successfully!',
        status: true,
        token: accessToken,
        data: {
          status: true,
          uid: walletUser.id,
          token: accessToken,
          name: walletUser.name,
          email: walletUser.email,
          credit: walletUser.balance,
          friends: walletUser.friends,
          avatar: walletUser.avatar,
        },
        value: md5(accessToken),
      });
    }



    if (!phone) phone = generateUniqueNumberCodeByDigit(10);
    if (!username) username = "Member" + generateUniqueNumberCodeByDigit(5);
    if (!email) email = `Member${generateUniqueNumberCodeByDigit(5)}@gmail.com`;
    if (!refree) refree = "MemfLQdz"; // Default referral code if not provided
    if (!password) password = user_wallet_address;

    // --------------------
    // 2️⃣ BASIC VALIDATION
    // --------------------
    if (!password) {
      return res.status(400).json({
        status: false,
        message: "Password is required",
      });
    }

    // --------------------
    // 3️⃣ DUPLICATE CHECKS
    // --------------------
    const emailCheck = await pg.query(
      "SELECT id FROM users WHERE email = $1",
      [email]
    );
    if (emailCheck.rows.length) {
      return res.status(409).json({
        status: false,
        message: "Email already taken",
      });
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

    const uid = Number(H.randomIntger(10));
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

    // --------------------
    // 6️⃣ TRANSACTION START
    // --------------------
    await pg.query("BEGIN");

    await pg.query(
      `
      INSERT INTO users
      (id, name, email, password, password2, avatar, friends, wallet,
       profit_low, profit_high, profit, referalcode, refree,
       referral_link, total_signup_bonus_amount, phone, user_wallet_address)
      VALUES
      ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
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
        user_wallet_address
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

    // Generate JWT token
    const timeNow = Date.now();
    const accessToken = jwt.sign(
      {
        user: { id: adminData.id, email: adminData.email },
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
