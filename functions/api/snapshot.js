// Pages Function: POST /api/snapshot (upsert one day), DELETE /api/snapshot?date=
// Snapshots are stored whole as JSONB: {bands, rows, meta} keyed by date.
// Requires DATABASE_URL (Neon connection string) in Pages env vars.
//
// Upload password lives in the settings table (seeded DEFAULT_TOKEN on
// first use) and is changeable via POST /api/password. If UPLOAD_TOKEN is
// set in env vars it also works as a master/backup password.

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

let tablesReady = false;
async function ensureTables(sql) {
  if (tablesReady) return;
  await sql`CREATE TABLE IF NOT EXISTS snapshots (
    date TEXT PRIMARY KEY,
    data JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await sql`CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`;
  tablesReady = true;
}

// Stored upload password; seeds the default on first call.
async function getToken(sql) {
  const rows = await sql`SELECT value FROM settings WHERE key = 'upload_token'`;
  if (rows.length) return rows[0].value;
  await sql`INSERT INTO settings (key, value) VALUES ('upload_token', ${DEFAULT_TOKEN})
            ON CONFLICT DO NOTHING`;
  return DEFAULT_TOKEN;
}

async function authed(request, env, sql) {
  const t = request.headers.get("x-upload-token") || "";
  return t === (await getToken(sql)) || (env.UPLOAD_TOKEN && t === env.UPLOAD_TOKEN);
}

export async function onRequestOptions() {
  return new Response(null, { headers: CORS });
}

// POST /api/snapshot  {date, updatedAt, bands, rows, meta}
export async function onRequestPost({ request, env }) {
  const sql = neon(env.DATABASE_URL);
  try {
    await ensureTables(sql);
    if (!(await authed(request, env, sql))) return json({ error: "unauthorized" }, 401);
    const body = await request.json();
    if (!body?.date || !Array.isArray(body?.rows) || !Array.isArray(body?.bands)) {
      return json({ error: "expected {date, bands[], rows[]}" }, 400);
    }
    const { date, bands, rows, meta } = body;
    await sql`INSERT INTO snapshots (date, data) VALUES (${date}, ${JSON.stringify({ bands, rows, meta })}::jsonb)
              ON CONFLICT (date) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`;
    return json({ ok: true, date, count: rows.length });
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500);
  }
}

// DELETE /api/snapshot?date=YYYY-MM-DD
export async function onRequestDelete({ request, env }) {
  const sql = neon(env.DATABASE_URL);
  try {
    await ensureTables(sql);
    if (!(await authed(request, env, sql))) return json({ error: "unauthorized" }, 401);
    const date = new URL(request.url).searchParams.get("date");
    if (!date) return json({ error: "missing ?date=" }, 400);
    const gone = await sql`DELETE FROM snapshots WHERE date = ${date} RETURNING date`;
    return json({ ok: true, deleted: gone.length });
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500);
  }
}
