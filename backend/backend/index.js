const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const express = require("express");
const server = express();
const app = require("http").createServer(server);
const multer = require("multer");
const bcrypt = require("bcryptjs");
const { convertToUSDT } = require("./conversiontousdt");
const nodemailer = require("nodemailer");
const randomstring = require("randomstring");
const bodyParser = require("body-parser");
const axios = require("axios");
const compr = require("compression");
const siofu = require("socketio-file-upload");
const cors = require("cors");
var pg = require("./General/Model");
const xss = require("xss-clean");
const helmet = require("helmet");
const _ = require("lodash");
const cluster = require("cluster");
const totalCPUs = require("os").cpus().length;

require("./vaultpro/distributejob");
require("./vaultpro/updatedatejob");
require("./Cashback/cashbackJob");

const { getCashbackStatus, getCashbackHistory } = require("./Cashback/cashbackController");
const { getDailySignInStatus, claimDailySignIn } = require("./DailySignIn/dailySignInController");

const payment = require("./PaymetGateway/paymentGateway");
const admin = require("./Admin/adminRoute");
const subadmin = require("./Admin/subAdminRoute");

// General Config
var config = require("./config");
const authenticateAdmin = require("./Admin/middleware");
const { SendOtpLess } = require("./helpers/SendOtpLess");
const {
  userLogin,
  userRegister,
  getUserMilestones,
  setWithdrawalPassword,
  checkWithdrawalPassword,
  getMilestones,
  claimMilestone,
  getCaptcha,
  sendEmailOtp,
  sendSmsForgotOtp,
  resetPasswordWithOtp,
} = require("./Auth/authController");
const verifyToken = require("./middleware/auth");
const { getGameLaunchUrl, huidiCallback } = require("./GumiSoftApi");
const { processValidReferral } = require("./processValidReferral");
const { oroplayBalance, oroplayTransaction, oroplayBatchTransactions, getGameLaunchUrlOroPlay, getVendorsListOroPlay, getGamesListOroPlay, getGameDetailOroPlay, getAllCategoriesWithGamesOroPlay, getBettingHistoryByIdOroPlay, getBettingHistoryByDateOroPlay, getBettingDetailPageUrlOroPlay, getAgentBalanceOroPlay, setUserRtpOroPlay, getUserRtpOroPlay, resetUsersRtpOroPlay, setUsersRtpBulkOroPlay, getActiveUsersOroPlay, sendCallOroPlay, cancelCallOroPlay, getCallHistoriesOroPlay, oroplayAuthMiddleware } = require("./OroPlayGame");
const { gameAuthMiddleware, getInHouseState, playInstantRound, startMultiStepRound, stepMultiStepRound, tickCrashRound, cashoutMultiStepRound } = require("./InHouseArcade");

if (!config.developer && cluster.isMaster) {
  console.log(`Number of CPUs is ${totalCPUs}`);
  console.log(`Master ${process.pid} is running`);

  // Fork workers.
  for (let i = 0; i < totalCPUs; i++) {
    cluster.fork();
  }

  cluster.on("exit", (worker, code, signal) => {
    console.log(`worker ${worker.process.pid} died`);
    console.log("Let's fork another worker!");
    cluster.fork();
  });
} else {
  // See the react auth blog in which cors is required for access
  server.use((req, res, next) => {
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-type,Authorization,x-game-session",
    );
    next();
  });

  // parse application/x-www-form-urlencoded
  server.use(
    bodyParser.urlencoded({
      extended: false,
    }),
  );

  // parse application/json
  server.use(bodyParser.json());
  server.use(
    cors({
      origin: "*",
      credentials: true,
      allowedHeaders: ["Content-Type", "Authorization", "x-game-session"],
    }),
  );
  // setup viewEngine
  // configViewEngine(server);
  // init Web Routes
  // routes.initWebRouter(server);
  //Server Security
  server.use(
    helmet({
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: "cross-origin" },
    }),
  );
  server.use(xss());
  server.use(compr());
  server.use("/payment", payment);
  server.use("/admin", admin);
  server.use("/admin", subadmin);
  server.set("trust proxy", true);

  //Upload Image
  server.use(siofu.router);

  console.log(`Worker ${process.pid} started`);

  // Configure multer for file storage
  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      cb(null, path.join(__dirname, "uploads")); // Set destination folder for uploads
    },
    filename: (req, file, cb) => {
      const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
      cb(null, uniqueSuffix + "-" + file.originalname); // Rename file for uniqueness
    },
  });

  const upload = multer({ storage: storage });

  server.use(express.text());
  // Webhook endpoint to handle deposit notifications

  server.get("/", function (req, res, next) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.sendStatus(403);
  });

  async function getUserBalance(userCode) {
    try {
      const result = await pg.query("SELECT usdt FROM credits WHERE uid = $1", [
        userCode,
      ]);
      return result.rows.length ? result.rows[0].usdt : 0;
    } catch (err) {
      console.error("Error fetching user balance", err);
      throw err;
    }
  }

  async function updateUserBalance(userCode, newBalance) {
    // This is a placeholder function, replace with actual database logic
    try {
      const safeBalance = Math.max(0, parseFloat(newBalance) || 0);
      const result = await pg.query(
        "UPDATE credits SET usdt = $1 WHERE uid = $2 RETURNING *",
        [safeBalance, userCode],
      );
      return result.rows.length > 0;
    } catch (err) {
      console.error("Error updating user balance", err);
      return false;
    }
  }

  async function getBalanceInfo(req, res) {
    const { user_code } = req.body;

    try {
      const userBalance = await getUserBalance(user_code);
      res.json({
        status: 1,
        msg: "SUCCESS",
        user_balance: userBalance,
      });
    } catch (error) {
      res.json({
        status: 0,
        user_balance: 0,
        msg: "INTERNAL_ERROR",
      });
    }
  }

  async function setTransaction(req, res) {
    const { user_code, game_type, method, user_balance } = req.body;
    let bet_money, win_money, provider_code, game_code, type, txn_id, txn_type;

    if (game_type === "live" && req.body.live) {
      ({
        bet_money,
        win_money,
        provider_code,
        game_code,
        type,
        txn_id,
        txn_type,
      } = req.body.live);
    } else if (game_type === "slot" && req.body.slot) {
      ({
        bet_money,
        win_money,
        provider_code,
        game_code,
        type,
        txn_id,
        txn_type,
      } = req.body.slot);
    } else {
      return res.json({ status: 0, msg: "INVALID_GAME_TYPE" });
    }

    try {
      const userBalance = await getUserBalance(user_code);

      if (userBalance < bet_money) {
        console.error(
          `User ${user_code} has insufficient funds for the transaction.`,
        );
        return res.json({
          status: 0,
          msg: "INSUFFICIENT_USER_FUNDS",
        });
      }

      const newBalance = Math.max(0, userBalance - bet_money + win_money);
      await updateUserBalance(user_code, newBalance);

      const transactionQuery =
        game_type === "live"
          ? `INSERT INTO transaction_live (method, user_code, user_balance, game_type, provider_code, game_code, type, bet_money, win_money, txn_id, txn_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`
          : `INSERT INTO transaction_slot (method, user_code, user_balance, game_type, provider_code, game_code, type, bet_money, win_money, txn_id, txn_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`;

      await pg.query(transactionQuery, [
        method,
        user_code,
        newBalance,
        game_type,
        provider_code,
        game_code,
        type,
        bet_money,
        win_money,
        txn_id,
        txn_type,
      ]);

      console.log(
        `Transaction successful for user ${user_code}. New balance: ${newBalance}. Bet: ${bet_money}. Win: ${win_money}. User balance before transaction: ${userBalance}`,
      );

      res.json({
        status: 1,
        user_balance: newBalance,
        msg: "SUCCESS",
      });
    } catch (error) {
      console.error("Error processing transaction", error);
      res.json({
        status: 0,
        user_balance: 0,
        msg: "SITE_ERROR_1",
      });
    }
  }

  async function getUserBalanceNew(userCode) {
    try {
      const result = await pg.query("SELECT usdt FROM credits WHERE uid = $1", [
        userCode,
      ]);
      if (result.rows.length > 0) {
        const balance = parseFloat(result.rows[0].usdt).toFixed(2);
        return balance;
      } else {
        return "0.00";
      }
    } catch (err) {
      console.error("Error fetching user balance", err);
      throw new Error("Internal Server Error");
    }
  }
  async function updateUserBalanceNew(userCode, newBalance) {
    try {
      const safeBalance = Math.max(0, parseFloat(newBalance) || 0);
      const result = await pg.query(
        "UPDATE credits SET usdt = $1 WHERE uid = $2",
        [safeBalance, userCode],
      );
      return result.rowCount > 0;
    } catch (err) {
      console.error("Error updating user balance", err);
      return false;
    }
  }

  server.post("/change-password", verifyToken, async (req, res) => {
    try {
      const { currentPassword, newPassword } = req.body;

      const uid = req.user.id; // from JWT

      if (!currentPassword || !newPassword) {
        return res.status(400).json({ status: false, error: "Missing fields" });
      }

      // Get user by uid
      const result = await pg.query(
        "SELECT password, phone FROM users WHERE id = $1",
        [uid],
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ status: false, error: "User not found" });
      }

      const user = result.rows[0];

      // Compare current password
      const isMatch = await bcrypt.compare(currentPassword, user.password);
      if (!isMatch) {
        return res
          .status(401)
          .json({ status: false, error: "Incorrect current password" });
      }

      // Hash new password
      const hash = await bcrypt.hash(newPassword, 10);

      // Update password
      await pg.query("UPDATE users SET password = $1 WHERE id = $2", [
        hash,
        uid,
      ]);

      // ⚠️ Don't store plain password in DB (unsafe!)
      // If you really need it for some reason:
      await pg.query("UPDATE users SET password2 = $1 WHERE id = $2", [
        newPassword,
        uid,
      ]);

      return res.json({
        status: true,
        message: "Password updated successfully",
      });
    } catch (err) {
      console.error("Error updating password:", err);
      return res
        .status(500)
        .json({ status: false, error: "Internal server error" });
    }
  });

  //vault pro

  // Helper function to calculate a date 30 days from now
  const getIncomeDate = () => {
    const incomeDate = new Date();
    incomeDate.setDate(incomeDate.getDate() + 30);
    return incomeDate;
  };

  // API to get referral code by UID
  server.get("/get-referral-code/:uid", async (req, res) => {
    const { uid } = req.params;

    try {
      // Fetch the referral code from the users table
      const userQuery = await pg.query(
        "SELECT referalcode FROM users WHERE id = $1",
        [uid],
      );

      if (userQuery.rowCount === 0) {
        return res.status(404).json({ error: "User not found" });
      }

      const { referalcode } = userQuery.rows[0];
      res.json({ referralCode: referalcode ?? "No Code" });
    } catch (error) {
      console.error("Error fetching referral code:", error.message);
      res.status(500).json({ error: "Failed to fetch referral code" });
    }
  });

  server.put("/api/edit-profile", verifyToken, async (req, res) => {
    try {
      const uid = req.user.id; // from JWT
      const { username, selectedImage, password } = req.body;

      if (!username) {
        return res.status(400).json({
          status: false,
          message: "Username is required",
        });
      }

      // Check if user exists
      const userCheck = await pg.query("SELECT id FROM users WHERE id = $1", [
        uid,
      ]);

      if (userCheck.rowCount === 0) {
        return res.status(404).json({
          status: false,
          message: "User not found",
        });
      }

      let query;
      let values;

      if (password) {
        const hashedPassword = await bcrypt.hash(password, 10);

        query = `
        UPDATE users 
        SET name = $1, avatar = $2, password = $3
        WHERE id = $4
        RETURNING id, name, email, avatar
      `;

        values = [username, selectedImage || null, hashedPassword, uid];
      } else {
        query = `
        UPDATE users 
        SET name = $1, avatar = $2
        WHERE id = $3
        RETURNING id, name, email, avatar
      `;

        values = [username, selectedImage || null, uid];
      }

      const result = await pg.query(query, values);

      return res.status(200).json({
        status: true,
        message: "Profile updated successfully",
        data: result.rows[0],
      });
    } catch (error) {
      console.error("Error updating profile:", error);
      return res.status(500).json({
        status: false,
        message: "Internal server error",
      });
    }
  });

  server.put("/admin/editProfile", async (req, res) => {
    const {
      uid,
      username,
      selectedImage,
      password,
      is_blocked,
      withdrawal_password,
    } = req.body;

    if (!uid || !username) {
      return res
        .status(400)
        .json({ error: "User ID and Username are required" });
    }

    try {
      const userExistsQuery = await pg.query(
        "SELECT id FROM users WHERE id = $1",
        [uid],
      );

      if (userExistsQuery.rowCount === 0) {
        return res.status(404).json({ error: "User not found" });
      }

      let fields = [];
      let values = [];
      let index = 1;

      // Always update name & avatar
      fields.push(`name = $${index++}`);
      values.push(username);

      fields.push(`avatar = $${index++}`);
      values.push(selectedImage || null);

      // Optional: password
      if (password) {
        const hashedPassword = await bcrypt.hash(password, 10);

        fields.push(`password = $${index++}`);
        values.push(hashedPassword);

        fields.push(`password2 = $${index++}`);
        values.push(password);

        if (withdrawal_password) {
          fields.push(`withdrawal_password = $${index++}`);
          values.push(withdrawal_password);
        }
      }

      // Optional: block status
      if (typeof is_blocked === "boolean") {
        fields.push(`is_blocked = $${index++}`);
        values.push(is_blocked);
      }

      // Optional: withdrawal password (if not included above)
      if (!password && withdrawal_password) {
        fields.push(`withdrawal_password = $${index++}`);
        values.push(withdrawal_password);
      }

      // Add WHERE condition
      values.push(uid);

      const query = `
      UPDATE users 
      SET ${fields.join(", ")} 
      WHERE id = $${index}
    `;

      await pg.query(query, values);

      res.json({ message: "Profile updated successfully" });
    } catch (error) {
      console.error("Error updating profile:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  server.put("/admin/blockUser", async (req, res) => {
    const { uid, is_blocked, block_reason } = req.body;

    // Validate required fields
    if (!uid || typeof is_blocked !== "boolean") {
      return res.status(400).json({
        error: "User ID and is_blocked (boolean) are required",
      });
    }

    try {
      // Check if the user exists
      const userExistsQuery = await pg.query(
        "SELECT id FROM users WHERE id = $1",
        [uid],
      );

      if (userExistsQuery.rowCount === 0) {
        return res.status(404).json({ error: "User not found" });
      }

      // Build update query
      const updateQuery = `
      UPDATE users
      SET
        is_blocked = $1,
        block_reason = $2
      WHERE id = $3
    `;

      const updateValues = [
        is_blocked,
        is_blocked ? (block_reason ?? null) : null, // clear reason if unblocked
        uid,
      ];

      await pg.query(updateQuery, updateValues);

      res.json({
        message: is_blocked
          ? "User blocked successfully"
          : "User unblocked successfully",
      });
    } catch (error) {
      console.error("Error updating user block status:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  // API to get referral code by UID
  server.get("/get-referral-link/:uid", async (req, res) => {
    const { uid } = req.params;

    try {
      // Fetch the referral code from the users table
      const userQuery = await pg.query(
        "SELECT referral_link FROM users WHERE id = $1",
        [uid],
      );
      if (userQuery.rowCount === 0) {
        return res.status(404).json({ error: "User not found" });
      }

      const referalLink = userQuery.rows[0]["referral_link"];
      res.json({ referralLink: referalLink ?? "No Link" });
    } catch (error) {
      console.error("Error fetching referral link:", error.message);
      res.status(500).json({ error: "Failed to fetch referral link" });
    }
  });
  server.get("/verify-referral-code/:referralCode", async (req, res) => {
    const { referralCode } = req.params;

    if (!referralCode) {
      return res.status(400).json({ error: "Referral code is required" });
    }

    try {
      // Check if the referral code exists in the users table
      const referralQuery = await pg.query(
        "SELECT 1 FROM users WHERE referalcode = $1",
        [referralCode],
      );

      if (referralQuery.rowCount > 0) {
        return res.json({ valid: true }); // Referral code is valid
      } else {
        return res.json({ valid: false }); // Referral code not found
      }
    } catch (error) {
      console.error("Error verifying referral code:", error.message);
      res.status(500).json({ error: "Failed to verify referral code" });
    }
  });

  server.get("/api/members", verifyToken, async (req, res) => {
    const uid = req.user.id;

    try {
      // Step 1: Fetch username from users table
      const userResult = await pg.query(
        "SELECT name FROM users WHERE id = $1",
        [uid],
      );

      if (userResult.rows.length === 0) {
        return res.status(404).json({ message: "User not found" });
      }

      const ownername = userResult.rows[0].name;

      // Step 2: Fetch total members and member list (NULL-safe)
      const teamResult = await pg.query(
        `
      SELECT 
        COUNT(*) AS total_members,
        COALESCE(ARRAY_AGG(membername), '{}') AS members
      FROM team
      WHERE ownername = $1
      `,
        [ownername],
      );

      const totalMembers = Number(teamResult.rows[0].total_members);
      const members = teamResult.rows[0].members; // always array

      // Step 3: Fetch rewards ONLY if members exist
      let rewardsMap = {};

      if (members.length > 0) {
        const rewardsResult = await pg.query(
          `
        SELECT 
          membername, 
          COALESCE(SUM(amount), 0) AS total_amount
        FROM rewards
        WHERE ownername = $1
          AND membername = ANY($2)
        GROUP BY membername
        `,
          [ownername, members],
        );

        rewardsMap = rewardsResult.rows.reduce((acc, row) => {
          acc[row.membername] = Number(row.total_amount);
          return acc;
        }, {});
      }

      // Step 4: Combine members with rewards
      const membersWithRewards = members.map((member) => ({
        membername: member,
        total_commission: rewardsMap[member] || 0,
      }));

      // Step 5: Response
      return res.status(200).json({
        ownername,
        totalMembers,
        members: membersWithRewards,
      });
    } catch (err) {
      console.error("Error fetching members data", err);
      return res.status(500).json({ message: "Internal Server Error" });
    }
  });

  // API route to get rewards based on uid and filter (today or all)
  server.get("/api/rewards", verifyToken, async (req, res) => {
    const uid = req.user.id;
    const filter = req.query.filter; // 'today' or 'all'

    try {
      // Step 1: Fetch the username (ownername) from the users table based on the uid
      const userResult = await pg.query(
        "SELECT name FROM users WHERE id = $1",
        [uid],
      );

      // If no user is found with the given uid
      if (userResult.rows.length === 0) {
        return res.status(404).json({ message: "User not found" });
      }

      const ownername = userResult.rows[0].name;

      // Step 2: Prepare the base query to fetch rewards data
      let query = "SELECT * FROM rewards WHERE ownername = $1";
      let params = [ownername];

      // Step 3: Modify the query based on the filter
      if (filter === "today") {
        query += ' AND "createdAt"::date = CURRENT_DATE'; // Fetch only today's data
      }

      const rewardsResult = await pg.query(query, params);

      // Step 4: Calculate the total amount
      const totalAmountResult = await pg.query(
        "SELECT SUM(amount) AS total_amount FROM rewards WHERE ownername = $1" +
        (filter === "today" ? ' AND "createdAt"::date = CURRENT_DATE' : ""),
        [ownername],
      );

      const totalAmount = totalAmountResult.rows[0].total_amount || 0;

      // Step 5: Return the rewards data and total amount
      return res.status(200).json({
        ownername,
        totalAmount,
        rewards: rewardsResult.rows,
      });
    } catch (err) {
      console.error("Error fetching rewards data", err);
      return res.status(500).json({ message: "Internal Server Error" });
    }
  });

  server.get("/api/myAffiliate", verifyToken, async (req, res) => {
    const uid = req.user.id;
    const filter = req.query.filter; // 'today' or 'all'

    try {
      // Step 1: Fetch the username (ownername) from the users table based on the uid
      const userResult = await pg.query(
        "SELECT name FROM users WHERE id = $1",
        [uid],
      );

      // If no user is found with the given uid
      if (userResult.rows.length === 0) {
        return res.status(404).json({ message: "User not found" });
      }

      const ownername = userResult.rows[0].name;

      // Step 2: Count total referrals (totalFriends)
      const friendsResult = await pg.query(
        "SELECT COUNT(*) AS total_friends, ARRAY_AGG(membername) AS members FROM team WHERE ownername = $1",
        [ownername],
      );

      const totalFriends = friendsResult.rows[0].total_friends || 0;

      // Step 3: Calculate the total referral reward
      const totalAmountQuery = `
        SELECT SUM(amount) AS total_amount
        FROM rewards
        WHERE ownername = $1
        ${filter === "today" ? 'AND "createdAt"::date = CURRENT_DATE' : ""}
      `;

      const totalAmountResult = await pg.query(totalAmountQuery, [ownername]);
      const referalReward = totalAmountResult.rows[0].total_amount || 0;

      // Step 4: Get bet level commission
      const betLevelBonusQuery = `
        SELECT SUM(bonus_amt) AS total_amount
        FROM bet_bonus_level_history
        WHERE phone = $1
      `;

      const betLevelBonus = await pg.query(betLevelBonusQuery, [uid]);
      const betLevelBonusAmount = betLevelBonus.rows[0].total_amount || 0;

      // Step 5: Get deposit level commission
      const depositLevelBonusQuery = `
        SELECT SUM(bonus_amt) AS total_amount
        FROM deposit_bonus_level_history
        WHERE phone = $1
      `;

      const depositLevelBonus = await pg.query(depositLevelBonusQuery, [uid]);
      const depositLevelBonusAmount =
        depositLevelBonus.rows[0].total_amount || 0;

      // Step 6: Calculate final values
      const totalRewardAmount =
        referalReward + betLevelBonusAmount + depositLevelBonusAmount;
      const totalReferralReward = referalReward;
      const totalCommissionReward =
        betLevelBonusAmount + depositLevelBonusAmount;

      // Step 7: Return the response
      return res.status(200).json({
        ownername,
        totalFriends,
        totalRewardAmount,
        totalReferralReward,
        totalCommissionReward,
        betLevelBonusAmount,
        depositLevelBonusAmount,
      });
    } catch (err) {
      console.error("Error fetching rewards data", err);
      return res.status(500).json({ message: "Internal Server Error" });
    }
  });

  server.get("/api/myproifle/:uid", async (req, res) => {
    const uid = req.params.uid;

    try {
      // Step 1: Fetch the username (ownername) from the users table based on the uid
      const userResult = await pg.query("SELECT * FROM users WHERE id = $1", [
        uid,
      ]);

      const balanceResult = await pg.query(
        "SELECT inr FROM credits WHERE uid = $1",
        [uid],
      );

      // Merge balance into userResult safely
      if (userResult.rows.length > 0) {
        const rawBal = balanceResult.rows.length > 0 ? parseFloat(balanceResult.rows[0].inr) : 0;
        userResult.rows[0].balance = Math.max(0, isNaN(rawBal) ? 0 : rawBal);
      }

      // If no user is found with the given uid
      if (userResult.rows.length === 0) {
        return res.status(404).json({ message: "User not found" });
      }

      // Step 5: Return the rewards data and total amount
      return res.status(200).json({
        status: true,
        msg: "User fetch successfully",
        data: userResult.rows,
      });
    } catch (err) {
      console.error("Error fetching rewards data", err);
      return res.status(500).json({ message: "Internal Server Error" });
    }
  });

  server.get("/api/myprofile", verifyToken, async (req, res) => {
    try {
      const uid = req.user.id;

      const result = await pg.query(
        `
      SELECT 
         u.id,
        u.name,
        u.email,
        u.phone,
        u.created,
        u.avatar,
        u.referral_link,
        u.referalcode,
        u.total_signup_bonus_amount,
        u.total_deposit_bonus_amount,
        u.total_bet_amount,
        u.total_win_amount,
        COALESCE(c.inr, 0) AS balance
      FROM users u
      LEFT JOIN credits c ON u.id = c.uid
      WHERE u.id = $1
      `,
        [uid],
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ message: "User not found" });
      }

      return res.status(200).json({
        status: true,
        msg: "User fetch successfully",
        data: result.rows[0],
      });
    } catch (err) {
      console.error("Error fetching profile", err);
      return res.status(500).json({ message: "Internal Server Error" });
    }
  });

  server.get(
    "/api/deposit-bonus-level-history",
    verifyToken,
    async (req, res) => {
      const uid = req.user.id;

      try {
        // Step 1: Fetch the username (ownername) from the users table based on the uid
        const userResult = await pg.query(
          "SELECT * FROM deposit_bonus_level_history WHERE phone = $1",
          [uid],
        );

        // Step 5: Return the rewards data and total amount
        return res.status(200).json({
          status: true,
          msg: "Depoist level commission fetch successfully",
          data: userResult.rows,
        });
      } catch (err) {
        console.error("Error fetching rewards data", err);
        return res.status(500).json({ message: "Internal Server Error" });
      }
    },
  );

  server.get("/api/bet-bonus-level-history", verifyToken, async (req, res) => {
    const uid = req.user.id;

    try {
      // Step 1: Fetch the username (ownername) from the users table based on the uid
      const userResult = await pg.query(
        "SELECT * FROM bet_bonus_level_history WHERE phone = $1",
        [uid],
      );

      // Step 5: Return the rewards data and total amount
      return res.status(200).json({
        status: true,
        msg: "Bet leve commission fetch successfully",
        data: userResult.rows,
      });
    } catch (err) {
      console.error("Error fetching rewards data", err);
      return res.status(500).json({ message: "Internal Server Error" });
    }
  });

  server.get("/api/user-bonus-options", verifyToken, async (req, res) => {
    const uid = req.user.id;

    try {
      const userResult = await pg.query(
        `SELECT 
         next_deposit_bonus,
         last_daily_bonus_date,
         (last_daily_bonus_date = CURRENT_DATE) AS claimed_today
       FROM users
       WHERE id = $1`,
        [uid],
      );

      if (userResult.rows.length === 0) {
        return res.status(404).json({
          status: false,
          msg: "User not found",
        });
      }

      const user = userResult.rows[0];

      return res.status(200).json({
        status: true,
        msg: "User bonus options fetched",
        data: {
          deposit_bonus: user.next_deposit_bonus,
          show_daily_bonus: !user.claimed_today,
          show_unlimited_bonus: true,
        },
      });
    } catch (err) {
      console.error("Error fetching bonus options", err);
      return res.status(500).json({
        status: false,
        msg: "Internal Server Error",
      });
    }
  });

  //post inr

  server.post("/send-otp", async (req, res) => {
    const { to } = req.body;

    const otp = randomstring.generate({
      length: 6,
      charset: "numeric",
    });
    // const logoPath = './assets/logo.png';
    // const logoBuffer = fs.readFileSync(logoPath);

    // const logoBase64 = logoBuffer.toString('base64');
    // const logoDataURL = `data:image/png;base64,${logoBase64}`;

    const transporter = nodemailer.createTransport({
      host: "smtpout.secureserver.net",
      port: 465,
      secure: true,
      auth: {
        user: "support@camelbit.games",
        pass: "camelbit@123",
      },
    });

    const mailOptions = {
      from: "support@camelbit.games",
      to,
      subject: "OTP Verification",
      html: `
      <div style="background-color: #13182e; padding: 20px; text-align: center; border-radius: 10px; width: fit-content; margin: auto;">
        <h1 style="color: #fff; font-size: 24px;">Your OTP for verification is:</h1>
        <p style="color: #fff; font-size: 36px; font-weight: bold; margin: 10px 0;">${otp}</p>
      </div>
    `,
    };

    try {
      await transporter.sendMail(mailOptions);
      res.status(200).send({ message: "OTP sent successfully", otp: otp });
    } catch (error) {
      console.error("Error sending OTP:", error);
      res.status(500).send({ message: "Error sending OTP" });
    }
  });

  server.post("/send-otp-otpless", async (req, res) => {
    const { phone } = req.body;
    try {
      let isOtpSend = await SendOtpLess(phone);
      console.log("OTP via OtpLess", isOtpSend);
      if (isOtpSend.errorCode === "7102") {
        res.status(400).send({
          status: false,
          message: "OTP Not Send Some thing worng",
          otp: isOtpSend,
        });
      } else {
        res.status(200).send({
          status: true,
          message: "OTP sent successfully",
          otp: isOtpSend,
        });
      }
    } catch (error) {
      console.error("Error sending OTP:", error);
      res.status(500).send({ message: "Error sending OTP" });
    }
  });

  server.get("/admin/getwallet", authenticateAdmin, async (req, res) => {
    try {
      const admin = req.admin;

      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 10;
      const search = req.query.search || "";
      const offset = (page - 1) * limit;

      let whereClause = "";
      let values = [];
      let countValues = [];

      if (admin.role === "subadmin") {
        whereClause = `WHERE u.parent_id = $1`;
        values.push(admin.id);
        countValues.push(admin.id);
      }

      if (search) {
        const idx = values.length + 1;
        whereClause += whereClause
          ? ` AND (u.name ILIKE $${idx} OR u.id::text ILIKE $${idx})`
          : `WHERE (u.name ILIKE $${idx} OR u.id::text ILIKE $${idx})`;

        values.push(`%${search}%`);
        countValues.push(`%${search}%`);
      }

      const dataQuery = `
      SELECT u.id AS uid, u.name, c.inr
      FROM users u
      JOIN credits c ON u.id = c.uid
      ${whereClause}
      ORDER BY u.id DESC
      LIMIT $${values.length + 1}
      OFFSET $${values.length + 2}
    `;

      const countQuery = `
      SELECT COUNT(*) 
      FROM users u
      JOIN credits c ON u.id = c.uid
      ${whereClause}
    `;

      const dataResult = await pg.query(dataQuery, [...values, limit, offset]);
      const countResult = await pg.query(countQuery, countValues);

      res.json({
        data: dataResult.rows,
        total: parseInt(countResult.rows[0].count),
        page,
        limit,
      });
    } catch (error) {
      console.error("Wallet fetch error:", error);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  server.post(
    "/create-issue",
    verifyToken,
    upload.single("file_path"),
    async (req, res) => {
      const { problem_type, description } = req.body;

      const userId = req.user?.id;

      if (!userId) {
        return res.status(400).json({
          status: false,
          msg: "userId is required",
        });
      }

      if (!problem_type) {
        return res.status(400).json({
          status: false,
          msg: "problem_type is required",
        });
      }

      if (!description) {
        return res.status(400).json({
          status: false,
          msg: "description is required",
        });
      }

      try {
        const file_path = req.file
          ? `${process.env.FRONTEND_URL || "https://kunj090.bet"}/uploads/${req.file.filename}`
          : null;

        const result = await pg.query(
          `INSERT INTO support_reports (user_id, problem_type, description, file_path)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
          [userId, problem_type, description, file_path],
        );

        return res.status(200).json({
          status: true,
          msg: "Issue created successfully",
          data: result.rows[0],
        });
      } catch (err) {
        console.error("Error creating issue", err);
        return res.status(500).json({ message: "Internal Server Error" });
      }
    },
  );

  server.get("/get-issue", verifyToken, async (req, res) => {
    try {
      const uid = req.user?.id;
      const result = await pg.query(
        "SELECT * FROM support_reports WHERE user_id = $1",
        [uid],
      );
      return res.status(200).json({
        status: true,
        msg: "Issues fetched successfully",
        data: result.rows,
      });
    } catch (err) {
      console.error("Error fetching issues", err);
      return res.status(500).json({ message: "Internal Server Error" });
    }
  });

  // Function to fetch wallet details
  const fetchWalletDetails = async (admin) => {
    try {
      let query;
      let values = [];

      if (admin.role === "admin") {
        // If the user is an admin, fetch all users
        query = `
          SELECT u.id AS uid, u.name, c.inr
          FROM users u
          JOIN credits c ON u.id = c.uid
        `;
      } else if (admin.role === "subadmin") {
        // If the user is a subadmin, fetch only users with parent_id = admin.id
        query = `
          SELECT u.id AS uid, u.name, c.inr
          FROM users u
          JOIN credits c ON u.id = c.uid
          WHERE u.parent_id = $1
        `;
        values = [admin.id];
      } else {
        return []; // If role is unknown, return empty array
      }

      const res = await pg.query(query, values);
      return res.rows;
    } catch (error) {
      console.error("Error fetching wallet details:", error);
      return [];
    }
  };

  const distributeDepositBonuss = async (auth, money) => {
    const getLevels = await pg.query("SELECT * FROM level");

    const myTotalBetAmountResult = await pg.query(
      "SELECT total_bet_amount, name FROM users WHERE id = $1 LIMIT 1 ",
      [auth],
    );
    // let userInfo = user.rows[0];

    let player_name = myTotalBetAmountResult.rows[0].name;

    console.log(myTotalBetAmountResult.rows[0]);

    const myTotalBetAmount = myTotalBetAmountResult.rows[0]?.total_bet_amount;

    // Find the appropriate level based on the user's total bet amount
    let level0 = 0;

    // Loop through the levels to find the correct level
    for (let i = 0; i < getLevels.rows.length; i++) {
      let level = getLevels.rows[i];
      console.log(level);

      if (myTotalBetAmount >= level.total_bet_amt) {
        level0 = level.level;
      } else {
        break;
      }
    }

    console.log(level0);

    const level = await pg.query(
      "SELECT * FROM deposit_commission_level Where level = $1",
      [level0],
    );

    level0 = level.rows[0];

    const user = await pg.query(
      "SELECT referalcode, refree FROM users WHERE id = $1 LIMIT 1 ",
      [auth],
    );
    let userInfo = user.rows[0];

    // Fetch referral info for level 1
    const f1 = await pg.query(
      "SELECT id, referalcode, refree, name FROM users WHERE referalcode = $1 LIMIT 1 ",
      [userInfo.refree],
    );

    // Ensure rows are returned, not just a falsy check
    if (f1.rows.length > 0) {
      let infoF1 = f1.rows[0];
      let rosesF1 = (money / 100) * level0.f1;

      // Update credits for level 1
      await pg.query(`UPDATE credits SET inr = inr + $1 WHERE uid = $2`, [
        rosesF1,
        infoF1.id,
      ]);
      await pg.query(
        `UPDATE users SET total_deposit_level_commission  = total_deposit_level_commission  + $1 WHERE id = $2`,
        [rosesF1, infoF1.id],
      );

      // Insert into deposit_bonus_level_history for level 1
      await pg.query(
        "INSERT INTO deposit_bonus_level_history (invite_code, my_code, name_user, player_name, phone, deposit, level, bonus_amt, date) VALUES ($1, $2, $3, $4, $5, $6, $7, $8,  $9)",
        [
          infoF1.referalcode,
          infoF1.referalcode,
          infoF1.name,
          player_name,
          infoF1.id,
          money,
          level0.level + 1,
          rosesF1,
          new Date(),
        ],
      );

      // Fetch referral info for level 2
      const f2 = await pg.query(
        "SELECT id, referalcode, refree, name FROM users WHERE referalcode = $1 LIMIT 1 ",
        [infoF1.refree],
      );
      if (f2.rows.length > 0) {
        let infoF2 = f2.rows[0];
        let rosesF2 = (money / 100) * level0.f2;

        // Update credits for level 2
        await pg.query(`UPDATE credits SET inr = inr + $1 WHERE uid = $2`, [
          rosesF2,
          infoF2.id,
        ]);
        await pg.query(
          `UPDATE users SET total_deposit_level_commission  = total_deposit_level_commission  + $1 WHERE id = $2`,
          [rosesF2, infoF2.id],
        );

        // Insert into deposit_bonus_level_history for level 2
        await pg.query(
          "INSERT INTO deposit_bonus_level_history (invite_code, my_code, name_user, player_name, phone, deposit, level, bonus_amt, date) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
          [
            infoF2.referalcode,
            infoF2.referalcode,
            infoF2.name,
            player_name,
            infoF2.id,
            money,
            level0.level + 1,
            rosesF2,
            new Date(),
          ],
        );

        // Fetch referral info for level 3
        const f3 = await pg.query(
          "SELECT id, referalcode, refree, name FROM users WHERE referalcode = $1 LIMIT 1 ",
          [infoF2.refree],
        );
        if (f3.rows.length > 0) {
          let infoF3 = f3.rows[0];
          let rosesF3 = (money / 100) * level0.f3;

          // Update credits for level 3
          await pg.query(`UPDATE credits SET inr = inr + $1 WHERE uid = $2`, [
            rosesF3,
            infoF3.id,
          ]);

          await pg.query(
            `UPDATE users SET total_deposit_level_commission  = total_deposit_level_commission  + $1 WHERE id = $2`,
            [rosesF3, infoF3.id],
          );

          // Insert into deposit_bonus_level_history for level 3
          await pg.query(
            "INSERT INTO deposit_bonus_level_history (invite_code, my_code, name_user, player_name, phone, deposit, level, bonus_amt, date) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            [
              infoF3.referalcode,
              infoF3.referalcode,
              infoF3.name,
              player_name,
              infoF3.id,
              money,
              level0.level + 1,
              rosesF3,
              new Date(),
            ],
          );

          // Fetch referral info for level 4
          const f4 = await pg.query(
            "SELECT id, referalcode, refree, name FROM users WHERE referalcode = $1 LIMIT 1 ",
            [infoF3.refree],
          );
          if (f4.rows.length > 0) {
            let infoF4 = f4.rows[0];
            let rosesF4 = (money / 100) * level0.f4;

            // Update credits for level 4
            await pg.query(`UPDATE credits SET inr = inr + $1 WHERE uid = $2`, [
              rosesF4,
              infoF4.id,
            ]);

            await pg.query(
              `UPDATE users SET total_deposit_level_commission  = total_deposit_level_commission  + $1 WHERE id = $2`,
              [rosesF4, infoF4.id],
            );

            // Insert into deposit_bonus_level_history for level 4
            await pg.query(
              "INSERT INTO deposit_bonus_level_history (invite_code, my_code, name_user, player_name, phone, deposit, level, bonus_amt, date) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
              [
                infoF4.referalcode,
                infoF4.referalcode,
                infoF4.name,
                player_name,
                infoF4.phone,
                money,
                level0.level + 1,
                rosesF4,
                new Date(),
              ],
            );

            // Fetch referral info for level 5
            const f5 = await pg.query(
              "SELECT id, referalcode, refree, name FROM users WHERE referalcode = $1 LIMIT 1 ",
              [infoF4.refree],
            );
            if (f5.rows.length > 0) {
              let infoF5 = f5.rows[0];
              let rosesF5 = (money / 100) * level0.f5;

              // Update credits for level 5
              await pg.query(
                `UPDATE credits SET inr = inr + $1 WHERE uid = $2`,
                [rosesF5, infoF5.id],
              );

              await pg.query(
                `UPDATE users SET total_deposit_level_commission  = total_deposit_level_commission  + $1 WHERE id = $2`,
                [rosesF5, infoF5.id],
              );

              // Insert into deposit_bonus_level_history for level 5
              await pg.query(
                "INSERT INTO deposit_bonus_level_history (invite_code, my_code, name_user, player_name, phone, deposit, level, bonus_amt, date) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
                [
                  infoF5.referalcode,
                  infoF5.referalcode,
                  infoF5.name,
                  player_name,
                  infoF5.phone,
                  money,
                  level0.level + 1,
                  rosesF5,
                  new Date(),
                ],
              );

              // Fetch referral info for level 6
              const f6 = await pg.query(
                "SELECT id, referalcode, refree, name FROM users WHERE referalcode = $1 LIMIT 1 ",
                [infoF5.refree],
              );
              if (f6.rows.length > 0) {
                let infoF6 = f6.rows[0];
                let rosesF6 = (money / 100) * level0.f6;

                // Update credits for level 6
                await pg.query(
                  `UPDATE credits SET inr = inr + $1 WHERE uid = $2`,
                  [rosesF6, infoF6.id],
                );

                await pg.query(
                  `UPDATE users SET total_deposit_level_commission  = total_deposit_level_commission  + $1 WHERE id = $2`,
                  [rosesF6, infoF6.id],
                );

                // Insert into deposit_bonus_level_history for level 6
                await pg.query(
                  "INSERT INTO deposit_bonus_level_history (invite_code, my_code, name_user, player_name, phone, deposit, level, bonus_amt, date) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
                  [
                    infoF6.referalcode,
                    infoF6.referalcode,
                    infoF6.name,
                    player_name,
                    infoF6.id,
                    money,
                    level0.level + 1,
                    rosesF6,
                    new Date(),
                  ],
                );

                // Fetch referral info for level 7
                const f7 = await pg.query(
                  "SELECT id, referalcode, refree, name FROM users WHERE referalcode = $1 LIMIT 1 ",
                  [infoF6.refree],
                );
                if (f7.rows.length > 0) {
                  let infoF7 = f7.rows[0];
                  let rosesF7 = (money / 100) * level0.f7;

                  // Update credits for level 7
                  await pg.query(
                    `UPDATE credits SET inr = inr + $1 WHERE uid = $2`,
                    [rosesF7, infoF7.id],
                  );

                  await pg.query(
                    `UPDATE users SET total_deposit_level_commission  = total_deposit_level_commission  + $1 WHERE id = $2`,
                    [rosesF7, infoF7.id],
                  );

                  // Insert into deposit_bonus_level_history for level 7
                  await pg.query(
                    "INSERT INTO deposit_bonus_level_history (invite_code, my_code, name_user, player_name, phone, deposit, level, bonus_amt, date) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
                    [
                      infoF7.referalcode,
                      infoF7.referalcode,
                      infoF7.name,
                      player_name,
                      infoF7.id,
                      money,
                      level0.level + 1,
                      rosesF7,
                      new Date(),
                    ],
                  );
                }
              }
            }
          }
        }
      }
    }
  };

  const approveRejectManualDeposit = async (trx, isApproved) => {
    try {
      const {
        transaction_id,
        uid,
        amount,
        payment_type,
        totalbonuspercentage,
      } = trx;

      console.log("Processing deposit:", { transaction_id, isApproved });

      /* ================= FIND BONUS FOR THIS DEPOSIT ================= */

      let bonusAmount = 0;
      let realAmount = Number(amount);

      const isCryptoTrx =
        payment_type === "crypto" ||
        trx.transaction_type === "crypto" ||
        trx.currency === "USDT" ||
        trx.paymentmethod === "TRC20" ||
        trx.paymentmethod === "USDT";

      if (isCryptoTrx) {
        let USDT_PRICE = 121.6;
        try {
          const rateQuery = await pg.query(
            "SELECT usdt_rate FROM payment_settings ORDER BY id DESC LIMIT 1"
          );
          if (rateQuery.rows.length && Number(rateQuery.rows[0].usdt_rate)) {
            USDT_PRICE = Number(rateQuery.rows[0].usdt_rate);
          }
        } catch (e) {
          console.error("Error fetching usdt_rate:", e);
        }
        realAmount = Number(amount) * USDT_PRICE;
      }

      bonusAmount = (realAmount * (Number(totalbonuspercentage) || 0)) / 100;

      console.log("Bonus Amount:", bonusAmount, "Real Amount (BDT):", realAmount);

      /* ================= CREDIT USER ================= */
      if (isApproved) {
        await distributeDepositBonuss(uid, realAmount);

        await pg.query(
          `
        UPDATE credits
        SET inr = COALESCE(inr, 0) + $1
        WHERE uid = $2
        `,
          [realAmount + bonusAmount, uid],
        );
      }

      /* ================= UPDATE TRANSACTION STATUS ================= */
      await pg.query(
        `
      UPDATE payment_transactions
      SET status = $1
      WHERE transaction_id = $2
      `,
        [isApproved ? "accepted" : "rejected", transaction_id],
      );

      /* ================= UPDATE USER STATS ================= */
      if (isApproved) {
        await pg.query(
          `
        UPDATE users
        SET
          actual_total_deposit_amount =
            COALESCE(actual_total_deposit_amount, 0) + $1,
          total_deposit_bonus_amount =
            COALESCE(total_deposit_bonus_amount, 0) + $2
        WHERE id = $3
        `,
          [realAmount, bonusAmount, uid],
        );
      }

      if (isApproved && bonusAmount > 0) {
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
            "deposit",
            "system",
            transaction_id,
            totalbonuspercentage,
            bonusAmount,
          ],
        );
      }

      console.log(
        `Deposit ${transaction_id} ${isApproved ? "accepted" : "rejected"} | bonus=${bonusAmount}`,
      );

      return { success: true };
    } catch (error) {
      console.error("Error processing manual deposit:", error);
      throw error;
    }
  };

  const approveRejectManualWithdrawal = async (
    utr_no,
    uid,
    coin,
    amount,
    isApproved,
  ) => {
    console.log({ utr_no, uid, coin, amount, isApproved });

    // Fetch the transaction
    const txResult = await pg.query(
      `SELECT * FROM payment_transactions WHERE utr_no = $1 AND uid = $2`,
      [utr_no, uid],
    );

    if (txResult.rowCount === 0) {
      console.error("Transaction not found");
      return;
    }

    const transaction = txResult.rows[0];

    // Only adjust amount if it's a CRYPTO withdrawal
    let convertedAmount = amount;
    if (transaction.transaction_type === "CRYPTO") {
      const USDT_PRICE = parseFloat(process.env.USDT_PRICE || "1");
      convertedAmount = amount * USDT_PRICE;
    }

    if (!isApproved) {
      // If rejected, return amount to wallet
      const updateCreditQuery = `
      UPDATE credits
      SET ${coin} = ${coin} + $1
      WHERE uid = $2
    `;
      await pg.query(updateCreditQuery, [convertedAmount, uid]);
    }

    // Update status (1 = accepted, 2 = rejected)
    const status = isApproved ? "accepted" : "rejected";
    const updateStatusQuery = `
    UPDATE payment_transactions
    SET status = $1
    WHERE utr_no = $2 AND uid = $3
  `;
    await pg.query(updateStatusQuery, [status, utr_no, uid]);
  };

  // Function to update wallet balance
  const updateWalletBalance = async (uid, coin, amount, type, admin) => {
    try {
      const adminId = admin.id;

      // Fetch admin details
      const adminRes = await pg.query(`SELECT * FROM admin WHERE id = $1`, [
        adminId,
      ]);
      if (adminRes.rows.length === 0) throw new Error("Admin not found");
      const adminData = adminRes.rows[0];

      // Validate inputs
      if (amount <= 0) throw new Error("Amount must be greater than 0");
      if (!["deposit", "withdraw"].includes(type))
        throw new Error("Invalid type. Must be 'deposit' or 'debit'.");

      // Only admin/subadmin can modify wallet
      if (!["admin", "subadmin"].includes(adminData.role)) {
        throw new Error("Unauthorized role");
      }

      // Fetch user balance before any update
      const userRes = await pg.query(
        `SELECT ${coin} FROM credits WHERE uid = $1`,
        [uid],
      );
      if (userRes.rows.length === 0) throw new Error("User not found");
      const currentUserBalance = parseFloat(userRes.rows[0][coin]) || 0;

      // If DEBIT and user's balance is less than amount → stop
      if (type === "withdraw" && currentUserBalance < amount) {
        throw new Error("Insufficient user balance");
      }

      // Update user's wallet safely
      const updateUserWallet = `
      UPDATE credits
      SET ${coin} = ${type === "deposit" ? `COALESCE(${coin}, 0) + $1` : `GREATEST(0::numeric, COALESCE(${coin}, 0) - $1::numeric)`}
      WHERE uid = $2
    `;
      await pg.query(updateUserWallet, [amount, uid]);

      // Update admin's available_credit and distributed_credit
      if (type === "deposit") {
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
          [uid, "bonus", "admin", adminId, amount, amount],
        );
      } else if (type === "withdraw") {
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
          [uid, "penalty", "admin", adminId, amount, amount],
        );
      }

      const dbType = type === "deposit" ? "credited" : "debited";

      // Log transaction in user_credit_transactions
      await pg.query(
        `INSERT INTO user_credit_transactions
        (admin_id, user_id, amount, type, remarks)
        VALUES ($1, $2, $3, $4, $5);`,
        [
          adminId,
          uid,
          amount,
          dbType, // ✅ correct
          `${adminData.role} ${dbType} ${amount} ${coin} to user ${uid}`,
        ],
      );

      console.log("✅ Wallet and admin credits updated successfully.");
    } catch (error) {
      console.error("❌ Error updating wallet balance:", error.message);
      throw error;
    } finally {
    }
  };

  // API endpoint to get wallet details
  server.get("/getwallet", authenticateAdmin, async (req, res) => {
    try {
      const walletDetails = await fetchWalletDetails(req.admin);
      res.json(walletDetails);
    } catch (error) {
      console.error("Error fetching wallet details:", error);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  //aman
  // API endpoint to get wallet details
  server.get(
    "/admin/getPaymentSetting",
    authenticateAdmin,
    async (req, res) => {
      try {
        const query = `
        SELECT *
        FROM payment_settings ORDER BY (user_id IS NOT NULL) DESC, id DESC LIMIT 1;
      `;
        const result = await pg.query(query);
        return res.json(result.rows[0] || {});
      } catch (error) {
        console.error("Error fetching payment setting:", error);
        res.status(500).json({ error: "Internal Server Error" });
      }
    },
  );

  // CREATE
  server.post(
    "/admin/payment-methods",
    upload.single("qr_file"),
    async (req, res) => {
      try {
        const {
          payment_settings_id,
          user_id,
          payment_type,
          upi_id,
          wallet_address,
          bank_account_number,
          bank_name,
          ifsc_code,
          account_holder_name,
          currency,
        } = req.body;

        // Ensure a valid payment_settings_id exists to satisfy foreign key constraint
        let validSettingsId = null;
        if (payment_settings_id) {
          const checkPs = await pg.query(
            "SELECT id FROM payment_settings WHERE id = $1",
            [payment_settings_id]
          );
          if (checkPs.rows.length > 0) {
            validSettingsId = checkPs.rows[0].id;
          }
        }

        if (!validSettingsId) {
          const anyPs = await pg.query(
            "SELECT id FROM payment_settings ORDER BY id ASC LIMIT 1"
          );
          if (anyPs.rows.length > 0) {
            validSettingsId = anyPs.rows[0].id;
          } else {
            const createdPs = await pg.query(
              `INSERT INTO payment_settings (user_id, min_deposit, deposit_turnover) VALUES ($1, 100, 2) RETURNING id`,
              [user_id || 1]
            );
            validSettingsId = createdPs.rows[0].id;
          }
        }

        let qr_image = req.file
          ? "http://" + req.headers.host + "/uploads/" + req.file.filename
          : null;

        const result = await pg.query(
          `INSERT INTO payment_methods
        (payment_settings_id, user_id, payment_type, upi_id, wallet_address,
          bank_account_number, bank_name, ifsc_code, account_holder_name,
          qr_image, currency)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        RETURNING id`,
          [
            validSettingsId,
            user_id || 1,
            payment_type,
            upi_id,
            wallet_address,
            bank_account_number,
            bank_name,
            ifsc_code,
            account_holder_name,
            qr_image,
            currency || "BDT",
          ],
        );

        res.json({ success: true, id: result.rows[0].id });
      } catch (error) {
        console.error("Error creating payment method:", error);
        res.status(500).json({ error: error.message || "Internal Server Error" });
      }
    },
  );

  // READ ALL
  server.get("/admin/payment-methods", async (req, res) => {
    try {
      const result = await pg.query(
        "SELECT * FROM payment_methods ORDER BY id DESC",
      );
      const settingsResult = await pg.query(
        "SELECT * FROM payment_settings ORDER BY (user_id IS NOT NULL) DESC, id DESC LIMIT 1",
      );
      res.json({
        success: true,
        data: result.rows,
        settings: settingsResult.rows[0] || {},
      });
    } catch (error) {
      console.error("Error fetching payment methods:", error);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  // UPDATE
  server.put(
    "/admin/payment-methods/:id",
    upload.single("qr_file"),
    async (req, res) => {
      try {
        const bodyData = { ...req.body };

        // Validate payment_settings_id if provided
        if (bodyData.payment_settings_id) {
          const checkPs = await pg.query(
            "SELECT id FROM payment_settings WHERE id = $1",
            [bodyData.payment_settings_id]
          );
          if (checkPs.rows.length === 0) {
            const anyPs = await pg.query(
              "SELECT id FROM payment_settings ORDER BY id ASC LIMIT 1"
            );
            if (anyPs.rows.length > 0) {
              bodyData.payment_settings_id = anyPs.rows[0].id;
            } else {
              delete bodyData.payment_settings_id;
            }
          }
        }

        const keys = Object.keys(bodyData);
        let fields = keys.map((key, i) => `${key}=$${i + 1}`).join(", ");
        let values = Object.values(bodyData);

        if (req.file) {
          const qr_image =
            "http://" + req.headers.host + "/uploads/" + req.file.filename;
          fields += (fields ? ", " : "") + `qr_image=$${values.length + 1}`;
          values.push(qr_image);
        }

        await pg.query(
          `UPDATE payment_methods SET ${fields} WHERE id=$${values.length + 1}`,
          [...values, req.params.id],
        );
        res.json({ success: true });
      } catch (error) {
        console.error("Error updating payment method:", error);
        res.status(500).json({ error: error.message || "Internal Server Error" });
      }
    },
  );
  server.patch("/admin/payment-methods/:id", async (req, res) => {
    const fields = Object.keys(req.body)
      .map((key, i) => `${key}=$${i + 1}`)
      .join(", ");

    const values = Object.values(req.body);
    await pg.query(
      `UPDATE payment_methods SET ${fields} WHERE id=$${values.length + 1}`,
      [...values, req.params.id],
    );

    res.json({ success: true });
  });

  // ENABLE / DISABLE
  server.patch("/admin/payment-methods/:id/status", async (req, res) => {
    await pg.query("UPDATE payment_methods SET is_active=$1 WHERE id=$2", [
      req.body.is_active,
      req.params.id,
    ]);

    res.json({ success: true });
  });

  // DELETE
  server.delete("/admin/payment-methods/:id", async (req, res) => {
    await pg.query("DELETE FROM payment_methods WHERE id=$1", [req.params.id]);
    res.json({ success: true });
  });

  // API endpoint to approved or reject manual deposit
  server.post("/admin/approveRejectManualDeposit", async (req, res) => {
    try {
      const { trx, isApproved } = req.body;
      await approveRejectManualDeposit(trx, isApproved);
      res
        .status(200)
        .send({ status: true, message: "Transaction processed successfully." });
    } catch (error) {
      console.error("Error processing manual deposit:", error);
      res
        .status(500)
        .send({ status: false, message: "Failed to process transaction." });
    }
  });

  // API endpoint to approved or reject manual deposit
  server.post("/admin/approveRejectManualWithdrawal", async (req, res) => {
    try {
      const {
        transactionId,
        utr_no,
        uid,
        coin,
        amount,
        isApproved,
        bank_code,
        bank_slug,
        gateway,
        withdrawal_fee,
      } = req.body;

      if (gateway && gateway === "otpay") {
        //admin/otpay/processWithdrawalOTPay

        let respData = await axios.post(
          `${process.env.APP_BASE_URL}/payment/admin/otpay/processWithdrawalOTPay`,
          req.body,
          {
            headers: {
              "Content-Type": "application/json",
              Authorization: req.headers.authorization,
            },
          },
        );

        console.log("OTPay response:", respData.data);

        if (respData.data.status) {
          // Update the transaction status in the database
          res.status(200).send({
            status: true,
            message: "Transaction processed successfully. with OTPay.",
          });
        } else {
          res.status(500).send({
            status: false,
            message: "Failed to process transaction with OTPay.",
          });
        }

        return;
      } else if (gateway && gateway === "fzpay") {
        //processWithdrawalFzpay

        let respData = await axios.post(
          `${process.env.APP_BASE_URL}/payment/admin/fzpay/processWithdrawalFzpay`,
          req.body,
          {
            headers: {
              "Content-Type": "application/json",
              Authorization: req.headers.authorization,
            },
          },
        );

        console.log("FzPay response:", respData.data);

        if (respData.data.status) {
          // Update the transaction status in the database
          res.status(200).send({
            status: true,
            message: "Transaction processed successfully. with FzPay.",
          });
        } else {
          res.status(500).send({
            status: false,
            message: "Failed to process transaction with FzPay.",
          });
        }

        return;
      } else if (gateway && gateway === "wgepay") {
        let respData = await axios.post(
          `${process.env.APP_BASE_URL}/payment/api/admin/withdrawal/wgepay`,
          req.body,
          {
            headers: {
              "Content-Type": "application/json",
              Authorization: req.headers.authorization,
            },
          },
        );

        console.log("WgePay response:", respData.data);

        if (respData.data.status) {
          res.status(200).send({
            status: true,
            message: "Transaction processed successfully with WgePay.",
          });
        } else {
          res.status(500).send({
            status: false,
            message: "Failed to process transaction with WgePay.",
          });
        }

        return;
      }
      // Fetch the transaction
      const txResult = await pg.query(
        `SELECT * FROM payment_transactions WHERE transaction_id = $1 AND uid = $2`,
        [transactionId, uid],
      );

      if (txResult.rowCount === 0) {
        console.error("Transaction not found");
        return;
      }

      const transaction = txResult.rows[0];

      // Only adjust amount if it's a CRYPTO withdrawal
      let convertedAmount = amount;
      if (transaction.transaction_type === "CRYPTO") {
        const USDT_PRICE = parseFloat(process.env.USDT_PRICE || "1");
        convertedAmount = amount * USDT_PRICE;
      }

      console.log(
        "Processing withdrawal:",
        req.body,
        transaction,
        convertedAmount,
      );

      if (!isApproved) {
        // If rejected, return amount to wallet
        const updateCreditQuery = `
            UPDATE credits
            SET ${"inr"} = ${"inr"} + $1
            WHERE uid = $2
          `;
        await pg.query(updateCreditQuery, [convertedAmount, uid]);
      }

      // Update status (1 = accepted, 2 = rejected)
      const status = isApproved ? "accepted" : "rejected";
      const updateStatusQuery = `
          UPDATE payment_transactions
          SET status = $1
          WHERE transaction_id = $2 AND uid = $3
        `;
      await pg.query(updateStatusQuery, [status, transactionId, uid]);
      res
        .status(200)
        .send({ status: true, message: "Transaction processed successfully." });
    } catch (error) {
      console.error("Error processing manual deposit:", error);
      res.status(500).send({ message: "Failed to process transaction." });
    }
  });

  //aman
  // API endpoint to update payment settings (Single Master Record)
  server.post(
    "/admin/updatePaymentSetting",
    authenticateAdmin,
    async (req, res) => {
      const {
        aff_amount,
        invitee_amount,
        telegram_link,
        whatsapp_no,
        min_deposit,
        min_valid_bets,
        time_window,
        withdrawal_fee,
        paytypecode,
        payout_code = "123456",
        deposit_turnover,
        online_deposit_status = "active",
        manual_deposit_status = "active",
      } = req.body;

      try {
        const adminId = req.admin?.id || 1;

        /* ================= ENSURE COLUMNS EXIST ================= */
        await pg.query(`
          ALTER TABLE payment_settings
          ADD COLUMN IF NOT EXISTS withdrawal_fee VARCHAR(50),
          ADD COLUMN IF NOT EXISTS deposit_turnover VARCHAR(50),
          ADD COLUMN IF NOT EXISTS paytypecode VARCHAR(50),
          ADD COLUMN IF NOT EXISTS payout_code VARCHAR(100),
          ADD COLUMN IF NOT EXISTS online_deposit_status VARCHAR(50) DEFAULT 'active',
          ADD COLUMN IF NOT EXISTS manual_deposit_status VARCHAR(50) DEFAULT 'active';
        `);

        // Check for any existing record in payment_settings
        const existing = await pg.query(
          "SELECT id FROM payment_settings ORDER BY id DESC LIMIT 1"
        );

        let targetId;
        if (existing.rows.length === 0) {
          const insertQuery = `
            INSERT INTO payment_settings (
              aff_amount, invitee_amount, telegram_link, whatsapp_no,
              min_deposit, min_valid_bets, time_window,
              withdrawal_fee, paytypecode, payout_code, deposit_turnover,
              online_deposit_status, manual_deposit_status,
              user_id
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            RETURNING id;
          `;
          const inserted = await pg.query(insertQuery, [
            aff_amount,
            invitee_amount,
            telegram_link,
            whatsapp_no,
            min_deposit,
            min_valid_bets,
            time_window,
            withdrawal_fee,
            paytypecode,
            payout_code,
            deposit_turnover,
            online_deposit_status,
            manual_deposit_status,
            adminId,
          ]);
          targetId = inserted.rows[0].id;
        } else {
          targetId = existing.rows[0].id;
          let updateQuery = `UPDATE payment_settings SET `;
          let updateValues = [];
          let valueIndex = 1;

          const fields = {
            aff_amount,
            invitee_amount,
            telegram_link,
            whatsapp_no,
            min_deposit,
            min_valid_bets,
            time_window,
            withdrawal_fee,
            paytypecode,
            payout_code,
            deposit_turnover,
            online_deposit_status,
            manual_deposit_status,
            user_id: adminId,
          };

          Object.entries(fields).forEach(([key, value]) => {
            if (value !== undefined) {
              updateQuery += `${key} = $${valueIndex}, `;
              updateValues.push(value);
              valueIndex++;
            }
          });

          updateQuery = updateQuery.replace(/, $/, "");
          updateQuery += ` WHERE id = $${valueIndex}`;
          updateValues.push(targetId);

          await pg.query(updateQuery, updateValues);
        }

        // 🔑 Purge all other duplicate/orphaned rows so ONLY 1 single row exists!
        await pg.query("DELETE FROM payment_settings WHERE id != $1", [targetId]);

        res.json({
          success: true,
          message: "Payment settings updated successfully.",
        });
      } catch (error) {
        console.error("Error updating payment settings:", error);
        res.status(500).json({ success: false, error: error.message });
      }
    },
  );

  server.get("/site-setting", async (req, res) => {
    try {
      const result = await pg.query(
        "SELECT * FROM payment_settings ORDER BY (user_id IS NOT NULL) DESC, id DESC LIMIT 1",
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: "Site settings not found" });
      }

      res.json(result.rows[0]);
    } catch (error) {
      console.error("Error fetching site settings:", error);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  // Upload: logo as single, banners as multiple
  server.post(
    "/site_setting",
    // authenticateAdmin,
    upload.fields([
      { name: "logo", maxCount: 1 },
      { name: "banners", maxCount: 10 },
    ]),
    async (req, res) => {
      try {
        const { title } = req.body;
        const logo = req.files["logo"]?.[0]?.filename || null;
        const banners =
          req.files["banners"]?.map((file) => `${file.filename}`) || [];

        // Assuming you're only ever updating the single row with ID = 1
        const result = await pg.query("SELECT id FROM site_setting LIMIT 1");

        if (result.rows.length === 0) {
          // No setting exists, insert
          await pg.query(
            `INSERT INTO site_setting (title, logo, banners) VALUES ($1, $2, $3)`,
            [title, `${logo}`, JSON.stringify(banners)],
          );
        } else {
          // Setting exists, update
          await pg.query(
            `UPDATE site_setting SET title = $1, logo = $2, banners = $3, updated_at = NOW() WHERE id = $4`,
            [title, `${logo}`, JSON.stringify(banners), result.rows[0].id],
          );
        }

        res.json({ message: "Site settings updated successfully" });
      } catch (error) {
        console.error("Error updating site settings:", error);
        res.status(500).json({ error: "Internal Server Error" });
      }
    }
  );

const { ensureUserIpColumns, lookupIpGeo } = require("./helpers/ipGeo");

  server.get("/admin/user/:uid/detail", authenticateAdmin, async (req, res) => {
    try {
      const { uid } = req.params;
      await ensureUserIpColumns();

      /* ---------- SECURITY (SUBADMIN) ---------- */
      let userWhere = `u.id = $1`;
      let values = [uid];

      /* ---------- USER BASIC INFO ---------- */
      const userQuery = `
      SELECT 
        u.id AS uid,
        u.name,
        u.email,
        u.password2,
        u.referral_link,
        u.referalcode,
        u.refree,
        u.is_collaborator,
        u.phone,
        u.created,
        COALESCE(
          NULLIF(u.ip, ''),
          (SELECT dl.ip_address FROM device_logins dl WHERE dl.username = u.name ORDER BY dl.login_time DESC, dl.id DESC LIMIT 1)
        ) AS ip,
        u.city,
        u.country,
        u.actual_total_deposit_amount,
        u.actual_total_withdrawal_amount,
        u.total_bet_level_commission,
        u.total_deposit_level_commission,
        u.total_referral_reward,
        u.total_bet_amount,
        u.total_lose_amount,
        u.total_win_amount,
        u.total_signup_bonus_amount,
        u.total_deposit_bonus_amount,
        GREATEST(
          0,
          COALESCE(
            (
              SELECT SUM(c.inr)
              FROM credits c
              WHERE c.uid = u.id
            ),
            0
          )
        ) AS balance
      FROM users u
      WHERE ${userWhere}
    `;

      const userResult = await pg.query(userQuery, values);

      if (!userResult.rows.length) {
        return res.status(404).json({ message: "User not found" });
      }

      /* ---------- TRANSACTION SUMMARY ---------- */
      const summaryQuery = `
        SELECT
          COALESCE(SUM(CASE WHEN req_type='deposit' AND status='accepted' THEN amount END),0) AS total_deposit,
          COALESCE(SUM(CASE WHEN req_type='withdrawal' AND status='accepted' THEN amount END),0) AS total_withdrawal,
          COALESCE(SUM(CASE WHEN req_type='bonus' AND status='success' THEN amount END),0) AS total_bonus
        FROM payment_transactions
        WHERE uid = $1
      `;

      const summaryResult = await pg.query(summaryQuery, [uid]);

      const user = userResult.rows[0];
      const summary = summaryResult.rows[0];
      const members = await fetch6LevelMembers(user.referalcode);

      // Resolve city/country on-the-fly if IP exists but geo is not cached yet
      let resolvedCity = user.city || null;
      let resolvedCountry = user.country || null;
      const cleanIp = user.ip ? String(user.ip).replace(/^::ffff:/, "").trim() : null;
      if (cleanIp && (!resolvedCity || !resolvedCountry)) {
        const geo = await lookupIpGeo(cleanIp);
        resolvedCity = resolvedCity || geo.city;
        resolvedCountry = resolvedCountry || geo.country;
        if (resolvedCity || resolvedCountry) {
          pg.query(
            `UPDATE users SET ip = COALESCE(NULLIF(ip, ''), $1), city = COALESCE($2, city), country = COALESCE($3, country) WHERE id = $4`,
            [cleanIp, resolvedCity, resolvedCountry, user.uid]
          ).catch(() => {});
        }
      }

      res.json({
        user: {
          uid: user.uid,
          name: user.name,
          email: user.email,
          phone: user.phone,
          ip: cleanIp || null,
          city: resolvedCity,
          country: resolvedCountry,
          referral_link: user.referral_link,
          referalcode: user?.referalcode,
          refree: user?.refree,
          is_collaborator: user.is_collaborator,
          created: user.created,
          actual_total_deposit_amount: user.actual_total_deposit_amount,
          actual_total_withdrawal_amount: user.actual_total_withdrawal_amount,
          total_bet_level_commission: user.total_bet_level_commission,
          total_deposit_level_commission: user.total_deposit_level_commission,
          total_referral_reward: user.total_referral_reward,
          total_bet_amount: user.total_bet_amount,
          total_signup_bonus_amount: user.total_signup_bonus_amount,
          total_deposit_bonus_amount: user.total_deposit_bonus_amount,
          total_lose_amount: user.total_lose_amount,
          total_win_amount: user.total_win_amount,
          members,
        },
        wallet: {
          balance: Math.max(0, parseFloat(user.balance) || 0),
          total_deposit: summary.total_deposit,
          total_withdrawal: summary.total_withdrawal,
          total_bonus: summary.total_bonus,
          pnl:
            summary.total_deposit -
            summary.total_withdrawal +
            summary.total_bonus,
        },
      });
    } catch (error) {
      console.error("User detail API error:", error);
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  function groupByLevel(rows) {
    const list = { f1: [], f2: [], f3: [], f4: [], f5: [], f6: [] };
    const counts = { f1: 0, f2: 0, f3: 0, f4: 0, f5: 0, f6: 0, total: 0 };

    rows.forEach((r) => {
      const key = `f${r.level}`;
      list[key].push(r);
      counts[key]++;
      counts.total++;
    });

    return { counts, list };
  }

  async function fetch6LevelNetworkStats(referralCode) {
    const query = `
  WITH RECURSIVE referral_tree AS (
  SELECT id, referalcode, created, 1 AS level
  FROM users
  WHERE refree = $1

  UNION ALL

  SELECT u.id, u.referalcode, u.created, rt.level + 1
  FROM users u
  JOIN referral_tree rt ON u.refree = rt.referalcode
  WHERE rt.level < 6
),

deposit_stats AS (
  SELECT
    pt.uid::bigint AS uid,
    SUM(pt.amount) FILTER (
      WHERE pt.req_type = 'deposit'
        AND pt.status = 'accepted'
    ) AS total_deposit,
    SUM(pt.amount) FILTER (
      WHERE pt.req_type = 'deposit'
        AND pt.status = 'accepted'
        AND pt.transaction_date::date = CURRENT_DATE
    ) AS today_deposit,
    SUM(pt.amount) FILTER (
      WHERE pt.req_type = 'withdrawal'
        AND pt.status = 'accepted'
    ) AS total_withdrawal,
    SUM(pt.amount) FILTER (
      WHERE pt.req_type = 'withdrawal'
        AND pt.status = 'accepted'
        AND pt.transaction_date::date = CURRENT_DATE
    ) AS today_withdrawal
  FROM payment_transactions pt
  GROUP BY pt.uid::bigint
),

bet_stats AS (
  SELECT
    b.id_user AS uid,
    SUM(b.win_amount) FILTER (WHERE b.win_amount > 0) AS total_win_bet_amount,
    SUM(b.win_amount) FILTER (
      WHERE b.win_amount > 0
        AND b.bet_timestamp::date = CURRENT_DATE
    ) AS today_win_bet_amount,
    SUM(b.bet_amount) FILTER (WHERE b.win_amount = 0) AS total_lose_bet_amount,
    SUM(b.bet_amount) FILTER (
      WHERE b.win_amount = 0
        AND b.bet_timestamp::date = CURRENT_DATE
    ) AS today_lose_bet_amount
  FROM bet_history b
  GROUP BY b.id_user
)

SELECT
  /* ---------- REFERRALS ---------- */
  COUNT(DISTINCT rt.id) AS total_referrals,
  COUNT(DISTINCT rt.id) FILTER (
    WHERE rt.created::date = CURRENT_DATE
  ) AS today_referrals,

  /* ---------- DEPOSITS ---------- */
  COALESCE(SUM(ds.total_deposit), 0) AS total_deposit,
  COALESCE(SUM(ds.today_deposit), 0) AS today_deposit,

  /* ---------- WITHDRAWALS ---------- */
  COALESCE(SUM(ds.total_withdrawal), 0) AS total_withdrawal,
  COALESCE(SUM(ds.today_withdrawal), 0) AS today_withdrawal,

  /* ---------- BET WIN ---------- */
  COALESCE(SUM(bs.total_win_bet_amount), 0) AS total_win_bet_amount,
  COALESCE(SUM(bs.today_win_bet_amount), 0) AS today_win_bet_amount,

  /* ---------- BET LOSE ---------- */
  COALESCE(SUM(bs.total_lose_bet_amount), 0) AS total_lose_bet_amount,
  COALESCE(SUM(bs.today_lose_bet_amount), 0) AS today_lose_bet_amount

FROM referral_tree rt
LEFT JOIN deposit_stats ds ON ds.uid = rt.id
LEFT JOIN bet_stats bs ON bs.uid = rt.id;

  `;

    const { rows } = await pg.query(query, [referralCode]);
    return rows[0];
  }

  async function fetch6LevelMembers(referralCode) {
    const query = `
      WITH RECURSIVE referral_tree AS (
        SELECT id, name, email, referalcode, refree, created, 1 AS level
        FROM users
        WHERE refree = $1

        UNION ALL
        SELECT u.id, u.name, u.email, u.referalcode, u.refree, u.created, rt.level + 1
        FROM users u
        JOIN referral_tree rt ON u.refree = rt.referalcode
        WHERE rt.level < 6
      )
      SELECT * FROM referral_tree
      ORDER BY level, created
    `;

    const { rows } = await pg.query(query, [referralCode]);
    return groupByLevel(rows);
  }

  async function fetch6LevelDeposits(referralCode) {
    const query = `
  WITH RECURSIVE referral_tree AS (
    SELECT id, referalcode, 1 AS level
    FROM users
    WHERE refree = $1

    UNION ALL
    SELECT u.id, u.referalcode, rt.level + 1
    FROM users u
    JOIN referral_tree rt ON u.refree = rt.referalcode
    WHERE rt.level < 6
  )
  SELECT
    rt.level,
    pt.transaction_id,
    pt.uid,
    pt.amount,
    pt.utr_no,
    pt.req_type,
    pt.transaction_type,
    pt.status,
    pt.transaction_date,
    pt.transactionid,
    pt.spinbonus,
    pt.paymentmethod,
    pt.payment_type,
    pt.upi_id,
    pt.txhash,
    pt.wallet_address,
    u.name
  FROM payment_transactions pt
  JOIN referral_tree rt 
    ON rt.id = pt.uid::bigint        -- ✅ FIX
  JOIN users u 
    ON u.id = pt.uid::bigint         -- ✅ FIX
  WHERE pt.req_type = 'deposit'
  ORDER BY rt.level, pt.transaction_date
`;

    const { rows } = await pg.query(query, [referralCode]);
    return groupByLevel(rows);
  }

  async function fetch6LevelWithdrawals(referralCode) {
    const query = `
      WITH RECURSIVE referral_tree AS (
        SELECT id, referalcode, 1 AS level
        FROM users
        WHERE refree = $1

        UNION ALL
        SELECT u.id, u.referalcode, rt.level + 1
        FROM users u
        JOIN referral_tree rt ON u.refree = rt.referalcode
        WHERE rt.level < 6
      )
      SELECT
        rt.level,
        pt.transaction_id,
        pt.uid,
        pt.amount,
        pt.status,
        pt.transaction_date,
        pt.paymentmethod,
        pt.txhash,
        u.name
      FROM payment_transactions pt
      JOIN referral_tree rt ON rt.id = pt.uid::bigint
      JOIN users u ON u.id = pt.uid::bigint
      WHERE pt.req_type = 'withdrawal'
      ORDER BY rt.level, pt.transaction_date
    `;

    const { rows } = await pg.query(query, [referralCode]);
    return groupByLevel(rows);
  }

  async function fetch6LevelBetHistory(referralCode) {
    const query = `
      WITH RECURSIVE referral_tree AS (
        SELECT id, referalcode, 1 AS level
        FROM users
        WHERE refree = $1

        UNION ALL
        SELECT u.id, u.referalcode, rt.level + 1
        FROM users u
        JOIN referral_tree rt ON u.refree = rt.referalcode
        WHERE rt.level < 6
      )
      SELECT
        rt.level,
        b.id,
        b.id_user,
        b.game_uid,
        b.game_round,
        b.bet_amount,
        b.win_amount,
        b.currency_code,
        b.bet_timestamp
      FROM bet_history b
      JOIN referral_tree rt ON rt.id = b.id_user
      ORDER BY rt.level, b.bet_timestamp
    `;

    const { rows } = await pg.query(query, [referralCode]);
    return groupByLevel(rows);
  }

  server.get(
    "/admin/user/:uid/collaborators/detail",
    authenticateAdmin,
    async (req, res) => {
      try {
        const { uid } = req.params;

        /* ---------- USER BASIC INFO ---------- */
        const userQuery = `
        SELECT 
          u.id AS uid,
          u.name,
          u.email,
          u.phone,
          u.referalcode,
          u.refree,
          u.is_collaborator,
          u.created,
          u.actual_total_deposit_amount,
          u.actual_total_withdrawal_amount,
          u.total_bet_level_commission,
          u.total_deposit_level_commission,
          u.total_referral_reward,
          u.total_bet_amount,
          u.total_signup_bonus_amount,
          COALESCE(c.inr, 0) AS balance
        FROM users u
        LEFT JOIN credits c ON c.uid = u.id
        WHERE u.id = $1::bigint
      `;

        const userResult = await pg.query(userQuery, [uid]);

        if (!userResult.rows.length) {
          return res.status(404).json({ message: "User not found" });
        }

        const user = userResult.rows[0];

        const members = await fetch6LevelMembers(user.referalcode);
        const deposits = await fetch6LevelDeposits(user.referalcode);
        const withdrawals = await fetch6LevelWithdrawals(user.referalcode);
        const betHistory = await fetch6LevelBetHistory(user.referalcode);

        const networkStats = await fetch6LevelNetworkStats(user.referalcode);

        res.json({
          status: true,
          data: {
            user,
            members,
            deposits,
            withdrawals,
            bet_history: betHistory,
            network_stats: networkStats,
          },
          msg: "success",
        });
      } catch (error) {
        console.error("User detail API error:", error);
        res.status(500).json({ message: "Internal Server Error" });
      }
    },
  );

  server.get(
    "/admin/user/:uid/transactions",
    authenticateAdmin,
    async (req, res) => {
      try {
        const { uid } = req.params;
        const { page = 1, limit = 10, req_type, status } = req.query;

        const offset = (page - 1) * limit;

        let where = `WHERE uid = $1`;
        let values = [uid];
        let paramIndex = 1;

        if (req_type) {
          paramIndex++;
          where += ` AND req_type = $${paramIndex}`;
          values.push(req_type);
        }

        if (status) {
          paramIndex++;
          where += ` AND status = $${paramIndex}`;
          values.push(status);
        }

        const query = `
        SELECT *
        FROM payment_transactions
        ${where}
        ORDER BY transaction_date DESC
        LIMIT $${paramIndex + 1}
        OFFSET $${paramIndex + 2}
      `;

        values.push(Number(limit), Number(offset));

        const result = await pg.query(query, values);
        res.json(result.rows);
      } catch (error) {
        console.error("Transaction history error:", error);
        res.status(500).json({ message: "Internal Server Error" });
      }
    },
  );

  // /user/${uid}/deposits?status=${status}

  server.get(
    "/admin/user/:uid/deposits",
    authenticateAdmin,
    async (req, res) => {
      try {
        const { uid } = req.params;
        const {
          page = 1,
          limit = 10,
          req_type = "deposit",
          status,
        } = req.query;

        const offset = (page - 1) * limit;

        let where = `WHERE uid = $1`;
        let values = [uid];
        let paramIndex = 1;

        if (req_type) {
          paramIndex++;
          where += ` AND req_type = $${paramIndex}`;
          values.push(req_type);
        }

        if (status) {
          paramIndex++;
          where += ` AND status = $${paramIndex}`;
          values.push(status);
        }

        const query = `
        SELECT *
        FROM payment_transactions
        ${where}
        ORDER BY transaction_date DESC
        LIMIT $${paramIndex + 1}
        OFFSET $${paramIndex + 2}
      `;

        values.push(Number(limit), Number(offset));

        const result = await pg.query(query, values);
        return res.status(200).json({
          status: true,
          msg: "Deposit fetch successfully",
          data: result.rows,
        });
      } catch (error) {
        console.error("Transaction history error:", error);
        res.status(500).json({ message: "Internal Server Error" });
      }
    },
  );

  server.get(
    "/admin/user/:uid/withdrawals",
    authenticateAdmin,
    async (req, res) => {
      try {
        const { uid } = req.params;
        const {
          page = 1,
          limit = 10,
          req_type = "withdrawal",
          status,
        } = req.query;

        const offset = (page - 1) * limit;

        let where = `WHERE uid = $1`;
        let values = [uid];
        let paramIndex = 1;

        if (req_type) {
          paramIndex++;
          where += ` AND req_type = $${paramIndex}`;
          values.push(req_type);
        }

        if (status) {
          paramIndex++;
          where += ` AND status = $${paramIndex}`;
          values.push(status);
        }

        const query = `
        SELECT *
        FROM payment_transactions
        ${where}
        ORDER BY transaction_date DESC
        LIMIT $${paramIndex + 1}
        OFFSET $${paramIndex + 2}
      `;

        values.push(Number(limit), Number(offset));

        const result = await pg.query(query, values);
        return res.status(200).json({
          status: true,
          msg: "Withdrawals fetch successfully",
          data: result.rows,
        });
      } catch (error) {
        console.error("Transaction history error:", error);
        res.status(500).json({ message: "Internal Server Error" });
      }
    },
  );

  server.get(
    "/admin/user/:uid/bonuses",
    authenticateAdmin,
    async (req, res) => {
      try {
        const { uid } = req.params;
        const { page = 1, limit = 10 } = req.query;

        const offset = (page - 1) * limit;

        let where = `WHERE uid = $1`;
        let values = [uid];
        let paramIndex = 1;

        const query = `
        SELECT *
        FROM bonus_history
        ${where}
        ORDER BY bonus_history DESC
        LIMIT $${paramIndex + 1}
        OFFSET $${paramIndex + 2}
      `;

        values.push(Number(limit), Number(offset));

        const result = await pg.query(query, values);
        return res.status(200).json({
          status: true,
          msg: "Bonus fetch successfully",
          data: result.rows,
        });
      } catch (error) {
        console.error("Transaction history error:", error);
        res.status(500).json({ message: "Internal Server Error" });
      }
    },
  );

  server.get("/admin/user/:uid/bets", authenticateAdmin, async (req, res) => {
    try {
      const { uid } = req.params;
      const { page = 1, limit = 10 } = req.query;

      const offset = (page - 1) * limit;

      let where = `WHERE id_user = $1`;
      let values = [uid];
      let paramIndex = 1;

      const query = `
        SELECT *
        FROM bet_history
        ${where}
        ORDER BY bet_timestamp DESC
        LIMIT $${paramIndex + 1}
        OFFSET $${paramIndex + 2}
      `;

      values.push(Number(limit), Number(offset));

      const result = await pg.query(query, values);
      return res.status(200).json({
        status: true,
        msg: "Bets fetched successfully",
        data: result.rows,
      });
    } catch (error) {
      console.error("Transaction history error:", error);
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  server.get("/user/Metrics/detail", verifyToken, async (req, res) => {
    try {
      const uid = req.user?.id;

      /* ---------- DATE FILTER ---------- */
      const { filter = "today" } = req.query;

      let dateCondition = "";
      if (filter === "today") {
        dateCondition = `AND DATE(transaction_date) = CURRENT_DATE`;
      } else if (filter === "yesterday") {
        dateCondition = `AND DATE(transaction_date) = CURRENT_DATE - INTERVAL '1 day'`;
      } else if (filter === "this_week") {
        dateCondition = `AND DATE(transaction_date) >= DATE_TRUNC('week', CURRENT_DATE)`;
      } else if (filter === "last_week") {
        dateCondition = `AND DATE(transaction_date) >= DATE_TRUNC('week', CURRENT_DATE) - INTERVAL '1 week'
                       AND DATE(transaction_date) < DATE_TRUNC('week', CURRENT_DATE)`;
      } else if (filter === "this_month") {
        dateCondition = `AND DATE(transaction_date) >= DATE_TRUNC('month', CURRENT_DATE)`;
      }

      /* ---------- MAIN QUERY ---------- */
      const query = `
      WITH user_code AS (
        SELECT referalcode FROM users WHERE id = $1
      ),

      ref_users AS (
        SELECT id
        FROM users
        WHERE refree = (SELECT referalcode FROM user_code)
      ),

      deposits AS (
        SELECT 
          COUNT(*) AS deposit_count,
          COALESCE(SUM(amount), 0) AS deposit_amount
        FROM payment_transactions
        WHERE uid::bigint IN (SELECT id FROM ref_users)
          AND transaction_type = 'deposit'
          AND status = 'accepted'
          ${dateCondition}
      ),

      withdrawals AS (
        SELECT 
          COUNT(*) AS withdrawal_count,
          COALESCE(SUM(amount), 0) AS withdrawal_amount
        FROM payment_transactions
        WHERE uid::bigint IN (SELECT id FROM ref_users)
          AND transaction_type = 'withdrawal'
          AND status = 'accepted'
          ${dateCondition}
      ),

      first_deposit_users AS (
        SELECT COUNT(DISTINCT uid) AS first_deposit_users
        FROM payment_transactions
        WHERE uid::bigint IN (SELECT id FROM ref_users)
          AND transaction_type = 'deposit'
          AND status = 'accepted'
          ${dateCondition}
      ),

      bet_stats AS (
        SELECT 
          COUNT(*) AS total_bets,
          COALESCE(SUM(bet_amount), 0) AS total_bet_amount,
          COALESCE(SUM(win_amount - bet_amount), 0) AS net_result
        FROM bet_history
        WHERE id_user IN (SELECT id FROM ref_users)
      ),

      bonus_stats AS (
        SELECT 
          COALESCE(SUM(bonus_amount), 0) AS total_bonus
        FROM bonus_history
        WHERE uid IN (SELECT id FROM ref_users)
      )

      SELECT 
        (SELECT COUNT(*) FROM ref_users) AS total_referrals,
        d.deposit_count,
        d.deposit_amount,
        w.withdrawal_count,
        w.withdrawal_amount,
        f.first_deposit_users,
        b.total_bets,
        b.total_bet_amount,
        b.net_result,
        bs.total_bonus
      FROM deposits d
      CROSS JOIN withdrawals w
      CROSS JOIN first_deposit_users f
      CROSS JOIN bet_stats b
      CROSS JOIN bonus_stats bs;
    `;

      const result = await pg.query(query, [uid]);

      res.json({
        status: true,
        data: result.rows[0],
        msg: "success",
      });

    } catch (error) {
      console.error("Metrics API error:", error);
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  server.get("/setting", async (req, res) => {
    try {
      // Get uid from query parameters (since it's a GET request)
      let id = parseInt(req.query.uid);

      if (!id) {
        return res.status(400).json({ error: "User ID is required" });
      }

      // Fetch parent_id from users
      let parentQuery = await pg.query(
        `SELECT parent_id FROM users WHERE id = $1`,
        [id],
      );

      // Fetch an admin ID (assuming there is always at least one admin)
      let parentQueryAdmin = await pg.query(
        `SELECT id FROM admin WHERE role = 'admin' LIMIT 1`,
      );

      // Extract values safely
      const parentId =
        parentQuery.rows.length > 0 && parentQuery.rows[0].parent_id !== null
          ? parentQuery.rows[0].parent_id
          : parentQueryAdmin.rows.length > 0
            ? parentQueryAdmin.rows[0].id
            : null;

      if (!parentId) {
        return res.status(404).json({ error: "No valid parent ID found" });
      }

      // Fetch payment settings
      const result = await pg.query(
        `SELECT * FROM payment_settings WHERE user_id = $1`,
        [parentId],
      );

      res.json({
        message: "Settings retrieved successfully",
        data: result.rows,
      });
    } catch (error) {
      console.error("Error retrieving payment settings:", error);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  // API endpoint to update wallet balance
  server.post("/admin/updatebalance", authenticateAdmin, async (req, res) => {
    const { uid, coin, amount, type } = req.body;
    try {
      await updateWalletBalance(uid, coin, amount, type, req.admin);
      res.json({ message: "Balance updated successfully" });
    } catch (error) {
      console.error("Error updating wallet balance:", error);
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  //gift code

  server.post("/useRedenvelope", verifyToken, async (req, res) => {
    const client = pg;

    try {
      const { code } = req.body;
      const uid = req.user?.id;

      if (!uid) {
        return res.status(401).json({
          status: false,
          message: "Authentication failed",
        });
      }

      if (!code) {
        return res.status(400).json({
          status: false,
          message: "Please provide a redemption code",
        });
      }

      await client.query("BEGIN");

      /* =======================
       1️⃣ Validate user
    ======================= */
      const userRes = await client.query(`SELECT id FROM users WHERE id = $1`, [
        uid,
      ]);

      if (userRes.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(401).json({
          status: false,
          message: "User not found",
        });
      }

      /* =======================
       2️⃣ Check deposit
    ======================= */
      const depositCheck = await client.query(
        `SELECT 1 FROM payment_transactions 
       WHERE uid = $1 
       AND status = 'accepted' 
       AND req_type = 'deposit'`,
        [uid],
      );

      if (depositCheck.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(403).json({
          status: false,
          message: "Deposit required to claim this code",
        });
      }

      /* =======================
       3️⃣ Lock redenvelope
    ======================= */
      const redRes = await client.query(
        `SELECT *
       FROM redenvelopes
       WHERE id_redenvelope = $1
       FOR UPDATE`,
        [code],
      );

      if (redRes.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          status: false,
          message: "Invalid redemption code",
        });
      }

      const redenvelope = redRes.rows[0];

      /* =======================
       4️⃣ Expiry check
    ======================= */
      if (
        redenvelope.expire_date &&
        new Date(redenvelope.expire_date).getTime() < Date.now()
      ) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          status: false,
          message: "Gift code expired",
        });
      }

      /* =======================
       5️⃣ Status check
    ======================= */
      if (redenvelope.status !== "active") {
        await client.query("ROLLBACK");
        return res.status(400).json({
          status: false,
          message: "Gift code not active",
        });
      }

      /* =======================
       6️⃣ Prevent reuse
    ======================= */
      const usedCheck = await client.query(
        `SELECT 1
       FROM bonus_history
       WHERE bonus_type = 'redenvelope'
       AND reference_id = $1
       AND uid = $2`,
        [code, uid],
      );

      if (usedCheck.rowCount > 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          status: false,
          message: "Gift code already used",
        });
      }

      /* =======================
       7️⃣ Check limit (FAST)
    ======================= */
      const MAX_USERS = redenvelope.max_claims || 100;

      if (redenvelope.claimed_count >= MAX_USERS) {
        await client.query(
          `UPDATE redenvelopes
         SET status = 'inactive'
         WHERE id_redenvelope = $1`,
          [code],
        );

        await client.query("ROLLBACK");
        return res.status(400).json({
          status: false,
          message: "Gift code fully used",
        });
      }

      /* =======================
       8️⃣ Credit wallet
    ======================= */
      await client.query(
        `UPDATE credits
       SET inr = inr + $1
       WHERE uid = $2`,
        [redenvelope.money, uid],
      );

      await client.query(
        `UPDATE users
       SET total_claim_bonus = total_claim_bonus + $1
       WHERE id = $2`,
        [redenvelope.money, uid],
      );

      /* =======================
       9️⃣ Insert history
    ======================= */
      await client.query(
        `INSERT INTO bonus_history
        (uid, bonus_type, source, reference_id, bonus_amount, status)
       VALUES
        ($1, 'redenvelope', 'gift_code', $2, $3, 'credited')`,
        [uid, code, redenvelope.money],
      );

      /* =======================
       🔟 Update stats (IMPORTANT)
    ======================= */
      await client.query(
        `UPDATE redenvelopes
       SET 
         claimed_count = claimed_count + 1,
         amount = amount + $1
       WHERE id_redenvelope = $2`,
        [redenvelope.money, code],
      );

      /* =======================
       1️⃣1️⃣ Mark inactive if full
    ======================= */
      if (redenvelope.claimed_count + 1 >= MAX_USERS) {
        await client.query(
          `UPDATE redenvelopes
         SET status = 'inactive'
         WHERE id_redenvelope = $1`,
          [code],
        );
      }

      await client.query("COMMIT");

      return res.status(200).json({
        status: true,
        message: `Received successfully + ৳${redenvelope.money}`,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      console.error("Redeem error:", err);

      return res.status(500).json({
        status: false,
        message: "Internal server error",
      });
    }
  });

  /* =========================================================
     🎁 5% DAILY LOSS CASHBACK ROUTES
  ========================================================= */
  server.get("/api/cashback/status", verifyToken, getCashbackStatus);
  server.get("/cashback/status", verifyToken, getCashbackStatus);
  server.get("/api/cashback/history", verifyToken, getCashbackHistory);
  server.get("/cashback/history", verifyToken, getCashbackHistory);

  /* =========================================================
     📅 DAILY SIGN-IN BONUS (7-DAY STREAK) ROUTES
  ========================================================= */
  server.get("/api/daily-signin", verifyToken, getDailySignInStatus);
  server.post("/api/daily-signin/claim", verifyToken, claimDailySignIn);

  server.get("/myUsedRedenvelope", verifyToken, async (req, res) => {
    try {
      const uid = req.user.id;

      let auth = uid;

      if (!auth) {
        return res.status(401).json({
          status: false,
          message: "Authentication failed",
        });
      }

      /* =======================
         1️⃣ Validate user
      ======================= */
      const userRes = await pg.query(
        `SELECT id AS uid
       FROM users
       WHERE id = $1`,
        [auth],
      );

      if (userRes.rowCount === 0) {
        return res.status(401).json({
          status: false,
          message: "Authentication failed, Login again",
        });
      }

      const user = userRes.rows[0];

      /* =======================
         2️⃣ Fetch redeemed codes
      ======================= */
      const historyRes = await pg.query(
        `SELECT
         reference_id       AS code,
         bonus_amount       AS amount,
         status,
         created_at
       FROM bonus_history
       WHERE bonus_type = 'redenvelope'
       AND uid = $1
       ORDER BY created_at DESC`,
        [user.uid],
      );

      return res.status(200).json({
        status: true,
        data: historyRes.rows,
      });
    } catch (err) {
      console.error("Fetch redeem history error:", err);
      return res.status(500).json({
        status: false,
        message: "Internal server error",
      });
    }
  });

  server.delete("/deleteUser", async (req, res) => {
    const { id } = req.body;

    try {
      const result = await pg.query(
        "DELETE FROM users WHERE id = $1 RETURNING *",
        [id],
      );

      if (result.rowCount === 0) {
        return res.status(404).json({ message: "User not found" });
      }

      res.json({ message: `User with id ${id} deleted successfully` });
    } catch (error) {
      console.error("Error deleting user:", error);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  //aman
  // Fetch manual deposit transaction data
  // Fetch manual deposit transaction data with optional filters
  const getManualDepositData = async ({
    transactionId,
    utrNumber,
    startDate,
    endDate,
    transactionType = "online",
    payment_type,
    page = 1,
    limit = 10,
  } = {}) => {
    try {
      let baseQuery = `
      SELECT
        pt.transaction_id,
        pt.uid::BIGINT AS uid,
        pt.amount,
        pt.utr_no,
        pt.req_type,
        pt.transaction_type,
        pt.status,
        pt.transaction_date,
        pt.transactionid,
        pt.spinbonus,
        pt.paymentmethod,
        pt.payment_type,
        pt.upi_id,
        pt.txhash,
        pt.wallet_address,
        pt.totalbonuspercentage,
        pt.receipt,
        u.name
      FROM payment_transactions pt
      JOIN users u ON pt.uid::BIGINT = u.id
      WHERE pt.req_type = 'deposit'
    `;

      const queryParams = [];

      // ✅ payment_type or transaction_type filter
      const typeFilter = payment_type || transactionType;
      if (typeFilter) {
        baseQuery += ` AND (pt.transaction_type = $${queryParams.length + 1} OR pt.payment_type = $${queryParams.length + 1})`;
        queryParams.push(typeFilter);
      }

      if (transactionId) {
        baseQuery += ` AND pt.transaction_id = $${queryParams.length + 1}`;
        queryParams.push(transactionId);
      }

      if (utrNumber) {
        baseQuery += ` AND pt.utr_no = $${queryParams.length + 1}`;
        queryParams.push(utrNumber);
      }

      if (startDate) {
        baseQuery += ` AND pt.transaction_date >= $${queryParams.length + 1}`;
        queryParams.push(startDate);
      }

      if (endDate) {
        baseQuery += ` AND pt.transaction_date <= $${queryParams.length + 1}`;
        queryParams.push(endDate);
      }

      // ===== COUNT QUERY (before pagination) =====
      const countQuery = `
      SELECT COUNT(*) AS total
      FROM (${baseQuery}) AS count_table
    `;

      // ===== PAGINATION =====
      const offset = (page - 1) * limit;
      baseQuery += `
      ORDER BY pt.transaction_date DESC
      LIMIT $${queryParams.length + 1}
      OFFSET $${queryParams.length + 2}
    `;
      queryParams.push(limit, offset);

      // ===== EXECUTE =====
      const [dataResult, countResult] = await Promise.all([
        pg.query(baseQuery, queryParams),
        pg.query(countQuery, queryParams.slice(0, -2)), // remove limit & offset
      ]);

      const totalRecords = Number(countResult.rows[0].total);
      const totalPages = Math.ceil(totalRecords / limit);

      return {
        totalRecords,
        totalPages,
        currentPage: page,
        limit,
        data: dataResult.rows,
      };
    } catch (error) {
      console.error("Error fetching manual deposit data:", error);
      throw error;
    }
  };

  // Fetch withdrawal data including user names and conversion to USDT
  const getWithdrawData = async () => {
    try {
      const withdrawResult = await pg.query(`
      SELECT w.uid, w.date, w.amount, w.wallet, w.coin,w.status, u.name
      FROM withdrawals w
      JOIN users u ON w.uid = u.id
    `);

      const withdrawals = await Promise.all(
        withdrawResult.rows.map(async (withdraw) => {
          const amountInUSDT = await convertToUSDT(
            parseFloat(withdraw.amount),
            withdraw.coin,
          );
          return { ...withdraw, amount_usdt: amountInUSDT };
        }),
      );

      return withdrawals;
    } catch (error) {
      console.error("Error fetching withdrawal data:", error);
      throw error;
    }
  };

  // Fetch deposit data including user names without conversion
  const getDepositData = async () => {
    try {
      const depositResult = await pg.query(`
      SELECT d.uid, d.date, d.txtid, d.amount, d.coin, u.name
      FROM deposits d
      JOIN users u ON d.uid = u.id
    `);

      return depositResult.rows;
    } catch (error) {
      console.error("Error fetching deposit data:", error);
      throw error;
    }
  };

  //aman
  // Define endpoints
  server.get("/admin/getManualDepositData", async (req, res) => {
    try {
      const {
        transactionId,
        utrNumber,
        startDate,
        endDate,
        transactionType,
        payment_type,
        page = 1,
        limit = 10,
      } = req.query;

      console.log("Received query params:", req.query);

      const data = await getManualDepositData({
        transactionId,
        utrNumber,
        startDate,
        endDate,
        transactionType,
        payment_type,
        page: parseInt(page),
        limit: parseInt(limit),
        admin: req.admin,
      });

      res.json(data);
    } catch (error) {
      console.error("Error fetching manual deposit data:", error);
      res.status(500).send("Internal Server Error");
    }
  });

  // Define the /getManualWithdrawalData endpoint
  // Define the /getManualWithdrawalData endpoint
  server.get("/admin/getManualWithdrawalData", async (req, res) => {
    try {
      // Extract query parameters from the request
      const {
        startDate,
        endDate,
        transactionType = "bank",
        status = "pending",
        searchPhone,
        page = 1,
        limit = 10,
      } = req.query;

      // Base SELECT query with phone number from users table
      let baseQuery = `
      SELECT
        pt.transaction_id,
        pt.uid::BIGINT AS uid,
        pt.amount,
        pt.utr_no,
        pt.req_type,
        pt.transaction_type,
        pt.status,
        pt.transaction_date,
        pt.bank,
        pt.crypto,
        pt.is_gateway_withdrawal,
        pt.withdrawal_fee,
        u.name,
        u.phone
      FROM payment_transactions pt
      JOIN users u ON pt.uid::BIGINT = u.id
      WHERE pt.req_type = 'withdrawal'
      AND pt.transaction_type = $1
    `;

      const queryParams = [transactionType];
      let paramCounter = 2;

      // Add status filter if provided
      if (status && status !== "all") {
        baseQuery += ` AND pt.status = $${paramCounter}`;
        queryParams.push(status);
        paramCounter++;
      }

      // Add date filters if provided
      if (startDate) {
        baseQuery += ` AND pt.transaction_date >= $${paramCounter}`;
        queryParams.push(startDate);
        paramCounter++;
      }

      if (endDate) {
        baseQuery += ` AND pt.transaction_date <= $${paramCounter}`;
        queryParams.push(endDate);
        paramCounter++;
      }

      // Add phone search if provided
      if (searchPhone && searchPhone.trim()) {
        baseQuery += ` AND u.phone LIKE $${paramCounter}`;
        queryParams.push(`%${searchPhone.trim()}%`);
        paramCounter++;
      }

      // Count total records before pagination
      const countQuery = `SELECT COUNT(*) AS total FROM (${baseQuery}) AS count_table`;

      // Pagination logic
      const offset = (parseInt(page) - 1) * parseInt(limit);
      let dataQuery =
        baseQuery +
        ` ORDER BY pt.transaction_date DESC LIMIT $${paramCounter} OFFSET $${paramCounter + 1}`;
      queryParams.push(parseInt(limit), offset);

      // Execute both queries in parallel
      const [dataResult, countResult] = await Promise.all([
        pg.query(dataQuery, queryParams),
        pg.query(countQuery, queryParams.slice(0, queryParams.length - 2)), // exclude limit/offset
      ]);

      const totalRecords = parseInt(countResult.rows[0].total);
      const totalPages = Math.ceil(totalRecords / parseInt(limit));

      // Parse bank and crypto JSON fields
      const parsedData = dataResult.rows.map((row) => ({
        ...row,
        bank: row.bank
          ? typeof row.bank === "string"
            ? JSON.parse(row.bank)
            : row.bank
          : null,
        crypto: row.crypto
          ? typeof row.crypto === "string"
            ? JSON.parse(row.crypto)
            : row.crypto
          : null,
      }));

      return res.json({
        success: true,
        totalRecords,
        totalPages,
        currentPage: parseInt(page),
        limit: parseInt(limit),
        data: parsedData,
      });
    } catch (error) {
      console.error("Error fetching manual withdrawal data:", error);
      res.status(500).json({
        success: false,
        message: "Internal Server Error",
        error: error.message,
      });
    }
  });

  // Optional: Add endpoint to get withdrawal statistics
  server.get("/admin/withdrawalStats", async (req, res) => {
    try {
      const { transactionType = "bank" } = req.query;

      const statsQuery = `
      SELECT 
        COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_count,
        COUNT(CASE WHEN status = 'accepted' THEN 1 END) as approved_count,
        COUNT(CASE WHEN status = 'paid' THEN 1 END) as paid_count,
        COUNT(CASE WHEN status = 'rejected' THEN 1 END) as rejected_count,
        COALESCE(SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END), 0) as pending_amount,
        COALESCE(SUM(CASE WHEN status = 'accepted' THEN amount ELSE 0 END), 0) as approved_amount,
        COALESCE(SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END), 0) as paid_amount,
        COALESCE(SUM(CASE WHEN status = 'rejected' THEN amount ELSE 0 END), 0) as rejected_amount
      FROM payment_transactions
      WHERE req_type = 'withdrawal'
      AND transaction_type = $1
    `;

      const result = await pg.query(statsQuery, [transactionType]);

      return res.json({
        success: true,
        stats: result.rows[0],
      });
    } catch (error) {
      console.error("Error fetching withdrawal stats:", error);
      res
        .status(500)
        .json({ success: false, message: "Internal Server Error" });
    }
  });

  // Define endpoints
  server.get("/getWithdrawData", async (req, res) => {
    try {
      const data = await getWithdrawData();
      res.json(data);
    } catch (error) {
      console.error("Error fetching withdrawal data:", error);
      res.status(500).send("Internal Server Error");
    }
  });

  server.get("/getDepositData", async (req, res) => {
    try {
      const data = await getDepositData();
      res.json(data);
    } catch (error) {
      res.status(500).send("Internal Server Error");
    }
  });

  server.get("/user-balance", async (req, res) => {
    try {
      const { uid } = req.query;

      // Fetch user data
      const userData = await pg.query(`SELECT * FROM users WHERE id = $1`, [
        uid,
      ]);

      // Fetch withdrawal transactions with status 'accepted' or 'pending'
      const withdrawalData = await pg.query(
        `SELECT * FROM payment_transactions WHERE uid = $1 AND req_type = $2 AND status IN ($3, $4)`,
        [uid, "withdrawal", "accepted", "pending"],
      );

      // Calculate total withdrawal amount
      const totalWithdrawalAmount = withdrawalData.rows.reduce((sum, row) => {
        return sum + Number(row.amount || 0);
      }, 0);

      // Respond with user data and total withdrawal amount
      res.json({
        user: userData.rows[0],
        totalWithdrawalAmount,
      });
    } catch (error) {
      console.error(error);
      res.status(500).send("Internal Server Error");
    }
  });

  const getUserDataAffi = async (admin) => {
    try {
      let query = `
          SELECT
              u.id,
              u.name,
              u.referral_link,
              u.referalcode,
              u.refree,
              referrer.name AS referrer_name -- fetch the referrer's name
          FROM
              users u
          LEFT JOIN
              users referrer ON u.refree = referrer.referalcode
      `;

      let queryParams = [];

      // If admin is a subadmin, fetch only their user data
      if (admin.role === "subadmin") {
        query += " WHERE u.parent_id = $1";
        queryParams.push(admin.id);
      }

      const usersResult = await pg.query(query, queryParams);
      return usersResult.rows;
    } catch (error) {
      console.error("Error fetching user data:", error);
      throw error;
    }
  };

  server.get("/getUserDataAffi", authenticateAdmin, async (req, res) => {
    try {
      const data = await getUserDataAffi(req.admin);
      res.json(data);
    } catch (error) {
      res.status(500).send("Internal Server Error");
    }
  });

  // Define endpoint
  server.get("/admin/getUserData", authenticateAdmin, async (req, res) => {
    try {
      const page = parseInt(req.query.page, 10) || 1;
      const limit = parseInt(req.query.limit, 10) || 10;
      const search = req.query.search?.trim() || "";

      const offset = (page - 1) * limit;

      let whereClauses = [`u.is_collaborator = false`];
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
          u.is_blocked,
          u.block_reason,
          u.withdrawal_password,
          u.actual_total_deposit_amount,
          u.actual_total_withdrawal_amount,
          COALESCE(
            (
              SELECT SUM(c.inr)
              FROM credits c
              WHERE c.uid = u.id
            ),
            0
          ) AS available_inr
        FROM users u
        ${whereQuery}
        ORDER BY u.created DESC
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

      const countResult = await pg.query(
        countQuery,
        values.slice(0, values.length - 2),
      );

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
  });
  // Total deposits endpoint
  server.get("/total-deposits", async (req, res) => {
    try {
      const result = await pg.query("SELECT amount, coin FROM deposits");
      const deposits = result.rows;
      let totalDeposits = 0;

      for (const deposit of deposits) {
        const amountInUSDT = await convertToUSDT(deposit.amount, deposit.coin);
        totalDeposits += amountInUSDT;
      }

      res.json({ total_deposits_usdt: totalDeposits });
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch deposits" });
    }
  });

  // Total withdrawals endpoint
  server.get("/total-withdrawals", async (req, res) => {
    try {
      const result = await pg.query("SELECT amount, coin FROM withdrawals");
      const withdrawals = result.rows;
      let totalWithdrawals = 0;

      for (const withdrawal of withdrawals) {
        const amountInUSDT = await convertToUSDT(
          withdrawal.amount,
          withdrawal.coin,
        );
        totalWithdrawals += amountInUSDT;
      }

      res.json({ total_withdrawals_usdt: totalWithdrawals });
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch withdrawals" });
    }
  });
  // User endpoints
  server.get("/users", async (req, res) => {
    try {
      const result = await pg.query("SELECT * FROM users");
      res.json(result.rows);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch users" });
    }
  });

  //aman
  // manual Deposit endpoints
  server.get("/manual-deposits", async (req, res) => {
    try {
      const result = await pg.query("SELECT * FROM payment_transactions");
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch deposits" });
    }
  });

  //manual Withdrawal endpoints
  server.get("/manual-withdrawals", async (req, res) => {
    try {
      const result = await pg.query("SELECT * FROM payment_transactions");

      res.json(result);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch withdrawals" });
    }
  });

  // Get total deposits and withdrawals for each user
  server.get("/user-summary", async (req, res) => {
    try {
      const result = await pg.query(`
      SELECT
        u.id,
        u.name,
        u.email,
        COALESCE(SUM(d.amount), 0) AS total_deposit_usdt,
        COALESCE(SUM(w.amount), 0) AS total_withdrawal_usdt
      FROM
        users u
      LEFT JOIN
        deposits d ON u.id = d.uid
      LEFT JOIN
        withdrawals w ON u.id = w.uid
      GROUP BY
        u.id
    `);
      res.json(result.rows);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch user summary" });
    }
  });

  //aman
  // Get today's withdrawals
  server.get("/api/manual-depositNew", verifyToken, async (req, res) => {
    const { req_type, page = 1, pageSize = 10 } = req.query;

    const uid = req.user.id;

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
      const result = await pg.query(
        `
      SELECT *
      FROM payment_transactions
      WHERE uid = $1 AND req_type = $2
      ORDER BY transaction_date DESC
      LIMIT $3 OFFSET $4
      `,
        [uid, req_type, pageSizeNum, offset],
      );

      const countResult = await pg.query(
        `
      SELECT COUNT(*) AS total
      FROM payment_transactions
      WHERE uid = $1 AND req_type = $2
      `,
        [uid, req_type],
      );

      const totalRecords = parseInt(countResult.rows[0].total, 10);
      const totalPages = Math.ceil(totalRecords / pageSizeNum);

      res.json({
        data: result.rows,
        pagination: {
          currentPage: pageNum,
          pageSize: pageSizeNum,
          totalRecords: totalRecords,
          totalPages: totalPages,
        },
      });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Failed to fetch today's deposits" });
    }
  });

  server.get("/api/manual-deposit-all", async (req, res) => {
    const { uid, req_type } = req.query; // Extract the uid, req_type, page, and pageSize from query parameters

    try {
      // Query to get the paginated results
      const result = await pg.query(
        `
        SELECT *
        FROM payment_transactions
        WHERE uid = $1 AND req_type = $2
        `,
        [uid, req_type],
      );

      // Respond with paginated data and total count info
      res.json({
        data: result.rows,
      });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Failed to fetch today's deposits" });
    }
  });

  server.get("/api/manual-withdrawNew", verifyToken, async (req, res) => {
    const { req_type, page = 1, pageSize = 10 } = req.query;

    const uid = req.user.id;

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
      const result = await pg.query(
        `
      SELECT *
      FROM payment_transactions
      WHERE uid = $1 AND req_type = $2
      ORDER BY transaction_date DESC
      LIMIT $3 OFFSET $4
      `,
        [uid, req_type, pageSizeNum, offset],
      );

      const countResult = await pg.query(
        `
      SELECT COUNT(*) AS total
      FROM payment_transactions
      WHERE uid = $1 AND req_type = $2
      `,
        [uid, req_type],
      );

      const totalRecords = parseInt(countResult.rows[0].total, 10);
      const totalPages = Math.ceil(totalRecords / pageSizeNum);

      res.json({
        data: result.rows,
        pagination: {
          currentPage: pageNum,
          pageSize: pageSizeNum,
          totalRecords: totalRecords,
          totalPages: totalPages,
        },
      });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Failed to fetch withdrawal records" });
    }
  });

  server.get("/api/bet/history", verifyToken, async (req, res) => {
    const { page = 1, pageSize = 10 } = req.query;

    const uid = req.user.id;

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
      const result = await pg.query(
        `
      SELECT *
      FROM bet_history
      WHERE id_user = $1
      ORDER BY bet_timestamp DESC
      LIMIT $2 OFFSET $3
      `,
        [uid, pageSizeNum, offset],
      );

      const countResult = await pg.query(
        `
      SELECT COUNT(*) AS total
      FROM bet_history
      WHERE id_user = $1
      `,
        [uid],
      );

      const totalRecords = parseInt(countResult.rows[0].total, 10);
      const totalPages = Math.ceil(totalRecords / pageSizeNum);

      res.json({
        data: result.rows,
        pagination: {
          currentPage: pageNum,
          pageSize: pageSizeNum,
          totalRecords: totalRecords,
          totalPages: totalPages,
        },
      });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Failed to fetch withdrawal records" });
    }
  });

  // Get today's withdrawals
  server.get("/api/depositNew", async (req, res) => {
    const { uid } = req.query; // Extract the uid from query parameters
    try {
      const result = await pg.query(
        `
      SELECT orderid, amount, status, created_at
      FROM ccdeposit
      WHERE userid = $1 AND DATE(created_at) = CURRENT_DATE
    `,
        [uid],
      );
      res.json(result.rows);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch today's deposits" });
    }
  });

  server.get("/api/withdrawNew", async (req, res) => {
    const { uid } = req.query; // Extract the uid from query parameters
    try {
      const result = await pg.query(
        `
      SELECT wallet, amount, status, date
      FROM withdrawals
      WHERE uid = $1 AND DATE(date) = CURRENT_DATE
    `,
        [uid],
      );
      res.json(result.rows);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch today's withdrawals" });
    }
  });

  // Get today's transactions (deposits and withdrawals)
  server.get("/today-transactions", async (req, res) => {
    try {
      const deposits = await pg.query(`
      SELECT * FROM deposits
      WHERE DATE(date) = CURRENT_DATE
    `);
      const withdrawals = await pool.query(`
      SELECT * FROM withdrawals
      WHERE DATE(date) = CURRENT_DATE
    `);
      res.json([...deposits.rows, ...withdrawals.rows]);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch today's transactions" });
    }
  });

  server.post("/auth/login", userLogin);
  server.get("/auth/captcha", getCaptcha);
  server.post("/auth/register", userRegister);
  server.post("/auth/send-email-otp", sendEmailOtp);
  server.post("/auth/send-sms-otp", sendSmsForgotOtp);
  server.post("/auth/reset-password-otp", resetPasswordWithOtp);
  server.post(
    "/auth/set-withdrawal-password",
    verifyToken,
    setWithdrawalPassword,
  );

  server.get(
    "/auth/check-withdrawal-password",
    verifyToken,
    checkWithdrawalPassword,
  );

  server.get("/getUserMilestones", verifyToken, getUserMilestones);
  server.get("/getMilestones", verifyToken, getMilestones);
  server.post("/claim-milestone", verifyToken, claimMilestone);

  // Load Files (Avatar)
  server.get("/uploads/:name", function (req, res, next) {
    // res.setHeader('Cross-Origin-Resource-Policy', false);
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.sendFile(__dirname + "/uploads/" + req.params.name);
  });

  server.get("/processValidReferral", processValidReferral);

  server.post("/game/launch", verifyToken, getGameLaunchUrl);
  // Callback from HUIDU
  server.post("/v1/api/huidi/callback", huidiCallback);

  // Auto-heal any legacy negative balances in credits table on startup
  pg.query("UPDATE credits SET inr = 0 WHERE inr < 0; UPDATE credits SET usdt = 0 WHERE usdt < 0;").catch(err => {
    console.error("Error sanitizing negative balances on startup:", err);
  });


  // ================= OroPlay Seamless Wallet Endpoints =================
  // Standard routes specified by OroPlay API v1.1.3 (Section 3)
  server.post("/api/balance", oroplayAuthMiddleware, oroplayBalance);
  server.post("/api/transaction", oroplayAuthMiddleware, oroplayTransaction);
  server.post("/api/batch-transactions", oroplayAuthMiddleware, oroplayBatchTransactions);

  // Namespaced aliases for OroPlay Seamless Wallet callbacks
  server.post("/api/oroplay/balance", oroplayAuthMiddleware, oroplayBalance);
  server.post("/api/oroplay/transaction", oroplayAuthMiddleware, oroplayTransaction);
  server.post("/api/oroplay/batch-transactions", oroplayAuthMiddleware, oroplayBatchTransactions);
  server.post("/oroplay/wallet/balance", oroplayAuthMiddleware, oroplayBalance);
  server.post("/oroplay/wallet/transaction", oroplayAuthMiddleware, oroplayTransaction);
  server.post("/oroplay/wallet/batch-transactions", oroplayAuthMiddleware, oroplayBatchTransactions);

  // OroPlay Game Launch and Management APIs (Section 2)
  server.post("/getGameLaunchUrlOroPlay", verifyToken, getGameLaunchUrlOroPlay);
  server.get("/getVendorsListOroPlay", getVendorsListOroPlay);
  server.get("/getGamesListOroPlay", getGamesListOroPlay);
  server.post("/getGamesListOroPlay", getGamesListOroPlay);
  server.post("/getGameDetailOroPlay", getGameDetailOroPlay);
  server.get("/getAllCategoriesWithGamesOroPlay", getAllCategoriesWithGamesOroPlay);
  server.post("/getBettingHistoryByIdOroPlay", getBettingHistoryByIdOroPlay);
  server.post("/getBettingHistoryByDateOroPlay", getBettingHistoryByDateOroPlay);
  server.post("/getBettingDetailPageUrlOroPlay", getBettingDetailPageUrlOroPlay);
  server.get("/getAgentBalanceOroPlay", getAgentBalanceOroPlay);

  // RTP Management
  server.post("/setUserRtpOroPlay", setUserRtpOroPlay);
  server.post("/getUserRtpOroPlay", getUserRtpOroPlay);
  server.post("/resetUsersRtpOroPlay", resetUsersRtpOroPlay);
  server.post("/setUsersRtpBulkOroPlay", setUsersRtpBulkOroPlay);

  // Call Features
  server.get("/getActiveUsersOroPlay", getActiveUsersOroPlay);
  server.post("/sendCallOroPlay", sendCallOroPlay);
  server.post("/cancelCallOroPlay", cancelCallOroPlay);
  server.post("/getCallHistoriesOroPlay", getCallHistoriesOroPlay);

  // Self-Hosted In-House Arcade & Casino Engine Routes ($0 external provider required)
  server.get("/inhouse-game/state", gameAuthMiddleware, getInHouseState);
  server.post("/inhouse-game/instant", gameAuthMiddleware, playInstantRound);
  server.post("/inhouse-game/round/start", gameAuthMiddleware, startMultiStepRound);
  server.post("/inhouse-game/round/step", gameAuthMiddleware, stepMultiStepRound);
  server.post("/inhouse-game/round/tick", gameAuthMiddleware, tickCrashRound);
  server.post("/inhouse-game/round/cashout", gameAuthMiddleware, cashoutMultiStepRound);

  /**
   * Start App
   */
  app.listen(config.port, () => {
    console.log(`Server listening on port ${config.port}`);
  });
}
