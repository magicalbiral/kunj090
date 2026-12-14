const pg = require("../General/Model");

let columnsEnsured = false;

/**
 * Ensures ip, city, and country columns exist on the users table.
 */
async function ensureUserIpColumns() {
  if (columnsEnsured) return;
  try {
    await pg.query(`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS ip VARCHAR(100),
      ADD COLUMN IF NOT EXISTS city VARCHAR(120),
      ADD COLUMN IF NOT EXISTS country VARCHAR(120)
    `);
    columnsEnsured = true;
  } catch (err) {
    console.warn("⚠️ Could not ensure users IP/geo columns:", err.message);
  }
}

/**
 * Extracts the real client IP address behind Cloudflare / Nginx proxies.
 */
function getClientIp(req) {
  if (!req) return "";
  const raw =
    req.headers?.["cf-connecting-ip"] ||
    req.headers?.["x-real-ip"] ||
    (typeof req.headers?.["x-forwarded-for"] === "string"
      ? req.headers["x-forwarded-for"].split(",")[0].trim()
      : "") ||
    req.ip ||
    req.connection?.remoteAddress ||
    "";

  return String(raw).replace(/^::ffff:/, "").trim();
}

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip === "127.0.0.1" || ip === "::1" || ip === "localhost") return true;
  if (ip.startsWith("10.") || ip.startsWith("192.168.")) return true;
  const parts = ip.split(".");
  if (parts.length === 4 && parts[0] === "172") {
    const second = Number(parts[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/**
 * Resolves city and country for a public IP address (non-fatal, 2s timeout).
 */
async function lookupIpGeo(ip) {
  if (!ip || isPrivateIp(ip)) {
    return { city: null, country: null };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);

  try {
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,city`,
      { signal: controller.signal }
    );
    if (!res.ok) return { city: null, country: null };
    const data = await res.json();
    if (data?.status === "success") {
      return {
        city: data.city || null,
        country: data.country || null,
      };
    }
  } catch (err) {
    // Non-fatal geolocation fallback
  } finally {
    clearTimeout(timer);
  }

  return { city: null, country: null };
}

/**
 * Persists user's IP address and resolves city/country in the background.
 */
async function saveUserIpAndGeo(userId, ip) {
  if (!userId || !ip) return;
  try {
    await ensureUserIpColumns();
    await pg.query("UPDATE users SET ip = $1 WHERE id = $2", [ip, userId]);

    const { city, country } = await lookupIpGeo(ip);
    if (city || country) {
      await pg.query(
        `UPDATE users
         SET city = COALESCE($1, city),
             country = COALESCE($2, country)
         WHERE id = $3`,
        [city, country, userId]
      );
    }
  } catch (err) {
    console.warn("⚠️ saveUserIpAndGeo non-fatal error:", err.message);
  }
}

module.exports = {
  ensureUserIpColumns,
  getClientIp,
  lookupIpGeo,
  saveUserIpAndGeo,
};
