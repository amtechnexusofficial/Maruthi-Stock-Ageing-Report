// Pages Function: GET /api/snapshots -> all days, oldest first.
// -> {snapshots: [{date, updated_at, count, bands, rows, meta}, ...]}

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

export async function onRequestGet({ env }) {
  const sql = neon(env.DATABASE_URL);
  try {
    await ensureTable(sql);
    const snaps = await sql`SELECT date, updated_at,
        jsonb_array_length(data->'rows') AS count, data
      FROM snapshots ORDER BY date`;
    return json({
      snapshots: snaps.map((s) => ({
        date: s.date,
        updatedAt: s.updated_at,
        count: s.count,
        bands: s.data.bands || [],
        rows: s.data.rows || [],
        meta: s.data.meta || {},
      })),
    });
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500);
  }
}
