// Decision 477 (console#127, from ferrite#281: an install at 25% failed part way): Console checks the radio's battery
// before it writes firmware or stock data. Below 50% it warns and asks first; below 30% it refuses. UPD-29, BACKUP-7.5.

/** Below this, a warning: go on only when the owner says so. */
export const BATTERY_WARN = 50;
/** Below this, refused until the radio is charged. */
export const BATTERY_REFUSE = 30;

export type BatteryCheck =
  | { level: "ok"; pct?: number; volts?: number }
  /** Console couldn't read it (a radio that doesn't answer STATE): the advice alone, nothing held. */
  | { level: "unknown"; text: string }
  | { level: "warn"; pct: number; text: string }
  | { level: "refuse"; pct?: number; volts?: number; text: string };

/** The check for `pct` (the radio's battery, percent; null when unread) before `what` ("updating", ...). */
export function batteryCheck(pct: number | null | undefined, what: string): BatteryCheck {
  if (pct == null || !Number.isFinite(pct)) {
    return { level: "unknown", text: `Charge the radio to over ${BATTERY_WARN}% before ${what}: Console can't read its battery.` };
  }
  const p = Math.round(pct);
  if (p < BATTERY_REFUSE) {
    return {
      level: "refuse",
      pct: p,
      text: `The battery is at ${p}%: charge the radio to over ${BATTERY_WARN}% before ${what}. A radio that goes flat part way can be left without working firmware.`,
    };
  }
  if (p < BATTERY_WARN) {
    return { level: "warn", pct: p, text: `The battery is at ${p}%: charge the radio to over ${BATTERY_WARN}% before ${what} if you can.` };
  }
  return { level: "ok", pct: p };
}

/** Whether `c` lets the step start: a warning only once the owner has said to go on. */
export const batteryAllows = (c: BatteryCheck, goOn: boolean): boolean => c.level === "ok" || c.level === "unknown" || (c.level === "warn" && goOn);

/** What powers the radio (core.ts `Supply`, from its model): a battery, or a fixed supply with its thresholds. */
export type SupplyKind = { kind: "battery" } | { kind: "fixed"; amber_mv: number; red_mv: number };

/** A fixed supply (the RM-08: 13.8 V) before `what`: refused below its amber line (11.7 V), where a supply that sags
 *  under the write's load may brown the radio out part way. No warning step: volts are either enough or not. */
export function supplyCheck(mv: number | null | undefined, what: string, minMv: number): BatteryCheck {
  const min = (minMv / 1000).toFixed(1);
  if (mv == null || !Number.isFinite(mv) || mv <= 0) {
    return { level: "unknown", text: `Check the radio's supply gives 13.8 V (at least ${min} V) before ${what}: Console can't read it.` };
  }
  const volts = Math.round(mv / 100) / 10;
  if (mv < minMv) {
    return {
      level: "refuse",
      volts,
      text: `The supply is at ${volts.toFixed(1)} V: ${what} needs at least ${min} V. A supply that sags part way can leave the radio without working firmware; check the supply and its leads.`,
    };
  }
  return { level: "ok", volts };
}

/** The check for the radio's power before `what`: its battery's percent, or a fixed supply's volts. `supply`
 *  absent: a battery (the RT-950 Pro). */
export function powerCheck(supply: SupplyKind | null | undefined, reading: { pct: number; mv: number } | null, what: string): BatteryCheck {
  if (supply?.kind === "fixed") return supplyCheck(reading?.mv, what, supply.amber_mv);
  return batteryCheck(reading?.pct, what);
}
