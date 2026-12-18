const express = require('express');
const { adminLogin, sendForgotPasswordOtp, forgotPassword, changePassword, changeEmail, createAdmin, createDepositBonus, getDepositBonus, updateDepositBonus, deleteDepositBonus, createLevelBetCommission, getLevelBetCommission, updateLevelBetCommission, deleteLevelBetCommission, createLevelDepositCommission, getLevelDepositCommission, updateLevelDepositCommission, deleteLevelDepositCommission, createLevel, getLevel, updateLevel, deleteLevel, getStatelist, updateState, checkStateIsAllowed, adminUpdateSubAdminCredit, profile, adminList, toggleStaffStatus, resetStaffPassword, deleteStaff, handoverPrimaryAdmin, getCountrylist, updateCountry, checkCountryIsAllowed, getDashboardData, getUserApiBetHistory, getAllUsers, userCreditTransactions, getMilestones, updateMilestones, createRedenvelope, getRedenvelope, updateRedenvelope, updateIssue, getIssue, getAdminNotifications } = require('./adminController');
const authenticateAdmin = require('./middleware');
const { requireMainAdmin } = authenticateAdmin;

const router = express.Router();


router.post('/create', authenticateAdmin, requireMainAdmin, createAdmin );
router.get('/list', authenticateAdmin, requireMainAdmin, adminList );
router.patch('/staff/:id/status', authenticateAdmin, requireMainAdmin, toggleStaffStatus );
router.patch('/staff/:id/password', authenticateAdmin, requireMainAdmin, resetStaffPassword );
router.delete('/staff/:id', authenticateAdmin, requireMainAdmin, deleteStaff );
router.post('/handover-primary', authenticateAdmin, requireMainAdmin, handoverPrimaryAdmin );
router.get('/profile', authenticateAdmin, profile );


router.post('/register', authenticateAdmin, requireMainAdmin, createAdmin );

router.post('/login', adminLogin );

router.post('/forgot-password/send-otp', sendForgotPasswordOtp );
router.post('/forgotpasswrod', forgotPassword );
router.post('/forgot-password/reset', forgotPassword );

router.post('/changepassword', changePassword );
router.post('/change-email', authenticateAdmin, changeEmail );

router.get('/profile', authenticateAdmin, profile );

router.post('/adminUpdateSubAdminCredit', authenticateAdmin, adminUpdateSubAdminCredit );

//
router.post('/createDepositBonus', authenticateAdmin, createDepositBonus );
router.get('/getDepositBonus', getDepositBonus );
router.post('/updateDepositBonus/:id', authenticateAdmin, updateDepositBonus );
router.delete('/deleteDepositBonus/:id', authenticateAdmin, deleteDepositBonus );

router.post('/createLevelBetCommission', authenticateAdmin, createLevelBetCommission );
router.get('/getLevelBetCommission', authenticateAdmin, getLevelBetCommission );
router.post('/updateLevelBetCommission/:id', authenticateAdmin, updateLevelBetCommission );
router.delete('/deleteLevelBetCommission/:id', authenticateAdmin, deleteLevelBetCommission );

router.post('/createLevelDepositCommission', authenticateAdmin, createLevelDepositCommission );
router.get('/getLevelDepositCommission', authenticateAdmin, getLevelDepositCommission );
router.post('/updateLevelDepositCommission/:id', authenticateAdmin, updateLevelDepositCommission );
router.delete('/deleteLevelDepositCommission/:id', authenticateAdmin, deleteLevelDepositCommission );


router.post('/createLevel', authenticateAdmin, createLevel );
router.get('/getLevel', authenticateAdmin, getLevel );
router.post('/updateLevel/:id', authenticateAdmin, updateLevel );
router.delete('/deleteLevel/:id', authenticateAdmin, deleteLevel );

router.get('/getStatelist', authenticateAdmin, getStatelist );
router.post('/updateState/:id', authenticateAdmin, updateState );

router.get('/getCountrylist', authenticateAdmin, getCountrylist );
router.post('/updateCountry/:id', authenticateAdmin, updateCountry );

router.post('/checkStateIsAllowed', authenticateAdmin, checkStateIsAllowed );
router.post('/checkCountryIsAllowed', authenticateAdmin, checkCountryIsAllowed );

router.get("/getDashboardData", authenticateAdmin, getDashboardData);
router.get("/notifications", authenticateAdmin, getAdminNotifications);
router.get("/getUserApiBetHistory", authenticateAdmin, getUserApiBetHistory);

router.get("/getAllUsers", authenticateAdmin, getAllUsers);


router.get("/userCreditTransactions", authenticateAdmin, userCreditTransactions)

router.get("/getMilestones", authenticateAdmin, getMilestones)
router.post("/updateMilestones", authenticateAdmin, updateMilestones)


router.get("/getIssue", authenticateAdmin, getIssue);
router.post("/updateIssue", authenticateAdmin, updateIssue);


router.post('/createRedenvelope', authenticateAdmin, createRedenvelope);
//updateRedenvelopeStatus
router.post('/updateRedenvelopeStatus', authenticateAdmin, updateRedenvelope);
router.get('/getRedenvelope', authenticateAdmin, getRedenvelope);
router.post('/updateRedenvelope', authenticateAdmin, updateRedenvelope);

// 5% Loss Cashback Admin APIs
const {
  adminGetCashbackSummary,
  adminGetCashbackHistory,
  adminUpdateCashbackSettings,
  adminTriggerCashbackPayout,
} = require('../Cashback/cashbackController');

router.get('/cashback/summary', authenticateAdmin, adminGetCashbackSummary);
router.get('/cashback/history', authenticateAdmin, adminGetCashbackHistory);
router.post('/cashback/settings', authenticateAdmin, adminUpdateCashbackSettings);
router.post('/cashback/trigger-payout', authenticateAdmin, adminTriggerCashbackPayout);

// Daily Sign-in Admin APIs
const {
  adminGetDailySignInSettings,
  adminUpdateDailySignInSettings,
} = require('../DailySignIn/dailySignInController');

router.get('/daily-signin-settings', authenticateAdmin, adminGetDailySignInSettings);
router.post('/daily-signin-settings', authenticateAdmin, adminUpdateDailySignInSettings);

module.exports = router;
