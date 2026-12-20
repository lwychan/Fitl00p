// Mirrors a fitl00p food log entry into the user's Nightscout as a
// "Carb Correction" treatment, so Nightscout's own COB shows the carbs
// the user actually logged here. Called from the browser after a
// food_log insert (and before a delete, to remove the mirror).
//
// Body (JSON, POST):
//   url         Nightscout base URL (https)
//   token       optional Nightscout access token
//   secret      optional raw API secret — hashed (SHA1) here, sent as API-SECRET
//   action      "add" (default) or "delete"
//   foodLogId   the food_log row id; used as the treatment's identifier so
//               the same entry is never mirrored twice, and so delete can find it
//   carbs       grams (add only)
//   createdAt   ISO timestamp of the meal (add only)
//
// Same CORS/secret handling as diabetes-sync. Nightscout keeps the
// treatment, so nothing is stored in Supabase.

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json',
};

async function sha1Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'Body must be JSON' }, 400); }

  const baseUrl = String(body.url || '').replace(/\/+$/, '');
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:') throw new Error('https only');
  } catch {
    return json({ error: 'url must be a valid https:// address' }, 400);
  }
  const foodLogId = String(body.foodLogId || '');
  if (!foodLogId) return json({ error: 'foodLogId is required' }, 400);

  const identifier = `fitl00p-food-${foodLogId}`;
  const reqHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  if (body.secret) reqHeaders['API-SECRET'] = await sha1Hex(String(body.secret));
  const tokenQS = body.token ? `?token=${encodeURIComponent(String(body.token))}` : '';
  const sep = tokenQS ? '&' : '?';

  try {
    // Look for an existing mirror of this entry first.
    const findRes = await fetch(
      `${baseUrl}/api/v1/treatments.json${tokenQS}${sep}find[identifier]=${encodeURIComponent(identifier)}`,
      { headers: reqHeaders },
    );
    if (!findRes.ok) return json({ error: `Nightscout lookup failed: HTTP ${findRes.status}` }, 502);
    const existing = await findRes.json();
    const found = Array.isArray(existing) && existing.length > 0 ? existing[0] : null;

    if (body.action === 'delete') {
      if (!found?._id) return json({ ok: true, removed: false });
      const delRes = await fetch(`${baseUrl}/api/v1/treatments/${encodeURIComponent(found._id)}${tokenQS}`, {
        method: 'DELETE', headers: reqHeaders,
      });
      if (!delRes.ok) return json({ error: `Nightscout delete failed: HTTP ${delRes.status}` }, 502);
      return json({ ok: true, removed: true });
    }

    if (found?._id) return json({ ok: true, added: false, duplicate: true });

    const carbs = Number(body.carbs);
    if (!Number.isFinite(carbs) || carbs <= 0) return json({ ok: true, added: false });
    const createdAt = new Date(body.createdAt || Date.now());
    if (Number.isNaN(createdAt.getTime())) return json({ error: 'createdAt is not a valid date' }, 400);

    const postRes = await fetch(`${baseUrl}/api/v1/treatments.json${tokenQS}`, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify([{
        eventType: 'Carb Correction',
        carbs,
        created_at: createdAt.toISOString(),
        identifier,
        enteredBy: 'fitl00p',
        notes: 'Logged in fitl00p',
      }]),
    });
    if (!postRes.ok) return json({ error: `Nightscout write failed: HTTP ${postRes.status}` }, 502);
    return json({ ok: true, added: true });
  } catch (err) {
    return json({ error: 'Nightscout request failed: ' + (err as Error).message }, 502);
  }
});
