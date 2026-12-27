
const pg = require('../General/Model');
const crypto = require('crypto');
const axios = require('axios');
const moment = require('moment'); // Consider replacing with `dayjs` if required
const https = require("https")

const PaymentMethodsMap = {
    UPI_GATEWAY: "ccpayment",
};

const addUserAccountBalance = async ({ money, phone, invite, rechargeLength }) => {
    console.log("adminsdsad")
    const [adminSettings] = await pg.query('SELECT depositBonus, depositBonusForReferral FROM admin LIMIT 1');
    const depositBonus = adminSettings[0]?.depositBonus || 0;
    const depositBonusForReferral = adminSettings[0]?.depositBonusForReferral || 0;

    let self_deposit_bonus = (money / 100) * depositBonus

    const user_money = money + self_deposit_bonus
    const inviter_money = (money / 100) * depositBonusForReferral
    console.log(user_money)
    console.log(inviter_money)

    let [code] = await pg.query(`Select * FROM users WHERE phone = ?`, [phone])

    await pg.query('UPDATE users SET money = money + ?, total_money = total_money + ?, actual_total_deposit_amount = actual_total_deposit_amount + ? WHERE `phone` = ?', [user_money, user_money, money, phone]);


    await pg.execute(
        `INSERT INTO bonus_history
            (user_id, user_name, phone_no, bonus_type, amount, description, source_id, source_type, status, code, invite)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            Number(code[0]?.id_user) || 0,
            String(code[0]?.name_user || ""),
            String(code[0]?.phone || ""),
            "deposit",
            Number(self_deposit_bonus) || 0.01,
            "Deposit bonus",  // Corrected description
            Number(code[0].id_user) || 0,
            "transaction",  // Corrected source_type
            "approved",  // Corrected status
            String(code[0].code || ""),
            String(code[0]?.code || "")
        ]
    );


    const [inviter] = await pg.query('SELECT phone FROM users WHERE `code` = ?', [invite]);

    if (inviter.length && rechargeLength == 1) {
        console.log(inviter)
        console.log(inviter_money, inviter_money, invite, inviter?.[0].phone)
        await pg.query('UPDATE users SET money = money + ?, inviter_money_onDeposit = inviter_money_onDeposit + ? WHERE `code` = ? AND `phone` = ?', [inviter_money, inviter_money, invite, inviter?.[0].phone]);
        console.log("SUCCESSFULLY ADD MONEY TO inviter")

        let [referralUser] = await pg.execute(`select * from users WHERE code = ?`, [invite])

        referralUser = referralUser[0]

        if (!referralUser) {
            throw new Error("Referral user not found!");
        }

        await pg.execute(
            `INSERT INTO bonus_history
                (user_id, user_name, phone_no, bonus_type, amount, description, source_id, source_type, status, code, invite)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                Number(referralUser?.id_user) || 0,
                String(referralUser?.name_user || ""),
                String(referralUser?.phone || ""),
                "deposit",
                Number(inviter_money) || 0.01,
                "Deposit bonus",  // Corrected description
                Number(code[0].id_user) || 0,
                "transaction",  // Corrected source_type
                "approved",  // Corrected status
                String(code[0].code || ""),
                String(invite || "")
            ]
        );
    }
}

// Ensure `appId` and `appSecret` are defined securely, e.g., from environment variables or a config file.
const appId = "ndXp30TsMoNgp2hk"; // Replace with your actual appId
const appSecret = "665f568336697c76b2dc57ef85c71b2f"; // Replace with your actual appSecret

// Fetch coin list from CCPayment API
const fetchCoinList = async () => {
    try {

        const path = "https://ccpayment.com/ccpayment/v2/getCoinList";
        const timestamp = Math.floor(Date.now() / 1000);
        const signText = appId + timestamp;

        // Generate HMAC-SHA256 signature
        const sign = crypto
            .createHmac("sha256", appSecret)
            .update(signText)
            .digest("hex");

        const options = {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Appid": appId,
                "Sign": sign,
                "Timestamp": timestamp.toString(),
            },
            url: path,
        };

        // Send request to the API
        const response = await axios(options);
        return response.data; // Return the coin list data
    } catch (error) {
        console.error("Error fetching coin list:", error.message);
        throw new Error("Failed to fetch coin list");
    }
};

// Route to get coin details by symbol
const fetchCoinDetails = async (req, res) => {
    const { symbol } = req.body;

    if (!symbol) {
        return res.status(400).send('Symbol is required');
    }

    try {
        // Fetch the list of coins
        const coinList = await fetchCoinList();
        console.log(coinList, "coinList")
        if (!coinList || coinList.code !== 10000) {
            return res.status(500).send('Error fetching coin list');
        }

        // Find the coin with the given symbol
        const coin = coinList.data.coins.find(coin => coin.symbol === symbol);

        if (!coin) {
            return res.status(404).send('Coin not found');
        }

        // Return the coin details
        res.json(coin);
    } catch (error) {
        console.error("Error handling /getCoinDetails route:", error.message);
        return res.status(500).send('Internal server error');
    }
};


const getRechargeOrderId = () => {
    const date = new Date();
    const idTime = `${date.getUTCFullYear()}${date.getUTCMonth() + 1}${date.getUTCDate()}`;
    const idOrder = Math.floor(Math.random() * 89999999999999) + 10000000000000;
    return `${idTime}${idOrder}`;
};




exports.createDeposit = async (req, res) => {

    const transactionType = PaymentMethodsMap.UPI_GATEWAY;
    const { money } = req.body;

    const uid = req.user.id;
    const minimumMoneyAllowed = parseInt(process.env.MINIMUM_MONEY_INR, 1);


    if (!money || money < minimumMoneyAllowed) {
        return res.status(400).json({
            message: `Money is required and must be ৳${minimumMoneyAllowed} or above.`,
            status: false,
            timeStamp: new Date(),
        });
    }

    const userQuery = 'SELECT id, name, email FROM users WHERE id = $1';
    const userResult = await pg.query(userQuery, [uid]);

    if (!userResult.rows.length) {
        return res.status(404).json({ message: 'User not found', status: false });
    }

    const userInfo = userResult.rows[0];


    console.log(userInfo, "userInfo")
    const chain = "BSC";
    const coinId = 1280;
    const price = String(money)
    let orderId = getRechargeOrderId();
    const generateCheckoutURL = true;
    const returnUrl = `${process.env.FRONTEND_URL || "https://kunj090.bet"}/payment`;
    const userid = String(userInfo.id);

    try {
        // Fetch coin details to validate the provided `coinId`
        const coinList = await fetchCoinList();
        if (!coinList || coinList.code !== 10000) {
            return res.status(500).send('Error fetching coin list');
        }
        const coin = coinList.data.coins.find(coin => coin.coinId === coinId);
        if (!coin) {
            return res.status(404).send('Invalid coinId provided');
        }
        // Create request payload
        const args = JSON.stringify({
            coinId,
            price,
            orderId,
            chain,
            generateCheckoutURL,
            returnUrl,
        });

        const timestamp = Math.floor(Date.now() / 1000);
        const signText = appId + timestamp + args;
        // Generate signature for request
        const sign = crypto
            .createHmac('sha256', appSecret)
            .update(signText)
            .digest('hex');

        // Request options
        const options = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Appid': appId,
                'Sign': sign,
                'Timestamp': timestamp.toString(),
            },
            data: args,
            url: 'https://ccpayment.com/ccpayment/v2/createAppOrderDepositAddress',
        };
        // Make API call to CCPayment
        const response = await axios(options);
        const jsonResponse = response.data;
        if (jsonResponse.code === 10000) {
            const { address, amount, memo, checkoutUrl, confirmsNeeded } = jsonResponse.data;

            // Insert the deposit data into the ccdeposit table
            //     const query = `
            //     INSERT INTO ccdeposit
            //     (userid, coinid, price, orderid, chain, deposit_address, amount, memo, checkout_url, confirms_needed, status, created_at, updated_at)
            //     VALUES
            //     (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Processing', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
            // `;

            //     const values = [userid, coinId, price, orderId, chain, address, amount, memo, checkoutUrl, confirmsNeeded];

            //     // Execute the query
            //     await pg.query(query, values);

            // Insert transaction record

            await pg.query(
                `DELETE FROM payment_transactions
             WHERE uid = $1
             AND req_type = $2 AND transaction_type = $3
             AND status = $4`,
                [uid, 'deposit', transactionType, 'pending']
            );


            const insertQuery = `
                INSERT INTO payment_transactions (uid, amount, utr_no, req_type, transaction_type, payment_type, status)
                VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING transaction_id
            `;
            await pg.query(insertQuery, [
                uid, amount, orderId, 'deposit', transactionType, "crypto", 'pending'
            ]);

            console.log(jsonResponse.data, "jsonResponse")
            // Return success message to the client
            res.status(200).json({
                message: 'Deposit address created and saved successfully',
                data: jsonResponse.data,
            });
        } else {
            // Handle CCPayment API errors
            res.status(400).send(`Error: ${jsonResponse.msg}`);
        }
    } catch (error) {
        console.error('Error processing deposit:', error.message);
        res.status(500).send('Internal server error');
    }

};

const withdrawPath = "https://ccpayment.com/ccpayment/v2/applyAppWithdrawToNetwork";

exports.createWithdrawal = async (req, res) => {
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
        const cryptoTxn = txn.crypto;
        const address = cryptoTxn?.usdt_wallet_address

        const coinId = 1280; // example: USDT
        const orderId = getRechargeOrderId();
        const chain = cryptoTxn?.usdt_network === "TRC20" ? "TRX" : cryptoTxn?.usdt_network === "MATIC" ? "POLYGON" : "BSC"; // support for different chains

        const argsObj = {
            coinId,
            address,
            orderId,
            chain,
            amount: String(amount),
        };

        const args = JSON.stringify(argsObj);
        const timestamp = Math.floor(Date.now() / 1000);

        let signText = appId + timestamp + args;
        const sign = crypto.createHmac("sha256", appSecret).update(signText).digest("hex");

        const options = {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Appid": appId,
                "Sign": sign,
                "Timestamp": timestamp.toString(),
            },
            timeout: 15000,
        };

        // Make request to CCPayment
        const requestResult = await makeCCPaymentRequest(withdrawPath, args, options);

        const responseData = JSON.parse(requestResult);

        if (responseData.code === 10000) {
            const now = moment();
            console.log({
                message: "Withdrawal request submitted successfully.",
                data: responseData.data,
            })
            //   await connection.query(
            //     `INSERT INTO ccwithdraw
            //       (userid, coinid, price, orderid, chain, withdraw_address, amount, status, created_at, updated_at)
            //       VALUES (?, ?, ?, ?, ?, ?, ?, 'Processing', ?, ?)`,
            //     [
            //       userInfo.id_user,
            //       coinId,
            //       amount,
            //       orderId,
            //       chain,
            //       address,
            //       amount,
            //       now.format("YYYY-MM-DD HH:mm:ss"),
            //       now.format("YYYY-MM-DD HH:mm:ss"),
            //     ]
            //   );

            await pg.query(
                `UPDATE payment_transactions
         SET utr_no = $1,
             status = 'pending',
             is_gateway_withdrawal = true
         WHERE transaction_id = $2`,
                [orderId, transactionId]
            );

            return res.status(200).json({
                message: "Withdrawal request submitted successfully.",
                data: responseData.data,
            });
        } else {
            return res.status(400).json({ message: responseData.msg || "Withdrawal failed" });
        }

    } catch (error) {
        console.error("Withdrawal Error:", error);
        return res.status(500).send("Internal Server Error");
    }
};

// Helper for request
const makeCCPaymentRequest = (path, args, options, retryCount = 3) => {
    return new Promise((resolve, reject) => {
        const req = https.request(path, options, (res) => {
            let respData = "";
            res.on("data", chunk => respData += chunk);
            res.on("end", () => resolve(respData));
        });

        req.on("error", (err) => {
            if (err.code === "ETIMEDOUT" && retryCount > 0) {
                setTimeout(() => {
                    resolve(makeCCPaymentRequest(path, args, options, retryCount - 1));
                }, 200);
            } else {
                reject(err);
            }
        });

        req.write(args);
        req.end();
    });
};


function verifySignature(content, signature, app_id, app_secret, timestamp) {
    const signText = `${app_id}${timestamp}${content}`;
    const serverSign = crypto.createHmac('sha256', app_secret).update(signText).digest('hex');

    console.log(serverSign);
    console.log(signature);
    return serverSign === signature;
}


const getOrderInfo = async (orderId) => {
    // Check if orderId is provided
    if (!orderId) {
        throw new Error('orderId is required');
    }

    const args = JSON.stringify({ "orderId": orderId });
    const timestamp = Math.floor(Date.now() / 1000);
    const signText = appId + timestamp + args;

    // Generate the sign using HMAC SHA-256
    const sign = crypto
        .createHmac('sha256', appSecret)
        .update(signText)
        .digest('hex');

    try {
        const response = await axios({
            method: 'POST',
            url: 'https://ccpayment.com/ccpayment/v2/getAppOrderInfo',
            headers: {
                'Content-Type': 'application/json',
                'Appid': appId,
                'Sign': sign,
                'Timestamp': timestamp.toString(),
            },
            data: args
        });

        // Return the parsed response data
        return response.data;
    } catch (error) {
        console.error('Error fetching order info:', error.message);
        throw new Error('Failed to fetch order info');
    }
};

const getUSDTtoINR = async () => {
    try {
        // Fetch the current price of USDT to BDT/INR from CoinGecko
        const response = await axios.get('https://api.coingecko.com/api/v3/simple/price?ids=tether&vs_currencies=bdt,inr');
        const priceInBDT = response.data?.tether?.bdt || response.data?.tether?.inr || 120;

        console.log("USDT price in BDT:", priceInBDT);
        return priceInBDT;
    } catch (error) {
        console.error('Error fetching USDT to BDT price:', error.message);
        return 120; // Safe fallback rate
    }
};

exports.ccpaymentNotify = async (req, res) => {
    console.log("first");
    const timestamp = req.header('Timestamp');
    const sign = req.header('Sign');
    const content = Object.keys(req.body).length === 0 ? "" : JSON.stringify(req.body);
    console.log(req.body);
    console.log("content", content);

    // Verify the signature
    if (verifySignature(content, sign, appId, appSecret, timestamp)) {
        const { type, msg } = req.body;
        console.log(type, msg, "type, msg");
        console.log("first1");

        if (type === 'ApiDeposit') {
            const { recordId, orderId, coinId, coinSymbol, status } = msg;

            try {
                console.log("first2");

                // Fetch the userId from the `payment_transactions` table
                const depositQuery = 'SELECT uid FROM payment_transactions WHERE utr_no = $1 LIMIT 1';
                const depositResult = await pg.query(depositQuery, [orderId]);

                if (depositResult.rows.length > 0) {
                    const userId = depositResult.rows[0].uid;
                    console.log("first3");

                    // Fetch user details
                    const userQuery = 'SELECT * FROM users WHERE id = $1';
                    const userResult = await pg.query(userQuery, [userId]);

                    if (userResult.rows.length === 0) {
                        console.log("first4");
                        return res.status(404).json({
                            errorCode: 4,
                            message: 'Token expired or invalid',
                        });
                    }

                    const user = userResult.rows[0];

                    // Fetch order details
                    const orderInfo = await getOrderInfo(orderId);
                    console.log("first5");

                    if (orderInfo?.data?.paidList?.length > 0) {
                        const payments = orderInfo.data.paidList;
                        console.log("first6");

                        // Process each payment
                        for (const payment of payments) {
                            if (payment.status === 'Success') {
                                console.log("first7");
                                const amount = parseFloat(payment.amount);

                                console.log("first8");
                                const currentUsdtPrice = await getUSDTtoINR();
                                if (currentUsdtPrice === null) {
                                    return res.status(500).json({
                                        errorCode: 5,
                                        message: 'Unable to fetch current USDT to INR price',
                                    });
                                }

                                console.log(currentUsdtPrice, "currentUsdtPrice");
                                console.log("first10");

                                const amountInUsdt = Number(amount);
                                const depositAmountInUsdtToInr = amountInUsdt * currentUsdtPrice;

                                // Update deposit status
                                const updateDepositQuery = 'UPDATE payment_transactions SET status = $1, current_usdt_price = $2 WHERE utr_no = $3';
                                await pg.query(updateDepositQuery, ['Approved', currentUsdtPrice, orderId]);

                                // Update user wallet
                                await updateUserWallet("inr", user.id, depositAmountInUsdtToInr);

                            } else if (payment.status === 'Processing') {
                                console.log("first11");
                                console.log("Processing");
                                console.log(`Payment processing for order ${orderId}`);

                                const updateDepositQuery = 'UPDATE payment_transactions SET status = $1, current_usdt_price = $2 WHERE utr_no = $3';
                                await pg.query(updateDepositQuery, ['pending', currentUsdtPrice, orderId]);

                            } else if (payment.status === 'Failed') {
                                console.log("first12");
                                console.log("failed");
                                console.log(`Payment failed for order ${orderId}`);

                                const updateDepositQuery = 'UPDATE payment_transactions SET status = $1, current_usdt_price = $2 WHERE utr_no = $3';
                                await pg.query(updateDepositQuery, ['Rejected', currentUsdtPrice, orderId]);

                            } else {
                                console.log("first13");
                                console.log(`Unhandled payment status: ${payment.status}`);
                            }
                        }
                    } else {
                        console.log("first14");
                        console.log('No payments found for this order');
                    }
                } else {
                    console.log("first15");
                    console.log(`No matching deposit found for order ID: ${orderId}`);
                }

                res.status(200).send('success');
            } catch (error) {
                console.log("first16");
                console.error('Error handling notification:', error.message);
                res.status(500).send('Internal server error');
            }
        } else {
            console.log("first17");
            res.status(200).json({ msg: 'success' });
        }
    } else {
        console.log("first18");
        res.status(401).send('Invalid signature');
    }
};

exports.ccpaymentNotifyWithdraw = async (req, res) => {
    console.log("Received payment notification");
    try {

        console.log("first");
        const timestamp = req.header('Timestamp');
        const sign = req.header('Sign');
        const content = Object.keys(req.body).length === 0 ? "" : JSON.stringify(req.body);
        console.log(req.body);
        console.log("content", content);

        // Verify the signature
        if (verifySignature(content, sign, appId, appSecret, timestamp)) {
            const { type, msg } = req.body;
            console.log(type, msg, "type, msg");
            console.log("first1");

            if (type === 'ApiWithdrawal') {
                const { recordId, orderId, coinId, coinSymbol, status } = msg;

                try {
                    console.log("first2");

                    // Fetch the userId from the `payment_transactions` table
                    const depositQuery = 'SELECT uid FROM payment_transactions WHERE utr_no = $1 LIMIT 1';
                    const depositResult = await pg.query(depositQuery, [orderId]);

                    if (depositResult.rows.length > 0) {
                        const userId = depositResult.rows[0].uid;
                        console.log("first3");

                        // Fetch user details
                        const userQuery = 'SELECT * FROM users WHERE id = $1';
                        const userResult = await pg.query(userQuery, [userId]);

                        if (userResult.rows.length === 0) {
                            console.log("first4");
                            return res.status(404).json({
                                errorCode: 4,
                                message: 'Token expired or invalid',
                            });
                        }

                        const user = userResult.rows[0];

                        console.log("first5");
                        let payment = msg
                        if (payment.status === "Success") {
                            if (payment.status === 'Success') {
                                console.log("first7");
                                const amount = parseFloat(payment.amount);

                                console.log("first8");
                                const currentUsdtPrice = await getUSDTtoINR();
                                if (currentUsdtPrice === null) {
                                    return res.status(500).json({
                                        errorCode: 5,
                                        message: 'Unable to fetch current USDT to INR price',
                                    });
                                }

                                console.log(currentUsdtPrice, "currentUsdtPrice");
                                console.log("first10");

                                const amountInUsdt = Number(amount);
                                const depositAmountInUsdtToInr = amountInUsdt * currentUsdtPrice;

                                // Update deposit status
                                const updateDepositQuery = 'UPDATE payment_transactions SET status = $1, currentUsdtPrice = $2 WHERE utr_no = $3';
                                await pg.query(updateDepositQuery, ['accepted', currentUsdtPrice, orderId]);

                                // Update user wallet
                                // await updateUserWallet("inr", user.id, depositAmountInUsdtToInr);

                            } else if (payment.status === 'Processing') {
                                console.log("first11");
                                console.log("Processing");
                                console.log(`Payment processing for order ${orderId}`);

                                const updateDepositQuery = 'UPDATE payment_transactions SET status = $1, currentUsdtPrice = $2 WHERE utr_no = $3';
                                await pg.query(updateDepositQuery, ['pending', currentUsdtPrice, orderId]);

                            } else if (payment.status === 'Failed') {
                                console.log("first12");
                                console.log("failed");
                                console.log(`Payment failed for order ${orderId}`);

                                const updateDepositQuery = 'UPDATE payment_transactions SET status = $1, currentUsdtPrice = $2 WHERE utr_no = $3';
                                await pg.query(updateDepositQuery, ['rejected', currentUsdtPrice, orderId]);

                            } else {
                                console.log("first13");
                                console.log(`Unhandled payment status: ${payment.status}`);
                            }
                        } else {
                            console.log("first14");
                            console.log('No payments found for this order');
                        }
                    } else {
                        console.log("first15");
                        console.log(`No matching deposit found for order ID: ${orderId}`);
                    }

                    res.status(200).send('success');
                } catch (error) {
                    console.log("first16");
                    console.error('Error handling notification:', error.message);
                    res.status(500).send('Internal server error');
                }
            } else {
                console.log("first17");
                res.status(200).json({ msg: 'success' });
            }
        } else {
            console.log("first18");
            res.status(401).send('Invalid signature');
        }

    } catch (error) {
        console.error('Error handling payment notification:', error.message);
        res.status(500).send('Internal server error');
    }
};




const updateUserWallet = async (currency, userId, amount) => {
    try {


        if (!userId || !currency || amount == null) {
            return res.status(400).json({ status: false, message: 'User ID, currency, and amount are required' });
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


// const ccpaymentNotify = async (req, res) => {
//     console.log("first");
//     const timestamp = req.header('Timestamp');
//     const sign = req.header('Sign');
//     const content = Object.keys(req.body).length === 0 ? "" : JSON.stringify(req.body);
//     console.log(req.body);
//     console.log("content", content)
//     // Verify the signature
//     let type = 'ApiDeposit'
//     if (type) {
//         if (type === 'ApiDeposit') {
//             const { recordId, orderId, coinId, coinSymbol, status } = req.body;

//             try {
//                 // Fetch the userId from the `ccdeposit` table
//                 console.log("first2");
//                 const depositQuery = 'SELECT userid FROM ccdeposit WHERE orderid = ? LIMIT 1';
//                 const [depositResult] = await pg.query(depositQuery, [orderId]);

//                 if (depositResult.length > 0) {
//                     const userId = depositResult[0].userid;
//                     console.log("first3");
//                     const [userRows] = await pg.query('SELECT * FROM users WHERE id_user = ?', [userId]);

//                     if (!userRows.length) {
//                         console.log("first4");
//                         return res.status(404).json({
//                             errorCode: 4,
//                             message: 'Token expired or invalid',
//                         });
//                     }

//                     const user = userRows[0];

//                     let payment = {
//                         status: "Success",
//                         amount: 100
//                     }

//                     if (payment.status === 'Success') {
//                         console.log("first7");
//                         const amount = parseFloat(payment.amount);
//                         // const coinSymbolLower = coinSymbol.toLowerCase(); // Ensure proper column case
//                         // // Update user's credits
//                         // const updateUserWallet = `
//                         //     UPDATE users
//                         //     SET ${coinSymbolLower} = ${coinSymbolLower} + ?
//                         //     WHERE uid = ?
//                         // `;
//                         // await pg.query(updateCreditsQuery, [amount, userId]);
//                         console.log(amount, "amount")

//                         console.log("first8");
//                         const currentUsdtPrice = await getUSDTtoINR();
//                         if (currentUsdtPrice === null) {
//                             return res.status(500).json({
//                                 errorCode: 5,
//                                 message: 'Unable to fetch current USDT to INR price',
//                             });
//                             console.log("first9");
//                         }

//                         console.log(currentUsdtPrice, "currentUsdtPrice");
//                         console.log("first10");
//                         const oldUserBalance = Number(user.money);
//                         const amountInUsdt = Number(amount);
//                         const updatedBalance = oldUserBalance + (amountInUsdt * currentUsdtPrice)
//                         console.log(updatedBalance, "updatedBalance")
//                         const depositAmountInUsdtToInr = (amountInUsdt * currentUsdtPrice)

//                         const oldActualDepositUserBalance = Number(user.actual_total_deposit_amount);
//                         const updatedBalance2 = oldActualDepositUserBalance + (amountInUsdt * currentUsdtPrice)

//                         // await pg.query('UPDATE users SET money = ?,actual_total_deposit_amount = ? WHERE id_user = ?', [updatedBalance,updatedBalance2, userId]);

//                         // console.log(`Updated ${coinSymbolLower} for user ${userId} by ${amount}`);
//                         console.log("added money in account")
//                         // Update deposit status
//                         console.log(orderId, "orderId")
//                         const updateDepositQuery = 'UPDATE ccdeposit SET status = ?,currentUsdtPrice = ? WHERE orderid = ?';
//                         await pg.query(updateDepositQuery, ['Success',currentUsdtPrice, orderId]);

//                         const [ccdeposit] = await pg.query(
//                             `SELECT * FROM ccdeposit WHERE status = "Success" AND userid = ?`,
//                             [user.id_user]
//                           );

//                           let rechargeLength = ccdeposit.length; // Correct way to get array length
//                           console.log("rechargeLength", rechargeLength)

//                         addUserAccountBalance({
//                             money: depositAmountInUsdtToInr,
//                             phone: user.phone,
//                             invite: user.invite,
//                             rechargeLength: rechargeLength
//                         })

//                     } else if (payment.status === 'Processing') {
//                         console.log("first11");
//                         console.log("Processing")
//                         console.log(`Payment processing for order ${orderId}`);
//                         const updateDepositQuery = 'UPDATE ccdeposit SET status = ?,currentUsdtPrice = ?  WHERE orderid = ?';
//                         await pg.query(updateDepositQuery, ['Processing',currentUsdtPrice, orderId]);
//                     } else if (payment.status === 'Failed') {
//                         console.log("first12");
//                         console.log("failed")
//                         console.log(`Payment failed for order ${orderId}`);
//                         const updateDepositQuery = 'UPDATE ccdeposit SET status = ?,currentUsdtPrice = ?  WHERE orderid = ?';
//                         await pg.query(updateDepositQuery, ['Failed',currentUsdtPrice, orderId]);
//                     } else {
//                         console.log("first13");
//                         console.log(`Unhandled payment status: ${payment.status}`);
//                     }
//                 } else {
//                     console.log("first15");
//                     console.log(`No matching deposit found for order ID: ${orderId}`);
//                 }

//                 res.status(200).send('success');
//             } catch (error) {
//                 console.log("first16");
//                 console.error('Error handling notification:', error.message);
//                 res.status(500).send('Internal server error');
//             }
//         } else {
//             console.log("first17");
//             res.status(200).json({msg: 'success'});
//         }
//     } else {
//         console.log("first18");
//         res.status(401).send('Invalid signature');
//     }
// };
