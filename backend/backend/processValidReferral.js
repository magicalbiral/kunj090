const pg = require("./General/Model");

const processValidReferral = async (userId) => {
  console.log("🚀 Starting processValidReferral...");

  try {
    await pg.query("BEGIN");
    console.log("🟡 Transaction started");

    // let userId = Number(82157219);
    console.log(`👤 Processing referral for user ID: ${userId}`);

    /* ================= GET USER ================= */
    const userRes = await pg.query(
      `SELECT referred_by, actual_total_deposit_amount, total_bet_amount, is_referral_counted
       FROM users
       WHERE id = $1`,
      [userId]
    );

    console.log("📦 Raw DB response:", userRes.rows);

    const user = userRes.rows[0];

    if (!user) {
      console.log("❌ User not found");
      await pg.query("ROLLBACK");
      return;
    }

    console.log("✅ User found:", user);

    if (!user.referred_by) {
      console.log("⚠️ No referrer found, skipping...");
      await pg.query("ROLLBACK");
      return;
    }

    console.log(`🔗 Referrer ID: ${user.referred_by}`);

    // Already counted
    if (user.is_referral_counted) {
      console.log("⚠️ Referral already counted, skipping...");
      await pg.query("ROLLBACK");
      return;
    }

    /* ================= VALIDATION ================= */
    console.log("🧪 Checking validation...");

    console.log(
      `💰 Deposit: ${user.actual_total_deposit_amount} | Required: 2000`
    );
    console.log(
      `🎰 Bets: ${user.total_bet_amount} | Required: 20000`
    );

    //min_deposit
    //min_valid_bets

    const query = `
        SELECT *
        FROM payment_settings;
      `;
    const result = await pg.query(query);

    if (
      Number(user.actual_total_deposit_amount) < result.rows[0].min_deposit ||
      Number(user.total_bet_amount) < result.rows[0].min_valid_bets
    ) {
      console.log("❌ Validation failed (Not a valid referral)");
      await pg.query("ROLLBACK");
      return;
    }

    console.log("✅ Validation passed (Valid referral)");

    const referrerId = user.referred_by;

    /* ================= MARK AS COUNTED ================= */
    console.log("✏️ Marking referral as counted...");

    await pg.query(
      `UPDATE users
       SET is_referral_counted = TRUE
       WHERE id = $1`,
      [userId]
    );

    console.log("✅ User marked as referral_counted");

    /* ================= UPDATE REFERRER ================= */
    console.log("📈 Updating referrer progress...");

    await pg.query(
      `INSERT INTO user_milestone_progress (user_id)
       VALUES ($1)
       ON CONFLICT (user_id) DO NOTHING`,
      [referrerId]
    );

    console.log("✅ Ensured progress row exists");

    await pg.query(
      `UPDATE user_milestone_progress
       SET total_referrals = total_referrals + 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1`,
      [referrerId]
    );

    console.log("🎉 Referrer total_referrals incremented");

    await pg.query("COMMIT");
    console.log("🟢 Transaction committed successfully");

  } catch (err) {
    console.error("🔥 ERROR OCCURRED:", err);

    await pg.query("ROLLBACK");
    console.log("🔴 Transaction rolled back");
  }

  console.log("🏁 processValidReferral finished\n");
};

module.exports = {
  processValidReferral,
};