const pg = require("./General/Model");
const md5 = require("md5");
const axios = require("axios");
const fs = require("fs");
const path = require("path");


const agCode = "MTB000J";
const agToken = "bm9uFyY9kRKiUTW5hli4pZ9eDOQjen2X";
const agSecret = "j5wfmrIeVEBd4Dv0LVsjxeGtNlPGELnk";
const apiEndpoint = "http://82.25.104.116:9099";



const ClubUserAuthentication = async (req, res) => {
    try {
        // Example user and product data (Replace with dynamic values)
        const { user_code, prd } = req.body
        console.log(prd, "prd")
        const userQuery = await pg.query('SELECT * FROM users WHERE id = $1', [user_code]);


        if (!userQuery.rows.length) {
            return res.status(404).json({
                errorCode: 4,
                message: 'User not found or invalid ID',
            });
        }

        const user = userQuery.rows[0];
        const creditQuery = await pg.query('SELECT inr FROM credits WHERE uid = $1', [user_code]);
        const currentBalance = creditQuery.rows.length ? creditQuery.rows[0].inr : 0; // Default to 0 if no credit record

        const body = {
            user: {
                id: Number(user_code),
                name: user.name,
                balance: currentBalance,
                language: "en",
                currency: "INR",
                home_url: process.env.FRONTEND_URL || "https://kunj090.bet",
            },
            prd
        };

        const headers = {
            "Content-Type": "application/json",
        };

        console.log(body, "body")
        console.log(headers)
        // Make the POST request to the authentication endpoint
        const response = await axios.post(
            `${apiEndpoint}/api/webapi/login`,
            body,
            { headers }
        );

        const responseData = response.data;

        const whiteCliff_userId = responseData.user_id


        if (responseData.status === 1) {
            console.log("User authenticated successfully:", responseData);

            await pg.query('UPDATE users SET whiteCliff_userId = $1 WHERE id = $2', [whiteCliff_userId, user_code]);

            return res.status(200).json({
                message: "User authenticated successfully",
                data: responseData, // Return the full response
            });
        } else {
            console.error("Authentication failed:", responseData.error);
            return res.status(400).json({
                message: "Authentication failed",
                error: responseData.error,
            });
        }
    } catch (error) {
        console.error("Error during user authentication:", error.message);
        return res.status(500).json({
            message: "Internal server error",
            error: error.message,
        });
    }
};

const ClubUserBalance = async (req, res) => {
    const { user_id, prd_id, sid } = req.body;
    console.log(req.body, "WbUserBalance")

    const secretKey = req.headers['secret-key'];
    console.log(secretKey, "Received Secret Key");

    try {
        // Find the user in the database using the provided token
        // Find the user in the database using the provided token
        if (secretKey !== agSecret) {
            return res.status(200).json({
                status: 0,
                error: "ACCESS_DENIED",
            });
        }

        console.log("first2")
        const userQuery = await pg.query('SELECT * FROM users WHERE whiteCliff_userId = $1', [user_id]);

        console.log("first")
        if (!userQuery.rows.length) {
            return res.status(200).json({
                status: 0,
                error: "INVALID_USER"
            });
        }
        const user = userQuery.rows[0];
        const real_userId = user.id
        const creditQuery = await pg.query('SELECT inr FROM credits WHERE uid = $1', [real_userId]);

        const currentBalance = creditQuery.rows.length ? creditQuery.rows[0].inr : 0; // Default to 0 if no credit record

        const response = {
            status: 1,
            balance: currentBalance,
        };
        console.log(response, "balanceResopose")
        return res.status(200).json(response);
    }

    catch (error) {
        return res.status(200).json({
            status: 0,
            error: 'UNKNOWN_ERROR',
        });
    }
};

const ClubUserDebit = async (req, res) => {
    const secretKey = req.headers['secret-key'];
    console.log(req.body, "WbUserDebit");
    const { user_id, amount, prd_id, txn_id, round_id, game_id, table_id, debit_time, credit_amount, sid } = req.body;

    console.log(req.body, "WbUserDebit");

    try {
        // Validate the secret key
        if (secretKey !== agSecret) {
            return res.status(200).json({
                status: 0,
                error: "ACCESS_DENIED",
            });
        }

        // Check if user exists
        const userQuery = await pg.query('SELECT * FROM users WHERE whiteCliff_userId = $1', [user_id]);
        if (!userQuery.rows.length) {
            return res.status(200).json({
                status: 0,
                error: "INVALID_USER"
            });
        }

        const user = userQuery.rows[0];
        const real_userId = user.id;

        // Check if txn_id is already processed (to avoid duplicate debits)
        const txnQuery = await pg.query('SELECT * FROM wc_api_transactions WHERE txn_id = $1 AND type = $2', [txn_id, 'debit']);
        if (txnQuery.rows.length) {
            return res.status(200).json({
                status: 0,
                error: 'DUPLICATE_DEBIT',
            });
        }
        // Check user's balance
        const creditQuery = await pg.query('SELECT inr FROM credits WHERE uid = $1', [real_userId]);
        const currentBalance = creditQuery.rows.length ? creditQuery.rows[0].inr : 0;

        if (currentBalance < amount) {
            console.log("first55")
            return res.status(200).json({
                status: 0,
                error: 'INSUFFICIENT_FUNDS',
            });
        }
        let newBalance;
        // Deduct amount and update balance safely
        if (credit_amount) {
            newBalance = Math.max(0, currentBalance - amount + credit_amount);
        }
        else {
            newBalance = Math.max(0, currentBalance - amount);
        }
        await pg.query('UPDATE credits SET inr = $1 WHERE uid = $2', [newBalance, real_userId]);
        // Record the transaction
        await pg.query(
            'INSERT INTO wc_api_transactions (txn_id, user_id, amount, type, prd_id, round_id, game_id, table_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())',
            [txn_id, real_userId, amount, 'debit', prd_id, round_id, game_id, table_id]
        );
        return res.status(200).json({
            status: 1,
            balance: newBalance,
        });
        console.log("debit success")
    } catch (error) {
        console.error("Error in WbUserDebit:", error.message);
        return res.status(200).json({
            status: 0,
            error: 'UNKNOWN_ERROR',
        });
    }
};

const ClubUserCredit = async (req, res) => {
    const secretKey = req.headers['secret-key'];
    const { user_id, amount, prd_id, txn_id, round_id, is_cancel, credit_time, game_id, table_id, sid } = req.body;

    console.log(req.body, "WbUserCredit");

    try {
        // Validate the secret key
        if (secretKey !== agSecret) {
            return res.status(200).json({
                status: 0,
                error: "ACCESS_DENIED",
            });
        }

        // Check if user exists
        const userQuery = await pg.query('SELECT * FROM users WHERE whiteCliff_userId = $1', [user_id]);
        if (!userQuery.rows.length) {
            return res.status(200).json({
                status: 0,
                error: "INVALID_USER"
            });
        }

        const user = userQuery.rows[0];
        const real_userId = user.id;


        // Check if txn_id is already processed (to avoid duplicate credits)
        const txnQuery = await pg.query('SELECT * FROM wc_api_transactions WHERE txn_id = $1 AND type = $2', [txn_id, 'credit']);
        const txnQuery2 = await pg.query('SELECT * FROM wc_api_transactions WHERE txn_id = $1 AND type = $2', [txn_id, 'debit']);
        if (txnQuery.rows.length) {
            return res.status(200).json({
                status: 0,
                error: 'DUPLICATE_CREDIT',
            });
        }
        if (!txnQuery2.rows.length) {
            return res.status(200).json({
                status: 0,
                error: 'INVALID_DEBIT',
            });
        }

        // Add amount and update balance
        const creditQuery = await pg.query('SELECT inr FROM credits WHERE uid = $1', [real_userId]);
        const currentBalance = creditQuery.rows.length ? creditQuery.rows[0].inr : 0;

        const newBalance = currentBalance + amount;
        await pg.query('UPDATE credits SET inr = $1 WHERE uid = $2', [newBalance, real_userId]);

        // Record the transaction
        await pg.query(
            'INSERT INTO wc_api_transactions (txn_id, user_id, amount, type, prd_id, round_id, game_id, table_id,is_cancel, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8,$9, NOW())',
            [txn_id, real_userId, amount, 'credit', prd_id, round_id, game_id, table_id, is_cancel]
        );

        return res.status(200).json({
            status: 1,
            balance: newBalance,
        });
    } catch (error) {
        console.error("Error in WbUserCredit:", error.message);
        return res.status(200).json({
            status: 0,
            error: 'UNKNOWN_ERROR',
        });
    }
};

const ClubUserResettle = async (req, res) => {
    // it it for sportbook provider only
    const secretKey = req.headers['secret-key'];
    const { user_id, amount, prd_id, txn_id, resettlement_time, is_cancel } = req.body;

    console.log(req.body, "WbUserResettle");

    try {
        // Validate the secret key
        if (secretKey !== agSecret) {
            return res.status(200).json({
                status: 0,
                error: "ACCESS_DENIED",
            });
        }

        // Check if user exists
        const userQuery = await pg.query('SELECT * FROM users WHERE whiteCliff_userId = $1', [user_id]);
        if (!userQuery.rows.length) {
            return res.status(200).json({
                status: 0,
                error: "INVALID_USER"
            });
        }

        const user = userQuery.rows[0];
        const real_userId = user.id;


        // Check if txn_id is already processed (to avoid duplicate credits)
        const txnQuery = await pg.query('SELECT * FROM wc_api_transactions WHERE txn_id = $1 AND type = $2', [txn_id, 'resettle']);
        const txnQuery2 = await pg.query('SELECT * FROM wc_api_transactions WHERE txn_id = $1 AND type = $2', [txn_id, 'debit']);
        if (txnQuery.rows.length) {
            return res.status(200).json({
                status: 0,
                error: 'INVALID_CREDIT',
            });
        }
        if (!txnQuery2.rows.length) {
            return res.status(200).json({
                status: 0,
                error: 'INVALID_DEBIT',
            });
        }

        // Add amount and update balance
        const creditQuery = await pg.query('SELECT inr FROM credits WHERE uid = $1', [real_userId]);
        const currentBalance = creditQuery.rows.length ? creditQuery.rows[0].inr : 0;

        const newBalance = currentBalance + amount;
        await pg.query('UPDATE credits SET inr = $1 WHERE uid = $2', [newBalance, real_userId]);

        // Record the transaction
        await pg.query(
            'INSERT INTO wc_api_transactions (txn_id, user_id, amount, type, prd_id ,is_cancel,resettlement_time, created_at) VALUES ($1, $2, $3, $4, $5, $6,$7, NOW())',
            [txn_id, real_userId, amount, 'resettle', prd_id, is_cancel, resettlement_time]
        );

        return res.status(200).json({
            status: 1,
            balance: newBalance,
        });
    } catch (error) {
        console.error("Error in WbUserResettle:", error.message);
        return res.status(200).json({
            status: 0,
            error: 'UNKNOWN_ERROR',
        });
    }
};


const ClubUserBonus = async (req, res) => {
    // it it for sportbook provider only
    const secretKey = req.headers['secret-key'];
    const { user_id, type, amount, prd_id, txn_id, game_id, round_id, sid } = req.body;

    console.log(req.body, "WbUserBonus");

    try {
        // Validate the secret key
        if (secretKey !== agSecret) {
            return res.status(200).json({
                status: 0,
                error: "ACCESS_DENIED",
            });
        }
        if (!prd_id) {
            return res.status(200).json({
                status: 0,
                error: "INVALID_PRODUCT",
            });
        }

        // Check if user exists
        const userQuery = await pg.query('SELECT * FROM users WHERE whiteCliff_userId = $1', [user_id]);
        if (!userQuery.rows.length) {
            return res.status(200).json({
                status: 0,
                error: "INVALID_USER"
            });
        }

        const user = userQuery.rows[0];
        const real_userId = user.id;


        // Check if txn_id is already processed (to avoid duplicate credits)
        const txnQuery = await pg.query('SELECT * FROM wc_api_bonus WHERE txn_id = $1', [txn_id]);
        if (txnQuery.rows.length) {
            return res.status(200).json({
                status: 0,
                error: 'DUPLICATE_BONUS',
            });
        }

        // Add amount and update balance
        const creditQuery = await pg.query('SELECT inr FROM credits WHERE uid = $1', [real_userId]);
        const currentBalance = creditQuery.rows.length ? creditQuery.rows[0].inr : 0;

        const newBalance = currentBalance + amount;
        await pg.query('UPDATE credits SET inr = $1 WHERE uid = $2', [newBalance, real_userId]);

        // Record the transaction
        await pg.query(
            'INSERT INTO wc_api_bonus (user_id,type, amount, prd_id, txn_id,game_id,round_id,sid, created_at) VALUES ($1, $2, $3, $4, $5, $6,$7,$8, NOW())',
            [real_userId, type, amount, prd_id, txn_id, game_id, round_id, sid]
        );

        return res.status(200).json({
            status: 1,
            balance: newBalance,
        });
    } catch (error) {
        return res.status(200).json({
            status: 0,
            error: 'UNKNOWN_ERROR',
        });
    }
};



module.exports = {
    ClubUserAuthentication,
    ClubUserBalance,
    ClubUserDebit,
    ClubUserCredit,
    ClubUserResettle,
    ClubUserBonus
};
