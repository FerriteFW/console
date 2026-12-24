// Which radio a session can be before (and after) its HELLO says so. The programming cable is the RT-950 Pro's alone.
// Bluetooth is both radios': the RT-950 Pro's, and in the tester build the RM-08's too (ferrite LINK-36.2), so there
// it says nothing until the radio has answered.

/** A session only an RT-950 Pro can have: `model` is HELLO's model (null: not answered yet). */
export function rt950Session(kind: string | null, model: number | null, rm08Build: boolean): boolean {
  if (kind === "cable") return true;
  return kind === "bluetooth" && (model === null ? !rm08Build : model === 1);
}

/** What the Bluetooth note says of the rate `bleFast` settled on: the RM-08's module has one rate and refuses `BAUD`,
 *  so its 9600 (refused) isn't the rate it runs at. */
export function bluetoothNote(rate: number, model: number | null): string {
  if (!rate) return "";
  if (model === 2) return "Bluetooth";
  return rate > 9600 ? "Bluetooth at 115200" : "Bluetooth at 9600";
}
