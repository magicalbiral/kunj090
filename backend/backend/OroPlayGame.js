const axios = require("axios");
const pg = require("./General/Model");
const { processValidReferral } = require("./processValidReferral");
const { signGameSession } = require("./InHouseArcade");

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
 * Persistent (PostgreSQL) + in-memory token cache for OroPlay API bearer tokens.
 * Cloudflare/OroPlay restricts POST /auth/createtoken to max 1 request per 10s.
 * Mutex locking, DB persistence, cooldown enforcement, and 429 Retry-After backoff
 * prevent duplicate token requests from causing 429 quota exhaustion.
 */
const CREATETOKEN_COOLDOWN_MS = 11000;
const AUTH_REJECT_COOLDOWN_MS = 30000;
let tokenCache = { token: null, expiration: 0 };
let tokenFetchPromise = null;
let lastTokenRequestAt = 0;
let lastIpRejectError = null;
let lastIpRejectUntil = 0;
let cachedOutboundIp = null;
let tokenTableReady = false;

function normalizeExpiration(rawExp, nowSec) {
  if (typeof rawExp === "number" && Number.isFinite(rawExp) && rawExp > 0) {
    if (rawExp > 1e12) return Math.floor(rawExp / 1000);
    if (rawExp < 1e8) return nowSec + Math.floor(rawExp);
    return Math.floor(rawExp);
  }
  if (typeof rawExp === "string" && rawExp.trim()) {
    const asNum = Number(rawExp);
    if (Number.isFinite(asNum) && asNum > 0) return normalizeExpiration(asNum, nowSec);
    const parsedMs = Date.parse(rawExp);
    if (Number.isFinite(parsedMs) && parsedMs > 0) return Math.floor(parsedMs / 1000);
  }
  return nowSec + 3600;
}

async function ensureTokenCacheTable() {
  if (tokenTableReady) return;
  try {
    await pg.query(`
      CREATE TABLE IF NOT EXISTS oroplay_token_cache (
        cache_key TEXT PRIMARY KEY,
        token TEXT NOT NULL,
        expiration BIGINT NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    tokenTableReady = true;
  } catch (err) {
    console.warn("⚠️ Could not ensure oroplay_token_cache table:", err.message);
  }
}

async function readDbTokenCache(nowSec) {
  try {
    await ensureTokenCacheTable();
    const cacheKey = `${credentials.clientId || "default"}:${CURRENCY_CODE || "BDT"}`;
    const res = await pg.query(
      "SELECT token, expiration FROM oroplay_token_cache WHERE cache_key = $1",
      [cacheKey]
    );
    const row = res.rows[0];
    if (row && row.token && Number(row.expiration) > nowSec + 60) {
      return { token: row.token, expiration: Number(row.expiration) };
    }
  } catch (err) {
    console.warn("⚠️ Failed reading OroPlay token from DB:", err.message);
  }
  return null;
}

async function writeDbTokenCache(token, expiration) {
  try {
    await ensureTokenCacheTable();
    const cacheKey = `${credentials.clientId || "default"}:${CURRENCY_CODE || "BDT"}`;
    await pg.query(
      `INSERT INTO oroplay_token_cache (cache_key, token, expiration, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (cache_key) DO UPDATE SET token = $2, expiration = $3, updated_at = NOW()`,
      [cacheKey, token, expiration]
    );
  } catch (err) {
    console.warn("⚠️ Failed persisting OroPlay token to DB:", err.message);
  }
}

async function clearOroPlayTokenCache() {
  tokenCache = { token: null, expiration: 0 };
  try {
    await ensureTokenCacheTable();
    const cacheKey = `${credentials.clientId || "default"}:${CURRENCY_CODE || "BDT"}`;
    await pg.query("DELETE FROM oroplay_token_cache WHERE cache_key = $1", [cacheKey]);
  } catch {}
}

async function detectOutboundIp() {
  if (cachedOutboundIp) return cachedOutboundIp;
  try {
    const res = await axios.get("https://api.ipify.org?format=json", { timeout: 2500 });
    if (res.data?.ip) {
      cachedOutboundIp = res.data.ip;
      return cachedOutboundIp;
    }
  } catch {}
  return "unknown";
}

function buildOroPlayAuthError(message, httpStatus = 503, oroErrorCode = 401) {
  const err = new Error(message);
  err.httpStatus = httpStatus;
  err.oroErrorCode = oroErrorCode;
  err.isOroPlayAuthError = true;
  return err;
}

/**
 * Helper to get Bearer token for OroPlay API (rate-limit safe & concurrency locked)
 */
async function getOroPlayToken(forceRefresh = false) {
  if (process.env.OROPLAY_STATIC_TOKEN) {
    return process.env.OROPLAY_STATIC_TOKEN;
  }

  const now = Math.floor(Date.now() / 1000);

  if (!forceRefresh && tokenCache.token && tokenCache.expiration > now + 60) {
    return tokenCache.token;
  }

  if (!forceRefresh) {
    const dbCached = await readDbTokenCache(now);
    if (dbCached) {
      tokenCache = dbCached;
      return dbCached.token;
    }
  }

  // If another request is already fetching the token, coalesce onto the same promise
  if (tokenFetchPromise) {
    return tokenFetchPromise;
  }

  if (Date.now() < lastIpRejectUntil && lastIpRejectError) {
    throw lastIpRejectError;
  }

  tokenFetchPromise = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const waitMs = CREATETOKEN_COOLDOWN_MS - (Date.now() - lastTokenRequestAt);
      if (waitMs > 0 && waitMs <= 12000) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }

      lastTokenRequestAt = Date.now();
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
              Accept: "*/*",
            },
            timeout: 10000,
          }
        );

        if (response.data && response.data.token) {
          const expSec = normalizeExpiration(response.data.expiration, Math.floor(Date.now() / 1000));
          tokenCache = { token: response.data.token, expiration: expSec };
          lastIpRejectUntil = 0;
          lastIpRejectError = null;
          await writeDbTokenCache(tokenCache.token, tokenCache.expiration);
          return tokenCache.token;
        }

        const errCode = response.data?.errorCode;
        console.error(`❌ OroPlay getOroPlayToken (${CURRENCY_CODE}) rejected [errorCode=${errCode}]:`, response.data);

        if (errCode === 401) {
          const ip = await detectOutboundIp();
          const authErr = buildOroPlayAuthError(
            `Game provider authorization failed: server IP (${ip}) is not whitelisted in OroPlay Agent Dashboard.`,
            503,
            401
          );
          lastIpRejectError = authErr;
          lastIpRejectUntil = Date.now() + AUTH_REJECT_COOLDOWN_MS;
          throw authErr;
        }

        throw buildOroPlayAuthError(
          `OroPlay token generation rejected (code ${errCode || "unknown"}).`,
          502,
          errCode || 500
        );
      } catch (err) {
        if (err.isOroPlayAuthError) throw err;

        const status = err.response?.status;
        const errData = err.response?.data;
        console.error(`❌ OroPlay getOroPlayToken (${CURRENCY_CODE}) failed [HTTP ${status}]:`, errData || err.message);

        if (status === 429 && attempt === 0) {
          const retryAfterRaw = Number(err.response?.headers?.["retry-after"]);
          const delayMs = Math.min(Math.max((Number.isFinite(retryAfterRaw) ? retryAfterRaw + 1 : 10) * 1000, 2000), 12000);
          console.warn(`⏳ OroPlay createtoken 429 rate-limited; waiting ${delayMs}ms before single retry...`);
          lastTokenRequestAt = Date.now();
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }

        if (status === 401) {
          const ip = await detectOutboundIp();
          const authErr = buildOroPlayAuthError(
            `Game provider IP whitelist required for server IP (${ip}).`,
            503,
            401
          );
          lastIpRejectError = authErr;
          lastIpRejectUntil = Date.now() + AUTH_REJECT_COOLDOWN_MS;
          throw authErr;
        }

        if (status === 429) {
          throw buildOroPlayAuthError(
            "Game server token rate limit active. Please wait 10 seconds and try again.",
            503,
            429
          );
        }

        throw err;
      }
    }
  })();

  try {
    return await tokenFetchPromise;
  } finally {
    tokenFetchPromise = null;
  }
}

/**
 * Execute an authenticated OroPlay operator API call with automatic retry on stale token (401) or transient 429.
 */
async function requestOroPlayWithAuth(method, endpoint, data = undefined, timeoutMs = 15000) {
  let token = await getOroPlayToken(false);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await axios({
        method,
        url: `${API_URL}${endpoint}`,
        data,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        timeout: timeoutMs,
      });

      if (response.data && response.data.success === false && response.data.errorCode === 401 && attempt === 0) {
        await clearOroPlayTokenCache();
        token = await getOroPlayToken(true);
        continue;
      }
      return response;
    } catch (err) {
      const status = err.response?.status;
      if (status === 401 && attempt === 0) {
        await clearOroPlayTokenCache();
        token = await getOroPlayToken(true);
        continue;
      }
      if (status === 429 && attempt === 0) {
        const retrySec = Number(err.response?.headers?.["retry-after"]) || 2;
        const delayMs = Math.min(Math.max(retrySec * 1000, 1500), 6000);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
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

    const reqOrigin = req.headers.origin;
    const frontendOrigin =
      reqOrigin && /^https?:\/\//i.test(reqOrigin)
        ? reqOrigin.replace(/\/$/, "")
        : (process.env.FRONTEND_URL || "https://kunj090.up.railway.app").replace(/\/$/, "");
    const proto = (req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
    const apiOrigin = `${proto}://${req.get("host")}`;

    const resolvedGameCode = String(gameCode || req.body.gameId || "aviator");
    const resolvedGameName = String(req.body.gameName || resolvedGameCode);
    const resolvedVendor = String(req.body.vendorCode || vendorCode || "kunj090");

    const buildFreeInHouseLaunchUrl = () => {
      const sessionToken = signGameSession({
        uid: user.id,
        gameCode: resolvedGameCode,
        gameName: resolvedGameName,
        vendorCode: resolvedVendor,
      });
      const qs = new URLSearchParams({
        session: sessionToken,
        game: resolvedGameCode,
        name: resolvedGameName,
        vendor: resolvedVendor,
        api: apiOrigin,
        img: req.body.icon ? String(req.body.icon) : "",
        cat: req.body.category ? String(req.body.category) : "",
      });
      return `${frontendOrigin}/games/engine.html?${qs.toString()}`;
    };

    // Free self-hosted game engine is default when no paid/whitelisted external aggregator is enabled
    if (process.env.USE_OROPLAY_EXTERNAL !== "true") {
      const inhouseUrl = buildFreeInHouseLaunchUrl();
      return res.json({
        success: true,
        providerMode: "inhouse-free",
        data: { gameUrl: inhouseUrl },
        gameUrl: inhouseUrl,
        url: inhouseUrl,
        message: inhouseUrl,
        activeCurrency,
        balance: currentBalance.toFixed(2),
      });
    }

    const launchPayload = {
      vendorCode: vendorCode || "slot-pragmatic",
      gameCode: resolvedGameCode,
      userCode: String(user.id),
      language: req.body.language || "en",
      lobbyUrl: req.body.lobbyUrl || frontendOrigin,
      theme: req.body.theme || 1,
    };

    console.log(`🚀 [OroPlay Launch] Launching game for user ${user.id} (${activeCurrency}):`, launchPayload);

    let launchUrl = null;
    try {
      const response = await requestOroPlayWithAuth("POST", "/game/launch-url", launchPayload, 15000);
      launchUrl = response.data?.message;
    } catch (extErr) {
      if (process.env.FREE_INHOUSE_FALLBACK !== "false") {
        console.warn("⚠️ External OroPlay unavailable; falling back to free in-house arcade:", extErr.message);
        launchUrl = buildFreeInHouseLaunchUrl();
      } else {
        throw extErr;
      }
    }

    if (!launchUrl || typeof launchUrl !== "string" || !launchUrl.startsWith("http")) {
      if (process.env.FREE_INHOUSE_FALLBACK !== "false") {
        launchUrl = buildFreeInHouseLaunchUrl();
      } else {
        return res.status(502).json({
          code: 1,
          msg: "Failed to generate game launch URL from provider",
          error: "Failed to generate game launch URL from provider",
        });
      }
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
    const status = err.httpStatus || err.response?.status;
    const errData = err.response?.data;
    const msg = err.isOroPlayAuthError
      ? err.message
      : (errData?.message || err.message || "Game launch failed");
    console.error("🔥 OroPlay Launch Error:", errData || err.message);

    return res.status(status === 429 ? 503 : (status || 500)).json({
      code: 1,
      msg,
      message: msg,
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
    const response = await requestOroPlayWithAuth("GET", "/vendors/list");
    return res.json(response.data);
  } catch (err) {
    console.error("Error fetching vendors:", err.response?.data || err.message);
    return res.status(err.httpStatus || 500).json({ error: "Failed to fetch vendors", details: err.message });
  }
};

/**
 * 2.3 Game List
 */
const getGamesListOroPlay = async (req, res) => {
  try {
    const vendorCode = req.query.vendorCode || req.body.vendorCode;
    const language = req.query.language || req.body.language || "en";

    const response = await requestOroPlayWithAuth("POST", "/games/list", { vendorCode, language });
    return res.json(response.data);
  } catch (err) {
    console.error("Error fetching games list:", err.response?.data || err.message);
    return res.status(err.httpStatus || 500).json({ error: "Failed to fetch games list", details: err.message });
  }
};

/**
 * 2.4 Game Detail
 */
const getGameDetailOroPlay = async (req, res) => {
  try {
    const { vendorCode, gameCode } = req.body;
    const response = await requestOroPlayWithAuth("POST", "/game/detail", { vendorCode, gameCode });
    return res.json(response.data);
  } catch (err) {
    console.error("Error fetching game detail:", err.response?.data || err.message);
    return res.status(err.httpStatus || 500).json({ error: "Failed to fetch game detail", details: err.message });
  }
};

/**
 * Fetch all categories with games
 */
const getAllCategoriesWithGamesOroPlay = async (req, res) => {
  try {
    const vendorRes = await requestOroPlayWithAuth("GET", "/vendors/list");

    const vendors = vendorRes.data?.message || [];
    const results = [];
    for (const v of vendors) {
      try {
        const gRes = await requestOroPlayWithAuth("POST", "/games/list", {
          vendorCode: v.vendorCode,
          language: "en",
        });
        results.push({
          vendorCode: v.vendorCode,
          vendorName: v.name,
          games: gRes.data?.message || [],
        });
      } catch {
        results.push({ vendorCode: v.vendorCode, vendorName: v.name, games: [] });
      }
    }

    return res.json({
      success: true,
      totalVendors: vendors.length,
      data: results,
    });
  } catch (err) {
    console.error("Error in getAllCategoriesWithGames:", err.response?.data || err.message);
    return res.status(err.httpStatus || 500).json({ error: "Failed to fetch categories with games", details: err.message });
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
