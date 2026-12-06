const dayjs = require("dayjs");

function generateBasicToken(prefix, token) {
  const datetime = dayjs().format("YYYYMMDDHHmmss");
  const raw = `${prefix}:${token}:${datetime}`;
  return Buffer.from(raw).toString("base64");
}

module.exports = { generateBasicToken };
