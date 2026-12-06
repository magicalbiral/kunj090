const pg = require("../General/Model");

/**
 * Auto-initialize Cashback DB tables
 */
const initCashbackTables = async () => {
  try {
    await pg.query(`
      CREATE TABLE IF NOT EXISTS cashback_settings (
        id SERIAL PRIMARY KEY,
        rate NUMERIC(5, 2) DEFAULT 5.00,
        is_active BOOLEAN DEFAULT TRUE,
        min_loss_threshold NUMERIC(10, 2) DEFAULT 10.00,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Insert default settings if empty
    const settingsCheck = await pg.query("SELECT * FROM cashback_settings LIMIT 1");
    if (settingsCheck.rowCount === 0) {
      await pg.query(`
        INSERT INTO cashback_settings (rate, is_active, min_loss_threshold)
        VALUES (5.00, TRUE, 10.00)
      `);
    }

    await pg.query(`
      CREATE TABLE IF NOT EXISTS cashback_history (
        id SERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL,
        cycle_date DATE NOT NULL,
        cycle_start TIMESTAMP NOT NULL,
        cycle_end TIMESTAMP NOT NULL,
        total_bet NUMERIC(15, 2) DEFAULT 0.00,
        total_win NUMERIC(15, 2) DEFAULT 0.00,
        net_loss NUMERIC(15, 2) DEFAULT 0.00,
        cashback_rate NUMERIC(5, 2) DEFAULT 5.00,
        cashback_amount NUMERIC(15, 2) DEFAULT 0.00,
        status VARCHAR(20) DEFAULT 'credited',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, cycle_date)
      );
      CREATE INDEX IF NOT EXISTS idx_cashback_user_id ON cashback_history(user_id);
      CREATE INDEX IF NOT EXISTS idx_cashback_cycle_date ON cashback_history(cycle_date);

      -- Ensure column user_id is BIGINT for large 10-digit UIDs
      ALTER TABLE cashback_history ALTER COLUMN user_id TYPE BIGINT;
      ALTER TABLE cashback_history ADD COLUMN IF NOT EXISTS deposit_amount NUMERIC(15, 2) DEFAULT 0.00;
      ALTER TABLE cashback_history ADD COLUMN IF NOT EXISTS withdrawal_amount NUMERIC(15, 2) DEFAULT 0.00;
    `);
    console.log("✅ Cashback tables initialized successfully.");
  } catch (error) {
    console.error("❌ Error initializing Cashback tables:", error.message);
  }
};

initCashbackTables();

/**
 * Helper to calculate seconds remaining until next midnight (00:00:00 UTC)
 */
const getSecondsUntilNextCycle = () => {
  const now = new Date();
  const nextCycle = new Date(now);
  nextCycle.setUTCHours(24, 0, 0, 0); // Next 00:00:00 UTC
  const diffMs = nextCycle.getTime() - now.getTime();
  return Math.max(0, Math.floor(diffMs / 1000));
};

/**
 * Helper to calculate eligible net loss for a user based on real deposit loss.
 * Rules:
 * 1. Betting loss = Math.max(0, total_bets - total_wins) in cycle window.
 *    If betting loss <= 0, player has zero loss -> eligible loss = 0.
 * 2. Deposit loss cap:
 *    - cycle_deposits = sum of accepted deposits in cycle window.
 *    - cycle_withdrawals = sum of withdrawals (accepted/pending/processing) in cycle window.
 *    - If cycle_deposits > 0: deposit loss cap = Math.max(0, cycle_deposits - cycle_withdrawals).
 *      (e.g., if player deposits 10,000 and withdraws 10,000, deposit loss cap = 0).
 *    - If cycle_deposits === 0: player is playing from previously deposited balance,
 *      so deposit loss cap = cumulative uncompensated net deposits (cumulative_deposits - cumulative_withdrawals - past_credited_losses).
 * 3. Eligible Net Loss = Math.min(betting_net_loss, deposit_loss_cap).
 */
const getUserEligibleLoss = async (userId, startTime, endTime, cycleDateStr = null) => {
  try {
    // 1. Sum bets and wins for the period from bet_history
    const betQuery = `
      SELECT 
        COALESCE(SUM(bet_amount), 0) AS total_bet,
        COALESCE(SUM(win_amount), 0) AS total_win
      FROM bet_history
      WHERE id_user = $1 AND bet_timestamp >= $2 AND bet_timestamp <= $3
    `;
    const betRes = await pg.query(betQuery, [userId, startTime.toISOString(), endTime.toISOString()]);
    const totalBet = parseFloat(betRes.rows[0]?.total_bet || 0);
    const totalWin = parseFloat(betRes.rows[0]?.total_win || 0);
    const bettingNetLoss = Math.max(0, totalBet - totalWin);

    if (bettingNetLoss <= 0) {
      return {
        totalBet,
        totalWin,
        bettingNetLoss: 0,
        cycleDeposits: 0,
        cycleWithdrawals: 0,
        depositLossCap: 0,
        eligibleNetLoss: 0,
      };
    }

    // 2. Sum deposits & withdrawals within the cycle window
    const cycleTxQuery = `
      SELECT 
        COALESCE(SUM(CASE 
          WHEN req_type = 'deposit' AND status IN ('accepted', 'paid', 'success', 'completed') 
          THEN COALESCE(amount, 0) ELSE 0 END
        ), 0) AS cycle_deposits,
        COALESCE(SUM(CASE 
          WHEN req_type = 'withdrawal' AND status IN ('accepted', 'paid', 'success', 'completed', 'pending', 'processing') 
          THEN COALESCE(amount, 0) ELSE 0 END
        ), 0) AS cycle_withdrawals
      FROM payment_transactions
      WHERE uid = $1 
        AND transaction_date >= $2 AND transaction_date <= $3
    `;
    const cycleTxRes = await pg.query(cycleTxQuery, [userId, startTime.toISOString(), endTime.toISOString()]);
    const cycleDeposits = parseFloat(cycleTxRes.rows[0]?.cycle_deposits || 0);
    const cycleWithdrawals = parseFloat(cycleTxRes.rows[0]?.cycle_withdrawals || 0);

    // 3. Sum cumulative deposits & withdrawals up to cycle endTime
    const cumulativeTxQuery = `
      SELECT 
        COALESCE(SUM(CASE 
          WHEN req_type = 'deposit' AND status IN ('accepted', 'paid', 'success', 'completed') 
          THEN COALESCE(amount, 0) ELSE 0 END
        ), 0) AS cumulative_deposits,
        COALESCE(SUM(CASE 
          WHEN req_type = 'withdrawal' AND status IN ('accepted', 'paid', 'success', 'completed', 'pending', 'processing') 
          THEN COALESCE(amount, 0) ELSE 0 END
        ), 0) AS cumulative_withdrawals
      FROM payment_transactions
      WHERE uid = $1 
        AND transaction_date <= $2
    `;
    const cumulativeTxRes = await pg.query(cumulativeTxQuery, [userId, endTime.toISOString()]);
    let cumulativeDeposits = parseFloat(cumulativeTxRes.rows[0]?.cumulative_deposits || 0);
    const cumulativeWithdrawals = parseFloat(cumulativeTxRes.rows[0]?.cumulative_withdrawals || 0);

    // Also compare with actual_total_deposit_amount from users table
    const userQuery = await pg.query("SELECT actual_total_deposit_amount FROM users WHERE id = $1", [userId]);
    const userActualDeposit = parseFloat(userQuery.rows[0]?.actual_total_deposit_amount || 0);
    cumulativeDeposits = Math.max(cumulativeDeposits, userActualDeposit);

    // 4. Past credited losses to prevent double-crediting old deposits across cycles
    let pastLossesQuery = `
      SELECT COALESCE(SUM(net_loss), 0) AS total_past_loss
      FROM cashback_history
      WHERE user_id = $1
    `;
    const pastLossParams = [userId];
    if (cycleDateStr) {
      pastLossesQuery += " AND cycle_date < $2";
      pastLossParams.push(cycleDateStr);
    }
    const pastLossRes = await pg.query(pastLossesQuery, pastLossParams);
    const totalPastLoss = parseFloat(pastLossRes.rows[0]?.total_past_loss || 0);

    const cumulativeNetDeposit = Math.max(0, cumulativeDeposits - cumulativeWithdrawals - totalPastLoss);

    // 5. Calculate deposit loss cap
    let depositLossCap = 0;
    if (cycleDeposits > 0) {
      depositLossCap = Math.max(0, cycleDeposits - cycleWithdrawals);
    } else {
      depositLossCap = cumulativeNetDeposit;
    }
    depositLossCap = Math.min(depositLossCap, cumulativeNetDeposit);

    // 6. Eligible Net Loss is capped by deposit loss
    const eligibleNetLoss = Math.min(bettingNetLoss, depositLossCap);

    return {
      totalBet,
      totalWin,
      bettingNetLoss,
      cycleDeposits,
      cycleWithdrawals,
      cumulativeDeposits,
      cumulativeWithdrawals,
      depositLossCap,
      eligibleNetLoss,
    };
  } catch (err) {
    console.error(`Error in getUserEligibleLoss for user ${userId}:`, err);
    return {
      totalBet: 0,
      totalWin: 0,
      bettingNetLoss: 0,
      cycleDeposits: 0,
      cycleWithdrawals: 0,
      depositLossCap: 0,
      eligibleNetLoss: 0,
    };
  }
};

/**
 * GET /api/cashback/status
 * Fetches user's current 24H loss status, estimated 5% cashback, and history summary
 */
const getCashbackStatus = async (req, res) => {
  try {
    const uid = req.user?.id;
    if (!uid) {
      return res.status(401).json({ status: false, message: "Unauthorized" });
    }

    // Get current cashback setting
    const settingsRes = await pg.query("SELECT * FROM cashback_settings LIMIT 1");
    const cashbackRate = settingsRes.rows.length ? Number(settingsRes.rows[0].rate) : 5.0;
    const isActive = settingsRes.rows.length ? settingsRes.rows[0].is_active : true;

    // Current 24H cycle range (from today 00:00:00 UTC to now)
    const todayUTCStart = new Date();
    todayUTCStart.setUTCHours(0, 0, 0, 0);
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);

    const lossMetrics = await getUserEligibleLoss(uid, todayUTCStart, now, todayStr);
    const eligibleNetLoss = lossMetrics.eligibleNetLoss;
    const estimatedCashback = isActive ? parseFloat(((eligibleNetLoss * cashbackRate) / 100).toFixed(2)) : 0.0;

    // Lifetime cashback earned and last credited record
    const historySummaryQuery = `
      SELECT 
        COALESCE(SUM(cashback_amount), 0) AS total_cashback,
        (
          SELECT cashback_amount 
          FROM cashback_history 
          WHERE user_id = $1 
          ORDER BY created_at DESC 
          LIMIT 1
        ) AS last_amount,
        (
          SELECT created_at 
          FROM cashback_history 
          WHERE user_id = $1 
          ORDER BY created_at DESC 
          LIMIT 1
        ) AS last_date
      FROM cashback_history
      WHERE user_id = $1
    `;
    const historySummaryRes = await pg.query(historySummaryQuery, [uid]);
    const totalCashbackEarned = parseFloat(historySummaryRes.rows[0]?.total_cashback || 0).toFixed(2);
    const lastCreditedAmount = parseFloat(historySummaryRes.rows[0]?.last_amount || 0).toFixed(2);
    const lastCreditedDate = historySummaryRes.rows[0]?.last_date || null;

    return res.status(200).json({
      status: true,
      data: {
        rate: `${cashbackRate}%`,
        eligibleNetLoss: eligibleNetLoss.toFixed(2),
        availableCashback: estimatedCashback.toFixed(2),
        totalBet: lossMetrics.totalBet.toFixed(2),
        totalWin: lossMetrics.totalWin.toFixed(2),
        cycleDeposits: lossMetrics.cycleDeposits.toFixed(2),
        cycleWithdrawals: lossMetrics.cycleWithdrawals.toFixed(2),
        status: isActive ? "Active (Auto 24H)" : "Paused",
        nextCycleSeconds: getSecondsUntilNextCycle(),
        lastCreditedAmount,
        lastCreditedDate,
        totalCashbackEarned,
        currency: "BDT",
      },
    });
  } catch (error) {
    console.error("Error in getCashbackStatus:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};

/**
 * GET /api/cashback/history
 * Paginated cashback logs for user
 */
const getCashbackHistory = async (req, res) => {
  try {
    const uid = req.user?.id;
    if (!uid) {
      return res.status(401).json({ status: false, message: "Unauthorized" });
    }

    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 10;
    const offset = (page - 1) * limit;

    const countRes = await pg.query(
      "SELECT COUNT(*) AS total FROM cashback_history WHERE user_id = $1",
      [uid]
    );
    const totalRecords = parseInt(countRes.rows[0].total, 10);
    const totalPages = Math.ceil(totalRecords / limit) || 1;

    const listRes = await pg.query(
      `
      SELECT 
        id,
        cycle_date,
        total_bet,
        total_win,
        net_loss,
        cashback_rate,
        cashback_amount AS cashback,
        cashback_amount AS amount,
        deposit_amount,
        withdrawal_amount,
        status,
        created_at
      FROM cashback_history
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT $2 OFFSET $3
      `,
      [uid, limit, offset]
    );

    return res.status(200).json({
      status: true,
      data: listRes.rows,
      page,
      limit,
      totalPages,
      totalRecords,
    });
  } catch (error) {
    console.error("Error in getCashbackHistory:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};

/**
 * Core 24-hour Cashback Payout Engine
 * Can be run by scheduled cron or triggered manually by admin
 */
const process24HourCashback = async (customDate = null) => {
  console.log("⏰ [Cashback] Starting 24H Net Loss Cashback calculation...");

  try {
    // Determine the 24H cycle window: default is yesterday's full 24H (00:00:00 to 23:59:59 UTC)
    let cycleDate;
    let cycleStart;
    let cycleEnd;

    if (customDate) {
      cycleDate = customDate;
      cycleStart = new Date(`${customDate}T00:00:00.000Z`);
      cycleEnd = new Date(`${customDate}T23:59:59.999Z`);
    } else {
      const yesterday = new Date();
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);
      cycleDate = yesterday.toISOString().slice(0, 10); // YYYY-MM-DD
      cycleStart = new Date(Date.UTC(yesterday.getUTCFullYear(), yesterday.getUTCMonth(), yesterday.getUTCDate(), 0, 0, 0));
      cycleEnd = new Date(Date.UTC(yesterday.getUTCFullYear(), yesterday.getUTCMonth(), yesterday.getUTCDate(), 23, 59, 59, 999));
    }

    console.log(`📊 [Cashback] Target Cycle: ${cycleDate} (${cycleStart.toISOString()} -> ${cycleEnd.toISOString()})`);

    // Fetch settings
    const settingsRes = await pg.query("SELECT * FROM cashback_settings LIMIT 1");
    if (settingsRes.rows.length && !settingsRes.rows[0].is_active) {
      console.log("⚠️ [Cashback] Cashback system is currently inactive in settings. Skipping.");
      return { success: true, message: "Cashback system inactive", creditedCount: 0 };
    }

    const rate = settingsRes.rows.length ? Number(settingsRes.rows[0].rate) : 5.0;
    const minLossThreshold = settingsRes.rows.length ? Number(settingsRes.rows[0].min_loss_threshold) : 10.0;

    // Aggregate candidates with betting net loss in the cycle from bet_history
    const aggregateQuery = `
      SELECT 
        id_user AS user_id,
        SUM(bet_amount) AS total_bet,
        SUM(win_amount) AS total_win,
        (SUM(bet_amount) - SUM(win_amount)) AS net_loss
      FROM bet_history
      WHERE bet_timestamp >= $1 AND bet_timestamp <= $2
      GROUP BY id_user
      HAVING (SUM(bet_amount) - SUM(win_amount)) >= $3
    `;

    const userLosses = await pg.query(aggregateQuery, [
      cycleStart.toISOString(),
      cycleEnd.toISOString(),
      minLossThreshold,
    ]);

    console.log(`👥 [Cashback] Found ${userLosses.rows.length} candidate users with betting net loss >= ৳${minLossThreshold}`);

    let creditedCount = 0;
    let totalCashbackDistributed = 0;

    for (const row of userLosses.rows) {
      const userId = row.user_id;

      // Calculate deposit-based eligible loss for this user in the 24H cycle
      const lossMetrics = await getUserEligibleLoss(userId, cycleStart, cycleEnd, cycleDate);
      const eligibleNetLoss = lossMetrics.eligibleNetLoss;

      // Skip if eligible loss is below minimum threshold (e.g. deposit was withdrawn, or loss was only from winnings)
      if (eligibleNetLoss < minLossThreshold) {
        console.log(`⏭️ [Cashback] User ${userId} betting net loss was ৳${lossMetrics.bettingNetLoss}, but deposit-based eligible loss is ৳${eligibleNetLoss} (< min threshold ৳${minLossThreshold}). Skipping.`);
        continue;
      }

      const cashbackAmount = parseFloat(((eligibleNetLoss * rate) / 100).toFixed(2));
      if (cashbackAmount <= 0) continue;

      // Start isolated transaction per user to guarantee idempotency
      try {
        await pg.query("BEGIN");

        // 1. Check if already credited for this cycle
        const checkQuery = `
          SELECT id FROM cashback_history 
          WHERE user_id = $1 AND cycle_date = $2
          FOR UPDATE
        `;
        const checkRes = await pg.query(checkQuery, [userId, cycleDate]);

        if (checkRes.rowCount > 0) {
          console.log(`⏭️ [Cashback] User ${userId} already credited for cycle ${cycleDate}. Skipping.`);
          await pg.query("ROLLBACK");
          continue;
        }

        // 2. Credit to user wallet credits table (INR/BDT primary wallet balance)
        await pg.query(
          "UPDATE credits SET inr = inr + $1 WHERE uid = $2",
          [cashbackAmount, userId]
        );

        // 3. Record in cashback_history
        await pg.query(
          `
          INSERT INTO cashback_history (
            user_id, cycle_date, cycle_start, cycle_end,
            total_bet, total_win, net_loss, cashback_rate,
            cashback_amount, deposit_amount, withdrawal_amount, status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'credited')
          `,
          [
            userId,
            cycleDate,
            cycleStart,
            cycleEnd,
            lossMetrics.totalBet,
            lossMetrics.totalWin,
            eligibleNetLoss,
            rate,
            cashbackAmount,
            lossMetrics.cycleDeposits,
            lossMetrics.cycleWithdrawals,
          ]
        );

        await pg.query("COMMIT");
        creditedCount++;
        totalCashbackDistributed += cashbackAmount;
        console.log(`✅ [Cashback] Credited ৳${cashbackAmount} (5% on deposit loss ৳${eligibleNetLoss}) to user ${userId}`);
      } catch (err) {
        await pg.query("ROLLBACK");
        console.error(`🔥 [Cashback] Error crediting user ${userId}:`, err.message);
      }
    }

    console.log(`🏁 [Cashback] Payout complete for ${cycleDate}. Total users credited: ${creditedCount}, Total Amount: ৳${totalCashbackDistributed.toFixed(2)}`);
    return {
      success: true,
      cycleDate,
      creditedCount,
      totalCashbackDistributed: totalCashbackDistributed.toFixed(2),
    };
  } catch (error) {
    console.error("🔥 [Cashback] Payout job failed:", error);
    return { success: false, error: error.message };
  }
};

/**
 * ADMIN: GET /admin/cashback/summary
 */
const adminGetCashbackSummary = async (req, res) => {
  try {
    const settingsRes = await pg.query("SELECT * FROM cashback_settings LIMIT 1");
    const totalsRes = await pg.query(`
      SELECT 
        COALESCE(SUM(cashback_amount), 0) AS total_cashback_distributed,
        COALESCE(SUM(net_loss), 0) AS total_net_loss_covered,
        COUNT(DISTINCT user_id) AS total_unique_users_rewarded,
        COUNT(id) AS total_payout_events
      FROM cashback_history
    `);

    const recentCyclesRes = await pg.query(`
      SELECT 
        cycle_date,
        COUNT(id) AS users_count,
        SUM(net_loss) AS total_loss,
        SUM(cashback_amount) AS total_cashback
      FROM cashback_history
      GROUP BY cycle_date
      ORDER BY cycle_date DESC
      LIMIT 10
    `);

    return res.status(200).json({
      status: true,
      settings: settingsRes.rows[0] || { rate: 5.0, is_active: true, min_loss_threshold: 10.0 },
      totals: totalsRes.rows[0],
      recentCycles: recentCyclesRes.rows,
    });
  } catch (error) {
    console.error("Error in adminGetCashbackSummary:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};

/**
 * ADMIN: GET /admin/cashback/history
 */
const adminGetCashbackHistory = async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 20;
    const offset = (page - 1) * limit;
    const cycleDate = req.query.cycle_date;
    const searchUid = req.query.uid;

    let whereClauses = [];
    let params = [];

    if (cycleDate) {
      params.push(cycleDate);
      whereClauses.push(`ch.cycle_date = $${params.length}`);
    }

    if (searchUid) {
      params.push(searchUid);
      whereClauses.push(`ch.user_id = $${params.length}`);
    }

    const whereStr = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";

    const countQuery = `SELECT COUNT(*) AS total FROM cashback_history ch ${whereStr}`;
    const countRes = await pg.query(countQuery, params);
    const totalRecords = parseInt(countRes.rows[0].total, 10);
    const totalPages = Math.ceil(totalRecords / limit) || 1;

    const dataParams = [...params, limit, offset];
    const dataQuery = `
      SELECT 
        ch.id,
        ch.user_id,
        u.name AS user_name,
        u.phone AS user_phone,
        ch.cycle_date,
        ch.total_bet,
        ch.total_win,
        ch.net_loss,
        ch.cashback_rate,
        ch.cashback_amount,
        ch.status,
        ch.created_at
      FROM cashback_history ch
      LEFT JOIN users u ON u.id = ch.user_id
      ${whereStr}
      ORDER BY ch.created_at DESC
      LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}
    `;

    const listRes = await pg.query(dataQuery, dataParams);

    return res.status(200).json({
      status: true,
      data: listRes.rows,
      page,
      limit,
      totalPages,
      totalRecords,
    });
  } catch (error) {
    console.error("Error in adminGetCashbackHistory:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};

/**
 * ADMIN: POST /admin/cashback/settings
 */
const adminUpdateCashbackSettings = async (req, res) => {
  try {
    const { rate, is_active, min_loss_threshold } = req.body;
    const updateRes = await pg.query(
      `
      UPDATE cashback_settings
      SET 
        rate = COALESCE($1, rate),
        is_active = COALESCE($2, is_active),
        min_loss_threshold = COALESCE($3, min_loss_threshold),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = (SELECT id FROM cashback_settings LIMIT 1)
      RETURNING *
      `,
      [rate, is_active, min_loss_threshold]
    );

    return res.status(200).json({
      status: true,
      message: "Cashback settings updated successfully",
      data: updateRes.rows[0],
    });
  } catch (error) {
    console.error("Error in adminUpdateCashbackSettings:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};

/**
 * ADMIN: POST /admin/cashback/trigger-payout
 */
const adminTriggerCashbackPayout = async (req, res) => {
  try {
    const { date } = req.body; // e.g. 'YYYY-MM-DD'
    const result = await process24HourCashback(date || null);
    return res.status(200).json(result);
  } catch (error) {
    console.error("Error in adminTriggerCashbackPayout:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};

module.exports = {
  getCashbackStatus,
  getCashbackHistory,
  process24HourCashback,
  adminGetCashbackSummary,
  adminGetCashbackHistory,
  adminUpdateCashbackSettings,
  adminTriggerCashbackPayout,
};
