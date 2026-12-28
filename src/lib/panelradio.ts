// Live View's side panel, its Radio section: the power, GPS and Bluetooth, from the readback's status bar (`bar`) or,
// from a radio whose readback is empty, from the radio's state (LINK-67). The RM-08's is: it sends its screen as
// pixels (LINK-80), and answers the readback with no lines, which the panel took for GPS off, 0 % and Bluetooth off
// (console#281).
import type { RadioNow, Supply } from "./core";

type Kv = Record<string, unknown>;
export type PanelRadio = {
  power: { label: "Supply" | "Battery"; text: string; warn: boolean };
  gps: { text: string; tone: "" | "ok" | "warn" };
  /** Null when the radio doesn't say. */
  bluetooth: string | null;
};

/** From here up the supply's mV mean "above what the RM-08 can measure" (ferrite's SUPPLY_ABOVE, 65535, which the
 *  state sends to 10 mV). */
const ABOVE_MV = 65_530;
const n = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);

function supplyText(mv: number, tier: number): PanelRadio["power"] {
  const text = mv >= ABOVE_MV ? "OK (above 12.3 V)" : `${(mv / 1000).toFixed(1)} V${tier >= 2 ? " · low" : tier === 1 ? " · sagging" : ""}`;
  return { label: "Supply", text, warn: tier >= 1 };
}

function gpsText(g: unknown): PanelRadio["gps"] {
  if (!g || g === "off") return { text: "off", tone: "" };
  if (g === "fix") return { text: "fix", tone: "ok" };
  return { text: String(g), tone: "warn" };
}

/** What the section shows, or null while the radio has said nothing yet (then those lines are left out). */
export function panelRadio(bar: Kv | null | undefined, now: RadioNow | null, supply: Supply | undefined): PanelRadio | null {
  if (bar && Object.keys(bar).length) {
    const fixed = bar.supply !== undefined && bar.supply !== "";
    const low = n(bar.low) === 1;
    return {
      power: fixed ? supplyText(n(bar.supply), n(bar.tier)) : { label: "Battery", text: `${n(bar.battery)}%${low ? " · low" : ""}`, warn: low },
      gps: gpsText(bar.gps),
      bluetooth: !n(bar.bt_on) ? "off" : n(bar.bt) ? "connected" : "on",
    };
  }
  if (!now) return null;
  const mv = now.battery_mv;
  return {
    power:
      supply?.kind === "fixed"
        ? supplyText(mv, mv < supply.red_mv ? 2 : mv <= supply.amber_mv ? 1 : 0)
        : { label: "Battery", text: `${now.battery_pct}%${now.battery_low ? " · low" : ""}`, warn: now.battery_low },
    gps: gpsText(now.gps),
    bluetooth: null,
  };
}
