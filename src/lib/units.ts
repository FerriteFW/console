// console#155: distances, speeds and the weather in the radio's Units (0 6 4), as the radio shows them.

/** console#155: distances, speeds and the weather in the radio's Units (0 6 4: 0 metric, 1 imperial, 2 nautical), as
 *  the radio shows them (GPS-16, GPS-16.1, APRS-23). */
export function distText(km: number, units: number): string {
  const [v, u] = units === 1 ? [km / 1.609344, "mi"] : units === 2 ? [km / 1.852, "nmi"] : [km, "km"];
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u}`;
}
/** A speed in km/h, in the radio's units: [value, unit]. */
export const speedIn = (kmh: number, units: number): [number, string] => (units === 1 ? [kmh / 1.609344, "mph"] : units === 2 ? [kmh / 1.852, "kn"] : [kmh, "km/h"]);
/** An altitude in metres: feet in imperial. */
export const altIn = (m: number, units: number): [number, string] => (units === 1 ? [m * 3.28084, "ft"] : [m, "m"]);
/** A temperature in °C: °F in imperial. */
export const tempIn = (c: number, units: number): [number, string] => (units === 1 ? [(c * 9) / 5 + 32, "°F"] : [c, "°C"]);
/** Rain in mm: inches in imperial. */
export const rainIn = (mm: number, units: number): [number, string] => (units === 1 ? [mm / 25.4, "in"] : [mm, "mm"]);
