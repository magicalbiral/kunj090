const cron = require("node-cron");
const { process24HourCashback } = require("./cashbackController");

/**
 * 24-Hour Cashback Job:
 * Automatically runs every day at 00:05 UTC (5 minutes after midnight UTC)
 * Calculates net losses of all users for the preceding 24H cycle and auto-credits 5% cashback to user wallets.
 */
cron.schedule("5 0 * * *", async () => {
  console.log("🕒 [CRON] Triggering scheduled 24H 5% Loss Cashback calculation...");
  try {
    const res = await process24HourCashback();
    console.log("✅ [CRON] 24H Cashback calculation finished:", res);
  } catch (error) {
    console.error("❌ [CRON] 24H Cashback calculation error:", error);
  }
});

console.log("✅ 24H Cashback Scheduled Job loaded (Runs daily at 00:05 UTC).");
