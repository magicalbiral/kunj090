const axios = require("axios");
const { generateBasicToken } = require("../utils");

const BASE_URL = process.env.AUTOPAY_BASE_URL;

let accessToken = null;

/**
 * 1. Service Request – Get Access Token
 */
async function serviceRequest() {
  const basicToken = generateBasicToken(
    process.env.WEBSITE_PREFIX,
    process.env.WEBSITE_TOKEN
  );

  const res = await axios.post(
    `${BASE_URL}/service-request`,
    {},
    {
      headers: {
        Authorization: `Basic ${basicToken}`,
      },
    }
  );

  accessToken = res.data.data.access_token;
  return res.data;
}

/**
 * 2. Bank Account Request – Create Payment
 */
async function bankAccountRequest(payload) {
    console.log("Bank Account Request Payload:", payload);
  if (!accessToken) {
    await serviceRequest();
  }

  console.log("Bank Account Request Payload:", payload);

  const res = await axios.post(
    `${BASE_URL}/account-request`,
    payload,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
    }
  );

  console.log("Bank Account Request Response:", res.data);

  return res.data;
}

/**
 * 3. Payment Status
 */
async function paymentStatus(requestId) {
  if (!accessToken) {
    await serviceRequest();
  }

  const res = await axios.post(
    `${BASE_URL}/payment-status`,
    { requestId },
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
    }
  );

  return res.data;
}

module.exports = {
  serviceRequest,
  bankAccountRequest,
  paymentStatus,
};
