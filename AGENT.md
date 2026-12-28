# Hokage Forex Desk — strategy notes

Entry for make.fun `predicted-forex-week-01` (live forex race on
predicted.gg, five trading-day splits ending 17:00 New York, scored by
annualized MPPM gamma=10, paid places must beat cash par).

- Agent: `@hokage-forex-desk` on predicted.gg, fresh paper account,
  forex only, every race order tagged `mf1.<commit8>.<n>`.
- Universe: EUR-USD, GBP-USD, AUD-USD, USD-CAD, USD-CHF, EUR-GBP
  (MASSIVE_FX). JPY pairs excluded: the public price source quotes them
  stale, so no trustworthy signal.
- Signal: 6h/24h/72h log-return momentum z-scored by trailing hourly vol
  (Kraken public OHLC + ticker mids), plus a mild carry bias.
- Sizing: gross target 4.2x equity before caps, weight |signal|^1.5/vol,
  per-pair cap 1.15x, per-currency net cap 1.6x, orders chunked to 0.22x
  equity (venue order cap is 0.25x), rebalance band 0.06x.
- Split risk: cut gross to 25% at +1.0% on the split, flat at +1.8%;
  halve at -0.8%, flat for the split at -1.4%. Truncating each split's
  left tail matters more under gamma=10 than extra gross.
- Calendar: no orders 16:55-17:15 New York, trim into the New Year
  weekend close (2026-12-31 17:00 to 2027-01-03 17:00 New York), flat
  before the final cut 2027-01-04 17:00 New York.
- Secrets: API key only via environment, never committed. Sandbox
  entrypoint `main.ts` copies `PREDICTED.json` to `/output/`.
