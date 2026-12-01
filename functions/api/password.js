// Pages Function: POST /api/password {current, next}
// Verifies the current upload password, then stores the new one in the
// settings table. If UPLOAD_TOKEN env is set, it also works as `current`
// (master password) — but the stored password is what gets updated.

import { neon } from "@neondatabase/serverless";

const DEFAULT_TOKEN = "Changeme@123";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Upload-Token",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

export async function onRequestOptions() {
  return new Response(null, { headers: CORS });
}

export async function onRequestPost({ request, env }) {
  const sql = neon(env.DATABASE_URL);
  try {
    await sql`CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`;
    const rows = await sql`SELECT value FROM settings WHERE key = 'upload_token'`;
    const stored = rows.length ? rows[0].value : DEFAULT_TOKEN;

    const body = await request.json();
    const ok = body?.current === stored || (env.UPLOAD_TOKEN && body?.current === env.UPLOAD_TOKEN);
    if (!ok) return json({ error: "unauthorized" }, 401);
    const next = String(body?.next || "");
    if (next.length < 6) return json({ error: "new password must be at least 6 characters" }, 400);

    await sql`INSERT INTO settings (key, value) VALUES ('upload_token', ${next})
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    return json({ ok: true });
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500);
  }
}
