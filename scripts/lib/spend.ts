// Pure summary of ledger rows, shared by watch-spend and tests.
export interface LedgerRow {
  at: number;
  kind: string;
  amount: number;
  detail: string;
}

interface Compute {
  at: number;
  cost: number;
  model: string;
  mode: string;
  in: number;
  out: number;
  cr: number;
  cw: number;
}

export function summarize(rows: LedgerRow[], now = Date.now()) {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const computes: Compute[] = rows
    .filter((r) => r.kind === 'compute')
    .map((r) => {
      let d: Record<string, unknown> = {};
      try {
        d = JSON.parse(r.detail);
      } catch {
        /* older rows */
      }
      return {
        at: r.at,
        cost: -r.amount,
        model: String(d.model ?? '?'),
        mode: String(d.mode ?? '?'),
        in: Number(d.in ?? 0),
        out: Number(d.out ?? 0),
        cr: Number(d.cr ?? 0),
        cw: Number(d.cw ?? 0),
      };
    });
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const byModel = new Map<string, { calls: number; cost: number }>();
  const byMode = new Map<string, { calls: number; cost: number }>();
  for (const c of computes) {
    for (const [map, k] of [
      [byModel, c.model],
      [byMode, c.mode],
    ] as const) {
      const e = map.get(k) ?? { calls: 0, cost: 0 };
      e.calls++;
      e.cost += c.cost;
      map.set(k, e);
    }
  }
  const tokens = {
    in: sum(computes.map((c) => c.in)),
    out: sum(computes.map((c) => c.out)),
    cr: sum(computes.map((c) => c.cr)),
    cw: sum(computes.map((c) => c.cw)),
  };
  const prompt = tokens.in + tokens.cr + tokens.cw;
  const spent = sum(computes.map((c) => c.cost));
  const lastHour = sum(computes.filter((c) => now - c.at < 3600_000).map((c) => c.cost));
  const first = computes[0]?.at;
  const hoursRunning = first ? Math.max((now - first) / 3600_000, 1 / 60) : 0;
  return {
    balance: sum(rows.map((r) => r.amount)),
    income: sum(rows.filter((r) => r.kind === 'income' || r.kind === 'refund').map((r) => r.amount)),
    spentToday: sum(computes.filter((c) => c.at >= midnight.getTime()).map((c) => c.cost)),
    spent,
    calls: computes.length,
    avgPerCall: computes.length ? spent / computes.length : 0,
    byModel,
    byMode,
    tokens,
    cacheHitRatio: prompt ? tokens.cr / prompt : 0,
    burnPerDayLastHour: lastHour * 24,
    burnPerDayOverall: hoursRunning ? (spent / hoursRunning) * 24 : 0,
    hoursRunning,
  };
}
