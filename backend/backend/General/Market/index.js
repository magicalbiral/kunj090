const _ = require("lodash");
const axios = require("axios");
const config = require("../../config");

const Market = {};

const Rate = Object.create(null);

/**
 * Get the price rate from market object
 */
Market.rate = function () {
  return Rate;
};

/**
 * Update from market price rate
 */
Market.update = function () {
  axios({
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "*"
    },

    url: "https://pro-api.coinmarketcap.com/v1/cryptocurrency/listings/latest",
    method: "GET",
    headers: {
      "X-CMC_PRO_API_KEY": config.COIN_MARKET_API,
    },
  }).then(function (req) {
    var res = req.data;
    var i = 0;
    var data = res.data;
    for (i in data) {
      var b = data[i];
      var coin = b.symbol;
      if (
        coin === "INR" ||
        coin === "BTC" ||
        coin === "ETH" ||
        coin === "LTC" ||
        coin === "DOGE" ||
        coin === "XRP" ||
        coin === "USDT" ||
        coin === "BNB" ||
        coin === "BCH" ||
        coin === "TRX" ||
        coin === "ADA" ||
        coin === "TUSD" ||
        coin === "NEXO" ||
        coin === "BUSD" ||
        coin === "USDC" ||
        coin === "MKR" ||
        coin === "USDP" ||
        coin === "MATIC" ||
        coin === "SHIB"

      ) {
        var price = b["quote"]["USD"]["price"];
        Rate[coin] = price;
      }
    }
  });
};

/**
 * Update from market price rate For Development Mode
 */
Market.dummyUpdate = function () {
  let api = `${process.env.FRONTEND_URL || "https://kunj090.bet"}/ticker.json`;
  axios({
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "*"
    },
    url: api,
    method: "GET",
  }).then(function (req) {
    var res = req.data;
    Object.keys(res).forEach(function (coin, key) {
      let val = res[coin];
      Rate[coin] = parseFloat(val);
    });
  });
};

module.exports = Market;
