const pg = require("./General/Model");
const { findGameByUID } = require("./helpers/Game");
const { processValidReferral } = require("./processValidReferral");

const getGameLaunchUrl = async (req, res) => {
  try {
    const uid = req.user.id;
    const {
      gameName,
      game_uid,
      currency_code = process.env.CURRENCY_CODE,
      language = "en",
      platform = 1
    } = req.body;

    if (!game_uid) {
      return res.status(404).json({
        status: false,
        message: 'game_uid is required',
      });
    }

    const { rows: userRows } = await pg.query('SELECT * FROM users WHERE id = $1', [uid]);
    if (!userRows.length) {
      return res.status(404).json({
        errorCode: 4,
        message: 'Token expired or invalid',
      });
    }

    const phone = userRows[0].phone;
    const id_user = userRows[0].id;

    if (userRows[0]?.is_blocked) {
      return res.status(403).json({
        code: 1,
        msg: `Your account has been blocked. Reason: ${userRows[0]?.block_reason || "Contact support."}`,
      });
    }

    const creditQuery = await pg.query('SELECT inr FROM credits WHERE uid = $1', [uid]);
    const rawCredit = creditQuery.rows.length ? parseFloat(creditQuery.rows[0].inr) : 0;
    const credit_amount = Math.max(0, isNaN(rawCredit) ? 0 : rawCredit);

    // if (credit_amount <= 0) {
    //   return res.status(400).json({
    //     code: 1,
    //     msg: "Insufficient balance to launch game. Please deposit first."
    //   });
    // }

    const response = await fetch(`https://api.gumisoft.in/api/v1/launch`, {
      method: "POST",
      headers: {
        'x-api-key': 'GUMI-a1z4c6d4x99',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        member_account: id_user,
        game_uid,
        credit_amount,
        currency_code,
      }),
      timeout: 10000,
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      return res.status(500).json({
        code: 1,
        msg: "Failed to fetch game URL",
        details: errorData
      });
    }

    const data = await response.json();
    if (!data || typeof data?.data !== 'object') throw new Error("Invalid response from game server");

    res.json({
      code: 0,
      msg: "Success",
      data: data?.data
    });

  } catch (error) {
    console.error("❌ Error:", error);
    res.status(500).json({
      code: 1,
      msg: error.message || "Internal server error"
    });
  }
};

const huidiCallback = async (req, res) => {
  try {

    const decryptedData = req.body
    console.log(decryptedData, "decryptedData")
    const {
      serial_number,
      currency_code,
      game_uid,
      member_account,
      win_amount,
      bet_amount,
      timestamp: bet_timestamp,
      game_round
    } = decryptedData;

    function extractIdUser(account) {
      return account.replace(/^hefb99|^h6d1ed/, '');
    }

    const id_user = extractIdUser(member_account);

    // ✅ Get balance from credits table instead of users table
    const { rows: creditRows } = await pg.query("SELECT inr FROM credits WHERE uid = $1", [id_user]);
    if (!creditRows.length) throw new Error("User credit record not found");

    const currentBalance = Math.max(0, parseFloat(creditRows[0].inr) || 0);
    const winAmt = Math.max(0, parseFloat(win_amount) || 0);
    const betAmt = Math.max(0, parseFloat(bet_amount) || 0);
    // Ensure balance never drops below zero and format as clean float
    const newBalance = Math.max(0, parseFloat((currentBalance + winAmt - betAmt).toFixed(4)));

    // ✅ Update credits table safely
    await pg.query("UPDATE credits SET inr = $1 WHERE uid = $2", [newBalance, id_user]);

    // Bet history logic
    const { rows: existingRows } = await pg.query(
      "SELECT id FROM bet_history WHERE id_user = $1 AND game_round = $2",
      [id_user, game_round]
    );

    if (existingRows.length > 0) {
      await pg.query(
        "UPDATE bet_history SET win_amount = $1 WHERE id_user = $2 AND game_round = $3",
        [winAmt, id_user, game_round]
      );

      await pg.query(
        `UPDATE users SET total_win_amount  = total_win_amount  + $1 WHERE id = $2`,
        [winAmt, id_user]
      );

      await pg.query(
        `UPDATE users 
        SET 
          total_lose_amount = COALESCE(total_lose_amount, 0) - $1
        WHERE id = $2`,
        [betAmt, id_user]
      );


    } else {

      const gameInfo = findGameByUID(game_uid);

      await pg.query(
        `INSERT INTO bet_history (
          id_user, game_uid, game_round, serial_number,
          bet_amount, win_amount, currency_code, bet_timestamp, game_name, game_provider
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id_user,
          game_uid,
          game_round,
          serial_number,
          betAmt,
          winAmt,
          currency_code,
          bet_timestamp,
          gameInfo ? gameInfo.game_name : 'Unknown Game',
          gameInfo ? gameInfo.category_name : 'Unknown Provider'
        ]
      );

      await pg.query(
        `UPDATE users 
        SET 
          total_bet_amount = COALESCE(total_bet_amount, 0) + $1,
          total_lose_amount = COALESCE(total_lose_amount, 0) + $1
        WHERE id = $2`,
        [betAmt, id_user]
      );

      await processValidReferral(id_user);



    }

    console.log("bet_history", req.body)

    res.json({
      code: 0,
      msg: "Success",
      payload: req.body,
    });

  } catch (error) {
    console.error("Callback Error:", error);
    res.status(500).json({
      code: 1,
      msg: error.message || "Failed to process callback"
    });
  }
};


module.exports = {
  getGameLaunchUrl,
  huidiCallback
};

