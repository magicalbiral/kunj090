const crypto = require("crypto");
const pg = require("./General/Model");
const { processValidReferral } = require("./processValidReferral");

const CURRENCY_CODE = process.env.CURRENCY_CODE || "BDT";
const SESSION_SECRET = process.env.JWT_ACCESS_TOKEN || "kunj090-inhouse-secret";

let tablesInitialized = false;

async function ensureArcadeTables() {
  if (tablesInitialized) return;
  await pg.query(`
    CREATE TABLE IF NOT EXISTS inhouse_rounds (
      round_id TEXT PRIMARY KEY,
      uid BIGINT NOT NULL,
      game_code TEXT NOT NULL,
      game_name TEXT,
      engine_type TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'real',
      bet_amount NUMERIC NOT NULL,
      win_amount NUMERIC DEFAULT 0,
      secret_state JSONB NOT NULL DEFAULT '{}'::jsonb,
      public_state JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  tablesInitialized = true;
}

function getEngineType(gameCode = "", gameName = "", vendorCode = "", category = "") {
  const s = `${gameCode} ${gameName} ${vendorCode} ${category}`.toLowerCase();
  if (/aviator|jetx|spaceman|space-xy|zeppelin|cricketx|balloon|rocket|crash|limbo|fly/.test(s)) return "crash";
  if (/chicken|rabbit|road|tower|stair|goal|penalty/.test(s)) return "road";
  if (/mine|bomb|gem.*mine|minesweeper/.test(s)) return "mines";
  if (/fish|shark|mermaid|ocean|fishing|bombing/.test(s) || vendorCode.toLowerCase().includes("fish")) return "fishing";
  if (/roulette/.test(s)) return "roulette";
  if (/dragon.?tiger|baccarat|blackjack|andar|teen.?patti|poker|sic.?bo|dice|hilo|coin|wheel|plinko/.test(s) || /casino|live/i.test(category)) return "table";
  return "slot";
}

function signGameSession(payload) {
  const data = {
    uid: Number(payload.uid),
    gameCode: String(payload.gameCode || "slot"),
    gameName: String(payload.gameName || payload.gameCode || "Game"),
    vendorCode: String(payload.vendorCode || "kunj090"),
    exp: Math.floor(Date.now() / 1000) + 86400,
  };
  const encoded = Buffer.from(JSON.stringify(data)).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyGameSession(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [encoded, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed.uid || !parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function gameAuthMiddleware(req, res, next) {
  const sessionToken = req.headers["x-game-session"] || req.query.session || req.body?.session;
  const session = verifyGameSession(sessionToken);
  if (!session) {
    return res.status(401).json({ success: false, msg: "Invalid or expired game session." });
  }
  req.gameSession = session;
  next();
}

function secureFloat() {
  return crypto.randomInt(0, 1000000) / 1000000;
}

function hashSeedNumber(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

async function getBalanceRow(client, uid, forUpdate = false) {
  const sql = forUpdate
    ? "SELECT inr FROM credits WHERE uid = $1 FOR UPDATE"
    : "SELECT inr FROM credits WHERE uid = $1";
  const r = await client.query(sql, [uid]);
  if (!r.rows.length) {
    await client.query("INSERT INTO credits (uid, inr) VALUES ($1, 0) ON CONFLICT (uid) DO NOTHING", [uid]);
    return 0;
  }
  return Math.max(0, parseFloat(r.rows[0].inr) || 0);
}

async function settleBetTransaction({ uid, gameCode, gameName, vendorCode, roundId, serialSuffix, betAmount, winAmount, isNewBet }) {
  await pg.query("BEGIN");
  try {
    const currentBal = await getBalanceRow(pg, uid, true);
    let nextBal = currentBal;

    if (isNewBet) {
      if (currentBal < betAmount) {
        await pg.query("ROLLBACK");
        return { ok: false, error: "Insufficient wallet balance. Switch to Fun Practice or deposit funds.", balance: currentBal };
      }
      nextBal = parseFloat((currentBal - betAmount + winAmount).toFixed(2));
      await pg.query("UPDATE credits SET inr = $1 WHERE uid = $2", [nextBal, uid]);
      await pg.query(
        `INSERT INTO bet_history
         (id_user, game_uid, game_round, bet_amount, win_amount, serial_number, currency_code, game_name, game_provider)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          uid,
          gameCode,
          roundId,
          betAmount,
          winAmount,
          `${roundId}-${serialSuffix || "bet"}`,
          CURRENCY_CODE,
          gameName || gameCode,
          vendorCode || "kunj090-arcade",
        ]
      );
      await pg.query(
        `UPDATE users
         SET total_bet_amount = COALESCE(total_bet_amount, 0) + $1,
             total_win_amount = COALESCE(total_win_amount, 0) + $2,
             total_lose_amount = COALESCE(total_lose_amount, 0) + $1 - $2
         WHERE id = $3`,
        [betAmount, winAmount, uid]
      );
    } else if (winAmount > 0) {
      nextBal = parseFloat((currentBal + winAmount).toFixed(2));
      await pg.query("UPDATE credits SET inr = $1 WHERE uid = $2", [nextBal, uid]);
      await pg.query(
        `UPDATE bet_history SET win_amount = COALESCE(win_amount, 0) + $1 WHERE game_round = $2 AND id_user = $3`,
        [winAmount, roundId, uid]
      );
      await pg.query(
        `UPDATE users
         SET total_win_amount = COALESCE(total_win_amount, 0) + $1,
             total_lose_amount = COALESCE(total_lose_amount, 0) - $1
         WHERE id = $2`,
        [winAmount, uid]
      );
    }

    await pg.query("COMMIT");

    if (isNewBet) {
      try {
        await processValidReferral(uid);
      } catch {}
    }

    return { ok: true, balance: nextBal };
  } catch (err) {
    await pg.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

// Compute provably-balanced server Crash multiplier (~96.5% RTP, exponential tail)
function generateCrashPoint() {
  const r = secureFloat();
  if (r < 0.04) return 1.0;
  const raw = 0.965 / (1 - r);
  return Math.min(100, Math.max(1.02, Math.floor(raw * 100) / 100));
}

// Generate 5x3 slot matrix and payline win multiplier
function rollSlotOutcome(gameCode, betAmount) {
  const symbols = [
    { id: "WILD", mult3: 4, mult4: 12, mult5: 35, weight: 6 },
    { id: "SCAT", mult3: 3, mult4: 8, mult5: 20, weight: 7 },
    { id: "KING", mult3: 2.5, mult4: 7, mult5: 18, weight: 10 },
    { id: "GEM", mult3: 1.6, mult4: 4.5, mult5: 12, weight: 15 },
    { id: "GOLD", mult3: 1.2, mult4: 3.2, mult5: 8, weight: 19 },
    { id: "STAR", mult3: 0.75, mult4: 2.0, mult5: 5, weight: 21 },
    { id: "CHIP", mult3: 0.45, mult4: 1.2, mult5: 3, weight: 22 },
  ];
  const totalWeight = symbols.reduce((a, b) => a + b.weight, 0);
  const pickSym = () => {
    let r = secureFloat() * totalWeight;
    for (const s of symbols) {
      r -= s.weight;
      if (r <= 0) return s.id;
    }
    return "CHIP";
  };

  // 5 columns x 3 rows
  const grid = Array.from({ length: 5 }, () => [pickSym(), pickSym(), pickSym()]);

  const lines = [
    [1, 1, 1, 1, 1],
    [0, 0, 0, 0, 0],
    [2, 2, 2, 2, 2],
    [0, 1, 2, 1, 0],
    [2, 1, 0, 1, 2],
  ];

  let totalMult = 0;
  const winningLines = [];
  for (let li = 0; li < lines.length; li++) {
    const rowIdxs = lines[li];
    const lineSyms = rowIdxs.map((r, c) => grid[c][r]);
    const target = lineSyms.find((s) => s !== "WILD" && s !== "SCAT") || lineSyms[0];
    if (target === "SCAT") continue;
    let count = 0;
    for (const sym of lineSyms) {
      if (sym === target || sym === "WILD") count++;
      else break;
    }
    if (count >= 3) {
      const def = symbols.find((x) => x.id === target);
      const mult = count === 5 ? def.mult5 : count === 4 ? def.mult4 : def.mult3;
      totalMult += mult * 0.42;
      winningLines.push({ line: li, count, symbol: target, mult: Number((mult * 0.42).toFixed(2)) });
    }
  }

  let scatters = 0;
  for (let c = 0; c < 5; c++) {
    for (let r = 0; r < 3; r++) {
      if (grid[c][r] === "SCAT") scatters++;
    }
  }
  const freeSpinsAwarded = scatters >= 3 ? (scatters >= 4 ? 10 : 5) : 0;
  if (scatters >= 3) totalMult += scatters === 5 ? 8 : scatters === 4 ? 3 : 1.5;

  const winAmount = parseFloat((betAmount * totalMult).toFixed(2));
  return {
    grid,
    winningLines,
    freeSpinsAwarded,
    multiplier: Number(totalMult.toFixed(2)),
    winAmount,
    seed: hashSeedNumber(gameCode),
  };
}

// Instant Table / Roulette / Dragon Tiger / Baccarat / Dice / Plinko / Fishing resolution
function rollInstantOutcome(engineType, betAmount, choice = {}) {
  if (engineType === "fishing") {
    const targetMult = Math.min(50, Math.max(2, Number(choice.targetMult) || 4));
    // Hit probability gives balanced ~96% RTP per shot
    const hitChance = Math.min(0.68, 0.96 / targetMult);
    const hit = secureFloat() < hitChance;
    const winAmount = hit ? parseFloat((betAmount * targetMult).toFixed(2)) : 0;
    return { hit, targetMult, fishId: choice.fishId || null, multiplier: hit ? targetMult : 0, winAmount };
  }

  if (engineType === "roulette") {
    const num = crypto.randomInt(0, 37);
    const redNums = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);
    const color = num === 0 ? "green" : redNums.has(num) ? "red" : "black";
    const pick = String(choice.pick || "red").toLowerCase();
    let mult = 0;
    if (pick === "red" && color === "red") mult = 1.94;
    else if (pick === "black" && color === "black") mult = 1.94;
    else if (pick === "green" && num === 0) mult = 35;
    else if (pick === "even" && num !== 0 && num % 2 === 0) mult = 1.94;
    else if (pick === "odd" && num % 2 === 1) mult = 1.94;
    else if (Number(pick) === num && pick !== "") mult = 35;
    const winAmount = parseFloat((betAmount * mult).toFixed(2));
    return { number: num, color, pick, multiplier: mult, winAmount };
  }

  // Dragon Tiger / Baccarat / Card Duel
  const ranks = ["2","3","4","5","6","7","8","9","10","J","Q","K","A"];
  const suits = ["♠","♥","♦","♣"];
  const leftVal = crypto.randomInt(1, 14);
  const rightVal = crypto.randomInt(1, 14);
  const leftCard = `${ranks[leftVal - 1]}${suits[crypto.randomInt(0, 4)]}`;
  const rightCard = `${ranks[rightVal - 1]}${suits[crypto.randomInt(0, 4)]}`;
  const winner = leftVal > rightVal ? "left" : rightVal > leftVal ? "right" : "tie";
  const pick = String(choice.pick || "left").toLowerCase();
  let mult = 0;
  if (pick === winner) mult = winner === "tie" ? 8 : 1.95;
  else if (winner === "tie" && (pick === "left" || pick === "right")) mult = 0.5;
  const winAmount = parseFloat((betAmount * mult).toFixed(2));
  return { leftCard, rightCard, leftVal, rightVal, winner, pick, multiplier: mult, winAmount };
}

/**
 * GET /inhouse-game/state
 */
const getInHouseState = async (req, res) => {
  try {
    await ensureArcadeTables();
    const { uid, gameCode, gameName, vendorCode } = req.gameSession;
    const balance = await getBalanceRow(pg, uid, false);
    const engineType = getEngineType(gameCode, gameName, vendorCode, req.query.cat || "");
    res.json({
      success: true,
      balance: Number(balance.toFixed(2)),
      currency: CURRENCY_CODE,
      game: { gameCode, gameName, vendorCode, engineType },
    });
  } catch (err) {
    console.error("🔥 [InHouse State Error]:", err.message);
    res.status(500).json({ success: false, msg: "Failed to load game state" });
  }
};

/**
 * POST /inhouse-game/instant (Slot spin, Fishing shot, Roulette spin, Table card duel)
 */
const playInstantRound = async (req, res) => {
  try {
    await ensureArcadeTables();
    const { uid, gameCode, gameName, vendorCode } = req.gameSession;
    const mode = req.body.mode === "fun" ? "fun" : "real";
    const engineType = req.body.engineType || getEngineType(gameCode, gameName, vendorCode, req.body.category || "");
    const betAmount = Number(parseFloat(req.body.betAmount || 10).toFixed(2));

    if (!Number.isFinite(betAmount) || betAmount < 1 || betAmount > 50000) {
      return res.status(400).json({ success: false, msg: "Invalid bet amount (1 - 50,000 BDT)." });
    }

    const roundId = `IH-${uid}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
    const result =
      engineType === "slot"
        ? rollSlotOutcome(gameCode, betAmount)
        : rollInstantOutcome(engineType, betAmount, req.body.choice || {});

    if (mode === "real") {
      const settled = await settleBetTransaction({
        uid,
        gameCode,
        gameName,
        vendorCode,
        roundId,
        serialSuffix: "inst",
        betAmount,
        winAmount: result.winAmount,
        isNewBet: true,
      });
      if (!settled.ok) {
        return res.status(400).json({ success: false, msg: settled.error, balance: settled.balance });
      }
      return res.json({ success: true, mode, roundId, betAmount, ...result, balance: settled.balance });
    }

    return res.json({ success: true, mode: "fun", roundId, betAmount, ...result });
  } catch (err) {
    console.error("🔥 [InHouse Instant Error]:", err.message);
    res.status(500).json({ success: false, msg: "Game round error." });
  }
};

/**
 * POST /inhouse-game/round/start (Crash, Mines, Road Stepper)
 */
const startMultiStepRound = async (req, res) => {
  try {
    await ensureArcadeTables();
    const { uid, gameCode, gameName, vendorCode } = req.gameSession;
    const mode = req.body.mode === "fun" ? "fun" : "real";
    const engineType = req.body.engineType || getEngineType(gameCode, gameName, vendorCode, req.body.category || "");
    const betAmount = Number(parseFloat(req.body.betAmount || 10).toFixed(2));

    if (!Number.isFinite(betAmount) || betAmount < 1 || betAmount > 50000) {
      return res.status(400).json({ success: false, msg: "Invalid bet amount (1 - 50,000 BDT)." });
    }

    const roundId = `IHR-${uid}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
    let secretState = {};
    let publicState = { step: 0, multiplier: 1.0 };

    if (engineType === "crash") {
      const crashPoint = generateCrashPoint();
      secretState = { crashPoint, startedAt: Date.now() };
      publicState = { startedAt: secretState.startedAt };
    } else if (engineType === "mines") {
      const minesCount = Math.min(20, Math.max(1, parseInt(req.body.minesCount || 5, 10)));
      const indices = Array.from({ length: 25 }, (_, i) => i);
      for (let i = indices.length - 1; i > 0; i--) {
        const j = crypto.randomInt(0, i + 1);
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
      const mines = indices.slice(0, minesCount);
      secretState = { mines, minesCount, revealed: [] };
      publicState = { minesCount, revealed: [], multiplier: 1.0 };
    } else if (engineType === "road") {
      const risk = ["easy", "medium", "hard"].includes(req.body.risk) ? req.body.risk : "medium";
      const totalLanes = 7;
      // Probability per lane cleanly weighted for balanced ~96% RTP
      const trapCount = risk === "hard" ? 2 : 1;
      const cols = risk === "hard" ? 4 : risk === "medium" ? 4 : 5;
      const laneTraps = Array.from({ length: totalLanes }, () => {
        const cIdxs = Array.from({ length: cols }, (_, i) => i);
        for (let i = cIdxs.length - 1; i > 0; i--) {
          const j = crypto.randomInt(0, i + 1);
          [cIdxs[i], cIdxs[j]] = [cIdxs[j], cIdxs[i]];
        }
        return cIdxs.slice(0, trapCount);
      });
      secretState = { laneTraps, risk, cols, step: 0 };
      publicState = { risk, cols, totalLanes, step: 0, multiplier: 1.0 };
    }

    let balance = null;
    if (mode === "real") {
      const settled = await settleBetTransaction({
        uid,
        gameCode,
        gameName,
        vendorCode,
        roundId,
        serialSuffix: "start",
        betAmount,
        winAmount: 0,
        isNewBet: true,
      });
      if (!settled.ok) {
        return res.status(400).json({ success: false, msg: settled.error, balance: settled.balance });
      }
      balance = settled.balance;
    }

    await pg.query(
      `INSERT INTO inhouse_rounds (round_id, uid, game_code, game_name, engine_type, mode, bet_amount, secret_state, public_state, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active')`,
      [roundId, uid, gameCode, gameName, engineType, mode, betAmount, JSON.stringify(secretState), JSON.stringify(publicState)]
    );

    res.json({ success: true, roundId, mode, betAmount, balance, ...publicState });
  } catch (err) {
    console.error("🔥 [InHouse Round Start Error]:", err.message);
    res.status(500).json({ success: false, msg: "Failed to start game round." });
  }
};

/**
 * POST /inhouse-game/round/step (Mines tile reveal or Road advance lane)
 */
const stepMultiStepRound = async (req, res) => {
  try {
    await ensureArcadeTables();
    const { uid } = req.gameSession;
    const { roundId } = req.body;
    const rRes = await pg.query("SELECT * FROM inhouse_rounds WHERE round_id = $1 AND uid = $2", [roundId, uid]);
    const round = rRes.rows[0];
    if (!round || round.status !== "active") {
      return res.status(400).json({ success: false, msg: "Round is not active." });
    }

    const secret = round.secret_state || {};
    const pub = round.public_state || {};

    if (round.engine_type === "mines") {
      const tile = parseInt(req.body.tile, 10);
      if (!Number.isInteger(tile) || tile < 0 || tile > 24) {
        return res.status(400).json({ success: false, msg: "Invalid tile." });
      }
      if ((secret.revealed || []).includes(tile)) {
        return res.json({ success: true, busted: false, ...pub });
      }
      if ((secret.mines || []).includes(tile)) {
        await pg.query("UPDATE inhouse_rounds SET status = 'busted', updated_at = NOW() WHERE round_id = $1", [roundId]);
        return res.json({
          success: true,
          busted: true,
          hitTile: tile,
          mines: secret.mines,
          multiplier: 0,
          winAmount: 0,
        });
      }

      secret.revealed = [...(secret.revealed || []), tile];
      const safeTotal = 25 - (secret.minesCount || 5);
      // Fair cumulative odds * 0.96
      let mult = 0.96;
      for (let k = 0; k < secret.revealed.length; k++) {
        mult *= (25 - k) / (safeTotal - k);
      }
      pub.revealed = secret.revealed;
      pub.multiplier = Math.max(1.01, Number(mult.toFixed(2)));
      await pg.query(
        "UPDATE inhouse_rounds SET secret_state = $1, public_state = $2, updated_at = NOW() WHERE round_id = $3",
        [JSON.stringify(secret), JSON.stringify(pub), roundId]
      );
      return res.json({ success: true, busted: false, ...pub });
    }

    if (round.engine_type === "road") {
      const lane = parseInt(req.body.lane, 10);
      const col = parseInt(req.body.col ?? 0, 10);
      const step = (secret.step || 0);
      if (lane !== step) {
        return res.status(400).json({ success: false, msg: "Step out of order." });
      }
      const traps = (secret.laneTraps || [])[step] || [];
      if (traps.includes(col)) {
        await pg.query("UPDATE inhouse_rounds SET status = 'busted', updated_at = NOW() WHERE round_id = $1", [roundId]);
        return res.json({
          success: true,
          busted: true,
          step,
          traps,
          laneTraps: secret.laneTraps,
          multiplier: 0,
          winAmount: 0,
        });
      }
      secret.step = step + 1;
      const cols = secret.cols || 4;
      const safeRatio = cols / (cols - traps.length);
      const mult = Number((0.96 * Math.pow(safeRatio, secret.step)).toFixed(2));
      pub.step = secret.step;
      pub.multiplier = mult;
      pub.lastTraps = traps;

      await pg.query(
        "UPDATE inhouse_rounds SET secret_state = $1, public_state = $2, updated_at = NOW() WHERE round_id = $3",
        [JSON.stringify(secret), JSON.stringify(pub), roundId]
      );
      return res.json({ success: true, busted: false, ...pub, autoWon: secret.step >= (secret.laneTraps || []).length });
    }

    res.status(400).json({ success: false, msg: "Unsupported round step type." });
  } catch (err) {
    console.error("🔥 [InHouse Step Error]:", err.message);
    res.status(500).json({ success: false, msg: "Step failed." });
  }
};

/**
 * POST /inhouse-game/round/tick (Poll active Crash flight safely without leaking crashPoint before crash)
 */
const tickCrashRound = async (req, res) => {
  try {
    await ensureArcadeTables();
    const { uid } = req.gameSession;
    const { roundId } = req.body;
    const rRes = await pg.query("SELECT * FROM inhouse_rounds WHERE round_id = $1 AND uid = $2", [roundId, uid]);
    const round = rRes.rows[0];
    if (!round) return res.status(404).json({ success: false, msg: "Round not found." });
    const secret = round.secret_state || {};
    if (round.status !== "active") {
      return res.json({ success: true, crashed: round.status === "crashed", crashPoint: secret.crashPoint, status: round.status });
    }
    const elapsedSec = Math.max(0, (Date.now() - Number(secret.startedAt || Date.now())) / 1000);
    const serverMult = Number(Math.pow(Math.E, 0.068 * elapsedSec).toFixed(2));
    if (serverMult >= Number(secret.crashPoint)) {
      await pg.query("UPDATE inhouse_rounds SET status = 'crashed', updated_at = NOW() WHERE round_id = $1 AND status = 'active'", [roundId]);
      return res.json({ success: true, crashed: true, crashPoint: secret.crashPoint, serverMultiplier: secret.crashPoint });
    }
    return res.json({ success: true, crashed: false, serverMultiplier: serverMult });
  } catch (err) {
    console.error("🔥 [InHouse Tick Error]:", err.message);
    res.status(500).json({ success: false, msg: "Tick failed." });
  }
};

/**
 * POST /inhouse-game/round/cashout (Settle active Crash, Mines, or Road round)
 */
const cashoutMultiStepRound = async (req, res) => {
  try {
    await ensureArcadeTables();
    const { uid, gameCode, gameName, vendorCode } = req.gameSession;
    const { roundId } = req.body;
    const rRes = await pg.query("SELECT * FROM inhouse_rounds WHERE round_id = $1 AND uid = $2", [roundId, uid]);
    const round = rRes.rows[0];
    if (!round || round.status !== "active") {
      return res.status(400).json({ success: false, msg: "Round already finished or invalid." });
    }

    const secret = round.secret_state || {};
    const pub = round.public_state || {};
    let finalMult = 0;
    let extraReveal = {};

    if (round.engine_type === "crash") {
      const elapsedSec = Math.max(0, (Date.now() - Number(secret.startedAt || Date.now())) / 1000);
      const clientRequested = Number(req.body.clientMultiplier || 1.0);
      const serverMax = Number(Math.pow(Math.E, 0.068 * elapsedSec).toFixed(2));
      const mult = Math.min(clientRequested, serverMax + 0.15);
      if (mult >= Number(secret.crashPoint)) {
        await pg.query("UPDATE inhouse_rounds SET status = 'crashed', updated_at = NOW() WHERE round_id = $1 AND status = 'active'", [roundId]);
        return res.json({
          success: true,
          crashed: true,
          crashPoint: secret.crashPoint,
          multiplier: 0,
          winAmount: 0,
        });
      }
      finalMult = Math.max(1.01, Number(mult.toFixed(2)));
      extraReveal = { crashPoint: secret.crashPoint };
    } else {
      finalMult = Number(pub.multiplier || 1.0);
      if (finalMult <= 1.0) {
        return res.status(400).json({ success: false, msg: "Complete at least 1 step before cashing out." });
      }
      extraReveal = { mines: secret.mines, laneTraps: secret.laneTraps };
    }

    const betAmount = Number(round.bet_amount);
    const winAmount = parseFloat((betAmount * finalMult).toFixed(2));

    const claimRes = await pg.query(
      "UPDATE inhouse_rounds SET status = 'cashed_out', win_amount = $1, updated_at = NOW() WHERE round_id = $2 AND status = 'active' RETURNING round_id",
      [winAmount, roundId]
    );
    if (!claimRes.rows.length) {
      return res.status(400).json({ success: false, msg: "Round already settled." });
    }

    let balance = null;
    if (round.mode === "real") {
      const settled = await settleBetTransaction({
        uid,
        gameCode,
        gameName,
        vendorCode,
        roundId,
        serialSuffix: "win",
        betAmount,
        winAmount,
        isNewBet: false,
      });
      balance = settled.balance;
    }

    res.json({
      success: true,
      crashed: false,
      multiplier: finalMult,
      winAmount,
      balance,
      ...extraReveal,
    });
  } catch (err) {
    console.error("🔥 [InHouse Cashout Error]:", err.message);
    res.status(500).json({ success: false, msg: "Cashout failed." });
  }
};

module.exports = {
  signGameSession,
  verifyGameSession,
  gameAuthMiddleware,
  getEngineType,
  getInHouseState,
  playInstantRound,
  startMultiStepRound,
  stepMultiStepRound,
  tickCrashRound,
  cashoutMultiStepRound,
};
