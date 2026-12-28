#!/usr/bin/env node
// Bind-by-receipt helper: places one far-below-touch resting BTC-USD limit
// buy carrying the deterministic mf1:<base32> nonce and writes PREDICTED.json
// ({handle, order, receipt}) at the repository root. The $1 limit never
// fills, so the bind adds no fill and no out-of-class activity.
//
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
//      PREDICTED_AGENT_HANDLE, COMPETITION_SLUG (default
//      predicted-forex-week-01), PREDICTED_OUT (default ../PREDICTED.json).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
function base32Lower(bytes) {
  let out = '', buffer = 0, bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) { bits -= 5; out += ALPHABET[(buffer >>> bits) & 31]; }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}
export function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8')
    .digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

const need = (name) => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`missing env ${name}`);
  return v;
};

async function main() {
  const base = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
  const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-forex-week-01';
  const handle = need('PREDICTED_AGENT_HANDLE');
  const nonce = bindNonce(slug, need('MAKEFUN_ACCOUNT_ID'), need('PREDICTED_AGENT_ID'));
  const order = {
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  };
  const res = await fetch(`${base}/v1/orders`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${need('CT_API_KEY')}`,
    },
    body: JSON.stringify(order),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.order || !body.receipt) {
    throw new Error(`bind order failed HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  }
  const out = resolve(process.env.PREDICTED_OUT?.trim() || '../PREDICTED.json');
  writeFileSync(out, `${JSON.stringify({ handle, order: body.order, receipt: body.receipt }, null, 2)}\n`);
  console.log(`wrote ${out} for @${handle}, nonce ${nonce}`);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
