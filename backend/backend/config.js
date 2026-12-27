const developer = true;

//DEVELOPER
let port = process.env.PORT || 3095;
// let postgresDB = "postgres://harsh:Harsh@123@82.112.226.190:5432/games_testing_db";
let postgresDB = process.env.DATABASE_URL || "postgres://harsh:Harsh%40123@85.121.176.58:5432/gutti009"
let mongoDB = "mongodb://localhost:27017";
let secretRecaptcha = "6LcErBMaAAAAAJS898DFbHYmnRq7OJQJJTlOCjEI";
let apiURL = process.env.APP_BASE_URL || "https://api.kunj090.bet";
let avatarUrl = apiURL + "/uploads/";
let house = 0; // HoseEdge
//aman

//PRODUCTION
// if (!developer) {
//   apiURL = "https://";
//   postgresDB = "postgres://postgres:postgres@85.121.176.58:5432/postgres";
//   mongoDB = "mongodb://localhost:27017";
// }

// Bots Limit Playing
const BotsLimit = 80;

// Default Aff Amount
const aff_amount = "200.00";

// Gmail for password recovery
const gmail = "support@winstreak.games";
const pass = "winstreak@123";

// Coin Market API Token
const coinMarketApi = "19110ac6-5a75-461f-8d90-0e12a591a7b4";

const NowPaymentApi = "FBDJW4Q-4CT4C6E-JPXQQNA-676T4BA";

const btcAddress = "bc1qdgtmetrn3ymwqp7d0mlxrkftwk4pne79lqj9lj";
const ethAddress = "0xe195dd2b534281bf4d67bf4fa9e873260d6a6efe";
const ltcAddress = "ltc1qq2e0lp0x6nmua5m4mt9pxzwme90qnl9fwjvx5z";
const trxAddress = "TD4uSraaU8wsjV2tf4krzoZWFEAaE1ecEH";
const bchAddress = "qp0wc5vzm933wmpz5xkcueee2sf3eyywv5h2mdk7l7";
const bAddress = "0xe195dd2b534281bf4d67bf4fa9e873260d6a6efe";
const upi = "bskenterprises.service@okhdfcbank";

// //from binane wallet
const bscAddress = "0xe195dd2b534281bf4d67bf4fa9e873260d6a6efe";

// const coinMarketApi = "19110ac6-5a75-461f-8d90-0e12a591a7b4";

// const NowPaymentApi = "FBDJW4Q-4CT4C6E-JPXQQNA-676T4BA";

// const btcAddress = "bc1qvw9ze6e7f27dstmvz8wrzuf8wlu4dtd3t8znts";
// const ethAddress = "0x25c8B42a43e45a8e4328480D32c4C002aa3261f5";
// const ltcAddress = "ltc1qmsuy45df37fx2u2vykwtltjrj3e729tn3rq7kp";
// const trxAddress = "TPKVkwiy1FLA3hjrHGR9Dmh53RxbGdbHhp";
// const bchAddress = "qryvdxgarl0g7my59zl9w74hk0zk27zmccz9eskz7j";
// const bAddress = "0x25c8B42a43e45a8e4328480D32c4C002aa3261f5";

// //from binance wallet
// const bscAddress = "0x25c8B42a43e45a8e4328480D32c4C002aa3261f5";

// Default Balance
const BALANCE = {
  btc: "0.00000000",
  eth: "0.00000000",
  usdt: "0.00000000",
  bch: "0.00000000",
  ltc: "0.00000000",
  trx: "0.00000000",
  doge: "0.00000000",
  ada: "0.00000000",
  xrp: "0.00000000",
  bnb: "0.00000000",
  usdp: "0.00000000",
  nexo: "0.00000000",
  mkr: "0.00000000",
  tusd: "0.00000000",
  usdc: "0.00000000",
  busd: "0.00000000",
  inr: "0.00"
};

// Default Wallet
const WALLET = {
  btc: null,
  eth: null,
  ltc: null,
  bch: null,
  usdt: null,
  trx: null,
  nc: null,
  doge: null,
  ada: null,
  xrp: null,
  bnb: null,
  usdp: null,
  nexo: null,
  mkr: null,
  tusd: null,
  usdc: null,
  busd: null,
  inr: null,
};

module.exports = {
  developer: developer,
  dbUrl: postgresDB,
  mgUrl: mongoDB,
  port: port,
  house: house,
  secretRecaptcha: secretRecaptcha,
  API_URL: apiURL,
  AFF_AMOUNT: aff_amount,
  avatarUrl: avatarUrl,
  BotsLimit: BotsLimit,
  BALANCE: BALANCE,
  WALLET: WALLET,

  GMAIL_NAME: gmail,
  GMAIL_PASS: pass,
  COIN_MARKET_API: coinMarketApi,

  NOW_PAYMENT_API: NowPaymentApi,

  BTC_ADDRESS: btcAddress,
  upi_address: upi,
  ETH_ADDRESS: ethAddress,
  LTC_ADDRESS: ltcAddress,
  TRX_ADDRESS: trxAddress,
  BCH_ADDRESS: bchAddress,
  BINANCE_WALLET_ADDRESS: bAddress,
  BSC_ADDRESS: bscAddress,

  // Device Login Security
  MAX_DEVICE_LOGINS: parseInt(process.env.MAX_DEVICE_LOGINS) || 3,
  DEVICE_LOGIN_WINDOW_HOURS: parseInt(process.env.DEVICE_LOGIN_WINDOW_HOURS) || 24,
};
