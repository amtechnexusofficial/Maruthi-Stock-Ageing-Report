// Server snapshot API client — same-origin /api endpoints (Cloudflare
// Pages Functions + Neon). Every function throws on failure; callers fall
// back to the local IndexedDB store. Errors carry .status so callers can
// tell auth failures (401) from reachability problems.

const API_BASE = ""; // same origin

async function apiError(r) {
  const e = new Error(`API ${r.status}: ${await r.text()}`);
  e.status = r.status;
  return e;
}

// snap: {date, updatedAt, bands, rows, meta} — upserts by date
async function saveSnapshotApi(snap, token) {
  const r = await fetch(`${API_BASE}/api/snapshot`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Upload-Token": token || "",
    },
    body: JSON.stringify(snap),
  });
  if (!r.ok) throw await apiError(r);
  return r.json();
}

// -> [{date, updatedAt, bands, rows, meta, count}] oldest first
async function loadSnapshotsApi() {
  const r = await fetch(`${API_BASE}/api/snapshots`);
  if (!r.ok) throw await apiError(r);
  const data = await r.json();
  return data.snapshots || [];
}

// Change the stored upload password. Throws 401 if `current` is wrong.
async function changePasswordApi(current, next) {
  const r = await fetch(`${API_BASE}/api/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ current, next }),
  });
  if (!r.ok) throw await apiError(r);
  return r.json();
}

async function deleteSnapshotApi(date, token) {
  const r = await fetch(`${API_BASE}/api/snapshot?date=${encodeURIComponent(date)}`, {
    method: "DELETE",
    headers: { "X-Upload-Token": token || "" },
  });
  if (!r.ok) throw await apiError(r);
  return r.json();
}
