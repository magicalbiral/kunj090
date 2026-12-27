const pg = require('../General/Model');
const axios = require('axios');
const moment = require('moment'); // Consider replacing with `dayjs` if required
const crypto = require("crypto")
const { generateBasicToken } = require("../utils");
const cron = require("node-cron");
const { processValidReferral } = require('../processValidReferral');


const BASE_URL = process.env.AUTOPAY_BASE_URL;

let accessToken = null;


let timeNow = Date.now();

const PaymentStatusMap = {
  PENDING: "pending",
  SUCCESS: "accepted",
  CANCELLED: "rejected",
};

const PaymentMethodsMap = {
  UPI_GATEWAY: "online",
  MANUAL: "manual",
  CRYPTO: "crypto",
  BANK: "bank",
  UPI: "upi",
};

// Utility function to generate unique recharge order ID
const getRechargeOrderId = () => {
  const date = new Date();
  const idTime = `${date.getUTCFullYear()}${date.getUTCMonth() + 1}${date.getUTCDate()}`;
  const idOrder = Math.floor(Math.random() * 89999999999999) + 10000000000000;
  return `${idTime}${idOrder}`;
};

// Format current time for database fields
const formatCurrentTime = (formatType) => {
  if (formatType === "timestamp") return moment().valueOf();
  if (formatType === "today") return moment().format("YYYY-DD-MM h:mm:ss A");
};

const getCurrentTimeForTodayField = () => {
  return moment().format("YYYY-DD-MM h:mm:ss A");
}
const getDMYDateOfTodayFiled = (today) => {
  return moment(today, "YYYY-DD-MM h:mm:ss A").format("DD-MM-YYYY");
}

// Verify UPI Payment


// Initiate Manual Payment
exports.initiateManualPayment = async (req, res) => {
  const transactionType = PaymentMethodsMap.BANK;

  const {
    money,
    transactionId,
    depositBonus,
    fortuneWheelBonus,
    totalBonusPercentage,
    bonusType,
    paymentMethod,
    payment_type,
    upi_id,
  } = req.body;
  const receipt = req.file?.path // file path

  const uid = req.user.id;

  try {

    console.log(req.body)
    const userId = Number(uid);

    // Fetch parent admin
    const parentQuery = await pg.query(
      `SELECT parent_id FROM users WHERE id = $1::bigint`,
      [userId]
    );

    const adminQuery = await pg.query(
      `SELECT id FROM admin WHERE role = 'admin' LIMIT 1`
    );

    const parentId =
      parentQuery.rows[0]?.parent_id ??
      adminQuery.rows[0]?.id ??
      null;

    // Check user
    const userResult = await pg.query(
      `SELECT id FROM users WHERE id = $1::bigint`,
      [userId]
    );

    if (!userResult.rows.length) {
      return res.status(404).json({ message: 'User not found', status: false });
    }

    // Check transaction ID
    const trxCheck = await pg.query(
      `SELECT 1 FROM payment_transactions WHERE transactionid = $1`,
      [transactionId]
    );

    if (trxCheck.rows.length) {
      return res.status(400).json({
        message: 'Transaction ID already exists',
        status: false
      });
    }

    const today = getCurrentTimeForTodayField();


    if (bonusType === "FTD") {

      await pg.query(
        `UPDATE users
          SET next_deposit_bonus = next_deposit_bonus + 1
          WHERE id = $1`,
        [uid]
      );

    }

    if (bonusType === "DAILY") {

      await pg.query(
        `UPDATE users
          SET last_daily_bonus_date = CURRENT_DATE
          WHERE id = $1`,
        [uid]
      );

    }

    // INSERT (✅ column names fixed)
    const insertQuery = `
      INSERT INTO payment_transactions (
        uid,
        amount,
        transactionid,
        req_type,
        transaction_type,
        status,
        today,
        admin_id,
        spinbonus,
        paymentmethod,
        payment_type,
        utr_no,
        receipt,
        depositbonus,
        fortunewheelbonus,
        totalbonuspercentage
      )
      VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16
      )
      RETURNING transaction_id
    `;

    const result = await pg.query(insertQuery, [
      userId,
      money,
      transactionId,
      'deposit',
      transactionType,
      'pending',
      today,
      parentId,
      totalBonusPercentage || 0,
      paymentMethod,
      payment_type,
      upi_id,
      receipt || null,
      depositBonus || 0,
      fortuneWheelBonus || 0,
      totalBonusPercentage || 0
    ]);

    return res.status(200).json({
      message: 'Payment initiated successfully. Waiting for admin approval ✌',
      data: result.rows[0],
      status: true,
      timeStamp: timeNow
    });

  } catch (error) {
    console.error('Error initiating manual payment:', error);
    return res.status(500).json({
      message: 'An error occurred while initiating the payment.',
      status: false,
      timeStamp: timeNow
    });
  }
};


exports.initiateManualPaymentUsdt = async (req, res) => {
  const transactionType = PaymentMethodsMap.CRYPTO;

  const {
    uid,
    money,
    txHash,
    cryptoBonus,
    fortuneWheelBonus,
    totalBonusPercentage,
    bonusType,
    network,
    paymentMethod,
    payment_type,
    wallet_address
  } = req.body;

  try {
    // ---- UID validation (from token or body)
    const userId = Number(req.user?.id || uid);
    if (!Number.isSafeInteger(userId)) {
      return res.status(400).json({
        message: 'Invalid or unauthorized user',
        status: false
      });
    }

    // ---- Fetch parent admin
    const parentQuery = await pg.query(
      `SELECT parent_id FROM users WHERE id = $1::bigint`,
      [userId]
    );

    const adminQuery = await pg.query(
      `SELECT id FROM admin WHERE role = 'admin' LIMIT 1`
    );

    const parentId =
      parentQuery.rows[0]?.parent_id ??
      adminQuery.rows[0]?.id ??
      null;

    // ---- Check user
    const userResult = await pg.query(
      `SELECT id FROM users WHERE id = $1::bigint`,
      [userId]
    );

    if (!userResult.rows.length) {
      return res.status(404).json({
        message: 'User not found',
        status: false
      });
    }

    // ---- Check tx hash
    const trxCheck = await pg.query(
      `SELECT 1 FROM payment_transactions WHERE txhash = $1`,
      [txHash]
    );

    if (trxCheck.rows.length) {
      return res.status(400).json({
        message: 'Transaction hash already exists',
        status: false
      });
    }

    const today = getCurrentTimeForTodayField();

    // ---- UTR fallback (NOT NULL column)
    const utrNo = txHash || `USDT_${Date.now()}`;

    // ---- INSERT
    const insertQuery = `
      INSERT INTO payment_transactions (
        uid,
        amount,
        txhash,
        req_type,
        transaction_type,
        status,
        today,
        admin_id,
        spinbonus,
        paymentmethod,
        payment_type,
        wallet_address,
        utr_no,
        crypto
      )
      VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14
      )
      RETURNING transaction_id
    `;

    const result = await pg.query(insertQuery, [
      userId,
      money,
      txHash,
      'deposit',
      transactionType,
      'pending',
      today,
      parentId,
      totalBonusPercentage || 0,
      paymentMethod,
      payment_type,
      wallet_address,
      utrNo,
      JSON.stringify({
        network,
        cryptoBonus: cryptoBonus || 0,
        fortuneWheelBonus: fortuneWheelBonus || 0
      })
    ]);

    return res.status(200).json({
      message: 'USDT payment initiated successfully. Waiting for admin approval ✌',
      data: result.rows[0],
      status: true,
      timeStamp: timeNow
    });

  } catch (error) {
    console.error('Error initiating USDT payment:', error);
    return res.status(500).json({
      message: 'An error occurred while initiating the payment.',
      status: false,
      timeStamp: timeNow
    });
  }
};


//--------------Withdrawal----------------------

// exports.initiateWithdrawalManualPayment = async (req, res) => {
//   const transactionType = PaymentMethodsMap.MANUAL;
//   const { uid, money, upiId } = req.body;

//   const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 10);

//   if (!uid) {
//     return res.status(400).json({
//       message: 'Invalid or missing user ID.',
//       status: false,
//       timeStamp: timeNow,
//     });
//   }

//   if (!upiId) {
//     return res.status(400).json({
//       message: 'Invalid or missing UPI ID.',
//       status: false,
//       timeStamp: timeNow,
//     });
//   }

//   if (!money || isNaN(money) || money < minimumMoneyAllowed) {
//     return res.status(400).json({
//       message: `Money is required and must be ₦${minimumMoneyAllowed} or above.`,
//       status: false,
//       timeStamp: timeNow,
//     });
//   }

//   try {
//     const coin = 'inr';


//     // Fetch parent_id from users
//    let parentQuery = await pg.query(`SELECT parent_id FROM users WHERE id = $1`, [uid]);

//    // Fetch an admin ID (assuming there is always at least one admin)
//    let parentQueryAdmin = await pg.query(`SELECT id FROM admin WHERE role = 'admin' LIMIT 1`);

//    // Extract values safely
//    const parentId = parentQuery.rows.length > 0 && parentQuery.rows[0].parent_id !== null
//      ? parentQuery.rows[0].parent_id
//      : (parentQueryAdmin.rows.length > 0 ? parentQueryAdmin.rows[0].id : null);

//     // Fetch user details
//     const userQuery = 'SELECT id, name, email FROM users WHERE id = $1';
//     const userResult = await pg.query(userQuery, [uid]);

//     if (!userResult.rows.length) {
//       return res.status(404).json({ message: 'User not found.', status: false });
//     }

//     const user = userResult.rows[0];
//     // const utrNumber = `UTR${Date.now()}`; // Generate a unique UTR number

//    let creditsAmount =  await pg.query(`SELECT ${coin} FROM credits WHERE uid = $1`, [uid])

//       const currentBalance = parseFloat(creditsAmount.rows[0][coin]);

//       if (currentBalance < money) {
//         return res.status(400).json({
//           message: `Insufficient balance for withdrawal`,
//           status: false,
//           timeStamp: timeNow,
//         });
//       }

//       if (user.total_bet_amount  > user.total_signup_bonus_amount) {
//         return res.status(400).json({
//           message: `Please bet first to withdrawal`,
//           status: false,
//           timeStamp: timeNow,
//         });
//       }

//     const today = getCurrentTimeForTodayField();

//     // Insert transaction record
//     const insertQuery = `
//       INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, status, today, admin_id)
//       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING transaction_id
//     `;
//     const transactionResult = await pg.query(insertQuery, [
//       uid,
//       money,
//       upiId,
//       'withdrawal',
//       transactionType,
//       'pending',
//       today,
//       parentId
//     ]);

//     // Decrement user's balance
//     const updateQuery = `
//       UPDATE credits
//       SET ${coin} = ${coin} - $1
//       WHERE uid = $2
//     `;
//     await pg.query(updateQuery, [money, uid]);

//     const transactionId = transactionResult.rows[0].transaction_id;

//     return res.status(200).json({
//       message: 'Withdrawal initiated successfully. Wait for Admin Approval ✌',
//       data: { transactionId },
//       status: true,
//       timeStamp: timeNow,
//     });
//   } catch (error) {
//     console.error('Error initiating withdrawal payment:', error.message || error);

//     return res.status(500).json({
//       message: 'An error occurred while initiating the payment.',
//       status: false,
//       timeStamp: timeNow,
//     });
//   }
// };

exports.initiateWithdrawalManualPayment = async (req, res) => {
  try {

    let transactionType = PaymentMethodsMap.MANUAL;
    const { money, upiId, type, withdrawal_fee, withdrawal_password } = req.body;

    const uid = req.user.id;

    if (type == "bank") {
      transactionType = PaymentMethodsMap.BANK
      let amount = Number(money);

      const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 10);

      let { phone_no, account_name, account_number, ifsc_code, bank_name } = req.body;

      if (!money || isNaN(money) || money < minimumMoneyAllowed) {
        return res.status(400).json({
          message: `Money is required and must be ৳${minimumMoneyAllowed} or above.`,
          status: false,
          timeStamp: timeNow,
        });
      }

      try {
        const coin = "inr";

        // Fetch user details
        const userQuery = "SELECT * FROM users WHERE id = $1";
        const userResult = await pg.query(userQuery, [uid]);

        if (!userResult.rows.length) {
          return res
            .status(404)
            .json({ message: "User not found.", status: false });
        }

        const user = userResult.rows[0];
        // const utrNumber = `UTR${Date.now()}`; // Generate a unique UTR number

        if (user.withdrawal_password != withdrawal_password) {
          return res.status(400).json({
            message: `Invalid withdrawal password.`,
            status: false,
            timeStamp: timeNow,
          });
        }

        if (user?.is_blocked) {
          return res.status(403).json({
            status: false,
            message: `Your account has been blocked. Reason: ${user?.block_reason || "Contact support."}`,
          });
        }

        let creditsAmount = await pg.query(
          `SELECT ${coin} FROM credits WHERE uid = $1`,
          [uid]
        );

        const currentBalance = parseFloat(creditsAmount.rows[0][coin]);

        console.log(creditsAmount, currentBalance);

        if (currentBalance < amount) {
          return res.status(400).json({
            message: `Insufficient balance for withdrawal`,
            status: false,
            timeStamp: timeNow,
          });
        }

        //actual_total_deposit_amount
        //total_bet_amount

        //Users must bet 100% of their total deposits before they can withdraw

        const result = await pg.query(`
        SELECT *
        FROM payment_settings
      `);

        const deposit_turnover = parseFloat(result.rows[0]?.deposit_turnover) || 2;

        const totalDeposit = parseFloat(user?.actual_total_deposit_amount ?? 0);
        const totalBet = parseFloat(user?.total_bet_amount ?? 0);

        const requiredTurnover = totalDeposit * deposit_turnover;

        console.log({
          user,
          deposit_turnover,
          totalDeposit,
          totalBet,
          requiredTurnover,
        });

        // Check if user has completed turnover
        if (totalBet < requiredTurnover) {
          return res.status(400).json({
            message: `You need x${deposit_turnover} deposit turnover before withdrawal. You must bet ৳${requiredTurnover}. Current bet: ৳${totalBet}.`,
            status: false,
            timeStamp: timeNow,
          });
        }

        const today = getCurrentTimeForTodayField();

        // Insert transaction record
        const utrNo = upiId || `UTR${Date.now()}`; // ✅ Safe fallback

        const insertQuery = `
        INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, status, today, bank, withdrawal_fee)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING transaction_id
      `;

        const bankDetails = {
          account_holder_name: account_name,
          account_number,
          ifsc_code,
          bank_name,
          phone_no,
        };

        const transactionResult = await pg.query(insertQuery, [
          uid,
          money,
          utrNo, // ✅ Fixed
          "withdrawal",
          transactionType,
          "pending",
          today,
          bankDetails,
          withdrawal_fee || 0
        ]);


        // Decrement user's balance safely with atomic check
        const updateQuery = `
      UPDATE credits
      SET ${coin} = GREATEST(0::numeric, ${coin} - $1::numeric)
      WHERE uid = $2
    `;
        await pg.query(updateQuery, [money, uid]);

        const transactionId = transactionResult.rows[0].transaction_id;

        return res.status(200).json({
          message:
            "Withdrawal initiated successfully. Wait for Admin Approval ✌",
          data: { transactionId },
          status: true,
          timeStamp: timeNow,
        });
      } catch (error) {
        console.log(error);
        console.error(
          "Error initiating withdrawal payment:",
          error.message || error
        );

        return res.status(500).json({
          message: "An error occurred while initiating the payment.",
          status: false,
          timeStamp: timeNow,
        });
      }
    } else if (type == "usdt") {
      transactionType = PaymentMethodsMap.CRYPTO
      let amount = Number(money);
      let USDT_PRICE = process.env.USDT_PRICE

      const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_USDT, 10);

      let { usdt_network, usdt_wallet_address } = req.body;

      if (!money || isNaN(money) || money < minimumMoneyAllowed) {
        return res.status(400).json({
          message: `Money is required and must be ৳${minimumMoneyAllowed} or above.`,
          status: false,
          timeStamp: timeNow,
        });
      }

      try {
        const coin = "inr";

        // Fetch user details
        const userQuery = "SELECT * FROM users WHERE id = $1";
        const userResult = await pg.query(userQuery, [uid]);

        if (!userResult.rows.length) {
          return res
            .status(404)
            .json({ message: "User not found.", status: false });
        }

        const user = userResult.rows[0];
        // const utrNumber = `UTR${Date.now()}`; // Generate a unique UTR number

        if (user?.is_blocked) {
          return res.status(403).json({
            status: false,
            message: `Your account has been blocked. Reason: ${user?.block_reason || "Contact support."}`,
          });
        }




        let creditsAmount = await pg.query(
          `SELECT ${coin} FROM credits WHERE uid = $1`,
          [uid]
        );

        const currentBalance = parseFloat(creditsAmount.rows[0][coin]);

        console.log(creditsAmount, currentBalance);

        if (currentBalance < amount * USDT_PRICE) {
          return res.status(400).json({
            message: `Insufficient balance for withdrawal`,
            status: false,
            timeStamp: timeNow,
          });
        }

        const result = await pg.query(`
        SELECT *
        FROM payment_settings
      `);

        // Admin-controlled multiplier (can be 1, 2, 3, 4, etc.)
        let deposit_turnover = result.rows[0].deposit_turnover || 2;

        // Calculate required turnover
        const requiredTurnover = user.actual_total_deposit_amount * deposit_turnover;

        // Check if user has completed turnover
        if (user.total_bet_amount < requiredTurnover) {
          return res.status(400).json({
            message: `You need x${deposit_turnover} deposit turnover before withdrawal. You must bet ৳${requiredTurnover} in total. Your current total bet amount is ৳${user.total_bet_amount}.`,
            status: false,
            timeStamp: timeNow,
          });
        }

        const today = getCurrentTimeForTodayField();

        // Insert transaction record
        const utrNo = upiId || `UTR${Date.now()}`; // ✅ Safe fallback

        const insertQuery = `
        INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, status, today, crypto)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING transaction_id
      `;

        const crypto = {
          usdt_network,
          usdt_wallet_address,
        };

        const transactionResult = await pg.query(insertQuery, [
          uid,
          money,
          utrNo, // ✅ Fixed
          "withdrawal",
          transactionType,
          "pending",
          today,
          crypto,
        ]);


        // Decrement user's balance safely with atomic check
        const updateQuery = `
      UPDATE credits
      SET ${coin} = GREATEST(0::numeric, ${coin} - $1::numeric)
      WHERE uid = $2
    `;
        await pg.query(updateQuery, [money * USDT_PRICE, uid]);

        const transactionId = transactionResult.rows[0].transaction_id;

        return res.status(200).json({
          message:
            "Withdrawal initiated successfully. Wait for Admin Approval ✌",
          data: { transactionId },
          status: true,
          timeStamp: timeNow,
        });
      } catch (error) {
        console.log(error);
        console.error(
          "Error initiating withdrawal payment:",
          error.message || error
        );

        return res.status(500).json({
          message: "An error occurred while initiating the payment.",
          status: false,
          timeStamp: timeNow,
        });
      }
    } else {
      transactionType = PaymentMethodsMap.UPI
      let amount = Number(money);

      const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 10);

      if (!uid || typeof uid !== 'string') {
        return res.status(400).json({
          message: 'Invalid or missing user ID.',
          status: false,
          timeStamp: timeNow,
        });
      }

      if (!upiId || typeof upiId !== 'string') {
        return res.status(400).json({
          message: 'Invalid or missing UPI ID.',
          status: false,
          timeStamp: timeNow,
        });
      }

      if (!money || isNaN(money) || money < minimumMoneyAllowed) {
        return res.status(400).json({
          message: `Money is required and must be ৳${minimumMoneyAllowed} or above.`,
          status: false,
          timeStamp: timeNow,
        });
      }

      try {
        const coin = 'inr';

        // Fetch user details
        const userQuery = 'SELECT * FROM users WHERE id = $1';
        const userResult = await pg.query(userQuery, [uid]);

        if (!userResult.rows.length) {
          return res.status(404).json({ message: 'User not found.', status: false });
        }

        const user = userResult.rows[0];
        // const utrNumber = `UTR${Date.now()}`; // Generate a unique UTR number

        let creditsAmount = await pg.query(`SELECT ${coin} FROM credits WHERE uid = $1`, [uid])

        const currentBalance = parseFloat(creditsAmount.rows[0][coin]);

        console.log(creditsAmount, currentBalance)

        if (currentBalance < amount) {
          return res.status(400).json({
            message: `Insufficient balance for withdrawal`,
            status: false,
            timeStamp: timeNow,
          });
        }

        const result = await pg.query(`
        SELECT *
        FROM payment_settings
      `);

        // Admin-controlled multiplier (can be 1, 2, 3, 4, etc.)
        let deposit_turnover = result.rows[0].deposit_turnover || 2;

        // Calculate required turnover
        const requiredTurnover = user.actual_total_deposit_amount * deposit_turnover;

        // Check if user has completed turnover
        if (user.total_bet_amount < requiredTurnover) {
          return res.status(400).json({
            message: `You need x${deposit_turnover} deposit turnover before withdrawal. You must bet ৳${requiredTurnover} in total. Your current total bet amount is ৳${user.total_bet_amount}.`,
            status: false,
            timeStamp: timeNow,
          });
        }

        const today = getCurrentTimeForTodayField();

        // Insert transaction record
        const insertQuery = `
      INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, status, today, withdrawal_fee)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING transaction_id
    `;
        const transactionResult = await pg.query(insertQuery, [
          uid,
          money,
          upiId,
          'withdrawal',
          transactionType,
          'pending',
          today,
          withdrawal_fee || 0
        ]);

        // Decrement user's balance safely with atomic check
        const updateQuery = `
      UPDATE credits
      SET ${coin} = GREATEST(0::numeric, ${coin} - $1::numeric)
      WHERE uid = $2
    `;
        await pg.query(updateQuery, [money, uid]);

        const transactionId = transactionResult.rows[0].transaction_id;

        return res.status(200).json({
          message: 'Withdrawal initiated successfully. Wait for Admin Approval ✌',
          data: { transactionId },
          status: true,
          timeStamp: timeNow,
        });
      } catch (error) {

        console.log(error)
        console.error('Error initiating withdrawal payment:', error.message || error);

        return res.status(500).json({
          message: 'An error occurred while initiating the payment.',
          status: false,
          timeStamp: timeNow,
        });
      }
    }

  } catch (error) {
    console.error("FzPay Error:", error.response?.data || error.message);
    return res.status(500).json({
      status: false,
      message: "Internal server error"
    });
  }

};



const INR_PAY_SECRET_KEY = "ewwGVhEiRyUkCEVL95nAkEoPiwvM7zLe";
const INR_MERCHANT_ID = "YD4051";
const CALLBACK_URL_INR = `${process.env.APP_BASE_URL || "https://api.kunj090.bet"}/payment/lgpay/callback`;
const LG_PAY_API_URL = "https://www.lg-pay.com/api/order/query";

const getCurrentDateAndTime = () => {
  const now = new Date();
  const timezoneOffset = 5.5 * 60;
  now.setMinutes(now.getMinutes() + now.getTimezoneOffset() + timezoneOffset);

  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');

  return {
    date: `${year}-${month}-${day}`,
    time: `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`
  };
};

const extractIP = (req) => {
  let ip = req.headers["x-forwarded-for"] || req.connection.remoteAddress || req.ip;
  if (ip.includes("::ffff:")) {
    ip = ip.split("::ffff:")[1];
  }
  return ip;
};

const generateSignature = (params, secretKey) => {
  const sortedParams = Object.keys(params)
    .filter((key) => params[key] !== "")
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");

  const stringA = `${sortedParams}&key=${secretKey}`;
  return crypto.createHash("md5").update(stringA).digest("hex").toUpperCase();
};


/**
 * 1. Service Request – Get Access Token
 */
async function serviceRequest() {
  const basicToken = generateBasicToken(
    process.env.WEBSITE_PREFIX,
    process.env.WEBSITE_TOKEN
  );

  const res = await axios.post(
    `${BASE_URL}/service-request`,
    {},
    {
      headers: {
        Authorization: `Basic ${basicToken}`,
      },
    }
  );

  accessToken = res.data.data.access_token;
  return res.data;
}


exports.createDepositAutopay = async (req, res) => {
  const transactionType = PaymentMethodsMap.UPI_GATEWAY;

  const {
    money,
    depositBonus,
    fortuneWheelBonus,
    totalBonusPercentage,
    bonusType
  } = req.body;

  const uid = req.user.id;

  try {
    // ---- UID validation (MANDATORY)
    const userId = Number(uid);
    if (!Number.isSafeInteger(userId)) {
      return res.status(400).json({
        status: false,
        message: 'Invalid uid'
      });
    }

    // ---- User check
    const userResult = await pg.query(
      'SELECT id, name, phone FROM users WHERE id = $1::bigint',
      [userId]
    );

    if (!userResult.rows.length) {
      return res.status(404).json({
        status: false,
        message: 'User not found'
      });
    }

    const user = userResult.rows[0];
    const phone = user.phone;

    // ---- Order / UTR
    const orderNumber = getRechargeOrderId();
    const today = getCurrentTimeForTodayField();


    if (bonusType === "FTD") {

      await pg.query(
        `UPDATE users
          SET next_deposit_bonus = next_deposit_bonus + 1
          WHERE id = $1`,
        [uid]
      );

    }

    if (bonusType === "DAILY") {

      await pg.query(
        `UPDATE users
          SET last_daily_bonus_date = CURRENT_DATE
          WHERE id = $1`,
        [uid]
      );

    }


    // ---- INSERT (store bonus separately)
    const insertQuery = `
      INSERT INTO payment_transactions (
        uid,
        amount,
        utr_no,
        req_type,
        transaction_type,
        status,
        today,
        spinbonus,
        depositbonus,
        fortunewheelbonus,
        totalbonuspercentage
      )
      VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
      )
      RETURNING transaction_id
    `;

    await pg.query(insertQuery, [
      userId,
      Number(money),
      orderNumber,                 // utr_no (NOT NULL)
      'deposit',
      transactionType,
      'pending',
      today,
      totalBonusPercentage || 0,   // spinbonus (final %)
      depositBonus || 0,
      fortuneWheelBonus || 0,
      totalBonusPercentage || 0
    ]);

    // ---- Gateway payload (IMPORTANT: amount WITHOUT bonus)
    const payload = {
      requestTime: getCurrentDateAndTime().time,
      amount: Number(money).toFixed(2),
      clientAccount: phone || `${userId}`,
      clientAccountName: user.name || `User${userId}`,
      reference1: orderNumber,
      reference2: "",
      reference3: ""
    };

    await serviceRequest();

    const response = await axios.post(
      `${BASE_URL}/account-request`,
      payload,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json"
        }
      }
    );

    if (response.data.status === "success" && response.data.data?.accountURLSSL) {
      return res.json({
        status: true,
        message: "Payment initiated successfully.",
        payment_link: response.data.data.accountURLSSL
      });
    }

    return res.status(400).json({
      status: false,
      message: response.data.description || "Failed to initiate payment."
    });

  } catch (error) {
    console.error("Error initiating Autopay payment:", error);
    return res.status(500).json({
      status: false,
      message: "Internal server error."
    });
  }
};

exports.handleAutopayCallback = async (req, res) => {
  try {
    // const { order_sn, money, status, sign } = req.body;

    const { id, ref1, amount, status } = req.query;

    console.log(req.query, "Autopay Callback Data")
    let isApproved = true


    const rechargeQuery = 'SELECT * FROM payment_transactions WHERE utr_no = $1';
    const rechargeResult = await pg.query(rechargeQuery, [ref1]);

    if (!rechargeResult.rows.length) {
      return res.status(404).json({
        message: 'Recharge not found with the provided Order ID.',
        status: false,
        timeStamp: timeNow,
      });
    }


    const recharge = rechargeResult.rows[0];

    // If already updated, return "ok"
    if (recharge.status == "accepted" || recharge.status == "rejected") {
      return res.status(200).send("ok");
    }


    const { transaction_id, uid, payment_type, totalbonuspercentage } = recharge;

    console.log("Processing deposit:", { transaction_id, isApproved });

    /* ================= FIND BONUS FOR THIS DEPOSIT ================= */

    let bonusAmount = 0;
    let realAmount = Number(amount);

    if (payment_type === 'crypto') {
      let USDT_PRICE = 96;
      realAmount = Number(amount) * USDT_PRICE;
    }



    bonusAmount = (realAmount * totalbonuspercentage) / 100;

    console.log("Bonus Amount:", bonusAmount);

    /* ================= CREDIT USER ================= */
    if (isApproved) {

      // await distributeDepositBonuss(uid, realAmount);

      await pg.query(
        `
        UPDATE credits
        SET inr = COALESCE(inr, 0) + $1
        WHERE uid = $2
        `,
        [realAmount + bonusAmount, uid]
      );


    }

    /* ================= UPDATE TRANSACTION STATUS ================= */
    await pg.query(
      `
      UPDATE payment_transactions
      SET status = $1
      WHERE transaction_id = $2
      `,
      [isApproved ? "accepted" : "rejected", transaction_id]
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
        [realAmount, bonusAmount, uid]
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
          bonusAmount
        ]
      );
    }


    console.log(
      `Deposit ${transaction_id} ${isApproved ? "accepted" : "rejected"} | bonus=${bonusAmount}`
    );

    return res.status(200).send("ok");
  } catch (error) {
    console.error("Callback error:", error);
    return res.status(500).send("Internal server error.");
  }
};

let FZ_MERCHANT_ID = "8860393";
let FZ_SECRET_KEY = "5c9de9ba769ce469ced22fb3d500e051";
let RETURN_URL = `${process.env.APP_BASE_URL || "https://api.kunj090.bet"}/payment/ngn/fzpay/callback`;
let RETURN_URL_WITHDRAWAL = `${process.env.APP_BASE_URL || "https://api.kunj090.bet"}/payment/ngn/fzpay/withdrawal/callback`;

function generateFzSignature(params, secret) {
  // Sort keys alphabetically
  const sortedKeys = Object.keys(params).sort();

  // Create query string
  const queryString = sortedKeys
    .map(key => `${key}=${params[key]}`)
    .join("&");

  // Append secret key
  const signString = queryString + secret;

  // MD5 hash
  return crypto.createHash("md5").update(signString).digest("hex");
}

exports.createDepositFzpay = async (req, res) => {
  const transactionType = PaymentMethodsMap.UPI_GATEWAY;

  const {
    money,
    depositBonus,
    fortuneWheelBonus,
    totalBonusPercentage,
    bonusType
  } = req.body;

  const uid = req.user.id;

  try {
    // ---- UID validation
    const userId = Number(uid);
    if (!Number.isSafeInteger(userId)) {
      return res.status(400).json({
        status: false,
        message: 'Invalid uid'
      });
    }

    // ---- Fetch user
    const userResult = await pg.query(
      'SELECT id, name, phone, email FROM users WHERE id = $1::bigint',
      [userId]
    );

    if (!userResult.rows.length) {
      return res.status(404).json({
        status: false,
        message: 'User not found'
      });
    }

    const user = userResult.rows[0];

    // ---- Order ID
    const orderNumber = getRechargeOrderId();
    const today = getCurrentTimeForTodayField();

    // ---- Bonus Updates
    if (bonusType === "FTD") {
      await pg.query(
        `UPDATE users SET next_deposit_bonus = next_deposit_bonus + 1 WHERE id = $1`,
        [uid]
      );
    }

    if (bonusType === "DAILY") {
      await pg.query(
        `UPDATE users SET last_daily_bonus_date = CURRENT_DATE WHERE id = $1`,
        [uid]
      );
    }

    // ---- Save Transaction
    await pg.query(`
      INSERT INTO payment_transactions (
        uid, amount, utr_no, req_type, transaction_type, status, today,
        spinbonus, depositbonus, fortunewheelbonus, totalbonuspercentage, payment_type, paymentmethod
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    `, [
      userId,
      Number(money),
      orderNumber,
      'deposit',
      transactionType,
      'pending',
      today,
      totalBonusPercentage || 0,
      depositBonus || 0,
      fortuneWheelBonus || 0,
      totalBonusPercentage || 0,
      "online",
      "fzpay"
    ]);

    // ---- FzPay Params
    const params = {
      mer_no: FZ_MERCHANT_ID,
      order_no: orderNumber,
      order_amount: Number(money).toFixed(2),
      payname: user.name || "User",
      payemail: user.email || "test@gmail.com",
      payphone: user.phone || "2347064619687",
      currency: "NGN",
      paytypecode: "15005", // confirm from provider
      method: "trade.create",
      returnurl: RETURN_URL,
      pageurl: process.env.APP_BASE_SITE_URL || "https://app.kunj090.bet",
    };

    // ---- Generate Sign
    params.sign = generateFzSignature(params, FZ_SECRET_KEY);

    // ---- API Call
    const response = await axios.post(
      "https://fz888pay.com/gateway/",
      params,
      {
        headers: {
          "Content-Type": "application/json"
        }
      }
    );

    console.log("FzPay Request Params:", params);

    console.log("FzPay Response:", response.data);

    const data = response.data;

    if (data.status === "success") {
      return res.json({
        status: true,
        message: "Payment initiated successfully",
        payment_link: data.order_data,
        payment_info: data.note_info
      });
    }

    return res.status(400).json({
      status: false,
      message: data.status_mes || "Payment failed"
    });

  } catch (error) {
    console.error("FzPay Error:", error.response?.data || error.message);
    return res.status(500).json({
      status: false,
      message: "Internal server error"
    });
  }
};


function verifyFzSignature(data, secret) {
  const { sign, ...rest } = data;

  const sortedKeys = Object.keys(rest).sort();

  const queryString = sortedKeys
    .map(key => `${key}=${rest[key]}`)
    .join("&");

  const signString = queryString + secret;

  const generatedSign = crypto
    .createHash("md5")
    .update(signString)
    .digest("hex");

  return generatedSign === sign;
}

exports.handleFzpayCallback = async (req, res) => {

  try {
    const data = req.body;

    console.log("FzPay Callback:", data);

    // ✅ Extract fields
    const {
      order_no,
      order_amount,
      order_realityamount,
      status,
      sign
    } = data;

    // ---- Signature verify
    const isValidSign = verifyFzSignature(data, FZ_SECRET_KEY);

    if (!isValidSign) {
      console.error("Invalid signature");
      return res.status(400).send("fail");
    }

    // ---- Find transaction
    const rechargeResult = await pg.query(
      'SELECT * FROM payment_transactions WHERE utr_no = $1',
      [order_no]
    );

    if (!rechargeResult.rows.length) {
      return res.status(404).send("fail");
    }

    const recharge = rechargeResult.rows[0];

    const {
      transaction_id,
      uid,
      totalbonuspercentage
    } = recharge;

    // ---- Handle status
    if (status === "waiting") {
      return res.status(200).send("ok");
    }

    const isApproved = status === "success";

    // ---- Use REAL AMOUNT (IMPORTANT)
    const realAmount = Number(order_realityamount);
    let bonusAmount = (realAmount * totalbonuspercentage) / 100;

    console.log("Processing:", {
      order_no,
      realAmount,
      status,
      bonusAmount
    });

    /* =========================================================
       🔒 IDEMPOTENCY + RACE CONDITION FIX (VERY IMPORTANT)

       Problem:
       Multiple callbacks can hit at same time and all see "pending"

       Solution:
       Use ATOMIC UPDATE:
       Only one request can change status from 'pending'
       Others will fail (rowCount = 0)

       This ensures EXACTLY-ONCE processing
    ========================================================== */

    await pg.query("BEGIN");

    const updateResult = await pg.query(
      `UPDATE payment_transactions
       SET status = $1
       WHERE transaction_id = $2 AND status = 'pending'
       RETURNING *`,
      [isApproved ? "accepted" : "rejected", transaction_id]
    );

    // ❌ If no row updated → already processed by another request
    if (updateResult.rowCount === 0) {
      await pg.query("ROLLBACK");
      return res.status(200).send("ok");
    }

    /* ================= CREDIT USER ================= */
    // ✅ Only ONE request can reach here
    if (isApproved) {
      await pg.query(
        `UPDATE credits
         SET inr = COALESCE(inr, 0) + $1
         WHERE uid = $2`,
        [realAmount + bonusAmount, uid]
      );
    }

    /* ================= UPDATE USER ================= */
    if (isApproved) {
      await pg.query(
        `UPDATE users
         SET actual_total_deposit_amount =
               COALESCE(actual_total_deposit_amount, 0) + $1,
             total_deposit_bonus_amount =
               COALESCE(total_deposit_bonus_amount, 0) + $2
         WHERE id = $3`,
        [realAmount, bonusAmount, uid]
      );
    }

    /* ================= BONUS HISTORY ================= */
    if (isApproved && bonusAmount > 0) {
      await pg.query(
        `INSERT INTO bonus_history (
          uid, bonus_type, source, reference_id,
          bonus_percent, bonus_amount
        )
        VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          uid,
          "deposit",
          "system",
          transaction_id,
          totalbonuspercentage,
          bonusAmount
        ]
      );
    }

    await pg.query("COMMIT");

    console.log(
      `Deposit ${transaction_id} ${isApproved ? "SUCCESS" : "FAILED"}`
    );

    return res.status(200).send("ok");

  } catch (error) {
    await pg.query("ROLLBACK"); // 🔁 ensure rollback on failure
    console.error("Callback error:", error);
    return res.status(500).send("fail");
  }
};

function verifyFzWithdrawSignature(data, secret) {
  const sign = data.sign;

  // remove sign field
  const filtered = { ...data };
  delete filtered.sign;

  // sort keys
  const sortedKeys = Object.keys(filtered).sort();

  const queryString = sortedKeys
    .map(key => `${key}=${filtered[key]}`)
    .join("&");

  const signString = queryString + secret;

  const generated = crypto
    .createHash("md5")
    .update(signString)
    .digest("hex");

  console.log("FZ CALLBACK SIGN STRING:", signString);
  console.log("GENERATED:", generated, "RECEIVED:", sign);

  return generated === sign;
}

exports.processWithdrawalFzpay = async (req, res) => {
  const {
    transactionId,
    utr_no,
    uid,
    amount,
    isApproved,
    bank_code,
    withdrawal_fee
  } = req.body;

  try {
    // ---- Validate
    if (!transactionId || !utr_no) {
      return res.status(400).json({
        status: false,
        message: "Invalid request"
      });
    }

    // ---- Get transaction
    const result = await pg.query(
      `SELECT * FROM payment_transactions WHERE transaction_id = $1`,
      [transactionId]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        status: false,
        message: "Transaction not found"
      });
    }

    const txn = result.rows[0];

    // ---- Prevent duplicate
    if (txn.status === "processing" || txn.status === "accepted") {
      return res.status(400).json({
        status: false,
        message: "Already processed"
      });
    }

    /* ================= REJECT ================= */
    if (!isApproved) {
      await pg.query(
        `UPDATE payment_transactions
         SET status = 'rejected'
         WHERE transaction_id = $1`,
        [transactionId]
      );

      // refund
      await pg.query(
        `UPDATE credits SET inr = inr + $1 WHERE uid = $2`,
        [txn.amount, uid]
      );

      return res.json({
        status: true,
        message: "Rejected & refunded"
      });
    }

    /* ================= APPROVED ================= */

    // ---- Get user
    const userRes = await pg.query(
      `SELECT name, email, phone FROM users WHERE id = $1`,
      [uid]
    );

    const user = userRes.rows[0] || {};

    // ---- Fee calc
    const feeAmount = (txn.amount * withdrawal_fee) / 100;
    const finalAmount = txn.amount - feeAmount;

    // ---- Parse bank JSON
    const bankData =
      typeof txn.bank === "string"
        ? JSON.parse(txn.bank)
        : txn.bank || {};

    // ---- Build params (IMPORTANT)
    const params = {
      mer_no: FZ_MERCHANT_ID,
      order_no: utr_no,
      method: "fund.apply",
      order_amount: Number(finalAmount).toFixed(2),
      currency: "NGN",

      acc_code: bank_code || "BANK",
      acc_name: bankData.account_holder_name || user.name || "User",
      acc_email: user.email || "test@gmail.com",
      acc_phone: user.phone || "2340000000000",
      acc_no: bankData.account_number,

      returnurl: RETURN_URL_WITHDRAWAL,
    };

    // ---- SIGN
    params.sign = generateFzSignature(params, FZ_SECRET_KEY);

    console.log("FZ PAYOUT REQUEST:", params);

    // ---- API CALL
    const response = await axios.post(
      "https://fz888pay.com/gateway/",
      params,
      {
        headers: {
          "Content-Type": "application/json"
        }
      }
    );

    const data = response.data;

    console.log("FZ PAYOUT RESPONSE:", data);

    if (data.status === "success") {
      await pg.query(
        `UPDATE payment_transactions
         SET status = 'processing',
             paymentmethod = 'fzpay',
             is_gateway_withdrawal = true
         WHERE transaction_id = $1`,
        [transactionId]
      );

      return res.json({
        status: true,
        message: "Withdrawal sent to FzPay",
        systemId: data.sys_no
      });
    }

    // ❌ FAILED → refund
    await pg.query(
      `UPDATE payment_transactions
       SET status = 'failed'
       WHERE transaction_id = $1`,
      [transactionId]
    );

    await pg.query(
      `UPDATE credits SET inr = inr + $1 WHERE uid = $2`,
      [txn.amount, uid]
    );

    return res.status(400).json({
      status: false,
      message: data.status_mes || "Payout failed"
    });

  } catch (error) {
    console.error("FZ WITHDRAW ERROR:", error.response?.data || error.message);

    return res.status(500).json({
      status: false,
      message: "Internal server error"
    });
  }
};

exports.handleFzWithdrawCallback = async (req, res) => {
  try {
    const data = req.body;

    console.log("FZ WITHDRAW CALLBACK:", data);

    const {
      order_no,
      result,
      order_realityamount
    } = data;

    // ---- VERIFY SIGN
    const isValid = verifyFzWithdrawSignature(data, FZ_SECRET_KEY);

    if (!isValid) {
      console.error("Invalid signature");
      return res.status(400).send("fail");
    }

    // ---- GET TRANSACTION
    const resultDb = await pg.query(
      `SELECT * FROM payment_transactions WHERE utr_no = $1`,
      [order_no]
    );

    if (!resultDb.rows.length) {
      return res.status(404).send("fail");
    }

    const txn = resultDb.rows[0];

    // ---- PREVENT DOUBLE PROCESSING
    if (txn.status === "accepted" || txn.status === "rejected") {
      return res.status(200).send("ok");
    }

    console.log("Processing FZ Withdraw:", {
      order: order_no,
      result,
      amount: order_realityamount
    });

    /* ================= SUCCESS ================= */
    if (result === "success") {
      await pg.query(
        `UPDATE payment_transactions
         SET status = 'accepted'
         WHERE utr_no = $1`,
        [order_no]
      );
    }

    /* ================= FAILED ================= */
    if (result === "failure" || result === "fail") {
      // ---- safe update (IMPORTANT)
      const updateRes = await pg.query(
        `UPDATE payment_transactions
         SET status = 'rejected'
         WHERE utr_no = $1
         AND status = 'processing'
         RETURNING *`,
        [order_no]
      );

      // ---- refund ONLY if updated
      if (updateRes.rowCount > 0) {
        await pg.query(
          `UPDATE credits
           SET inr = inr + $1
           WHERE uid = $2`,
          [txn.amount, txn.uid]
        );
      }
    }

    /* ================= WAITING ================= */
    if (result === "waiting") {
      // do nothing
      return res.status(200).send("ok");
    }

    console.log(
      `FZ WITHDRAW ${order_no} ${result.toUpperCase()}`
    );

    // ✅ VERY IMPORTANT
    return res.status(200).send("ok");

  } catch (error) {
    console.error("FZ CALLBACK ERROR:", error);

    return res.status(500).send("fail");
  }
};

//------------------okpay----------------

// OkPay config
const MCH_ID = "5436"; // test merchant ID
const OKPAY_KEY = "577aaf7ada678696c5ae755a65de899d"; // test key
const OKPAY_HOST = "https://api.wpay.life";
let NOTIFY_URL_OK_PAY = `${process.env.APP_BASE_URL || "https://api.kunj090.bet"}/payment/bdt/okpay/callback`


// Function to generate signature per docs
function generateOkPaySignature(params, key) {
  const sortedParams = Object.keys(params)
    .filter((k) => params[k] !== "" && params[k] !== undefined && params[k] !== null && k !== "sign")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");

  const stringSignTemp = `${sortedParams}&key=${key}`;
  return crypto.createHash("md5").update(stringSignTemp).digest("hex").toLowerCase();
}

exports.createDepositOkPay = async (req, res) => {
  const transactionType = PaymentMethodsMap.UPI_GATEWAY;
  const clientIp =
    req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    req.socket.remoteAddress;

  const {
    money,
    depositBonus,
    fortuneWheelBonus,
    totalBonusPercentage,
    bonusType,
    channel
  } = req.body;

  const uid = req.user?.id || req.body?.uid;

  const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 10) || 100;

  if (!money || Number(money) < minimumMoneyAllowed) {
    return res.status(400).json({
      message: `Money must be ৳${minimumMoneyAllowed} or above.`,
      status: false,
      timeStamp: new Date(),
    });
  }

  try {
    // ---- UID validation
    const userId = Number(uid);
    if (!Number.isSafeInteger(userId)) {
      return res.status(400).json({
        status: false,
        message: 'Invalid uid'
      });
    }

    // ---- Fetch user
    const userResult = await pg.query(
      'SELECT id, name, phone, email FROM users WHERE id = $1::bigint',
      [userId]
    );

    if (!userResult.rows.length) {
      return res.status(404).json({
        status: false,
        message: 'User not found'
      });
    }

    const user = userResult.rows[0];

    // ---- Order ID
    const orderNumber = getRechargeOrderId();
    const today = getCurrentTimeForTodayField();

    // ---- Bonus Updates
    if (bonusType === "FTD") {
      await pg.query(
        `UPDATE users SET next_deposit_bonus = next_deposit_bonus + 1 WHERE id = $1`,
        [uid]
      );
    }

    if (bonusType === "DAILY") {
      await pg.query(
        `UPDATE users SET last_daily_bonus_date = CURRENT_DATE WHERE id = $1`,
        [uid]
      );
    }

    // ---- Save Transaction
    await pg.query(`
      INSERT INTO payment_transactions (
        uid, amount, utr_no, req_type, transaction_type, status, today,
        spinbonus, depositbonus, fortunewheelbonus, totalbonuspercentage, payment_type, paymentmethod
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    `, [
      userId,
      Number(money),
      orderNumber,
      'deposit',
      transactionType,
      'pending',
      today,
      totalBonusPercentage || 0,
      depositBonus || 0,
      fortuneWheelBonus || 0,
      totalBonusPercentage || 0,
      "online",
      "OkPay"
    ]);

    // Prepare OkPay request params
    const params = {
      mchId: MCH_ID,
      currency: "BDT",
      out_trade_no: orderNumber,
      pay_type: (channel).toUpperCase(), // e.g. "BKASH"
      money: parseInt(money, 10), // integer only
      attach: "",
      notify_url: NOTIFY_URL_OK_PAY,
      returnUrl: `${process.env.APP_BASE_SITE_URL || "https://app.kunj090.bet"}`,
    };

    // Generate signature
    params.sign = generateOkPaySignature(params, OKPAY_KEY);

    // Make request
    const response = await axios.post(
      `${OKPAY_HOST}/v1/Collect`,
      new URLSearchParams(params).toString(),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );

    console.log("OkPay response:", response.data);

    if (response.data.code === 0 && response.data.data?.url) {
      return res.json({
        status: true,
        message: "Payment link generated successfully.",
        payment_link: response.data.data.url,
        transaction_id: response.data.data.transaction_Id
      });
    } else {
      return res.status(400).json({
        status: false,
        message: response.data.msg || "Failed to initiate OkPay payment."
      });
    }

  } catch (error) {
    console.error("Error initiating OkPay payment:", error.response?.data || error.message || error);
    return res.status(500).json({ status: false, message: "Internal server error." });
  }
};

function verifyOkPaySignature(params, secretKey) {
  const sortedParams = Object.keys(params)
    .filter((k) => params[k] !== "" && params[k] !== undefined && params[k] !== null && k !== "sign")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");

  const stringSignTemp = `${sortedParams}&key=${secretKey}`;
  const expectedSign = crypto.createHash("md5").update(stringSignTemp).digest("hex").toLowerCase();

  return expectedSign === (params.sign || "").toLowerCase();
}

exports.handleOkPayCallback = async (req, res) => {
  try {
    const data = req.body;
    console.log("OkPay Webhook:", data);

    const {
      mchId,
      out_trade_no,
      currency,
      money,
      attach,
      pay_money,
      merchant_ratio,
      real_money,
      status,
      sign
    } = data;

    // ✅ Step 1: Verify signature
    const isValid = verifyOkPaySignature(data, OKPAY_KEY);
    if (!isValid) {
      console.warn(`❌ Invalid signature for order ${out_trade_no}`);
      return res.status(400).send("fail");
    }

    // ✅ Step 2: Find pending transaction
    const rechargeResult = await pg.query(
      'SELECT * FROM payment_transactions WHERE utr_no = $1',
      [out_trade_no]
    );

    if (!rechargeResult.rows.length) {
      console.warn(`⚠ Transaction not found for order ${out_trade_no}`);
      return res.status(404).send("fail");
    }

    const recharge = rechargeResult.rows[0];
    const { transaction_id, uid, totalbonuspercentage, status: currentStatus } = recharge;

    // Prevent duplicate processing if already processed
    if (currentStatus === "accepted") {
      console.log(`ℹ Order ${out_trade_no} already processed.`);
      return res.send("success");
    }

    // 0 Pending
    if (status == 0 || status === "0") {
      return res.send("success");
    }

    const isApproved = status == 1 || status === "1";

    const realAmount = Number(money || pay_money || real_money || recharge.amount);
    const bonusAmount = (realAmount * (Number(totalbonuspercentage) || 0)) / 100;

    await pg.query("BEGIN");

    const updateResult = await pg.query(
      `UPDATE payment_transactions
       SET status = $1
       WHERE transaction_id = $2 AND status = 'pending'
       RETURNING *`,
      [isApproved ? "accepted" : "rejected", transaction_id]
    );

    if (updateResult.rowCount === 0) {
      await pg.query("ROLLBACK");
      return res.send("success");
    }

    if (isApproved) {
      await pg.query(
        `UPDATE credits SET inr = COALESCE(inr,0) + $1 WHERE uid = $2`,
        [realAmount + bonusAmount, uid]
      );

      await pg.query(
        `UPDATE users
         SET actual_total_deposit_amount = COALESCE(actual_total_deposit_amount,0) + $1,
             total_deposit_bonus_amount = COALESCE(total_deposit_bonus_amount,0) + $2
         WHERE id = $3`,
        [realAmount, bonusAmount, uid]
      );
    }

    await pg.query("COMMIT");

    console.log(`✅ Payment for order ${out_trade_no} credited successfully.`);
    return res.send("success");

  } catch (error) {
    await pg.query("ROLLBACK");
    console.error("❌ OkPay Callback error:", error);
    return res.status(500).send("fail");
  }
};


//------------------wgepay----------------

const WGE_MERCHANT_ID = "17364";
const WGE_SECRET_KEY = "09bd9b8a206697dd00d31b05e652d68a"; // from provider
const WGE_API_URL = "https://m.wgepay.org/api/receiveOrder";
let RETURN_URL_WGEPAY = `${process.env.APP_BASE_URL || "https://api.kunj090.bet"}/payment/inr/WgePay/callback`;

function generateWgeSign(params, key) {
  const sortedKeys = Object.keys(params).sort();

  let signStr = "";

  for (let k of sortedKeys) {
    if (params[k] !== '' && k !== 'sign') {
      signStr += `${k}=${params[k]}&`;
    }
  }

  signStr += `key=${key}`;

  return crypto.createHash("md5").update(signStr).digest("hex");
}

exports.createDepositWgePay = async (req, res) => {
  const transactionType = PaymentMethodsMap.UPI_GATEWAY;
  const clientIp =
    req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    req.socket.remoteAddress;
  // const ip = clientIp.replace("::ffff:", "");

  const {
    money,
    depositBonus,
    fortuneWheelBonus,
    totalBonusPercentage,
    bonusType
  } = req.body;

  const uid = req.user.id;

  try {
    // ---- UID validation
    const userId = Number(uid);
    if (!Number.isSafeInteger(userId)) {
      return res.status(400).json({
        status: false,
        message: 'Invalid uid'
      });
    }

    // ---- Fetch user
    const userResult = await pg.query(
      'SELECT id, name, phone, email FROM users WHERE id = $1::bigint',
      [userId]
    );

    if (!userResult.rows.length) {
      return res.status(404).json({
        status: false,
        message: 'User not found'
      });
    }

    const user = userResult.rows[0];

    // ---- Order ID
    const orderNumber = getRechargeOrderId();
    const today = getCurrentTimeForTodayField();

    // ---- Bonus Updates
    if (bonusType === "FTD") {
      await pg.query(
        `UPDATE users SET next_deposit_bonus = next_deposit_bonus + 1 WHERE id = $1`,
        [uid]
      );
    }

    if (bonusType === "DAILY") {
      await pg.query(
        `UPDATE users SET last_daily_bonus_date = CURRENT_DATE WHERE id = $1`,
        [uid]
      );
    }

    // ---- Save Transaction
    await pg.query(`
      INSERT INTO payment_transactions (
        uid, amount, utr_no, req_type, transaction_type, status, today,
        spinbonus, depositbonus, fortunewheelbonus, totalbonuspercentage, payment_type, paymentmethod
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    `, [
      userId,
      Number(money),
      orderNumber,
      'deposit',
      transactionType,
      'pending',
      today,
      totalBonusPercentage || 0,
      depositBonus || 0,
      fortuneWheelBonus || 0,
      totalBonusPercentage || 0,
      "online",
      "WgePay"
    ]);

    const params = {
      mcid: WGE_MERCHANT_ID,
      orderno: orderNumber,
      price: Number(money),
      tdid: "605" || "603", // ⚠️ MUST get from WgePay dashboard
      // name: user.name || "User",
      // remark: "INRO", // India payment type (confirm with provider)
      callback_url: RETURN_URL_WGEPAY,
      returnUrl: process.env.APP_BASE_SITE_URL || "https://app.kunj090.bet",
    };

    // params.ip = ip;
    params.sign = generateWgeSign(params, WGE_SECRET_KEY);

    const response = await axios.post(
      WGE_API_URL,
      new URLSearchParams(params),
      {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        }
      }
    );

    console.log("WgePay Request Params:", params);

    console.log("WgePay Response:", response.data);

    const data = response.data;

    if (data.code === 200) {
      return res.json({
        status: true,
        message: "Payment created",
        payment_link: data.data,
        account_number: data.account_number,
        account_name: data.account_name,
        ordersn: data.ordersn
      });
    }

    return res.status(400).json({
      status: false,
      message: data.msg || "Payment failed"
    });

  } catch (error) {
    console.error("WgePay Error:", error.response?.data || error.message);
    return res.status(500).json({
      status: false,
      message: "Internal server error"
    });
  }
};

function verifyWgeSign(data, key) {
  const copy = { ...data };

  const receivedSign = copy.sign;
  delete copy.sign;

  const sortedKeys = Object.keys(copy).sort();

  let signStr = "";

  for (let k of sortedKeys) {
    if (copy[k] !== '' && copy[k] !== null && copy[k] !== undefined) {
      signStr += `${k}=${copy[k]}&`;
    }
  }

  signStr += `key=${key}`;

  const generatedSign = crypto
    .createHash("md5")
    .update(signStr)
    .digest("hex");

  console.log("SIGN DEBUG:");
  console.log("STRING:", signStr);
  console.log("GEN:", generatedSign);
  console.log("REC:", receivedSign);

  return generatedSign === receivedSign;
}

exports.handleWgepayCallback = async (req, res) => {
  try {
    const data = req.body;

    console.log("WgePay Callback:", data);

    // ✅ Verify sign FIRST
    if (!verifyWgeSign(data, WGE_SECRET_KEY)) {
      return res.status(400).send("fail");
    }

    const {
      orderno,
      price,
      status
    } = data;

    const rechargeResult = await pg.query(
      'SELECT * FROM payment_transactions WHERE utr_no = $1',
      [orderno]
    );

    if (!rechargeResult.rows.length) {
      return res.status(404).send("fail");
    }

    const recharge = rechargeResult.rows[0];

    const { transaction_id, uid, totalbonuspercentage } = recharge;

    // 0 Pending
    if (status == 0) return res.send("success");

    const isApproved = status == 1;

    const realAmount = Number(price);
    const bonusAmount = (realAmount * totalbonuspercentage) / 100;

    await pg.query("BEGIN");

    const updateResult = await pg.query(
      `UPDATE payment_transactions
       SET status = $1
       WHERE transaction_id = $2 AND status = 'pending'
       RETURNING *`,
      [isApproved ? "accepted" : "rejected", transaction_id]
    );

    if (updateResult.rowCount === 0) {
      await pg.query("ROLLBACK");
      return res.send("success");
    }

    if (isApproved) {
      await pg.query(
        `UPDATE credits SET inr = COALESCE(inr,0) + $1 WHERE uid = $2`,
        [realAmount + bonusAmount, uid]
      );

      await pg.query(
        `UPDATE users
         SET actual_total_deposit_amount = COALESCE(actual_total_deposit_amount,0) + $1,
             total_deposit_bonus_amount = COALESCE(total_deposit_bonus_amount,0) + $2
         WHERE id = $3`,
        [realAmount, bonusAmount, uid]
      );
    }

    await pg.query("COMMIT");

    return res.send("success");

  } catch (err) {
    await pg.query("ROLLBACK");
    console.error("Callback Error:", err);
    return res.status(500).send("fail");
  }
};

//admin getway withdrawal
exports.processWithdrawaWgePay = async (req, res) => {
  const { transactionId, utr_no, uid, amount } = req.body;

  const timeNow = new Date().toISOString();

  try {
    const transactionResult = await pg.query(
      `SELECT * FROM payment_transactions WHERE transaction_id = $1 AND amount = $2 AND uid = $3`,
      [transactionId, amount, uid]
    );

    if (transactionResult.rowCount === 0) {
      return res.status(404).json({
        message: "Transaction not found.",
        status: false,
        timeStamp: timeNow,
      });
    }

    const txn = transactionResult.rows[0];
    const bankDetails =
      typeof txn.bank === "string"
        ? JSON.parse(txn.bank)
        : txn.bank || {};

    if (!bankDetails || !bankDetails.account_holder_name || !bankDetails.account_number) {
      return res.status(400).json({
        message: "Missing bank details in transaction record.",
        status: false,
        timeStamp: timeNow,
      });
    }

    const withdrawal_fee = Number(req.body.withdrawal_fee || 0);
    const feeAmount = (amount * withdrawal_fee) / 100;
    const finalAmount = amount - feeAmount;

    const isIndia = !!(bankDetails.ifsc_code);

    const params = {
      mcid: Number(WGE_MERCHANT_ID),
      orderno: utr_no,
      type: Number(req.body.type || 1),
      price: Math.round(Number(finalAmount)),
      tdid: Number(req.body.tdid || process.env.WGE_PAYOUT_TDID || 520),
      zh: req.body.zh || (isIndia ? bankDetails.ifsc_code : bankDetails.account_number),
      mc: req.body.mc || (isIndia ? "Withdrawal" : bankDetails.account_holder_name),
      bankName: req.body.bankName || (isIndia ? bankDetails.account_holder_name : (bankDetails.bank_name || "Bank")),
      bankCode: req.body.bankCode || (isIndia ? bankDetails.account_number : (bankDetails.ifsc_code || "bankCode")),
      callback_url: req.body.callback_url || `${process.env.APP_BASE_URL}/payment/inr/wgepay/withdrawal/callback`,
    };

    if (req.body.identityNo) {
      params.identityNo = req.body.identityNo;
    }
    if (req.body.CNIC) {
      params.CNIC = req.body.CNIC;
    }

    params.sign = generateWgeSign(params, WGE_SECRET_KEY);

    console.log("WgePay Payout Request Params:", params);

    // Send request to payment gateway
    const response = await axios.post(
      "https://m.wgepay.org/api/payment",
      new URLSearchParams(params),
      {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        }
      }
    );

    const responseData = response.data;
    console.log("WgePay Payout Response:", responseData);

    if (responseData.code === 200) {
      await pg.query(
        `UPDATE payment_transactions
         SET utr_no = $1,
             status = 'processing',
             paymentmethod = 'WgePay',
             is_gateway_withdrawal = true
         WHERE transaction_id = $2`,
        [utr_no, transactionId]
      );

      return res.status(200).json({
        message: "Withdrawal initiated successfully.",
        data: {
          transactionId,
          platformOrderId: responseData.ordersn,
        },
        status: true,
        timeStamp: timeNow,
      });
    } else {
      return res.status(200).json({
        message: responseData.msg || "Withdrawal initiation failed.",
        status: false,
        timeStamp: timeNow,
      });
    }
  } catch (error) {
    console.error(
      "Error initiating WgePay withdrawal:",
      error?.response?.data || error
    );
    return res.status(500).json({
      message: "An error occurred while initiating the payment.",
      status: false,
      timeStamp: timeNow,
    });
  }
};

exports.handleWithdrawalWgepayCallback = async (req, res) => {
  try {
    const data = req.body;

    console.log("WGEPAY WITHDRAWAL CALLBACK:", data);

    // Verify signature
    if (!verifyWgeSign(data, WGE_SECRET_KEY)) {
      console.error("WgePay Payout Signature Verification Failed");
      return res.status(400).json({ code: 0, msg: "Signature verification failed", data: "" });
    }

    const {
      orderno, // merchant order number
      ordersn, // platform order number
      status,  // 0 processed, 1 paid, 2 rejected
      price
    } = data;

    // Get transaction
    const result = await pg.query(
      `SELECT * FROM payment_transactions WHERE utr_no = $1`,
      [orderno]
    );

    if (!result.rows.length) {
      console.error(`WgePay Payout Callback: Transaction not found for orderno ${orderno}`);
      return res.status(404).json({ code: 0, msg: "Transaction not found", data: "" });
    }

    const txn = result.rows[0];

    // Prevent duplicate processing
    if (txn.status === "accepted" || txn.status === "rejected") {
      return res.status(200).json({ code: 200, msg: "ok", data: "[]" });
    }

    // 0 processed (pending/processing)
    if (Number(status) === 0) {
      return res.status(200).json({ code: 200, msg: "ok", data: "[]" });
    }

    // 1 paid (success)
    if (Number(status) === 1) {
      await pg.query(
        `UPDATE payment_transactions
         SET status = 'accepted'
         WHERE utr_no = $1`,
        [orderno]
      );
      console.log(`WgePay Payout SUCCESS: orderno ${orderno}`);
    }

    // 2 rejected (failed)
    if (Number(status) === 2) {
      await pg.query(
        `UPDATE payment_transactions
         SET status = 'rejected'
         WHERE utr_no = $1`,
        [orderno]
      );

      // Refund user credits
      await pg.query(
        `UPDATE credits
         SET inr = inr + $1
         WHERE uid = $2`,
        [txn.amount, txn.uid]
      );
      console.log(`WgePay Payout REJECTED (Refunded): orderno ${orderno}`);
    }

    return res.status(200).json({ code: 200, msg: "ok", data: "[]" });

  } catch (error) {
    console.error("WGEPAY WITHDRAWAL CALLBACK ERROR:", error);
    return res.status(500).json({ code: 0, msg: "Internal server error", data: "" });
  }
};


//_____________________OT PAYINTEGRATION___________________________


let OT_MERCHANT_ID = "10750";
let OT_SECRET_KEY = "5ErrdPCTaEvDY7ls";
let OT_PAY_URL = "https://pay.otpay.io";
let NOTIFY_URL = `${process.env.APP_BASE_URL || "https://api.kunj090.bet"}/payment/ngn/otpay/callback`;
let NOTIFY_URL_WITHDRAWAL = `${process.env.APP_BASE_URL || "https://api.kunj090.bet"}/payment/ngn/otpay/withdrawal/callback`;


function generateOTPaySign({ merchantId, merchantOrderId, amount }, secret) {
  const signString = `merchantId=${merchantId}&merchantOrderId=${merchantOrderId}&amount=${amount}&appSecret=${secret}`;

  console.log("SIGN STRING:", signString); // 🔥 DEBUG

  return crypto
    .createHash("md5")
    .update(signString, "utf8")
    .digest("hex");
}

exports.createDepositOTpay = async (req, res) => {
  const transactionType = PaymentMethodsMap.UPI_GATEWAY;

  const {
    money,
    depositBonus,
    fortuneWheelBonus,
    totalBonusPercentage,
    bonusType
  } = req.body;

  const uid = req.user.id;

  try {
    // ---- UID validation
    const userId = Number(uid);
    if (!Number.isSafeInteger(userId)) {
      return res.status(400).json({
        status: false,
        message: 'Invalid uid'
      });
    }

    // ---- Fetch user
    const userResult = await pg.query(
      'SELECT id, name, phone, email FROM users WHERE id = $1::bigint',
      [userId]
    );

    if (!userResult.rows.length) {
      return res.status(404).json({
        status: false,
        message: 'User not found'
      });
    }

    const user = userResult.rows[0];

    // ---- Split name
    const fullName = user.name || "Test User";
    const [firstName, ...rest] = fullName.split(" ");
    const lastName = rest.join(" ") || firstName;

    // ---- Order
    const orderNumber = getRechargeOrderId();
    const today = getCurrentTimeForTodayField();

    // ---- Bonus logic (same)
    if (bonusType === "FTD") {
      await pg.query(
        `UPDATE users SET next_deposit_bonus = next_deposit_bonus + 1 WHERE id = $1`,
        [uid]
      );
    }

    if (bonusType === "DAILY") {
      await pg.query(
        `UPDATE users SET last_daily_bonus_date = CURRENT_DATE WHERE id = $1`,
        [uid]
      );
    }

    // ---- Save transaction
    await pg.query(`
      INSERT INTO payment_transactions (
        uid, amount, utr_no, req_type, transaction_type, status, today,
        spinbonus, depositbonus, fortunewheelbonus, totalbonuspercentage, payment_type, paymentmethod
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    `, [
      userId,
      Number(money),
      orderNumber,
      'deposit',
      transactionType,
      'pending',
      today,
      totalBonusPercentage || 0,
      depositBonus || 0,
      fortuneWheelBonus || 0,
      totalBonusPercentage || 0,
      "online",
      "otpay"
    ]);

    // ---- OT Pay Params
    const params = {
      merchantId: OT_MERCHANT_ID,
      merchantOrderId: orderNumber,
      amount: Number(money), // NO toFixed here
      payType: 1,
      notifyUrl: "",
      callbackUrl: process.env.APP_BASE_SITE_URL || "https://app.kunj090.bet",
      firstName: firstName,
      lastName: lastName,
      mobile: user.phone,
      email: user.email || "test@gmail.com"
    };

    // ---- Generate Sign
    params.sign = generateOTPaySign(
      {
        merchantId: params.merchantId,
        merchantOrderId: params.merchantOrderId,
        amount: params.amount
      },
      OT_SECRET_KEY
    );

    console.log("OT Pay Request:", params);

    // ---- API Call
    const response = await axios.post(
      `${OT_PAY_URL}/api/order/submit`,
      params,
      {
        headers: {
          "Content-Type": "application/json"
        }
      }
    );

    console.log("OT Pay Response:", response.data);

    const data = response.data;

    if (data.code === 0) {
      return res.json({
        status: true,
        message: "Payment initiated successfully",
        payment_link: data.data?.h5Url,
        order_id: data.data?.orderId
      });
    }

    return res.status(400).json({
      status: false,
      message: data.error || "Payment failed"
    });

  } catch (error) {
    console.error("OT Pay Error:", error.response?.data || error.message);

    return res.status(500).json({
      status: false,
      message: "Internal server error"
    });
  }
};

exports.handleOTpayCallback = async (req, res) => {
  try {
    const data = req.body;

    console.log("OT Pay Callback:", data);

    // ✅ Extract fields
    const {
      order_no,
      order_amount,
      order_realityamount,
      status,
      sign
    } = data;

    // ---- Signature verify
    const isValidSign = verifyFzSignature(data, FZ_SECRET_KEY);

    if (!isValidSign) {
      console.error("Invalid signature");
      return res.status(400).send("fail");
    }

    // ---- Find transaction
    const rechargeResult = await pg.query(
      'SELECT * FROM payment_transactions WHERE utr_no = $1',
      [order_no]
    );

    if (!rechargeResult.rows.length) {
      return res.status(404).send("fail");
    }

    const recharge = rechargeResult.rows[0];

    // ---- Already processed
    if (recharge.status === "accepted" || recharge.status === "rejected") {
      return res.status(200).send("ok");
    }

    const {
      transaction_id,
      uid,
      totalbonuspercentage
    } = recharge;

    // ---- Handle status
    if (status === "waiting") {
      return res.status(200).send("ok");
    }

    const isApproved = status === "success";

    // ---- Use REAL AMOUNT (IMPORTANT)
    const realAmount = Number(order_realityamount);

    let bonusAmount = (realAmount * totalbonuspercentage) / 100;

    console.log("Processing:", {
      order_no,
      realAmount,
      status,
      bonusAmount
    });

    /* ================= CREDIT USER ================= */
    if (isApproved) {
      await pg.query(
        `UPDATE credits
         SET inr = COALESCE(inr, 0) + $1
         WHERE uid = $2`,
        [realAmount + bonusAmount, uid]
      );
    }

    /* ================= UPDATE TRANSACTION ================= */
    await pg.query(
      `UPDATE payment_transactions
       SET status = $1
       WHERE transaction_id = $2`,
      [isApproved ? "accepted" : "rejected", transaction_id]
    );

    /* ================= UPDATE USER ================= */
    if (isApproved) {
      await pg.query(
        `UPDATE users
         SET actual_total_deposit_amount =
               COALESCE(actual_total_deposit_amount, 0) + $1,
             total_deposit_bonus_amount =
               COALESCE(total_deposit_bonus_amount, 0) + $2
         WHERE id = $3`,
        [realAmount, bonusAmount, uid]
      );

      // after updating user total_deposit
      await processValidReferral(uid);
    }

    /* ================= BONUS HISTORY ================= */
    if (isApproved && bonusAmount > 0) {
      await pg.query(
        `INSERT INTO bonus_history (
          uid, bonus_type, source, reference_id,
          bonus_percent, bonus_amount
        )
        VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          uid,
          "deposit",
          "system",
          transaction_id,
          totalbonuspercentage,
          bonusAmount
        ]
      );
    }

    console.log(
      `Deposit ${transaction_id} ${isApproved ? "SUCCESS" : "FAILED"}`
    );

    // ✅ MUST return "ok"
    return res.status(200).send("ok");

  } catch (error) {
    console.error("Callback error:", error);
    return res.status(500).send("fail");
  }
};

function generateStatusSign({ merchantId, merchantOrderId, amount }, secret) {
  const signString = `merchantId=${merchantId}&merchantOrderId=${merchantOrderId}&amount=${amount}&appSecret=${secret}`;

  return crypto
    .createHash("md5")
    .update(signString, "utf8")
    .digest("hex");
}

// async function checkOTPayStatus(transaction) {
//   try {
//     const payload = {
//       merchantId: Number(OT_MERCHANT_ID),
//       merchantOrderId: transaction.utr_no
//     };

//     payload.sign = generateStatusSign(
//       {
//         merchantId: payload.merchantId,
//         merchantOrderId: payload.merchantOrderId,
//         amount: transaction.amount
//       },
//       OT_SECRET_KEY
//     );

//     const response = await axios.get(
//       `${OT_PAY_URL}/api/order/status`,
//       {
//         params: payload
//       }
//     );

//     const data = response.data;

//     console.log(`Status check for ${transaction.utr_no}:`, data);

//     if (data.code !== 0) return;

//     const status = data.data.status;

//     // ---- Fetch latest transaction (IMPORTANT)
//     const rechargeResult = await pg.query(
//       `SELECT * FROM payment_transactions WHERE utr_no = $1`,
//       [transaction.utr_no]
//     );

//     if (!rechargeResult.rows.length) return;

//     const recharge = rechargeResult.rows[0];

//     // ✅ Prevent duplicate processing
//     if (recharge.status === "accepted" || recharge.status === "rejected") {
//       return;
//     }

//     const {
//       transaction_id,
//       uid,
//       totalbonuspercentage
//     } = recharge;

//     // ---- Status mapping
//    if (status === 0) {
//       const createdAt = new Date(recharge.created_at);
//       const now = new Date();

//       const diffMinutes = (now - createdAt) / (1000 * 60);

//       // ⛔ Auto fail after 60 minutes
//       if (diffMinutes >= 60) {
//         await pg.query(
//           `UPDATE payment_transactions
//           SET status = 'rejected'
//           WHERE transaction_id = $1`,
//           [recharge.transaction_id]
//         );

//         console.log(
//           `OT Pay Deposit ${recharge.transaction_id} AUTO FAILED (timeout)`
//         );
//       }

//       return;
//     }

//     const isApproved = status === 1;

//     const realAmount = Number(data.data.amount || 0);

//     let bonusAmount = (realAmount * totalbonuspercentage) / 100;

//     console.log("Processing OT Pay:", {
//       order: transaction.utr_no,
//       realAmount,
//       status,
//       bonusAmount
//     });

//     /* ================= CREDIT USER ================= */
//     if (isApproved) {
//       await pg.query(
//         `UPDATE credits
//          SET inr = COALESCE(inr, 0) + $1
//          WHERE uid = $2`,
//         [realAmount + bonusAmount, uid]
//       );
//     }

//     /* ================= UPDATE TRANSACTION ================= */
//     await pg.query(
//       `UPDATE payment_transactions
//        SET status = $1, amount = $2
//        WHERE transaction_id = $3`,
//       [
//         isApproved ? "accepted" : "rejected",
//         realAmount,
//         transaction_id
//       ]
//     );

//     /* ================= UPDATE USER ================= */
//     if (isApproved) {
//       await pg.query(
//         `UPDATE users
//          SET actual_total_deposit_amount =
//                COALESCE(actual_total_deposit_amount, 0) + $1,
//              total_deposit_bonus_amount =
//                COALESCE(total_deposit_bonus_amount, 0) + $2
//          WHERE id = $3`,
//         [realAmount, bonusAmount, uid]
//       );

//       // after updating user total_deposit
//       await processValidReferral(uid);
//     }

//     /* ================= BONUS HISTORY ================= */
//     if (isApproved && bonusAmount > 0) {
//       await pg.query(
//         `INSERT INTO bonus_history (
//           uid, bonus_type, source, reference_id,
//           bonus_percent, bonus_amount
//         )
//         VALUES ($1,$2,$3,$4,$5,$6)`,
//         [
//           uid,
//           "deposit",
//           "system",
//           transaction_id,
//           totalbonuspercentage,
//           bonusAmount
//         ]
//       );
//     }

//     console.log(
//       `OT Pay Deposit ${transaction_id} ${isApproved ? "SUCCESS" : "FAILED"}`
//     );

//   } catch (error) {
//     console.error(
//       "OT Status Error:",
//       error.response?.data || error.message
//     );
//   }
// }



function generateOTPayoutSign({ merchantId, merchantOrderId, amount }, secret) {
  const signString = `merchantId=${merchantId}&merchantOrderId=${merchantOrderId}&amount=${amount}&appSecret=${secret}`;

  console.log("PAYOUT SIGN STRING:", signString);

  return crypto
    .createHash("md5")
    .update(signString, "utf8")
    .digest("hex");
}


exports.processWithdrawalOTPay = async (req, res) => {
  const {
    transactionId,
    utr_no,
    uid,
    amount,
    isApproved,
    gateway,
    bank_code,
    withdrawal_fee
  } = req.body;

  try {
    // ---- Validate
    if (!transactionId || !utr_no) {
      return res.status(400).json({
        status: false,
        message: "Invalid request"
      });
    }

    // ---- Get transaction
    const result = await pg.query(
      `SELECT * FROM payment_transactions WHERE transaction_id = $1`,
      [transactionId]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        status: false,
        message: "Transaction not found"
      });
    }

    const txn = result.rows[0];

    // ---- Prevent double processing
    if (txn.is_gateway_withdrawal && (txn.status === "processing" || txn.status === "accepted")) {
      return res.status(400).json({
        status: false,
        message: "Already processed"
      });
    }

    /* ================= REJECT CASE ================= */
    if (!isApproved) {
      await pg.query(
        `UPDATE payment_transactions
         SET status = 'rejected'
         WHERE transaction_id = $1`,
        [transactionId]
      );

      // 💰 Refund
      await pg.query(
        `UPDATE credits SET inr = inr + $1 WHERE uid = $2`,
        [txn.amount, uid]
      );

      return res.json({
        status: true,
        message: "Withdrawal rejected & refunded"
      });
    }

    /* ================= APPROVED → CALL OTPAY ================= */

    let userData = await pg.query(`SELECT name, email, phone FROM users WHERE id = $1`, [uid]);

    const user = userData.rows[0] || {};
    const fullName = user.name || "Test User";
    const [firstName, ...rest] = fullName.split(" ");
    const lastName = rest.join(" ") || firstName;

    //withdrawal_fee in percentage, so calculate fee amount and subtract from amount to get final payout amount

    const feeAmount = (amount * withdrawal_fee) / 100;
    const finalAmount = amount - feeAmount;
    // ---- Build params
    const params = {
      merchantId: Number(OT_MERCHANT_ID),
      merchantOrderId: utr_no,
      amount: Number(finalAmount), // IMPORTANT: amount WITHOUT fee
      notifyUrl: NOTIFY_URL_WITHDRAWAL,

      fundAccount: {
        accountType: "bank_account",
        contact: {
          name: fullName,
          email: user.email || "test@gmail.com",
          mobile: user.phone || "9999999999"
        },
        bankAccount: {
          bankCode: bank_code,
          accountNumber: txn.bank?.account_number || "0000000000"
        }
      }
    };

    // ---- SIGN
    params.sign = generateOTPayoutSign(
      {
        merchantId: params.merchantId,
        merchantOrderId: params.merchantOrderId,
        amount: params.amount
      },
      OT_SECRET_KEY
    );

    console.log("OT PAYOUT REQUEST:", params);

    // ---- CALL API
    const response = await axios.post(
      `${OT_PAY_URL}/api/payout/submit`,
      params,
      {
        headers: {
          "Content-Type": "application/json"
        }
      }
    );

    const data = response.data;

    console.log("OT PAYOUT RESPONSE:", data);

    if (data.code === 0) {
      // ✅ Mark processing
      await pg.query(
        `UPDATE payment_transactions
         SET status = 'processing',
             paymentmethod = 'otpay',
              is_gateway_withdrawal = true
         WHERE transaction_id = $1`,
        [transactionId]
      );

      return res.json({
        status: true,
        message: "Withdrawal sent to gateway",
        payoutId: data.data?.payoutId
      });
    }

    // ❌ Failed → refund
    await pg.query(
      `UPDATE payment_transactions
       SET status = 'failed'
       WHERE transaction_id = $1`,
      [transactionId]
    );

    await pg.query(
      `UPDATE credits SET inr = inr + $1 WHERE uid = $2`,
      [amount, uid]
    );

    return res.status(400).json({
      status: false,
      message: data.error || "Payout failed"
    });

  } catch (error) {
    console.error("WITHDRAW ERROR:", error.response?.data || error.message);

    return res.status(500).json({
      status: false,
      message: "Internal server error"
    });
  }
};

function verifyOTPayoutSignature(data, secret) {
  const { merchantId, merchantOrderId, amount, sign } = data;

  const signString = `merchantId=${merchantId}&merchantOrderId=${merchantOrderId}&amount=${amount}&appSecret=${secret}`;

  const generatedSign = crypto
    .createHash("md5")
    .update(signString, "utf8")
    .digest("hex");

  console.log("CALLBACK SIGN STRING:", signString);
  console.log("GENERATED:", generatedSign, "RECEIVED:", sign);

  return generatedSign === sign;
}

exports.handleOTPayoutCallback = async (req, res) => {
  try {
    const data = req.body;

    console.log("OT PAYOUT CALLBACK:", data);

    const {
      merchantOrderId,
      status,
      amount,
      sign
    } = data;

    // ---- Verify signature
    const isValid = verifyOTPayoutSignature(data, OT_SECRET_KEY);

    if (!isValid) {
      console.error("Invalid signature");
      return res.status(400).send("fail");
    }

    // ---- Get transaction
    const result = await pg.query(
      `SELECT * FROM payment_transactions WHERE utr_no = $1`,
      [merchantOrderId]
    );

    if (!result.rows.length) {
      return res.status(404).send("fail");
    }

    const txn = result.rows[0];

    // ---- Prevent duplicate processing
    if (txn.status === "accepted" || txn.status === "rejected") {
      return res.status(200).send("ok");
    }

    const isSuccess = status === 1;

    console.log("Processing payout callback:", {
      order: merchantOrderId,
      status,
      isSuccess
    });

    /* ================= SUCCESS ================= */
    if (isSuccess) {
      await pg.query(
        `UPDATE payment_transactions
         SET status = 'accepted'
         WHERE utr_no = $1`,
        [merchantOrderId]
      );
    }

    /* ================= FAILED ================= */
    if (!isSuccess) {
      // ---- Mark rejected
      await pg.query(
        `UPDATE payment_transactions
         SET status = 'rejected'
         WHERE utr_no = $1`,
        [merchantOrderId]
      );

      // ---- Refund user
      await pg.query(
        `UPDATE credits
         SET inr = inr + $1
         WHERE uid = $2`,
        [txn.amount, txn.uid]
      );
    }

    console.log(
      `PAYOUT ${merchantOrderId} ${isSuccess ? "SUCCESS" : "FAILED"}`
    );

    // ✅ MUST return "ok"
    return res.status(200).send("ok");

  } catch (error) {
    console.error("PAYOUT CALLBACK ERROR:", error);

    return res.status(500).send("fail");
  }
};




async function checkOTPayStatus(transaction) {

  try {
    const payload = {
      merchantId: Number(OT_MERCHANT_ID),
      merchantOrderId: transaction.utr_no
    };

    payload.sign = generateStatusSign(
      {
        merchantId: payload.merchantId,
        merchantOrderId: payload.merchantOrderId,
        amount: transaction.amount
      },
      OT_SECRET_KEY
    );

    const response = await axios.get(
      `${OT_PAY_URL}/api/order/status`,
      {
        params: payload
      }
    );

    const data = response.data;

    console.log(`Status check for ${transaction.utr_no}:`, data);

    if (data.code !== 0) return;

    const status = data.data.status;

    // ---- Fetch latest transaction (IMPORTANT)
    const rechargeResult = await pg.query(
      `SELECT * FROM payment_transactions WHERE utr_no = $1`,
      [transaction.utr_no]
    );

    if (!rechargeResult.rows.length) return;

    const recharge = rechargeResult.rows[0];

    const {
      transaction_id,
      uid,
      totalbonuspercentage
    } = recharge;

    // ---- Status mapping
    if (status === 0) {
      const createdAt = new Date(recharge.created_at);
      const now = new Date();

      const diffMinutes = (now - createdAt) / (1000 * 60);

      // ⛔ Auto fail after 60 minutes
      if (diffMinutes >= 60) {
        await pg.query(
          `UPDATE payment_transactions
           SET status = 'rejected'
           WHERE transaction_id = $1 AND status = 'pending'`,
          [recharge.transaction_id]
        );

        console.log(
          `OT Pay Deposit ${recharge.transaction_id} AUTO FAILED (timeout)`
        );
      }

      return;
    }

    const isApproved = status === 1;
    const realAmount = Number(data.data.amount || 0);
    let bonusAmount = (realAmount * totalbonuspercentage) / 100;

    console.log("Processing OT Pay:", {
      order: transaction.utr_no,
      realAmount,
      status,
      bonusAmount
    });

    /* =========================================================
       🔒 FIX: Prevent race condition (idempotency)

       Old issue:
       Multiple cron executions read "pending" at same time
       → all credit user before status updates

       Solution:
       Atomic update:
       Only ONE request can change status from 'pending'
       Others will get rowCount = 0 and STOP

       This guarantees ONLY ONE credit
    ========================================================== */

    await pg.query("BEGIN");

    const updateResult = await pg.query(
      `UPDATE payment_transactions
       SET status = $1, amount = $2
       WHERE transaction_id = $3 AND status = 'pending'
       RETURNING *`,
      [
        isApproved ? "accepted" : "rejected",
        realAmount,
        transaction_id
      ]
    );

    // ❌ already processed by another execution
    if (updateResult.rowCount === 0) {
      await pg.query("ROLLBACK");
      return;
    }

    /* ================= CREDIT USER ================= */
    // ✅ only ONE execution can reach here
    if (isApproved) {
      await pg.query(
        `UPDATE credits
         SET inr = COALESCE(inr, 0) + $1
         WHERE uid = $2`,
        [realAmount + bonusAmount, uid]
      );
    }

    /* ================= UPDATE USER ================= */
    if (isApproved) {
      await pg.query(
        `UPDATE users
         SET actual_total_deposit_amount =
               COALESCE(actual_total_deposit_amount, 0) + $1,
             total_deposit_bonus_amount =
               COALESCE(total_deposit_bonus_amount, 0) + $2
         WHERE id = $3`,
        [realAmount, bonusAmount, uid]
      );

      // after updating user total_deposit
      await processValidReferral(uid);
    }

    /* ================= BONUS HISTORY ================= */
    if (isApproved && bonusAmount > 0) {
      await pg.query(
        `INSERT INTO bonus_history (
          uid, bonus_type, source, reference_id,
          bonus_percent, bonus_amount
        )
        VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          uid,
          "deposit",
          "system",
          transaction_id,
          totalbonuspercentage,
          bonusAmount
        ]
      );
    }

    await pg.query("COMMIT");

    console.log(
      `OT Pay Deposit ${transaction_id} ${isApproved ? "SUCCESS" : "FAILED"}`
    );

  } catch (error) {
    await pg.query("ROLLBACK");

    console.error(
      "OT Status Error:",
      error.response?.data || error.message
    );
  }
}

// cron.schedule("*/1 * * * *", async () => {
//   console.log("Running OT Pay status check...");

//   try {
//     // Get all pending transactions
//     const result = await pg.query(
//       `SELECT * FROM payment_transactions 
//        WHERE status = 'pending' 
//        AND paymentmethod = 'otpay'`
//     );

//     const transactions = result.rows;

//     for (const txn of transactions) {
//       await checkOTPayStatus(txn);
//     }

//   } catch (err) {
//     console.error("Cron Error:", err.message);
//   }
// });


exports.handleLgPayPayment = async (req, res) => {
  const transactionType = PaymentMethodsMap.UPI_GATEWAY;
  const { uid, money } = req.body;

  const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 10);

  if (!money || money < minimumMoneyAllowed) {
    return res.status(400).json({
      message: `Money is required and must be ৳${minimumMoneyAllowed} or above.`,
      status: false,
      timeStamp: Date.now(),
    });
  }

  try {
    const userQuery = 'SELECT id, name, email FROM users WHERE id = $1';
    const userResult = await pg.query(userQuery, [uid]);

    if (!userResult.rows.length) {
      return res.status(404).json({ message: 'User not found', status: false });
    }

    const user = userResult.rows[0];

    const phone = user?.phone;
    // const orderNumber = `ORD-${Date.now()}-${Math.random().toString(36).substr(2, 5).toUpperCase()}`;
    const { date, time } = getCurrentDateAndTime();

    const orderNumber = getRechargeOrderId();

    const params = {
      app_id: INR_MERCHANT_ID,
      trade_type: "INRUPI",
      order_sn: orderNumber,
      money: money * 100,
      notify_url: CALLBACK_URL_INR,
      ip: extractIP(req),
      remark: "Recharge order",
    };

    params.sign = generateSignature(params, INR_PAY_SECRET_KEY);

    //  let moneys = Number(money) + parseFloat(money) * 0.05; // 5% bonus

    const depositBonusConfig = await pg.query("SELECT * FROM depositbonus");
    const bonusData = depositBonusConfig.rows[0]; // Use only the first row (assuming single config for all deposits)

    if (!bonusData) {
      console.log("No bonus configuration found.");
    }

    // Validate minimum deposit
    let bonusPercent = 0;
    let bonusAmount = 0;

    if (money >= bonusData.minimum_deposit) {
      bonusPercent = bonusData.bonus_percent;
      bonusAmount = (money * bonusPercent) / 100;
    } else {
      bonusPercent = bonusData.bonus_percent;
      bonusAmount = 0;
    }

    let moneys = Number(money) + bonusAmount;

    let today = getCurrentTimeForTodayField();

    // Insert transaction record
    const insertQuery = `
      INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, status, today)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING transaction_id
    `;
    await pg.query(insertQuery, [
      uid, moneys, orderNumber, 'deposit', transactionType, 'pending', today,
    ]);

    const response = await axios.post("https://www.lg-pay.com/api/order/create",
      new URLSearchParams(params).toString(),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );

    if (response.data.status === 1 && response.data.data?.pay_url) {
      return res.json({ status: true, message: "Payment initiated successfully.", payment_link: response.data.data.pay_url });
    } else {
      return res.status(400).json({ status: false, message: response.data.msg || "Failed to initiate payment." });
    }
  } catch (error) {
    console.error("Error initiating LG Pay payment:", error);
    return res.status(500).json({ status: false, message: "Internal server error." });
  }
};


exports.handleLgPayCallback = async (req, res) => {
  try {
    const { order_sn, money, status, sign } = req.body;

    console.log(req.body)
    // Verify the signature
    const expectedSignature = generateSignature({ order_sn, money, status }, INR_PAY_SECRET_KEY);
    if (sign !== expectedSignature) {
      return res.status(400).send("Invalid signature.");
    }

    // Ensure status is "1" (Paid)
    if (status !== "1") {
      return res.status(400).send("Invalid status.");
    }

    const rechargeQuery = 'SELECT * FROM payment_transactions WHERE utr_no = $1';
    const rechargeResult = await pg.query(rechargeQuery, [order_sn]);

    if (!rechargeResult.rows.length) {
      return res.status(404).json({
        message: 'Recharge not found with the provided Order ID.',
        status: false,
        timeStamp: timeNow,
      });
    }


    const recharge = rechargeResult.rows[0];

    // If already updated, return "ok"
    if (recharge.status == "accepted" || recharge.status == "rejected") {
      return res.status(200).send("ok");
    }


    const updateQuery = `
            UPDATE payment_transactions
            SET status = $1
            WHERE utr_no = $2
          `;
    await pg.query(updateQuery, ["accepted", recharge.utr_no]);

    // Update user's wallet balance
    await updateUserWallet("inr", recharge?.uid, recharge.amount);

    return res.status(200).send("ok");
  } catch (error) {
    console.error("Callback error:", error);
    return res.status(500).send("Internal server error.");
  }
};

exports.verifyPayment = async (req, res) => {
  try {
    const { order_sn } = req.query;

    console.log(req.body)
    // Verify the signature
    let data = await queryOrderStatus(order_sn);

    console.log(data, "data")

    if (!data || !data.status) {
      return res.status(400).send("Invalid order status.");
    }

    const rechargeQuery = 'SELECT * FROM payment_transactions WHERE utr_no = $1';
    const rechargeResult = await pg.query(rechargeQuery, [order_sn]);

    if (!rechargeResult.rows.length) {
      return res.status(404).json({
        message: 'Recharge not found with the provided Order ID.',
        status: false,
        timeStamp: timeNow,
      });
    }


    const recharge = rechargeResult.rows[0];

    // If already updated, return "ok"
    if (recharge.status == "accepted" || recharge.status == "rejected") {
      console.log("Payment already processed.", recharge);
      return res.status(200).send({
        status: true,
        message: "Payment already processed.",
        recharge: recharge,
      });
    }

    //data.today this formate 2025-15-03 2:42:59 PM if pending is under 1 hours then update status to accepted
    //else update status to rejected remaing all rejected
    if (new Date(data.today).getTime() + 60 * 60 * 1000 > Date.now()) {

      console.log("Payment is still pending.", recharge);

      const updateQuery = `
            UPDATE payment_transactions
            SET status = $1
            WHERE utr_no = $2
          `;

      let isUpdate = await pg.query(updateQuery, ["accepted", recharge.utr_no]);

      if (!isUpdate) {
        return res.status(500).send("Failed to update payment status.");
      }

      // Update user's wallet balance
      let isupdateBalance = await updateUserWallet("inr", recharge?.uid, recharge.amount);

      if (!isupdateBalance) {
        return res.status(500).send("Failed to update user wallet balance.");
      }
      return res.status(200).send({
        status: true,
        message: "Payment verified successfully.",
        recharge: {
          ...recharge,
          status: "accepted",
          updated_at: new Date().toISOString(),
        },
      });
    } else {
      // If the payment is not completed within 1 hour, mark it as rejected all payment is rejected
      let allPendingQuer = `UPDATE payment_transactions
          SET status = $1`
      let isUpdate = await pg.query(allPendingQuer, ["pending"]);
      if (!isUpdate) {
        return res.status(500).send("Failed to update payment status.");
      }
      console.log("Payment is still pending.", recharge);
      //reject all pending payment
      const updateQuery = `
            UPDATE payment_transactions
            SET status = $1
            WHERE status = $2
          `;
      await pg.query(updateQuery, ["rejected", "pending"]);
      return res.status(200).send({
        status: false,
        message: "Payment is still pending.",
        recharge: {
          ...recharge,
          status: "rejected",
          updated_at: new Date().toISOString(),
        },
      });

    }


  } catch (error) {
    console.error("Callback error:", error);
    return res.status(500).send("Internal server error.");
  }
};



// Signature Generator
function generateMD5Signature(params, merchantKey) {
  // Remove empty fields
  const cleanParams = Object.fromEntries(
    Object.entries(params).filter(([_, v]) => v !== null && v !== undefined && v !== "")
  );

  // Sort keys
  const sortedKeys = Object.keys(cleanParams).sort();

  // Create ordered JSON object
  const ordered = {};
  for (const key of sortedKeys) {
    ordered[key] = cleanParams[key];
  }

  // Stringify and append key
  const jsonStr = JSON.stringify(ordered);
  const finalStr = jsonStr + merchantKey;

  // MD5 hash
  return crypto.createHash("md5").update(finalStr).digest("hex").toUpperCase();
}

const merNo = "RUP250609091920377";
const merchantKey = "2D15573CBB6815574717C52DA6775712";

exports.initiateRupeeRushPayment = async (req, res) => {
  const transactionType = PaymentMethodsMap.UPI_GATEWAY;
  const { uid, money } = req.body;

  const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 10);

  if (!money || money < minimumMoneyAllowed) {
    return res.status(400).json({
      message: `Money is required and must be ৳${minimumMoneyAllowed} or above.`,
      status: false,
      timeStamp: Date.now(),
    });
  }

  try {
    const userQuery = 'SELECT phone, id, name, email FROM users WHERE id = $1';
    const userResult = await pg.query(userQuery, [uid]);

    if (!userResult.rows.length) {
      return res.status(404).json({ message: 'User not found', status: false });
    }

    const user = userResult.rows[0];


    const orderNumber = getRechargeOrderId();
    const randomNo = Math.floor(Math.random() * 100000000000000).toString().padStart(14, "0");


    // Build parameters (excluding sign)
    const payParams = {
      merNo,
      currencyCode: "INR",
      payType: "SCAN", // Example; use real type code from docs
      randomNo,
      outTradeNo: orderNumber,
      totalAmount: money.toFixed(2),
      notifyUrl: `${process.env.APP_BASE_URL}/payment/verify/rupeerush`,
      payCardNo: "123456", // Placeholder
      payBankCode: "PAY",  // Placeholder
      payName: user?.name, // Replace with actual payer name if needed
      payEmail: "xiaoming@email.com",
      payPhone: user?.phone,
    };
    //  payViewUrl: `${process.env.APP_BASE_SITE_URL}`, // Optional

    // Generate signature
    payParams.sign = generateMD5Signature(payParams, merchantKey);

    // Send request
    const response = await axios.post("https://api.rupeerush.cc/payin/create", payParams, {
      headers: { "Content-Type": "application/json" },
    });

    const data = response.data;

    console.log("data", data)

    if (data.resultCode === "0000") {
      const payData = data;
      const depositBonusConfig = await pg.query("SELECT * FROM depositbonus");
      const bonusData = depositBonusConfig.rows[0]; // Use only the first row (assuming single config for all deposits)

      if (!bonusData) {
        console.log("No bonus configuration found.");
      }

      // Validate minimum deposit
      let bonusPercent = 0;
      let bonusAmount = 0;

      if (money >= bonusData.minimum_deposit) {
        bonusPercent = bonusData.bonus_percent;
        bonusAmount = (money * bonusPercent) / 100;
      } else {
        bonusPercent = bonusData.bonus_percent;
        bonusAmount = 0;
      }

      let moneys = Number(money) + bonusAmount;

      let today = getCurrentTimeForTodayField();

      // Insert transaction record
      const insertQuery = `
      INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, status, today)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING transaction_id
    `;
      await pg.query(insertQuery, [
        uid, moneys, orderNumber, 'deposit', transactionType, 'pending', today,
      ]);

      // return res.status(200).json({
      //   message: "Payment requested successfully",
      //   payment_url: payData.payURL,
      //   status: true,
      //   timeStamp: timeNow,
      // });

      return res.json({ status: true, message: "Payment initiated successfully.", payment_link: payData.payURL });
    } else {
      console.log("Failed:", data);
      return res.status(400).json({
        message: data.stateInfo || "Request failed",
        status: false,
        timeStamp: timeNow,
      });
    }
  } catch (error) {
    console.error("Payment Error:", error);
    return res.status(500).json({
      status: false,
      message: "Internal server error",
      timeStamp: timeNow,
    });
  }
};

exports.handleRupeeRushCallback = async (req, res) => {
  try {
    const {
      merNo,
      currencyCode,
      payType,
      outTradeNo,
      totalAmount,
      payOrderNo,
      payState,
      payDate,
      sign
    } = req.body;

    console.log("Callback received:", req.body);

    // Validate required parameters
    if (!merNo || !currencyCode || !payType || !outTradeNo || !totalAmount || !payOrderNo || !payState || !payDate || !sign) {
      return res.status(400).send("Missing required parameters.");
    }

    // Signature verification
    const expectedSignature = generateMD5Signature({
      merNo,
      currencyCode,
      payType,
      outTradeNo,
      totalAmount,
      payOrderNo,
      payState,
      payDate
    }, merchantKey); // Replace with your actual secret key

    if (sign !== expectedSignature) {
      return res.status(400).send("Invalid signature.");
    }

    // Only handle successful payments
    if (payState !== "0000") {
      return res.status(400).send("Invalid payment status.");
    }

    const rechargeQuery = 'SELECT * FROM payment_transactions WHERE utr_no = $1';
    const rechargeResult = await pg.query(rechargeQuery, [outTradeNo]);

    if (!rechargeResult.rows.length) {
      return res.status(404).send("Order not found.");
    }

    const recharge = rechargeResult.rows[0];

    if (recharge.status === "accepted" || recharge.status === "rejected") {
      return res.status(200).send("SUCCESS");
    }

    const updateQuery = `
      UPDATE payment_transactions
      SET status = $1
      WHERE utr_no = $2
    `;
    await pg.query(updateQuery, ["accepted", outTradeNo]);

    // Update the user's wallet
    await updateUserWallet("inr", recharge.uid, recharge.amount);

    return res.status(200).send("SUCCESS");
  } catch (error) {
    console.error("Callback error:", error);
    return res.status(500).send("Internal server error.");
  }
};

//admin getway withdrawal
exports.adminInitiateWithdrawalRupeeRushPayment = async (req, res) => {
  const { transactionId, utr_no, uid, amount } = req.body;

  const timeNow = new Date().toISOString();

  try {
    const transactionResult = await pg.query(
      `SELECT * FROM payment_transactions WHERE transaction_id = $1 AND amount = $2 AND uid = $3`,
      [transactionId, amount, uid]
    );

    if (transactionResult.rowCount === 0) {
      return res.status(404).json({
        message: "Transaction not found.",
        status: false,
        timeStamp: timeNow,
      });
    }

    const txn = transactionResult.rows[0];
    const bankDetails = txn.bank;

    if (
      !bankDetails ||
      !bankDetails.account_holder_name ||
      !bankDetails.account_number ||
      !bankDetails.ifsc_code
    ) {
      return res.status(400).json({
        message: "Missing bank details in transaction record.",
        status: false,
        timeStamp: timeNow,
      });
    }

    const remitPayload = {
      merNo: merNo,
      randomNo: Math.floor(Math.random() * 1e14)
        .toString()
        .padStart(14, "0"),
      currencyCode: "INR",
      totalAmount: amount.toFixed(2),
      outTradeNo: utr_no,
      bankCode: "IMPS",
      bankAcctName: bankDetails.account_holder_name,
      bankAcctNo: bankDetails.account_number,
      accPhone: bankDetails.phone_no || "0000000000",
      accEmail: bankDetails.email || "noreply@example.com",
      notifyUrl: `${process.env.APP_BASE_URL}/payment/verify/withdrawal/rupeerush`,
      identityNo: bankDetails.ifsc_code,
      identityType: "IMPS",
    };

    remitPayload.sign = generateMD5Signature(remitPayload, merchantKey);

    // Send request to payment gateway
    const remitRes = await axios.post(
      `https://api.rupeerush.cc/cashOutExc/create`,
      remitPayload,
      {
        headers: { "Content-Type": "application/json" },
      }
    );

    const responseData =
      typeof remitRes.data === "string"
        ? JSON.parse(remitRes.data)
        : remitRes.data;

    console.log("Withdrawal request response:", responseData);

    if (responseData.resultCode === "0000") {
      await pg.query(
        `UPDATE payment_transactions
         SET utr_no = $1,
             status = 'pending',
             is_gateway_withdrawal = true
         WHERE transaction_id = $2`,
        [utr_no, transactionId]
      );

      return res.status(200).json({
        message: "Withdrawal initiated successfully.",
        data: {
          transactionId,
          platformOrderId: responseData.remitOrderNo,
        },
        status: true,
        timeStamp: timeNow,
      });
    } else {
      return res.status(200).json({
        message: `Submitted to bank. Waiting for confirmation. (${responseData.resultMsg})`,
        status: true,
        timeStamp: timeNow,
      });
    }
  } catch (error) {
    console.error(
      "Error initiating withdrawal:",
      error?.response?.data || error
    );
    return res.status(500).json({
      message: "An error occurred while initiating the payment.",
      status: false,
      timeStamp: timeNow,
    });
  }
};


exports.initiateWithdrawalRupeeRushPayment = async (req, res) => {
  const transactionType = PaymentMethodsMap.MANUAL;
  const { uid, money, upiId, type } = req.body;
  const amount = Number(money);
  const coin = "inr";
  const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 10);
  const timeNow = new Date().toISOString(); // Replace with your `timeNow` function if needed

  if (!uid || !money || isNaN(money) || amount < minimumMoneyAllowed) {
    return res.status(400).json({
      message: `Invalid request. Amount must be ৳${minimumMoneyAllowed} or more.`,
      status: false,
      timeStamp: timeNow,
    });
  }

  try {
    // Fetch user
    const userResult = await pg.query("SELECT id, name, email, total_bet_amount, total_signup_bonus_amount FROM users WHERE id = $1", [uid]);
    if (!userResult.rows.length) return res.status(404).json({ message: "User not found", status: false });

    const user = userResult.rows[0];

    const creditsAmount = await pg.query(`SELECT ${coin} FROM credits WHERE uid = $1`, [uid]);
    const currentBalance = parseFloat(creditsAmount.rows[0][coin]);

    if (currentBalance < amount) {
      return res.status(400).json({
        message: `Insufficient balance for withdrawal`,
        status: false,
        timeStamp: timeNow,
      });
    }

    if (user.total_bet_amount < user.total_signup_bonus_amount) {
      return res.status(400).json({
        message: `Please bet first to withdrawal`,
        status: false,
        timeStamp: timeNow,
      });
    }

    const today = getCurrentTimeForTodayField();
    const utrNo = upiId || `UTR${Date.now()}`;



    let bankDetails = {};
    let remitPayload = {};

    if (type === "bank") {
      const { account_name, account_number, ifsc_code, bank_name, phone_no } = req.body;
      bankDetails = {
        account_holder_name: account_name,
        account_number,
        ifsc_code,
        bank_name,
        phone_no,
      };

      // API payload for bank transfer
      remitPayload = {
        merNo: merNo,
        randomNo: Math.floor(Math.random() * 1e14).toString().padStart(14, '0'),
        currencyCode: 'INR',
        totalAmount: amount.toFixed(2),
        outTradeNo: utrNo,
        bankCode: 'IMPS',
        bankAcctName: account_name,
        bankAcctNo: account_number,
        accPhone: phone_no,
        accEmail: req.body.email || 'noreply@example.com',
        notifyUrl: `${process.env.APP_BASE_URL}/payment/verify/withdrawal/rupeerush`,
        identityNo: ifsc_code,
        identityType: 'IMPS'
      };
    } else {
      bankDetails = null;

      // API payload for UPI
      remitPayload = {
        merNo: merNo,
        randomNo: Math.floor(Math.random() * 1e14).toString().padStart(14, '0'),
        currencyCode: 'INR',
        totalAmount: amount.toFixed(2),
        outTradeNo: utrNo,
        bankCode: 'UPI',
        bankAcctName: user.name,
        bankAcctNo: upiId,
        accPhone: req.body.phone_no || '+91xxxxxxx',
        accEmail: req.body.email || 'noreply@example.com',
        notifyUrl: `${process.env.APP_BASE_URL}/payment/verify/withdrawal/rupeerush`,
        identityNo: upiId,
        identityType: 'UPI'
      };
    }

    remitPayload.sign = generateMD5Signature(remitPayload, merchantKey);



    // Submit to withdrawal API
    const remitRes = await axios.post(`https://api.rupeerush.cc/cashOutExc/create`, remitPayload, {
      headers: { 'Content-Type': 'application/json' }
    });

    const responseData = typeof remitRes.data === 'string' ? JSON.parse(remitRes.data) : remitRes.data;

    console.log(responseData, "withdrawal responseDATa")

    if (responseData.resultCode === '0000') {

      // Insert transaction
      const insertQuery = `
        INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, status, today, bank)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING transaction_id
      `;

      const transactionResult = await pg.query(insertQuery, [
        uid,
        amount,
        utrNo,
        'withdrawal',
        transactionType,
        'pending',
        today,
        bankDetails
      ]);
      // Deduct from user balance safely
      await pg.query(`UPDATE credits SET ${coin} = GREATEST(0::numeric, ${coin} - $1::numeric) WHERE uid = $2`, [amount, uid]);

      return res.status(200).json({
        message: 'Withdrawal initiated successfully.',
        data: {
          transactionId: transactionResult.rows[0].transaction_id,
          platformOrderId: responseData.remitOrderNo,
        },
        status: true,
        timeStamp: timeNow,
      });
    } else {
      return res.status(200).json({
        message: `Submitted to bank. Waiting for confirmation. (${responseData.resultMsg})`,
        status: true,
        timeStamp: timeNow,
      });
    }

  } catch (error) {
    console.error('Error initiating withdrawal:', error);
    return res.status(500).json({
      message: 'An error occurred while initiating the payment.',
      status: false,
      timeStamp: timeNow,
    });
  }
};


exports.handleWithdrawalRupeeRushCallback = async (req, res) => {
  try {
    const {
      merNo,
      currencyCode,
      outTradeNo,
      totalAmount,
      remitOrderNo,
      remitState,
      remitData,
      orderMessage,
      sign
    } = req.body;

    console.log("🔁 Withdrawal Callback Received:", req.body);

    if (!merNo || !currencyCode || !outTradeNo || !totalAmount || !remitOrderNo || !remitState || !orderMessage || !sign) {
      return res.status(400).send("Missing required parameters.");
    }


    // Signature verification
    const secretKey = merchantKey
    // const expectedSign = generateMD5Signature({
    // merNo,
    // currencyCode,
    // outTradeNo,
    // totalAmount,
    // remitOrderNo,
    // remitState,
    // orderMessage
    // }, secretKey);


    // if (sign !== expectedSign) {
    //   return res.status(400).send("Invalid signature.");
    // }

    // Lookup the transaction using the outTradeNo (UTR number)
    const trxResult = await pg.query('SELECT * FROM payment_transactions WHERE utr_no = $1', [outTradeNo]);

    if (!trxResult.rows.length) {
      return res.status(404).send("Order not found.");
    }

    const trx = trxResult.rows[0];

    // Prevent double updates
    if (trx.status === 'accepted' || trx.status === 'rejected') {
      console.log("🔁 Withdrawal Return Callback SUCCESS");
      return res.send("SUCCESS");
    }

    if (remitState === '00') {
      // Successful withdrawal
      console.log("🔁 Withdrawal Callback SUCCESS Accepted");
      await pg.query(
        `UPDATE payment_transactions SET status = 'accepted' WHERE utr_no = $1`,
        [outTradeNo]
      );
    } else {
      // Failed or unclear withdrawal — refund user
      console.log("🔁 Withdrawal Callback rejected");
      await pg.query(
        `UPDATE payment_transactions SET status = 'rejected' WHERE utr_no = $1`,
        [outTradeNo]
      );

      // Refund amount
      console.log("🔁 Withdrawal Callback  Refund amount");
      await pg.query(
        `UPDATE credits SET inr = inr + $1 WHERE uid = $2`,
        [parseFloat(totalAmount), trx.uid]
      );
    }

    console.log("🔁 Withdrawal Callback SUCCESS");
    return res.send("SUCCESS");
  } catch (err) {
    console.error("💥 Callback processing error:", err);
    return res.status(500).send("Internal server error.");
  }
};


const STATUS = { PENDING: "pending", ACCEPTED: "accepted", FAILED: "rejected" };
let isProcessing = false;



const queryOrderStatus = async (order_sn) => {
  try {
    const params = {
      app_id: INR_MERCHANT_ID,
      order_sn: order_sn,
    };

    params.sign = generateSignature(params, INR_PAY_SECRET_KEY);

    const response = await axios.post(
      LG_PAY_API_URL,
      new URLSearchParams(params).toString(),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );

    if (response.data.status === 1) {
      return {
        status: true,
        message: "Payment successful.",
        // remaining_time: response.data.data?.time_remaining_bet || 0
      };
    } else {
      return { status: false, message: "Payment not successful." };
    }
  } catch (error) {
    console.error("Order status query error:", error);
    return { status: false, message: "Failed to query order status." };
  }
};


const updateUserWallet = async (currency, userId, amount) => {
  try {


    if (!userId || !currency || amount == null) {
      return ({ status: false, message: 'User ID, currency, and amount are required' });
    }

    // Check if the wallet exists for the user
    const selectQuery = 'SELECT * FROM credits WHERE uid = $1';
    const selectResult = await pg.query(selectQuery, [userId]);

    if (selectResult.rows.length > 0) {
      // If wallet data is found, update the balance safely
      const currentBalance = Math.max(0, parseFloat(selectResult.rows[0][currency]) || 0);
      const newBalance = Math.max(0, currentBalance + amount);

      const updateQuery = `UPDATE credits SET ${currency} = $1 WHERE uid = $2`;
      await pg.query(updateQuery, [newBalance, userId]);

      return true;
    } else {
      return false
    }
  } catch (error) {
    console.error('Error updating wallet data:', error);
    return false
  }
};







