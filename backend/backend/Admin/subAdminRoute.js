const express = require('express');
const {adminList, profile } = require('./adminController');
const authenticateAdmin = require('./middleware');
const { createSubAdminUser, getSubAdminUserList, createDummyUsers } = require('./subAdminController');
const router = express.Router();

router.post('/create/collaborators', authenticateAdmin, createSubAdminUser );
router.get('/collaborators/list', authenticateAdmin, getSubAdminUserList );
router.get('/profile', authenticateAdmin, profile );

router.post("/restoreDatabase", authenticateAdmin, createDummyUsers);







module.exports = router;
