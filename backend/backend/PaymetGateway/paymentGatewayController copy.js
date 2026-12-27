const pg = require('../General/Model');
const axios = require('axios');
const moment = require('moment'); // Consider replacing with `dayjs` if required
const crypto = require("crypto")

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
  BANK: "BANK",
  UPI: "UPI",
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
  const transactionType = PaymentMethodsMap.MANUAL;
  const { uid, money, utrNumber } = req.body;

  const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 10);

  if (!money || money < minimumMoneyAllowed) {
    return res.status(400).json({
      message: `Money is required and must be ₦${minimumMoneyAllowed} or above.`,
      status: false,
      timeStamp: timeNow,
    });
  }

  try {

    // Fetch parent_id from users
    let parentQuery = await pg.query(`SELECT parent_id FROM users WHERE id = $1`, [uid]);

    // Fetch an admin ID (assuming there is always at least one admin)
    let parentQueryAdmin = await pg.query(`SELECT id FROM admin WHERE role = 'admin' LIMIT 1`);

    // Extract values safely
    const parentId = parentQuery.rows.length > 0 && parentQuery.rows[0].parent_id !== null
      ? parentQuery.rows[0].parent_id
      : (parentQueryAdmin.rows.length > 0 ? parentQueryAdmin.rows[0].id : null);

    // Fetch user details
    const userQuery = 'SELECT id, name, email FROM users WHERE id = $1';
    const userResult = await pg.query(userQuery, [uid]);

    if (!userResult.rows.length) {
      return res.status(404).json({ message: 'User not found', status: false });
    }

    const isUtrNumberExist = 'SELECT * FROM payment_transactions WHERE utr_no = $1';
    const urtNumberResult = await pg.query(userQuery, [utrNumber]);

    if (urtNumberResult.rows.length) {
      return res.status(404).json({ message: 'UTR Number is already exist ', status: false });
    }



    let today = getCurrentTimeForTodayField();

    // Insert transaction record
    const insertQuery = `
      INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, status, today, admin_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING transaction_id
    `;
    const transactionResult = await pg.query(insertQuery, [
      uid, money, utrNumber, 'deposit', transactionType, 'pending', today, parentId
    ]);

    return res.status(200).json({
      message: 'Payment initiated successfully Wait for Admin Approval✌',
      data: transactionResult.rows[0],
      status: true,
      timeStamp: timeNow,
    });
  } catch (error) {
    console.error('Error initiating UPI payment:', error.message || error);
    res.status(500).json({
      message: 'An error occurred while initiating the payment.',
      status: false,
      timeStamp: timeNow,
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
  let transactionType = PaymentMethodsMap.MANUAL;
  const { uid, money, upiId, type } = req.body;

  if (type == "bank") {
    transactionType = PaymentMethodsMap.BANK
    let amount = Number(money);

    const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 10);

    let { phone_no, account_name, account_number, ifsc_code, bank_name } = req.body;

    if (!money || isNaN(money) || money < minimumMoneyAllowed) {
      return res.status(400).json({
        message: `Money is required and must be ₦${minimumMoneyAllowed} or above.`,
        status: false,
        timeStamp: timeNow,
      });
    }

    try {
      const coin = "inr";

      // Fetch user details
      const userQuery = "SELECT id, name, email FROM users WHERE id = $1";
      const userResult = await pg.query(userQuery, [uid]);

      if (!userResult.rows.length) {
        return res
          .status(404)
          .json({ message: "User not found.", status: false });
      }

      const user = userResult.rows[0];
      // const utrNumber = `UTR${Date.now()}`; // Generate a unique UTR number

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

      if (user.total_bet_amount < user.total_signup_bonus_amount) {
        return res.status(400).json({
          message: `Please bet first to withdrawal`,
          status: false,
          timeStamp: timeNow,
        });
      }

      const today = getCurrentTimeForTodayField();

      // Insert transaction record
      const utrNo = upiId || `UTR${Date.now()}`; // ✅ Safe fallback

      const insertQuery = `
        INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, status, today, bank)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING transaction_id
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
      ]);


      // Decrement user's balance
      const updateQuery = `
      UPDATE credits
      SET ${coin} = ${coin} - $1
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
        message: `Money is required and must be ₦${minimumMoneyAllowed} or above.`,
        status: false,
        timeStamp: timeNow,
      });
    }

    try {
      const coin = "inr";

      // Fetch user details
      const userQuery = "SELECT id, name, email FROM users WHERE id = $1";
      const userResult = await pg.query(userQuery, [uid]);

      if (!userResult.rows.length) {
        return res
          .status(404)
          .json({ message: "User not found.", status: false });
      }

      const user = userResult.rows[0];
      // const utrNumber = `UTR${Date.now()}`; // Generate a unique UTR number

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

      if (user.total_bet_amount < user.total_signup_bonus_amount) {
        return res.status(400).json({
          message: `Please bet first to withdrawal`,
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


      // Decrement user's balance
      const updateQuery = `
      UPDATE credits
      SET ${coin} = ${coin} - $1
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
        message: `Money is required and must be ₦${minimumMoneyAllowed} or above.`,
        status: false,
        timeStamp: timeNow,
      });
    }

    try {
      const coin = 'inr';

      // Fetch user details
      const userQuery = 'SELECT id, name, email FROM users WHERE id = $1';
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

      if (user.total_bet_amount > user.total_signup_bonus_amount) {
        return res.status(400).json({
          message: `Please bet first to withdrawal`,
          status: false,
          timeStamp: timeNow,
        });
      }

      const today = getCurrentTimeForTodayField();

      // Insert transaction record
      const insertQuery = `
      INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, status, today)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING transaction_id
    `;
      const transactionResult = await pg.query(insertQuery, [
        uid,
        money,
        upiId,
        'withdrawal',
        transactionType,
        'pending',
        today,
      ]);

      // Decrement user's balance
      const updateQuery = `
      UPDATE credits
      SET ${coin} = ${coin} - $1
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


exports.handleLgPayPayment = async (req, res) => {
  const transactionType = PaymentMethodsMap.UPI_GATEWAY;
  const { uid, money } = req.body;

  const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 10);

  if (!money || money < minimumMoneyAllowed) {
    return res.status(400).json({
      message: `Money is required and must be ₦${minimumMoneyAllowed} or above.`,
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
      message: `Money is required and must be ₦${minimumMoneyAllowed} or above.`,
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
      payViewUrl: `${process.env.APP_BASE_SITE_URL}`, // Optional
    };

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
      message: `Invalid request. Amount must be ₦${minimumMoneyAllowed} or more.`,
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
      // Deduct from user balance
      await pg.query(`UPDATE credits SET ${coin} = ${coin} - $1 WHERE uid = $2`, [amount, uid]);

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

// setInterval(async () => {
//   if (isProcessing) return;
//   isProcessing = true;

//   try {
//     console.log("🔄 Checking for unpaid transactions...");
//     const currentTime = Date.now();
//     const pendingThreshold = 6 * 60 * 1000;

//     const unpaidResult = await pg.query(`SELECT * FROM payment_transactions WHERE status = $1`, [STATUS.PENDING]);
//     const unpaidRecharges = unpaidResult.rows;

//     for (let recharge of unpaidRecharges) {
//       const timeElapsed = currentTime - new Date(recharge.transaction_date).getTime();
//       const order_sn = recharge.utr_no;

//       if (timeElapsed >= pendingThreshold) {
//         console.log(`⏳ Expired: Marking Order ${order_sn} as Failed.`);
//         await pg.query(`UPDATE payment_transactions SET status = $1 WHERE utr_no = $2`, [STATUS.FAILED, order_sn]);
//         continue;
//       }

//       const result = await queryOrderStatus(order_sn);

//       if (result.status) {
//         console.log(`✅ Payment confirmed for Order: ${order_sn}`);

//         const checkRes = await pg.query(`SELECT * FROM payment_transactions WHERE utr_no = $1`, [order_sn]);
//         const record = checkRes.rows[0];

//         if (record.status === STATUS.ACCEPTED) continue;

//         await pg.query('BEGIN');
//         await pg.query(`UPDATE payment_transactions SET status = $1 WHERE utr_no = $2`, [STATUS.ACCEPTED, order_sn]);
//         await updateUserWallet("inr", record.auth, record.amount);
//         await pg.query('COMMIT');
//       } else {
//         console.log(`⚠️ Still pending: ${order_sn} (${Math.floor(timeElapsed / 60000)} min elapsed)`);
//       }
//     }
//   } catch (err) {
//     console.error("🔁 Error in payment check:", err);
//     await pg.query('ROLLBACK');
//   } finally {
//     isProcessing = false;
//   }
// }, 60000);





const updateUserWallet = async (currency, userId, amount) => {
  try {


    if (!userId || !currency || amount == null) {
      return ({ status: false, message: 'User ID, currency, and amount are required' });
    }

    // Check if the wallet exists for the user
    const selectQuery = 'SELECT * FROM credits WHERE uid = $1';
    const selectResult = await pg.query(selectQuery, [userId]);

    if (selectResult.rows.length > 0) {
      // If wallet data is found, update the balance
      const currentBalance = selectResult.rows[0][currency] || 0;
      const newBalance = currentBalance + amount;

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







