const express = require('express');
const { initiateManualPayment, initiateWithdrawalManualPayment, handleLgPayPayment, handleLgPayCallback, verifyPayment, initiateRupeeRushPayment, handleRupeeRushCallback, initiateWithdrawalRupeeRushPayment, handleWithdrawalRupeeRushCallback, adminInitiateWithdrawalRupeeRushPayment, initiateManualPaymentUsdt, createDepositAutopay, handleAutopayCallback, createDepositFzpay, handleFzpayCallback, createDepositOTpay, handleOTpayCallback, processWithdrawalOTPay, handleOTPayoutCallback, processWithdrawalFzpay, handleFzWithdrawCallback, createDepositWgePay, handleWgepayCallback, handleWithdrawalWgepayCallback, processWithdrawaWgePay, createDepositOkPay, handleOkPayCallback } = require('./paymentGatewayController');
const { createDeposit, ccpaymentNotify, createWithdrawal, ccpaymentNotifyWithdraw } = require('./ccpaymentController');
const authenticateAdmin = require('../Admin/middleware');
const router = express.Router();
const autopay = require("./autopay.service");
const multer = require('multer');
const verifyToken = require('../middleware/auth');

// Configure multer for file storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, "uploads/"); // Set destination folder for uploads
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1E9);
    cb(null, uniqueSuffix + "-" + file.originalname); // Rename file for uniqueness
  },
});

const upload = multer({ storage: storage });


/**
 * GET Access Token
 */
router.get("/service-request", async (req, res) => {
  try {
    const data = await autopay.serviceRequest();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Create Payment (Bank Account Request)
 */
router.post("/account-request", async (req, res) => {
  try {
    const data = await autopay.bankAccountRequest(req.body);
    res.json(data);
  } catch (err) {
    console.error("Bank Account Request Error:", err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Check Payment Status
 */
router.post("/payment-status", async (req, res) => {
  try {
    const { requestId } = req.body;
    const data = await autopay.paymentStatus(requestId);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 4. Callback Endpoint (called by AutoPay)
 */
router.get("/callback", (req, res) => {
  const { id, ref1, amount, status } = req.query;

  console.log("Payment Callback:", {
    requestId: id,
    reference1: ref1,
    amount,
    status,
  });

  // TODO: update DB, credit user, etc.
  res.status(200).send("OK");
});


router.post('/api/paynow/manual/npl', verifyToken, upload.single('receipt'),
  initiateManualPayment
);
router.post('/api/paynow/manual/usdt', verifyToken,
  initiateManualPaymentUsdt
);

router.post('/ccpayment/createDeposit', verifyToken, createDeposit);

router.post('/api/callback/ccpaymentNotify', ccpaymentNotify);


router.post('/npl/createDeposit', verifyToken, createDepositAutopay);
router.post('/npl/callback', handleAutopayCallback);
router.get('/npl/callback', handleAutopayCallback);

router.post('/ngn/fzpay/createDeposit', verifyToken, createDepositFzpay);
router.post('/ngn/fzpay/callback', handleFzpayCallback);
router.get('/ngn/fzpay/callback', handleFzpayCallback);


router.post('/inr/WgePay/createDeposit', verifyToken, createDepositWgePay);
router.post('/inr/WgePay/callback', upload.none(), handleWgepayCallback);
router.get('/inr/WgePay/callback', upload.none(), handleWgepayCallback);
router.post('/api/admin/wgepay/processWithdrawaWgePay', processWithdrawaWgePay);
router.post('/inr/wgepay/withdrawal/callback', upload.none(), handleWithdrawalWgepayCallback);
router.get('/inr/wgepay/withdrawal/callback', upload.none(), handleWithdrawalWgepayCallback);

router.post("/bdt/okpay/createDeposit", verifyToken, createDepositOkPay);
router.post("/bdt/okpay/callback", handleOkPayCallback);
router.get("/bdt/okpay/callback", handleOkPayCallback);



router.post('/ngn/otpay/createDeposit', verifyToken, createDepositOTpay);
// router.post('/ngn/otpay/callback', handleOTpayCallback );
// router.get('/ngn/otpay/callback', handleOTpayCallback );

router.post('/admin/otpay/processWithdrawalOTPay', processWithdrawalOTPay);
router.post('/ngn/otpay/withdrawal/callback', handleOTPayoutCallback);
router.get('/ngn/otpay/withdrawal/callback', handleOTPayoutCallback);

router.post('/admin/fzpay/processWithdrawalFzpay', processWithdrawalFzpay);
router.post('/ngn/fzpay/withdrawal/callback', handleFzWithdrawCallback);
router.get('/ngn/fzpay/withdrawal/callback', handleFzWithdrawCallback);

router.post('/api/lgpay',
  handleLgPayPayment
);
router.post('/lgpay/callback', handleLgPayCallback);
router.get('/lgpay/callback', handleLgPayCallback);
router.get("/api/lgpay/verify", verifyPayment);

router.post('/payin/create', initiateRupeeRushPayment);
router.get("/verify/rupeerush", handleRupeeRushCallback);
router.post("/verify/rupeerush", handleRupeeRushCallback);




//--------------withdrawal---

router.post('/api/withdrawal/manual', verifyToken,
  initiateWithdrawalManualPayment
);

//admin
router.post('/api/admin/withdrawal/online', authenticateAdmin,
  adminInitiateWithdrawalRupeeRushPayment
);



router.post('/api/admin/withdrawal/usdt', authenticateAdmin, createWithdrawal);
router.post('/api/callback/withdraw/ccpaymentNotify', ccpaymentNotifyWithdraw);


router.post('/api/withdrawal/online',
  initiateWithdrawalRupeeRushPayment
);
router.post('/verify/withdrawal/rupeerush',
  handleWithdrawalRupeeRushCallback
);




module.exports = router;
