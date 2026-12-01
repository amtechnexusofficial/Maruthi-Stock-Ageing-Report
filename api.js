// Server snapshot API client — same-origin /api endpoints (Cloudflare
// Pages Functions + Neon). Every function throws on failure; callers fall
// back to the local IndexedDB store.

const API_BASE = ""; // same origin

// snap: {date, updatedAt, bands, rows, meta} — upserts by date
async function saveSnapshotApi(snap) {
  const r = await fetch(`${API_BASE}/api/snapshot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(snap),
  });
  if (!r.ok) throw new Error(`API ${r.status}: ${await r.text()}`);
  return r.json();
}

// -> [{date, updatedAt, bands, rows, meta, count}] oldest first
async function loadSnapshotsApi() {
  const r = await fetch(`${API_BASE}/api/snapshots`);
  if (!r.ok) throw new Error(`API ${r.status}`);
  const data = await r.json();
  return data.snapshots || [];
}

async function deleteSnapshotApi(date) {
  const r = await fetch(`${API_BASE}/api/snapshot?date=${encodeURIComponent(date)}`, {
    method: "DELETE",
  });
  if (!r.ok) throw new Error(`API ${r.status}: ${await r.text()}`);
  return r.json();
}
