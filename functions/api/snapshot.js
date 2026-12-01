// Pages Function: POST /api/snapshot (upsert one day), DELETE /api/snapshot?date=
// Snapshots are stored whole as JSONB: {bands, rows, meta} keyed by date.
// Requires DATABASE_URL (Neon connection string) in Pages env vars.

import { neon } from "@neondatabase/serverless";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

// Writes require the upload password. Set UPLOAD_TOKEN in Pages env vars;
// while unset, writes stay open (local/dev convenience).
function authed(request, env) {
  if (!env.UPLOAD_TOKEN) return true;
  return request.headers.get("x-upload-token") === env.UPLOAD_TOKEN;
}

let tableReady = false;
async function ensureTable(sql) {
  if (tableReady) return;
  await sql`CREATE TABLE IF NOT EXISTS snapshots (
    date TEXT PRIMARY KEY,
    data JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  tableReady = true;
}

export async function onRequestOptions() {
  return new Response(null, { headers: CORS });
}

// POST /api/snapshot  {date, updatedAt, bands, rows, meta}
export async function onRequestPost({ request, env }) {
  if (!authed(request, env)) return json({ error: "unauthorized" }, 401);
  const sql = neon(env.DATABASE_URL);
  try {
    const body = await request.json();
    if (!body?.date || !Array.isArray(body?.rows) || !Array.isArray(body?.bands)) {
      return json({ error: "expected {date, bands[], rows[]}" }, 400);
    }
    const { date, bands, rows, meta } = body;
    await ensureTable(sql);
    await sql`INSERT INTO snapshots (date, data) VALUES (${date}, ${JSON.stringify({ bands, rows, meta })}::jsonb)
              ON CONFLICT (date) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`;
    return json({ ok: true, date, count: rows.length });
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500);
  }
}

// DELETE /api/snapshot?date=YYYY-MM-DD
export async function onRequestDelete({ request, env }) {
  if (!authed(request, env)) return json({ error: "unauthorized" }, 401);
  const sql = neon(env.DATABASE_URL);
  try {
    const date = new URL(request.url).searchParams.get("date");
    if (!date) return json({ error: "missing ?date=" }, 400);
    await ensureTable(sql);
    const gone = await sql`DELETE FROM snapshots WHERE date = ${date} RETURNING date`;
    return json({ ok: true, deleted: gone.length });
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500);
  }
}
