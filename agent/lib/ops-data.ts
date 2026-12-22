// The fictional ops "world" behind the read-only tools: services and their metrics,
// alert history, recent changes and partner notices for the night in the story.
// Every service, person and number here is invented for the hackathon.
//
// Times are IST and stored as minutes from tonight's 00:00 IST, so the data works
// whatever calendar date the alerts carry. Negative values are before midnight.
// Edit this file (and scripts/tonight.json) to try a different night.

export const MINUTES_PER_DAY = 24 * 60;

/**
 * Milliseconds for an ISO timestamp. One without a zone (no Z or offset) is read
 * as IST, so the answer doesn't depend on the server's timezone.
 */
export function parseIsoAsIst(text: string): number {
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}+05:30`);
}

/** "03:07" -> 187. "23:02" with dayOffset -1 -> -58 (yesterday evening). */
export function clock(hhmm: string, dayOffset = 0): number {
  const [h, m] = hhmm.split(":").map(Number);
  return dayOffset * MINUTES_PER_DAY + (h ?? 0) * 60 + (m ?? 0);
}

/**
 * Reads a time the model or an alert gave us and returns minutes from tonight's
 * 00:00 IST. Accepts "03:07", "3:07 am", "03:07 IST", "21:38 UTC", "11:02 pm",
 * "yesterday 23:02", "2 days ago 14:20", or an ISO timestamp (read as IST when
 * it has no Z or offset). A bare time of day from 12:00 onwards is read as
 * yesterday evening.
 * The calendar date is ignored on purpose: the fixture world is "tonight".
 */
export function toNightMinutes(input: string | undefined | null): number | null {
  if (!input) return null;
  let text = input.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const ms = parseIsoAsIst(text);
    if (Number.isNaN(ms)) return null;
    const istMinutes = Math.floor(ms / 60_000 + 330) % MINUTES_PER_DAY;
    const normalized = (istMinutes + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    return normalized >= 12 * 60 ? normalized - MINUTES_PER_DAY : normalized;
  }
  let explicitDayOffset: number | null = null;
  const relYesterday = /^yesterday\s+(.+)$/i.exec(text);
  const relDaysAgo = /^(\d+)\s+days?\s+ago\s+(.+)$/i.exec(text);
  if (relYesterday) {
    explicitDayOffset = -1;
    text = relYesterday[1].trim();
  } else if (relDaysAgo) {
    explicitDayOffset = -Number(relDaysAgo[1]);
    text = relDaysAgo[2].trim();
  }
  const match = /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(am|pm)?(?:\s*(ist|utc))?$/i.exec(text) ?? /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(am|pm)?/i.exec(text);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const meridiem = match[3]?.toLowerCase();
  const zone = match[4]?.toUpperCase() ?? (/\bUTC\b/i.test(text) ? "UTC" : undefined);
  if (hours > 23 || minutes > 59) return null;
  if (meridiem) {
    if (hours > 12 || (meridiem === "pm" && hours === 0)) return null;
    if (meridiem === "pm" && hours < 12) hours += 12;
    if (meridiem === "am" && hours === 12) hours = 0;
  }
  let total = hours * 60 + minutes;
  if (zone === "UTC") {
    total = ((total + 330) % MINUTES_PER_DAY + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  }
  if (explicitDayOffset !== null) {
    return explicitDayOffset * MINUTES_PER_DAY + total;
  }
  return total >= 12 * 60 ? total - MINUTES_PER_DAY : total;
}

/** 187 -> "03:07", -58 -> "yesterday 23:02", -2020 -> "2 days ago 14:20". */
export function formatNight(minutes: number): string {
  const day = Math.floor(minutes / MINUTES_PER_DAY);
  const within = minutes - day * MINUTES_PER_DAY;
  const hh = String(Math.floor(within / 60)).padStart(2, "0");
  const mm = String(within % 60).padStart(2, "0");
  if (day === 0) return `${hh}:${mm}`;
  if (day === -1) return `yesterday ${hh}:${mm}`;
  return day < 0 ? `${-day} days ago ${hh}:${mm}` : `+${day}d ${hh}:${mm}`;
}

export interface MetricSeries {
  name: string;
  unit: string;
  baseline: string;
  /** [minutes from tonight's 00:00 IST, value] */
  points: ReadonlyArray<readonly [number, number]>;
}

export interface ServiceInfo {
  name: string;
  aliases: string[];
  kind: "internal" | "external";
  team: string;
  onCall: string;
  escalateWhen: string;
  role: string;
  dependsOn: string[];
  inPathOf: string[];
  metrics: MetricSeries[];
  /** Facts that become visible from a time onwards (minutes). */
  notes: ReadonlyArray<{ from: number; text: string }>;
  missing: string[];
}

const series = (name: string, unit: string, baseline: string, points: Array<[string, number]>): MetricSeries => ({
  name,
  unit,
  baseline,
  points: points.map(([at, value]) => [clock(at), value] as const),
});

const ALWAYS = Number.NEGATIVE_INFINITY;

export const SERVICES: ServiceInfo[] = [
  {
    name: "checkout-service",
    aliases: ["checkout", "checkout success", "checkout success rate"],
    kind: "internal",
    team: "checkout",
    onCall: "Priya S. (checkout on-call)",
    escalateWhen: "only if checkout-service itself is failing (cart, address or pricing errors)",
    role: "Customer checkout: cart, then payment (payments-api), then order creation (order-service).",
    dependsOn: ["payments-api", "order-service"],
    inPathOf: ["checkout"],
    metrics: [
      series("success_rate", "%", "97-98.5% at night", [
        ["02:30", 97.9], ["02:45", 97.6], ["02:50", 96.8], ["02:55", 93.5], ["03:00", 88.2],
        ["03:05", 80.4], ["03:10", 74.0], ["03:12", 71.0], ["03:15", 70.2], ["03:18", 69.5],
      ]),
      series("checkout_attempts_per_min", "count", "30-40 around 03:00", [
        ["02:30", 36], ["03:00", 35], ["03:10", 37], ["03:18", 39],
      ]),
    ],
    notes: [
      { from: clock("02:55"), text: "Failed checkouts since ~02:50 fail at the payment step (payment_timeout), not at cart, address or order creation." },
      { from: clock("03:10"), text: "Attempts per minute are slightly up: customers are retrying payments." },
    ],
    missing: [],
  },
  {
    name: "payments-api",
    aliases: ["payments", "payment", "payments api", "payment service"],
    kind: "internal",
    team: "payments",
    onCall: "Ananya K. (payments on-call)",
    escalateWhen:
      "if switching to gateway-B fails or does not help within 10 min, or captured-without-order passes ~100. Wake the engineering lead (Karthik R.) if customer money is affected for over 30 min, over ~100 customers, or before a public status page update.",
    role: "Authorises and captures payments through the partner gateway (gateway-A). gateway-B is a standby fallback.",
    dependsOn: ["gateway-A", "gateway-B"],
    inPathOf: ["checkout"],
    metrics: [
      series("p99_latency", "s", "0.6-0.9 s", [
        ["02:30", 0.8], ["02:40", 0.9], ["02:50", 1.6], ["02:55", 2.4], ["03:00", 3.1],
        ["03:05", 3.8], ["03:08", 4.2], ["03:12", 4.4], ["03:15", 4.1], ["03:18", 4.3],
      ]),
      series("error_rate", "%", "under 0.5%", [
        ["02:30", 0.3], ["02:50", 1.2], ["03:00", 6.5], ["03:08", 9.8], ["03:12", 11.0], ["03:18", 10.4],
      ]),
      series("captured_without_order", "payments since 02:30", "0-2 a night", [
        ["02:30", 0], ["02:50", 1], ["03:00", 6], ["03:08", 18], ["03:12", 29], ["03:18", 47],
      ]),
    ],
    notes: [
      { from: clock("02:55"), text: "Error breakdown since 02:50: 83% gateway-A timeouts (504 or read timeout after 3 s), 9% gateway-A declines, 8% other." },
      { from: ALWAYS, text: "captured_without_order: gateway-A captured the money but our call timed out, so no order was created. These wait in the reconciliation queue; the job runs at 06:00 unless someone triggers it." },
      { from: ALWAYS, text: "Fallback: feature flag payments.primary_gateway (gateway-A | gateway-B). Switch takes ~2 min and is reversible. gateway-B has no pay-later wallets (~4% of orders)." },
      { from: ALWAYS, text: "Last payments-api deploy: v5.8.2, 2 days ago 14:20. No payment-path deploys since." },
    ],
    missing: [],
  },
  {
    name: "order-service",
    aliases: ["orders", "order", "order service", "order-service healthcheck"],
    kind: "internal",
    team: "orders",
    onCall: "Farhan M. (orders on-call)",
    escalateWhen: "order creation errors above 2%, or the healthcheck failing for more than 5 min",
    role: "Creates the order after payment succeeds. Called by checkout-service.",
    dependsOn: ["orders-db"],
    inPathOf: ["checkout"],
    metrics: [
      series("error_rate", "%", "under 0.5%", [["02:30", 0.2], ["03:00", 0.2], ["03:08", 0.3], ["03:10", 0.2], ["03:18", 0.2]]),
      series("p99_latency", "ms", "150-220 ms", [["03:00", 190], ["03:08", 640], ["03:09", 210], ["03:18", 185]]),
      series("orders_created_per_min", "count", "33-38 around 03:00", [["02:30", 35], ["03:00", 31], ["03:10", 26], ["03:18", 24]]),
    ],
    notes: [
      { from: clock("03:09"), text: "Healthcheck failed 03:08:10 and recovered 03:08:50: one pod restarted during the nightly cache rebuild (known, ticket ORD-77)." },
      { from: clock("03:10"), text: "Fewer orders per minute because fewer payments succeed upstream. order-service's own error rate is normal." },
    ],
    missing: [],
  },
  {
    name: "notification-service",
    aliases: ["notifications", "notification", "sms", "otp", "sms provider", "notification service"],
    kind: "internal",
    team: "growth-platform",
    onCall: "growth-platform on-call is daytime only; at night it is the primary on-call",
    escalateWhen: "only if SMS/OTP failures block logins or orders and a rollback does not fix it",
    role: "Sends order SMS, login OTP SMS and push notifications through the SMS vendor. Not in the payment path.",
    dependsOn: ["sms-vendor"],
    inPathOf: ["order notifications", "login OTP"],
    metrics: [
      series("sms_error_rate", "%", "1-2%", [["02:30", 1.1], ["03:00", 1.3], ["03:10", 1.2], ["03:14", 1.4], ["03:15", 12.0], ["03:18", 12.6]]),
      series("otp_delivery_success", "%", "98%+", [["03:00", 98.6], ["03:14", 98.4], ["03:15", 91.0], ["03:18", 90.2]]),
    ],
    notes: [
      { from: clock("03:14"), text: "v2.14.0 went live at 03:14 (auto-deploy). Previous version: v2.13.4. No data migrations in v2.14.0, so a rollback is safe." },
      { from: ALWAYS, text: "Rollback = redeploy the previous version through the deploy pipeline (~4 min)." },
    ],
    missing: [
      "SMS error codes are not available yet (log pipeline ~20 min behind), so vendor errors (5xx) cannot be told apart from throttling (429).",
    ],
  },
  {
    name: "db-replica-2",
    aliases: ["db replica 2", "replica", "disk", "db-replica"],
    kind: "internal",
    team: "data-platform",
    onCall: "data-platform is daytime only",
    escalateWhen: "disk above 95%, disk still rising after the backup ends, or replication lag above 60 s",
    role: "Read replica for reporting and analytics, and the source for the nightly backup job (db-backup-nightly, starts 02:45). Not used by checkout.",
    dependsOn: [],
    inPathOf: ["reporting", "nightly backups"],
    metrics: [
      series("disk_used", "%", "~72% normally; nightly backup peak 86-89%", [
        ["02:30", 72.4], ["02:45", 74.0], ["03:00", 84.1], ["03:07", 85.6], ["03:12", 86.4], ["03:18", 87.1],
      ]),
      series("replication_lag", "s", "under 1 s", [["03:00", 0.4], ["03:18", 0.5]]),
    ],
    notes: [
      { from: clock("02:45"), text: "db-backup-nightly started 02:45 as usual. It usually finishes 03:55-04:20 and the disk drops back to ~72%." },
    ],
    missing: [],
  },
  {
    name: "gateway-A",
    aliases: ["gateway", "payment gateway", "partner gateway", "gateway a", "partner", "payment gateway partner"],
    kind: "external",
    team: "payment gateway partner",
    onCall: "Partner NOC, 24x7 (number in the partner runbook)",
    escalateWhen: "to confirm a partner-side incident or a maintenance overrun, and to get an ETA",
    role: "Primary payment gateway: cards, UPI and pay-later wallets.",
    dependsOn: [],
    inPathOf: ["checkout"],
    metrics: [],
    notes: [{ from: ALWAYS, text: "We only see gateway-A through payments-api metrics." }],
    missing: ["No direct metrics and no status page integration for the partner."],
  },
  {
    name: "gateway-B",
    aliases: ["fallback gateway", "gateway b", "backup gateway", "standby gateway"],
    kind: "external",
    team: "payments (vendor-managed)",
    onCall: "payments on-call",
    escalateWhen: "if synthetic checks fail",
    role: "Standby payment gateway: cards and UPI, no pay-later wallets.",
    dependsOn: [],
    inPathOf: ["checkout (fallback)"],
    metrics: [series("synthetic_check_success", "%", "100%", [["03:00", 100], ["03:18", 100]])],
    notes: [{ from: ALWAYS, text: "Last used in production during the November outage (PM-31) for 41 min without problems." }],
    missing: [],
  },
  {
    name: "sms-vendor",
    aliases: ["sms vendor", "sms provider vendor"],
    kind: "external",
    team: "SMS vendor",
    onCall: "vendor support by email only at night",
    escalateWhen: "if errors continue after ruling out our own changes",
    role: "Delivers SMS for notification-service.",
    dependsOn: [],
    inPathOf: ["order notifications", "login OTP"],
    metrics: [],
    notes: [],
    missing: ["No vendor metrics or status page integration."],
  },
];

export interface AlertHistoryEntry {
  key: string;
  /** Every pattern must match the alert text for this entry to apply. */
  match: RegExp[];
  alert: string;
  firedLast30Nights: string;
  usualTime: string;
  usualPeak?: string;
  usualDuration: string;
  resolution: string;
  customerImpact: string;
  tickets: string[];
  related?: string;
}

const PM31 =
  "PM-31, last month: gateway-A failed without notice at 02:58. The payments and checkout alerts fired at 03:04 and 03:06 next to the nightly disk warning and a healthcheck flap, and were not acted on until 03:29: orders failed for 25 min. Fixed by switching to gateway-B at 03:31. 112 customers were charged without an order and refunded the next morning. Open action item: route partner emails to on-call.";

export const ALERT_HISTORY: AlertHistoryEntry[] = [
  {
    key: "disk_usage:db-replica-2",
    match: [/disk/i, /replica|db-replica-2/i],
    alert: "[WARN] disk_usage > 85% on db-replica-2",
    firedLast30Nights: "30 of 30 nights",
    usualTime: "first fires 02:58-03:12",
    usualPeak: "86-89%",
    usualDuration: "clears 03:55-04:20, when db-backup-nightly finishes",
    resolution: "Auto-resolved every night. Never needed action.",
    customerImpact: "none recorded",
    tickets: ["OPS-1182 'Tune db-replica-2 disk alert for the backup window' (open since 18 Nov)"],
    related: "On the PM-31 night this alert fired at 02:58, right before the real payments outage.",
  },
  {
    key: "healthcheck:order-service",
    match: [/order/i, /health/i],
    alert: "order-service healthcheck FAILED / OK",
    firedLast30Nights: "7 of 30 nights",
    usualTime: "02:55-03:15, during the nightly cache rebuild",
    usualDuration: "recovers in 20-90 s",
    resolution: "Self-recovered every time (one pod restart).",
    customerImpact: "none recorded",
    tickets: ["ORD-77 'cache rebuild restarts order-service pods'"],
  },
  {
    key: "p99_latency:payments-api",
    match: [/payment/i, /latency|p99/i],
    alert: "[CRIT] payments-api p99 latency > 2s",
    firedLast30Nights: "1 of 30 nights (the PM-31 outage)",
    usualTime: "rare",
    usualDuration: "37 min on the PM-31 night",
    resolution: "Switched payments to gateway-B.",
    customerImpact: "orders failed for 25 min; 112 customers charged without an order",
    tickets: [],
    related: PM31,
  },
  {
    key: "success_rate:checkout",
    match: [/checkout/i, /success|rate/i],
    alert: "[CRIT] checkout success rate below 90%",
    firedLast30Nights: "1 of 30 nights (the PM-31 outage)",
    usualTime: "rare",
    usualDuration: "35 min on the PM-31 night",
    resolution: "Switched payments to gateway-B.",
    customerImpact: "orders failed for 25 min; 112 customers charged without an order",
    tickets: [],
    related: PM31,
  },
  {
    key: "error_rate:sms",
    match: [/sms/i],
    alert: "[WARN] SMS provider error rate > 10%",
    firedLast30Nights: "3 of 30 nights",
    usualTime: "random",
    usualDuration: "4-12 min",
    resolution: "Vendor-side blips; auto-resolved. None of the 3 followed one of our deploys.",
    customerImpact: "a few delayed order SMS",
    tickets: [],
  },
];

export interface ChangeEntry {
  at: number;
  kind: "deploy" | "merge" | "flag" | "config";
  service: string;
  summary: string;
  by: string;
}

export const CHANGES: ChangeEntry[] = [
  { at: clock("14:20", -2), kind: "deploy", service: "payments-api", summary: "v5.8.2: idempotency keys for refunds (PR #1290)", by: "CI after review" },
  { at: clock("11:05", -1), kind: "deploy", service: "checkout-service", summary: "v8.3.1: cart page copy change", by: "CI after review" },
  { at: clock("23:02", -1), kind: "merge", service: "notification-service", summary: "PR #482 'Retry SMS sends on 5xx with backoff' merged (auto-deploy on)", by: "meghna.r" },
  { at: clock("03:14"), kind: "deploy", service: "notification-service", summary: "v2.14.0 (contains PR #482). The nightly 03:00 auto-deploy train picks up merges made after 22:00.", by: "deploy-bot (auto-deploy of meghna.r's merge)" },
];

export interface NoticeEntry {
  receivedAt: number;
  from: string;
  channel: string;
  subject: string;
  windowStart: number;
  windowEnd: number;
  text: string;
  affects: string[];
}

export const NOTICES: NoticeEntry[] = [
  {
    receivedAt: clock("18:00", -1),
    from: "gateway-A (payment gateway partner)",
    channel: "email to the partners@ shared inbox (unread)",
    subject: "Scheduled maintenance 02:30-04:00 IST",
    windowStart: clock("02:30"),
    windowEnd: clock("04:00"),
    text: "Scheduled maintenance 02:30-04:00 IST. Intermittent timeouts expected for card and UPI authorisations.",
    affects: ["gateway-A", "payments-api", "checkout-service"],
  },
];

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function findService(query: string): ServiceInfo | undefined {
  const q = normalize(query);
  if (!q) return undefined;
  const names = (s: ServiceInfo) => [s.name, ...s.aliases].map(normalize);
  const exact = SERVICES.find((s) => names(s).includes(q));
  if (exact) return exact;
  // Otherwise the longest name or alias inside the query wins, so "gateway-B synthetic
  // check" finds gateway-B rather than gateway-A's shorter alias "gateway".
  const compact = (value: string) => value.replace(/ /g, "");
  let best: ServiceInfo | undefined;
  let bestLength = 0;
  for (const s of SERVICES) {
    for (const name of names(s)) {
      if (compact(q).includes(compact(name)) && compact(name).length > bestLength) {
        best = s;
        bestLength = compact(name).length;
      }
    }
  }
  return best ?? (q.length >= 2 ? SERVICES.find((s) => normalize(s.name).includes(q)) : undefined);
}

export function findAlertHistory(alertText: string): AlertHistoryEntry | undefined {
  return ALERT_HISTORY.find((entry) => entry.match.every((pattern) => pattern.test(alertText)));
}
