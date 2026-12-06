const pg = require("../General/Model");

/**
 * Initialize Daily Sign-in Tables and seed default 7-day configuration
 */
const initDailySignInTables = async () => {
  try {
    await pg.query(`
      CREATE TABLE IF NOT EXISTS daily_signin_config (
        id SERIAL PRIMARY KEY,
        day_number INT NOT NULL UNIQUE,
        reward_amount NUMERIC(10, 2) NOT NULL,
        min_deposit NUMERIC(10, 2) DEFAULT 100.00,
        is_active BOOLEAN DEFAULT TRUE,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Seed default 7-day rewards if empty
    const countRes = await pg.query("SELECT COUNT(*) AS count FROM daily_signin_config");
    if (parseInt(countRes.rows[0].count, 10) === 0) {
      const defaultDays = [
        { day: 1, reward: 5.0, minDep: 100.0 },
        { day: 2, reward: 10.0, minDep: 100.0 },
        { day: 3, reward: 20.0, minDep: 100.0 },
        { day: 4, reward: 20.0, minDep: 100.0 },
        { day: 5, reward: 25.0, minDep: 100.0 },
        { day: 6, reward: 30.0, minDep: 100.0 },
        { day: 7, reward: 50.0, minDep: 100.0 },
      ];

      for (const d of defaultDays) {
        await pg.query(
          `INSERT INTO daily_signin_config (day_number, reward_amount, min_deposit)
           VALUES ($1, $2, $3)`,
          [d.day, d.reward, d.minDep]
        );
      }
      console.log("🌱 Default 7-day Daily Sign-in rewards seeded.");
    }

    await pg.query(`
      CREATE TABLE IF NOT EXISTS user_daily_signin (
        id SERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL,
        current_day INT DEFAULT 1,
        last_signin_date DATE,
        total_bonus_claimed NUMERIC(15, 2) DEFAULT 0.00,
        last_bonus_amount NUMERIC(10, 2) DEFAULT 0.00,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id)
      );

      CREATE TABLE IF NOT EXISTS daily_signin_logs (
        id SERIAL PRIMARY KEY,
        user_id BIGINT NOT NULL,
        day_number INT NOT NULL,
        reward_amount NUMERIC(10, 2) NOT NULL,
        claimed_date DATE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_daily_signin_user_id ON daily_signin_logs(user_id);

      -- Ensure column user_id is BIGINT for large 10-digit UIDs
      ALTER TABLE user_daily_signin ALTER COLUMN user_id TYPE BIGINT;
      ALTER TABLE daily_signin_logs ALTER COLUMN user_id TYPE BIGINT;
    `);
    console.log("✅ Daily Sign-in tables initialized successfully.");
  } catch (error) {
    console.error("❌ Error initializing Daily Sign-in tables:", error.message);
  }
};

initDailySignInTables();

/**
 * Utility helper to get today and yesterday in 'YYYY-MM-DD'
 */
const getDateStrings = () => {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);

  const yesterday = new Date(now);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const yesterdayStr = yesterday.toISOString().slice(0, 10);

  return { todayStr, yesterdayStr };
};

/**
 * GET /api/daily-signin
 * Returns user's sign-in status, streak day, today's claim state, and 7-day reward list
 */
const getDailySignInStatus = async (req, res) => {
  try {
    const uid = req.user?.id;
    if (!uid) {
      return res.status(401).json({ status: false, message: "Unauthorized" });
    }

    const { todayStr, yesterdayStr } = getDateStrings();

    // 1. Fetch 7-day config
    const configRes = await pg.query(
      "SELECT day_number, reward_amount, min_deposit, is_active FROM daily_signin_config ORDER BY day_number ASC"
    );
    const rewards = configRes.rows.map((r) => ({
      day: r.day_number,
      bonus: parseFloat(r.reward_amount).toFixed(2),
      minDeposit: parseFloat(r.min_deposit || 100.0).toFixed(2),
      extra: r.day_number === 7 ? "Surprise Box" : "",
    }));

    const minDepositAmount = rewards.length ? rewards[0].minDeposit : "100.00";

    // 2. Fetch user's sign-in progress
    const progressRes = await pg.query(
      "SELECT current_day, last_signin_date, total_bonus_claimed, last_bonus_amount FROM user_daily_signin WHERE user_id = $1",
      [uid]
    );

    let currentDay = 1;
    let isCheckedInToday = false;
    let lastSignInBonus = "0.00";
    let totalSignInBonus = "0.00";

    if (progressRes.rowCount > 0) {
      const row = progressRes.rows[0];
      const lastDateStr = row.last_signin_date ? new Date(row.last_signin_date).toISOString().slice(0, 10) : null;
      lastSignInBonus = parseFloat(row.last_bonus_amount || 0).toFixed(2);
      totalSignInBonus = parseFloat(row.total_bonus_claimed || 0).toFixed(2);

      if (lastDateStr === todayStr) {
        // User already claimed today
        isCheckedInToday = true;
        currentDay = row.current_day || 1;
      } else if (lastDateStr === yesterdayStr) {
        // User claimed yesterday, ready to claim next consecutive day
        currentDay = row.current_day >= 7 ? 1 : row.current_day + 1;
      } else {
        // Streak broken or no claim yesterday -> reset to Day 1
        currentDay = 1;
      }
    }

    return res.status(200).json({
      status: true,
      data: {
        currentDay,
        current_day: currentDay,
        isCheckedInToday,
        claimed_today: isCheckedInToday,
        lastSignInBonus,
        last_bonus: lastSignInBonus,
        totalSignInBonus,
        total_bonus: totalSignInBonus,
        minDepositAmount,
        rewards,
      },
    });
  } catch (error) {
    console.error("Error in getDailySignInStatus:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};

/**
 * POST /api/daily-signin/claim
 * Validates requirements and claims today's sign-in bonus
 */
const claimDailySignIn = async (req, res) => {
  try {
    const uid = req.user?.id;
    if (!uid) {
      return res.status(401).json({ status: false, message: "Unauthorized" });
    }

    const { todayStr, yesterdayStr } = getDateStrings();

    await pg.query("BEGIN");

    // 1. Fetch user progress with row lock
    let progressRes = await pg.query(
      "SELECT * FROM user_daily_signin WHERE user_id = $1 FOR UPDATE",
      [uid]
    );

    let progress = progressRes.rows[0];
    let nextDay = 1;

    if (progress) {
      const lastDateStr = progress.last_signin_date ? new Date(progress.last_signin_date).toISOString().slice(0, 10) : null;
      if (lastDateStr === todayStr) {
        await pg.query("ROLLBACK");
        return res.status(400).json({
          status: false,
          message: "You have already claimed today's sign-in bonus!",
        });
      }

      if (lastDateStr === yesterdayStr) {
        nextDay = progress.current_day >= 7 ? 1 : progress.current_day + 1;
      } else {
        nextDay = 1;
      }
    }

    // 2. Fetch reward config for nextDay
    const configRes = await pg.query(
      "SELECT reward_amount, min_deposit, is_active FROM daily_signin_config WHERE day_number = $1",
      [nextDay]
    );

    if (configRes.rowCount === 0 || !configRes.rows[0].is_active) {
      await pg.query("ROLLBACK");
      return res.status(400).json({
        status: false,
        message: "Sign-in reward is not active for this day.",
      });
    }

    const rewardAmount = parseFloat(configRes.rows[0].reward_amount);
    const minRequiredDeposit = parseFloat(configRes.rows[0].min_deposit || 0);

    // 3. Deposit verification ("New player growth plan" requirement)
    if (minRequiredDeposit > 0) {
      const userDepositRes = await pg.query(
        "SELECT actual_total_deposit_amount FROM users WHERE id = $1",
        [uid]
      );
      const userActualDeposit = parseFloat(userDepositRes.rows[0]?.actual_total_deposit_amount || 0);

      // Check payment_transactions table as well
      const txCheck = await pg.query(
        "SELECT SUM(money) AS total_dep FROM payment_transactions WHERE uid = $1 AND status = 'accepted' AND req_type = 'deposit'",
        [uid]
      );
      const txTotalDeposit = parseFloat(txCheck.rows[0]?.total_dep || 0);
      const maxDepositFound = Math.max(userActualDeposit, txTotalDeposit);

      if (maxDepositFound < minRequiredDeposit) {
        await pg.query("ROLLBACK");
        return res.status(200).json({
          status: false,
          requireDeposit: true,
          minDepositAmount: minRequiredDeposit.toFixed(2),
          currentDeposit: maxDepositFound.toFixed(2),
          message: `Minimum deposit of ৳${minRequiredDeposit.toFixed(2)} is required to claim daily sign-in bonus.`,
        });
      }
    }

    // 4. Update user wallet balance in credits table (inr/bdt column)
    await pg.query(
      "UPDATE credits SET inr = inr + $1 WHERE uid = $2",
      [rewardAmount, uid]
    );

    // 5. Update or insert user_daily_signin
    if (progress) {
      await pg.query(
        `
        UPDATE user_daily_signin
        SET 
          current_day = $1,
          last_signin_date = $2,
          total_bonus_claimed = total_bonus_claimed + $3,
          last_bonus_amount = $3,
          updated_at = CURRENT_TIMESTAMP
        WHERE user_id = $4
        `,
        [nextDay, todayStr, rewardAmount, uid]
      );
    } else {
      await pg.query(
        `
        INSERT INTO user_daily_signin (user_id, current_day, last_signin_date, total_bonus_claimed, last_bonus_amount)
        VALUES ($1, $2, $3, $4, $5)
        `,
        [uid, nextDay, todayStr, rewardAmount, rewardAmount]
      );
    }

    // 6. Log the claim
    await pg.query(
      `
      INSERT INTO daily_signin_logs (user_id, day_number, reward_amount, claimed_date)
      VALUES ($1, $2, $3, $4)
      `,
      [uid, nextDay, rewardAmount, todayStr]
    );

    await pg.query("COMMIT");

    return res.status(200).json({
      status: true,
      success: true,
      message: `Successfully claimed Day ${nextDay} sign-in bonus: ৳${rewardAmount.toFixed(2)}`,
      data: {
        amount: rewardAmount.toFixed(2),
        currentDay: nextDay,
        current_day: nextDay,
        claimed_date: todayStr,
      },
    });
  } catch (error) {
    await pg.query("ROLLBACK");
    console.error("Error in claimDailySignIn:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};

/**
 * ADMIN: GET /admin/daily-signin-settings
 */
const adminGetDailySignInSettings = async (req, res) => {
  try {
    const configRes = await pg.query(
      "SELECT * FROM daily_signin_config ORDER BY day_number ASC"
    );

    const statsRes = await pg.query(`
      SELECT 
        COALESCE(SUM(reward_amount), 0) AS total_bonus_given,
        COUNT(id) AS total_claims_count,
        COUNT(DISTINCT user_id) AS total_unique_users
      FROM daily_signin_logs
    `);

    return res.status(200).json({
      status: true,
      data: configRes.rows,
      stats: statsRes.rows[0],
    });
  } catch (error) {
    console.error("Error in adminGetDailySignInSettings:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};

/**
 * ADMIN: POST /admin/daily-signin-settings
 */
const adminUpdateDailySignInSettings = async (req, res) => {
  try {
    const { rewards, min_deposit } = req.body;

    if (Array.isArray(rewards)) {
      for (const r of rewards) {
        await pg.query(
          `
          UPDATE daily_signin_config
          SET 
            reward_amount = COALESCE($1, reward_amount),
            min_deposit = COALESCE($2, min_deposit),
            is_active = COALESCE($3, is_active),
            updated_at = CURRENT_TIMESTAMP
          WHERE day_number = $4
          `,
          [r.reward_amount, r.min_deposit || min_deposit, r.is_active, r.day_number]
        );
      }
    }

    const updatedRes = await pg.query(
      "SELECT * FROM daily_signin_config ORDER BY day_number ASC"
    );

    return res.status(200).json({
      status: true,
      message: "Daily sign-in rewards updated successfully",
      data: updatedRes.rows,
    });
  } catch (error) {
    console.error("Error in adminUpdateDailySignInSettings:", error);
    return res.status(500).json({ status: false, message: "Internal server error" });
  }
};

module.exports = {
  getDailySignInStatus,
  claimDailySignIn,
  adminGetDailySignInSettings,
  adminUpdateDailySignInSettings,
};
