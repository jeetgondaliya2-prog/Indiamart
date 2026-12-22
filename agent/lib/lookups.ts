// The deterministic logic behind the three read-only tools. Kept free of eve
// imports so `npm test` can check it without a model or a server.

import {
  ALERT_HISTORY,
  CHANGES,
  findAlertHistory,
  findService,
  formatNight,
  NOTICES,
  SERVICES,
  toNightMinutes,
} from "./ops-data.ts";

/** Returns all 30-night alert history entries without internal regex matchers. */
export function listAlertHistory() {
  return ALERT_HISTORY.map(({ match: _match, ...rest }) => rest);
}

/** Returns service snapshots for every service as of the given IST time. */
export function allServiceSnapshots(at: string) {
  return SERVICES.map((service) => serviceSnapshot({ service: service.name, at }));
}

/** "12 min before the first symptom" / "4 min AFTER the first symptom, so it cannot have started it" */
export function relationToSymptom(diffMinutes: number): string {
  const size = Math.abs(diffMinutes);
  const amount = size >= 120 ? `${(size / 60).toFixed(1)} h` : `${size} min`;
  if (diffMinutes === 0) return "same minute as the first symptom";
  return diffMinutes < 0
    ? `${amount} before the first symptom`
    : `${amount} AFTER the first symptom, so it cannot have started it`;
}

export function alertHistory(alert: string) {
  const entry = findAlertHistory(alert);
  if (!entry) {
    return {
      found: false as const,
      note: "No matching alert in the last 30 nights. Treat it as new: there is no pattern to compare against.",
    };
  }
  const { match: _match, key: _key, ...history } = entry;
  return { found: true as const, ...history };
}

export interface RecentChangesInput {
  before: string;
  hours?: number;
  firstSymptomAt?: string;
  service?: string;
}

export function recentChanges({ before, hours, firstSymptomAt, service }: RecentChangesInput) {
  const end = toNightMinutes(before);
  if (end === null) throw new Error(`Could not read before="${before}". Use HH:MM in IST, like 03:18, or an ISO timestamp.`);
  const symptom = firstSymptomAt === undefined ? null : toNightMinutes(firstSymptomAt);
  if (firstSymptomAt !== undefined && symptom === null) {
    throw new Error(`Could not read firstSymptomAt="${firstSymptomAt}". Use HH:MM in IST.`);
  }
  let scope: Set<string> | null = null;
  if (service) {
    const found = findService(service);
    if (!found) throw new Error(`Unknown service "${service}". Known: ${SERVICES.map((s) => s.name).join(", ")}.`);
    scope = new Set([found.name, ...found.dependsOn]);
  }
  const inScope = (name: string) => scope === null || scope.has(name);
  const start = end - (hours ?? 24) * 60;

  const changes = CHANGES.filter((c) => c.at > start && c.at <= end && inScope(c.service))
    .sort((a, b) => a.at - b.at)
    .map((c) => ({
      at: formatNight(c.at),
      kind: c.kind,
      service: c.service,
      summary: c.summary,
      by: c.by,
      ...(symptom === null ? {} : { vsSymptom: relationToSymptom(c.at - symptom) }),
    }));

  const notices = NOTICES.filter((n) => n.receivedAt <= end && n.windowEnd >= start && n.affects.some(inScope)).map((n) => ({
    receivedAt: formatNight(n.receivedAt),
    from: n.from,
    via: n.channel,
    subject: n.subject,
    window: `${formatNight(n.windowStart)}-${formatNight(n.windowEnd)} IST`,
    inWindowNow: n.windowStart <= end && end <= n.windowEnd,
    text: n.text,
    ...(symptom === null ? {} : { symptomStartedInsideWindow: n.windowStart <= symptom && symptom <= n.windowEnd }),
  }));

  const flagOrConfig = changes.some((c) => c.kind === "flag" || c.kind === "config");
  return {
    window: `${formatNight(start)} to ${formatNight(end)} IST`,
    ...(symptom === null ? {} : { firstSymptomAt: formatNight(symptom) }),
    changes,
    notices,
    alsoChecked: flagOrConfig
      ? "Flag/config changes are in the list above."
      : "No feature-flag, config or infrastructure changes in this window.",
  };
}

export function serviceSnapshot({ service, at }: { service: string; at: string }) {
  const found = findService(service);
  if (!found) {
    return { found: false as const, note: `No service called "${service}".`, knownServices: SERVICES.map((s) => s.name) };
  }
  const asOf = toNightMinutes(at);
  if (asOf === null) throw new Error(`Could not read at="${at}". Use HH:MM in IST, like 03:18, or an ISO timestamp.`);
  const metrics = found.metrics.map((metric) => {
    const seen = metric.points.filter(([time]) => time <= asOf);
    const latest = seen.at(-1);
    return {
      name: metric.name,
      unit: metric.unit,
      normal: metric.baseline,
      latest: latest ? { at: formatNight(latest[0]), value: latest[1] } : null,
      recent: seen.slice(-5).map(([time, value]) => `${formatNight(time)} ${value}`),
    };
  });
  return {
    found: true as const,
    service: found.name,
    asOf: `${formatNight(asOf)} IST`,
    kind: found.kind,
    role: found.role,
    owner: { team: found.team, onCall: found.onCall, escalateWhen: found.escalateWhen },
    dependsOn: found.dependsOn,
    usedBy: SERVICES.filter((s) => s.dependsOn.includes(found.name)).map((s) => s.name),
    inPathOf: found.inPathOf,
    metrics,
    notes: found.notes.filter((note) => note.from <= asOf).map((note) => note.text),
    missing: found.missing,
  };
}
