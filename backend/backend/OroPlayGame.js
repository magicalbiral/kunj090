const axios = require("axios");
const pg = require("./General/Model");
const { processValidReferral } = require("./processValidReferral");

/**
 * OroPlay Integration API Configuration
 * Single-Currency (BDT - Bangladeshi Taka, stored in credits.inr)
 */
const API_URL = process.env.OROPLAY_API_URL;
const CURRENCY_CODE = process.env.CURRENCY_CODE;

const credentials = {
  clientId: process.env.OROPLAY_CLIENT_ID,
  clientSecret: process.env.OROPLAY_CLIENT_SECRET,
};

/**
 * Standard OroPlay Error Codes (Specification v1.1.3 - Page 39)
 */
const ERROR_CODES = {
  NO_ERROR: 0,
  USER_ALREADY_EXISTS: 1,
  USER_DOES_NOT_EXIST: 2,
  INSUFFICIENT_AGENT_BALANCE: 3,
  INSUFFICIENT_USER_BALANCE: 4,
  NO_BETTING_LOG_EXIST: 5,
  DUPLICATE_TRANSACTION: 6,
  INVALID_TRANSACTION: 7,
  BALANCE_LOG_DOES_NOT_EXIST: 8,
  VENDOR_IS_UNDER_MAINTENANCE: 9,
  GAME_IS_UNDER_MAINTENANCE: 10,
  DEPRECATED_ENDPOINT: 20,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  UNKNOWN_SERVER_ERROR: 500,
};

/**
 * In-memory token cache for OroPlay API bearer tokens
 * Rate limit policy: max 5 requests per 30 seconds for token generation.
 * Caching avoids unnecessary token generation calls.
 */
let tokenCache = { token: null, expiration: 0 };

/**
 * Helper to get Bearer token for OroPlay API
 */
async function getOroPlayToken() {
  const now = Math.floor(Date.now() / 1000);

  // Return cached token if valid with at least 60s buffer
  if (tokenCache.token && tokenCache.expiration > now + 60) {
    return tokenCache.token;
  }

  try {
    const response = await axios.post(
      `${API_URL}/auth/createtoken`,
      {
        clientId: credentials.clientId,
        clientSecret: credentials.clientSecret,
      },
      {
        headers: {
          "Content-Type": "application/json",
          "Accept": "*/*",
        },
        timeout: 10000,
      }
    );

    if (response.data && response.data.token) {
      tokenCache = {
        token: response.data.token,
        expiration: response.data.expiration || (now + 86400),
      };
      return response.data.token;
    }

    console.log("❌ OroPlay getOroPlayToken (${CURRENCY_CODE}) failed [HTTP ${status}]:", response);

    throw new Error("Invalid token response from OroPlay");
  } catch (err) {
    console.log(err)
    const status = err.response?.status;
    const errData = err.response?.data;
    console.error(`❌ OroPlay getOroPlayToken (${CURRENCY_CODE}) failed [HTTP ${status}]:`, errData || err.message);
    if (status === 401) {
      console.error("⚠️ Note: OroPlay requires IP whitelisting for token generation. Ensure this server IP is whitelisted in OroPlay agent dashboard.");
    }
    throw err;
  }
}

/**
 * Basic Auth verification for incoming Seamless Wallet callbacks from OroPlay
 * Decodes Authorization: Basic base64(clientId:clientSecret)
 */
function authenticateOroPlayCallback(req) {
  const authHeader = req.headers.authorization || req.headers.Authorization;
  if (!authHeader || !authHeader.toLowerCase().startsWith("basic ")) {
    return {
      authenticated: false,
      currency: null,
      error: "Missing or invalid Authorization header",
    };
  }

  try {
    const base64Str = authHeader.substring(6).trim();
    const decoded = Buffer.from(base64Str, "base64").toString("utf-8");
    const colonIdx = decoded.indexOf(":");
    if (colonIdx === -1) {
      return { authenticated: false, currency: null, error: "Malformed Basic Auth credentials" };
    }

    const clientId = decoded.substring(0, colonIdx);
    const clientSecret = decoded.substring(colonIdx + 1);

    if (
      clientId === credentials.clientId &&
      clientSecret === credentials.clientSecret
    ) {
      return { authenticated: true, currency: CURRENCY_CODE, clientId };
    }

    return { authenticated: false, currency: null, error: "Invalid client credentials" };
  } catch (err) {
    return { authenticated: false, currency: null, error: err.message };
  }
}

/**
 * Middleware for OroPlay Seamless Wallet callback routes
 */
function oroplayAuthMiddleware(req, res, next) {
  const auth = authenticateOroPlayCallback(req);
  if (!auth.authenticated) {
    console.warn("🔒 OroPlay unauthorized callback attempt:", auth.error, "Headers:", req.headers.authorization ? "Present" : "None");
    return res.status(401).json({
      success: false,
      message: "User or agent does not have the necessary credentials to perform the requested action.",
      errorCode: ERROR_CODES.UNAUTHORIZED,
    });
  }

  req.oroplayCurrency = auth.currency;
  req.oroplayClientId = auth.clientId;
  return next();
}

/**
 * Helper: Find user in database by userCode (id or username)
 */
async function findUserByCode(userCode) {
  if (!userCode) return null;
  const strCode = String(userCode).trim();

  // Try querying by numeric id first
  if (/^\d+$/.test(strCode)) {
    const res = await pg.query("SELECT * FROM users WHERE id = $1", [strCode]);
    if (res.rows.length > 0) return res.rows[0];
  }

  // Fallback query by name, email, or string id
  const res = await pg.query("SELECT * FROM users WHERE id::text = $1 OR name = $1 OR email = $1", [strCode]);
  return res.rows[0] || null;
}

/**
 * Helper: Get or create credits record for a user (BDT stored in credits.inr)
 */
async function getUserCredits(clientOrPg, userId, forUpdate = false) {
  const query = forUpdate
    ? "SELECT COALESCE(inr, 0.00) AS inr FROM credits WHERE uid = $1 FOR UPDATE"
    : "SELECT COALESCE(inr, 0.00) AS inr FROM credits WHERE uid = $1";

  let res = await clientOrPg.query(query, [userId]);
  if (res.rows.length === 0) {
    await clientOrPg.query(
      "INSERT INTO credits (uid, inr) VALUES ($1, 0.00)",
      [userId]
    );
    res = await clientOrPg.query(query, [userId]);
  }

  const rawBalance = parseFloat(res.rows[0]?.inr || 0);
  return Math.max(0, isNaN(rawBalance) ? 0 : rawBalance);
}

/**
 * ============================================================================
 * 3. SEAMLESS WALLET API (OPERATOR CALLBACKS - CALLED BY OROPLAY)
 * ============================================================================
 */

/**
 * 3.1 Balance Check
 * OroPlay sends POST /api/balance
 * Header: Authorization: Basic {base64(clientId:clientSecret)}
 * Body: { userCode: "123" }
 */
const oroplayBalance = async (req, res) => {
  try {
    const { userCode } = req.body;
    if (!userCode) {
      return res.json({
        success: false,
        message: "The request sent to the system is invalid or incomplete (userCode required).",
        errorCode: ERROR_CODES.BAD_REQUEST,
      });
    }

    const currency = req.oroplayCurrency || CURRENCY_CODE;
    const user = await findUserByCode(userCode);

    if (!user) {
      console.warn(`[OroPlay Balance] User not found for userCode: ${userCode}`);
      return res.json({
        success: false,
        message: "Unable to find a user account with the provided credentials or identifier.",
        errorCode: ERROR_CODES.USER_DOES_NOT_EXIST,
      });
    }

    const balance = await getUserCredits(pg, user.id);

    console.log(`[OroPlay Balance] userCode: ${userCode} (User ID: ${user.id}), Currency: ${currency}, Balance: ${balance.toFixed(2)}`);

    return res.json({
      success: true,
      message: Number(balance.toFixed(2)),
      errorCode: ERROR_CODES.NO_ERROR,
    });
  } catch (err) {
    console.error("🔥 [OroPlay Balance Error]:", err);
    return res.status(500).json({
      success: false,
      message: "Unexpected error occurred.",
      errorCode: ERROR_CODES.UNKNOWN_SERVER_ERROR,
    });
  }
};

/**
 * 3.2 Single Transaction (Bet, Win, Cancel)
 * OroPlay sends POST /api/transaction
 * Header: Authorization: Basic {base64(clientId:clientSecret)}
 * Body: {
 *   userCode, vendorCode, gameCode, historyId, roundId, gameType,
 *   transactionCode, isFinished, isCanceled, amount, detail, createdAt
 * }
 */
const oroplayTransaction = async (req, res) => {
  try {
    const {
      userCode,
      vendorCode = "oroplay",
      gameCode = "unknown",
      historyId,
      roundId,
      gameType,
      transactionCode,
      isFinished = false,
      isCanceled = false,
      amount,
      detail = "",
      createdAt,
    } = req.body;

    console.log(`➡️ [OroPlay Transaction] incoming:`, {
      userCode,
      vendorCode,
      gameCode,
      roundId,
      transactionCode,
      amount,
      isCanceled,
      currency: req.oroplayCurrency,
    });

    if (!userCode || !transactionCode || amount === undefined || isNaN(parseFloat(amount))) {
      return res.json({
        success: false,
        message: "The request sent to the system is invalid or incomplete.",
        errorCode: ERROR_CODES.BAD_REQUEST,
      });
    }

    const currency = req.oroplayCurrency || CURRENCY_CODE;
    const user = await findUserByCode(userCode);

    if (!user) {
      return res.json({
        success: false,
        message: "Unable to find a user account with the provided credentials or identifier.",
        errorCode: ERROR_CODES.USER_DOES_NOT_EXIST,
      });
    }

    // 1. Idempotency Check: check if transactionCode already processed
    const existingTx = await pg.query(
      `SELECT id, bet_amount, win_amount, currency_code FROM bet_history WHERE serial_number = $1`,
      [transactionCode]
    );

    if (existingTx.rows.length > 0) {
      console.warn(`⚠️ [OroPlay Transaction] Duplicate transactionCode detected: ${transactionCode}`);
      return res.json({
        success: false,
        message: "Transaction Code is duplicated.",
        errorCode: ERROR_CODES.DUPLICATE_TRANSACTION,
      });
    }

    const numericAmount = Number(parseFloat(amount).toFixed(2));

    // 2. Execute Transaction within PostgreSQL ACID transaction
    await pg.query("BEGIN");
    let shouldProcessReferral = false;

    try {
      const currentBalance = await getUserCredits(pg, user.id, true);
      let newBalance = currentBalance;

      // CASE A: Cancellation / Refund (isCanceled === true)
      if (isCanceled) {
        const refundAmount = Math.abs(numericAmount);
        newBalance = parseFloat((currentBalance + refundAmount).toFixed(2));

        console.log(`↩️ [OroPlay Refund] User ${user.id}: +${refundAmount} ${currency}, New: ${newBalance}`);

        await pg.query("UPDATE credits SET inr = $1 WHERE uid = $2", [newBalance, user.id]);

        // Record in bet_history
        await pg.query(
          `INSERT INTO bet_history 
          (id_user, game_uid, game_round, bet_amount, win_amount, serial_number, currency_code, game_name, game_provider)
          VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8)`,
          [
            user.id,
            gameCode,
            roundId || transactionCode,
            refundAmount,
            transactionCode,
            currency,
            gameCode,
            vendorCode,
          ]
        );

        // Update user stats
        await pg.query(
          `UPDATE users 
           SET total_lose_amount = COALESCE(total_lose_amount, 0) - $1 
           WHERE id = $2`,
          [refundAmount, user.id]
        );
      }
      // CASE B: Bet / Debit (amount < 0)
      else if (numericAmount < 0) {
        const betAmount = Math.abs(numericAmount);

        if (currentBalance < betAmount) {
          await pg.query("ROLLBACK");
          console.warn(`❌ [OroPlay Bet] Insufficient ${currency} balance for user ${user.id}. Current: ${currentBalance}, Required: ${betAmount}`);
          return res.json({
            success: false,
            message: "User does not have enough balance in the account to complete the requested action or transaction.",
            errorCode: ERROR_CODES.INSUFFICIENT_USER_BALANCE,
          });
        }

        newBalance = parseFloat((currentBalance - betAmount).toFixed(2));
        console.log(`💸 [OroPlay Bet] User ${user.id}: -${betAmount} ${currency}, New: ${newBalance}`);

        await pg.query("UPDATE credits SET inr = $1 WHERE uid = $2", [newBalance, user.id]);

        // Record in bet_history
        await pg.query(
          `INSERT INTO bet_history 
          (id_user, game_uid, game_round, bet_amount, win_amount, serial_number, currency_code, game_name, game_provider)
          VALUES ($1, $2, $3, $4, 0, $5, $6, $7, $8)`,
          [
            user.id,
            gameCode,
            roundId || transactionCode,
            betAmount,
            transactionCode,
            currency,
            gameCode,
            vendorCode,
          ]
        );

        // Update user stats
        await pg.query(
          `UPDATE users 
           SET total_bet_amount = COALESCE(total_bet_amount, 0) + $1,
               total_lose_amount = COALESCE(total_lose_amount, 0) + $1
           WHERE id = $2`,
          [betAmount, user.id]
        );

        shouldProcessReferral = true;
      }
      // CASE C: Win / Credit (amount > 0)
      else if (numericAmount > 0) {
        const winAmount = numericAmount;

        newBalance = parseFloat((currentBalance + winAmount).toFixed(2));
        console.log(`➕ [OroPlay Win] User ${user.id}: +${winAmount} ${currency}, New: ${newBalance}`);

        await pg.query("UPDATE credits SET inr = $1 WHERE uid = $2", [newBalance, user.id]);

        // Update previous round bet or insert win entry
        if (roundId) {
          await pg.query(
            `UPDATE bet_history 
             SET win_amount = COALESCE(win_amount, 0) + $1 
             WHERE game_round = $2 AND id_user = $3`,
            [winAmount, roundId, user.id]
          );
        }

        await pg.query(
          `INSERT INTO bet_history 
          (id_user, game_uid, game_round, bet_amount, win_amount, serial_number, currency_code, game_name, game_provider)
          VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8)`,
          [
            user.id,
            gameCode,
            roundId || transactionCode,
            winAmount,
            transactionCode,
            currency,
            gameCode,
            vendorCode,
          ]
        );

        // Update user stats
        await pg.query(
          `UPDATE users 
           SET total_win_amount = COALESCE(total_win_amount, 0) + $1,
               total_lose_amount = COALESCE(total_lose_amount, 0) - $1
           WHERE id = $2`,
          [winAmount, user.id]
        );
      }
      // CASE D: Zero Amount (Tie or end round without win)
      else {
        newBalance = currentBalance;
        if (roundId) {
          console.log(`ℹ️ [OroPlay Round Complete] Zero payout for round ${roundId}`);
        }
      }

      await pg.query("COMMIT");

      if (shouldProcessReferral) {
        try {
          await processValidReferral(user.id);
        } catch (refErr) {
          console.warn("⚠️ [OroPlay Referral] Non-fatal error:", refErr.message);
        }
      }

      return res.json({
        success: true,
        message: Number(newBalance.toFixed(2)),
        errorCode: ERROR_CODES.NO_ERROR,
      });
    } catch (txErr) {
      try { await pg.query("ROLLBACK"); } catch (rbErr) { }
      throw txErr;
    }
  } catch (err) {
    console.error("🔥 [OroPlay Transaction Error]:", err);
    return res.status(500).json({
      success: false,
      message: "Unexpected or unidentified error has occurred on the server.",
      errorCode: ERROR_CODES.UNKNOWN_SERVER_ERROR,
    });
  }
};

/**
 * 3.3 Batch Transactions
 * OroPlay sends POST /api/batch-transactions
 * Header: Authorization: Basic {base64(clientId:clientSecret)}
 * Body: {
 *   userCode: "testuser",
 *   transactions: [ ...TransactionRequest... ]
 * }
 */
const oroplayBatchTransactions = async (req, res) => {
  try {
    const { userCode, transactions } = req.body;

    if (!userCode || !Array.isArray(transactions) || transactions.length === 0) {
      return res.json({
        success: false,
        message: "The request sent to the system is invalid or incomplete.",
        errorCode: ERROR_CODES.BAD_REQUEST,
      });
    }

    const currency = req.oroplayCurrency || CURRENCY_CODE;
    const user = await findUserByCode(userCode);

    if (!user) {
      return res.json({
        success: false,
        message: "Unable to find a user account with the provided credentials or identifier.",
        errorCode: ERROR_CODES.USER_DOES_NOT_EXIST,
      });
    }

    await pg.query("BEGIN");

    try {
      let currentBalance = await getUserCredits(pg, user.id, true);
      let hasBet = false;

      for (const tx of transactions) {
        const {
          transactionCode,
          vendorCode = "oroplay",
          gameCode = "unknown",
          roundId,
          isCanceled = false,
          amount,
        } = tx;

        if (!transactionCode || amount === undefined || isNaN(parseFloat(amount))) {
          continue;
        }

        // Idempotency check per transaction in batch
        const existing = await pg.query(
          "SELECT id FROM bet_history WHERE serial_number = $1",
          [transactionCode]
        );
        if (existing.rows.length > 0) {
          console.warn(`⚠️ Duplicate transactionCode in batch ignored: ${transactionCode}`);
          continue;
        }

        const numericAmount = Number(parseFloat(amount).toFixed(2));

        if (isCanceled) {
          const refundAmount = Math.abs(numericAmount);
          currentBalance = parseFloat((currentBalance + refundAmount).toFixed(2));

          await pg.query(
            `INSERT INTO bet_history (id_user, game_uid, game_round, bet_amount, win_amount, serial_number, currency_code, game_name, game_provider)
             VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8)`,
            [user.id, gameCode, roundId || transactionCode, refundAmount, transactionCode, currency, gameCode, vendorCode]
          );

          await pg.query(
            `UPDATE users SET total_lose_amount = COALESCE(total_lose_amount, 0) - $1 WHERE id = $2`,
            [refundAmount, user.id]
          );
        } else if (numericAmount < 0) {
          const betAmount = Math.abs(numericAmount);
          if (currentBalance < betAmount) {
            await pg.query("ROLLBACK");
            return res.json({
              success: false,
              message: "User does not have enough balance in the account to complete the requested action or transaction.",
              errorCode: ERROR_CODES.INSUFFICIENT_USER_BALANCE,
            });
          }

          hasBet = true;
          currentBalance = parseFloat((currentBalance - betAmount).toFixed(2));

          await pg.query(
            `INSERT INTO bet_history (id_user, game_uid, game_round, bet_amount, win_amount, serial_number, currency_code, game_name, game_provider)
             VALUES ($1, $2, $3, $4, 0, $5, $6, $7, $8)`,
            [user.id, gameCode, roundId || transactionCode, betAmount, transactionCode, currency, gameCode, vendorCode]
          );

          await pg.query(
            `UPDATE users SET total_bet_amount = COALESCE(total_bet_amount, 0) + $1, total_lose_amount = COALESCE(total_lose_amount, 0) + $1 WHERE id = $2`,
            [betAmount, user.id]
          );
        } else if (numericAmount > 0) {
          const winAmount = numericAmount;
          currentBalance = parseFloat((currentBalance + winAmount).toFixed(2));

          await pg.query(
            `INSERT INTO bet_history (id_user, game_uid, game_round, bet_amount, win_amount, serial_number, currency_code, game_name, game_provider)
             VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8)`,
            [user.id, gameCode, roundId || transactionCode, winAmount, transactionCode, currency, gameCode, vendorCode]
          );

          await pg.query(
            `UPDATE users SET total_win_amount = COALESCE(total_win_amount, 0) + $1, total_lose_amount = COALESCE(total_lose_amount, 0) - $1 WHERE id = $2`,
            [winAmount, user.id]
          );
        }
      }

      // Persist final BDT balance
      await pg.query("UPDATE credits SET inr = $1 WHERE uid = $2", [currentBalance, user.id]);

      await pg.query("COMMIT");

      if (hasBet) {
        try {
          await processValidReferral(user.id);
        } catch (refErr) {
          console.warn("⚠️ [OroPlay Batch Referral] Non-fatal error:", refErr.message);
        }
      }

      return res.json({
        success: true,
        message: Number(currentBalance.toFixed(2)),
        errorCode: ERROR_CODES.NO_ERROR,
      });
    } catch (bErr) {
      try { await pg.query("ROLLBACK"); } catch (rbErr) { }
      throw bErr;
    }
  } catch (err) {
    console.error("🔥 [OroPlay Batch Error]:", err);
    return res.status(500).json({
      success: false,
      message: "Unexpected or unidentified error has occurred on the server.",
      errorCode: ERROR_CODES.UNKNOWN_SERVER_ERROR,
    });
  }
};

/**
 * ============================================================================
 * 2. INTEGRATION API (OPERATOR CALLS OROPLAY)
 * ============================================================================
 */

/**
 * 2.5 Get Game Launch URL
 * Frontend / Client requests launch URL
 */
const getGameLaunchUrlOroPlay = async (req, res) => {
  try {
    const uid = req.user?.id;
    if (!uid) return res.status(401).json({ error: "Unauthorized" });

    const userQuery = await pg.query("SELECT * FROM users WHERE id = $1", [uid]);
    const user = userQuery.rows[0];
    if (!user) return res.status(404).json({ error: "User not found" });

    // Check blocked status (matching GumiSoftApi.js)
    if (user.is_blocked) {
      return res.status(403).json({
        code: 1,
        msg: `Your account has been blocked. Reason: ${user.block_reason || "Contact support."}`,
        error: `Your account has been blocked. Reason: ${user.block_reason || "Contact support."}`,
      });
    }

    const activeCurrency = CURRENCY_CODE;

    // Check current BDT balance (credits.inr)
    const currentBalance = await getUserCredits(pg, uid);

    // Resolve vendorCode and gameCode
    let vendorCode = req.body.vendorCode;
    let gameCode = req.body.gameCode;

    // Normalization helper for known vendors
    if (vendorCode) {
      const vLower = vendorCode.toLowerCase();
      if (vLower.includes("pragmatic") && !vLower.startsWith("slot-")) {
        vendorCode = "slot-pragmatic";
      } else if (vLower.includes("pgsoft") && !vLower.startsWith("slot-")) {
        vendorCode = "slot-pgsoft";
      } else if (vLower.includes("habanero") && !vLower.startsWith("slot-")) {
        vendorCode = "slot-habanero";
      } else if (vLower.includes("evolution") && !vLower.startsWith("casino-")) {
        vendorCode = "casino-evolution";
      }
    }

    // Strip legacy prefix if present (e.g. AG_PRAGMATIC_vs20doghouse -> vs20doghouse)
    if (gameCode && gameCode.startsWith("AG_PRAGMATIC_")) {
      gameCode = gameCode.replace("AG_PRAGMATIC_", "");
    }

    const token = await getOroPlayToken();

    const launchPayload = {
      vendorCode: vendorCode || "slot-pragmatic",
      gameCode: gameCode,
      userCode: String(user.id),
      language: req.body.language || "en",
      lobbyUrl: req.body.lobbyUrl || process.env.FRONTEND_URL || "https://gutti009.bet",
      theme: req.body.theme || 1,
    };

    console.log(`🚀 [OroPlay Launch] Launching game for user ${user.id} (${activeCurrency}):`, launchPayload);

    const response = await axios.post(
      `${API_URL}/game/launch-url`,
      launchPayload,
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        timeout: 15000,
      }
    );

    console.log(response.data)

    const launchUrl = response.data?.message;

    if (!launchUrl || typeof launchUrl !== "string" || !launchUrl.startsWith("http")) {
      console.error("❌ Invalid OroPlay launch response:", response.data);
      return res.status(500).json({
        error: "Failed to generate game launch URL from provider",
        details: response.data,
      });
    }

    // Return in format fully compatible with both OroPlay and existing frontend
    return res.json({
      success: true,
      data: {
        gameUrl: launchUrl,
      },
      gameUrl: launchUrl,
      url: launchUrl,
      message: launchUrl,
      activeCurrency,
      balance: currentBalance.toFixed(2),
    });
  } catch (err) {
    const status = err.response?.status;
    const errData = err.response?.data;
    console.error("🔥 OroPlay Launch Error:", errData || err.message);

    return res.status(status || 500).json({
      error: "Game launch failed",
      details: errData?.message || err.message,
    });
  }
};

/**
 * 2.2 Vendor List
 */
const getVendorsListOroPlay = async (req, res) => {
  try {
    const token = await getOroPlayToken();
    const response = await axios.get(`${API_URL}/vendors/list`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    console.log(response.data)
    return res.json(response.data);
  } catch (err) {
    console.error("Error fetching vendors:", err.response?.data || err.message);
    return res.status(500).json({ error: "Failed to fetch vendors", details: err.message });
  }
};

/**
 * 2.3 Game List
 */
const getGamesListOroPlay = async (req, res) => {
  try {
    const vendorCode = req.query.vendorCode || req.body.vendorCode;
    const language = req.query.language || req.body.language || "en";

    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/games/list`,
      { vendorCode, language },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    console.error("Error fetching games list:", err.response?.data || err.message);
    return res.status(500).json({ error: "Failed to fetch games list", details: err.message });
  }
};

/**
 * 2.4 Game Detail
 */
const getGameDetailOroPlay = async (req, res) => {
  try {
    const { vendorCode, gameCode } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/game/detail`,
      { vendorCode, gameCode },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    console.error("Error fetching game detail:", err.response?.data || err.message);
    return res.status(500).json({ error: "Failed to fetch game detail", details: err.message });
  }
};

/**
 * Fetch all categories with games
 */
const getAllCategoriesWithGamesOroPlay = async (req, res) => {
  try {
    const token = await getOroPlayToken();
    const vendorRes = await axios.get(`${API_URL}/vendors/list`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    const vendors = vendorRes.data?.message || [];
    const results = await Promise.all(
      vendors.map(async (v) => {
        try {
          const gRes = await axios.post(
            `${API_URL}/games/list`,
            { vendorCode: v.vendorCode, language: "en" },
            { headers: { Authorization: `Bearer ${token}` } }
          );
          return {
            vendorCode: v.vendorCode,
            vendorName: v.name,
            games: gRes.data?.message || [],
          };
        } catch (e) {
          return { vendorCode: v.vendorCode, vendorName: v.name, games: [] };
        }
      })
    );

    return res.json({
      success: true,
      totalVendors: vendors.length,
      data: results,
    });
  } catch (err) {
    console.error("Error in getAllCategoriesWithGames:", err.response?.data || err.message);
    return res.status(500).json({ error: "Failed to fetch categories with games" });
  }
};

/**
 * 2.6 Get Betting History By ID
 */
const getBettingHistoryByIdOroPlay = async (req, res) => {
  try {
    const { id } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/betting/history/by-id`,
      { id: parseInt(id, 10) },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

/**
 * 2.17 Get Betting History by Date
 */
const getBettingHistoryByDateOroPlay = async (req, res) => {
  try {
    const { startDate, limit = 100 } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/betting/history/by-date-v2`,
      { startDate, limit: Math.min(limit, 5000) },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

/**
 * 2.18 Get Betting Detail Page URL
 */
const getBettingDetailPageUrlOroPlay = async (req, res) => {
  try {
    const { id, language = "en" } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/betting/history/detail`,
      { id: parseInt(id, 10), language },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

/**
 * 2.7 Get Agent Balance
 */
const getAgentBalanceOroPlay = async (req, res) => {
  try {
    const currency = CURRENCY_CODE;
    const token = await getOroPlayToken();
    const response = await axios.get(`${API_URL}/agent/balance`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return res.json({
      currency,
      ...response.data,
    });
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

/**
 * RTP Management (2.14, 2.15, 2.16, 2.19)
 */
const setUserRtpOroPlay = async (req, res) => {
  try {
    const { vendorCode, userCode, rtp } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/game/user/set-rtp`,
      { vendorCode, userCode: String(userCode), rtp: parseInt(rtp, 10) },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

const getUserRtpOroPlay = async (req, res) => {
  try {
    const { vendorCode, userCode } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/game/user/get-rtp`,
      { vendorCode, userCode: String(userCode) },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

const resetUsersRtpOroPlay = async (req, res) => {
  try {
    const { vendorCode, rtp } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/game/users/reset-rtp`,
      { vendorCode, rtp: parseInt(rtp, 10) },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

const setUsersRtpBulkOroPlay = async (req, res) => {
  try {
    const { vendorCode, data } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/game/users/batch-rtp`,
      { vendorCode, data },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

/**
 * Call Feature APIs (2.20 - 2.23)
 */
const getActiveUsersOroPlay = async (req, res) => {
  try {
    const token = await getOroPlayToken();
    const response = await axios.get(`${API_URL}/call/active-users`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

const sendCallOroPlay = async (req, res) => {
  try {
    const { vendorCode, gameCode, userCode, amount, type } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/call/send`,
      { vendorCode, gameCode, userCode: String(userCode), amount: parseFloat(amount), type: parseInt(type, 10) },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

const cancelCallOroPlay = async (req, res) => {
  try {
    const { vendorCode, gameCode, userCode, callId } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/call/cancel`,
      { vendorCode, gameCode, userCode: String(userCode), callId: parseInt(callId, 10) },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

const getCallHistoriesOroPlay = async (req, res) => {
  try {
    const { pageIndex = "1", pageSize = "100" } = req.body;
    const token = await getOroPlayToken();
    const response = await axios.post(
      `${API_URL}/call/histories`,
      { pageIndex: String(pageIndex), pageSize: String(pageSize) },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return res.json(response.data);
  } catch (err) {
    return res.status(500).json({ error: err.response?.data || err.message });
  }
};

module.exports = {
  // OroPlay Configuration & Auth
  API_URL,
  credentials,
  ERROR_CODES,
  getOroPlayToken,
  authenticateOroPlayCallback,
  oroplayAuthMiddleware,

  // Seamless Wallet Callbacks (Called by OroPlay)
  oroplayBalance,
  oroplayTransaction,
  oroplayBatchTransactions,

  // Operator API Handlers (Called by App / Frontend)
  getGameLaunchUrlOroPlay,
  getVendorsListOroPlay,
  getGamesListOroPlay,
  getGameDetailOroPlay,
  getAllCategoriesWithGamesOroPlay,
  getBettingHistoryByIdOroPlay,
  getBettingHistoryByDateOroPlay,
  getBettingDetailPageUrlOroPlay,
  getAgentBalanceOroPlay,
  setUserRtpOroPlay,
  getUserRtpOroPlay,
  resetUsersRtpOroPlay,
  setUsersRtpBulkOroPlay,
  getActiveUsersOroPlay,
  sendCallOroPlay,
  cancelCallOroPlay,
  getCallHistoriesOroPlay,
};
