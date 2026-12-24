// SSB for a radio already on Ferrite (INST-10.2, decision 457): the patch from the owner's stock .BTF (the RM-08: its
// stock .binX or its whole-chip backup), found here on
// this computer (never sent anywhere else), then written into the radio with SSB_WRITE (ferrite LINK-73) over its
// usual connection: the cable, or Bluetooth past the PIN. The radio checks it (length, records, SHA-256) before it
// counts as held and uses it at once, no restart. Only the known stock patch goes; nothing of it is logged.
import { RM08, ssbWritePlan } from "./core";
import { debugLog } from "./debuglog";
import { RadioError } from "./link";
import { radio } from "./radio.svelte";
import { ssbHeld, ssbInFile, ssbSend } from "./ssbsend";

class Ssb {
  /** Whether the connected radio holds a verified patch; null not asked yet, or a Ferrite without SSB_WRITE. */
  held = $state<boolean | null>(null);
  /** The radio's Ferrite has no SSB_WRITE (before 0.9.8): Add SSB needs an update first. */
  tooOld = $state(false);
  /** Pieces sent of `total` while adding; total 0 when not adding. */
  done = $state(0);
  total = $state(0);
  error = $state("");
  notice = $state("");

  /** `CHECK`: the held patch's SHA-256 (hex), "" for none. */
  private async check(): Promise<string> {
    const link = radio.connectedLink;
    if (!link) throw new Error("the radio isn't connected");
    return ssbHeld(link);
  }

  /** Asks the connected radio whether it holds the patch (cheap: the radio answers from what it checked). */
  async refresh() {
    if (!radio.connectedLink || this.total) return;
    try {
      this.held = (await this.check()) !== "";
      this.tooOld = false;
    } catch (e) {
      this.held = null;
      this.tooOld = e instanceof RadioError && e.status === 2;
    }
  }

  forget() {
    [this.held, this.tooOld, this.error, this.notice] = [null, false, "", ""];
  }

  /** Add SSB…: the owner's stock firmware (or RM-08 backup), the patch found in it here, sent to the radio, then checked. */
  async add(file: File) {
    const link = radio.connectedLink;
    this.error = this.notice = "";
    if (!link) return void (this.error = "Connect the radio first.");
    const patch = await ssbInFile(new Uint8Array(await file.arrayBuffer()));
    if (!patch) return void (this.error = radio.shownModel?.id === RM08
        ? `No SSB patch in ${file.name}. Choose the backup Console took before Ferrite went in (.fbin), or Radtel's stock firmware for the RM-08 (.binX, or its zip).`
        : `No SSB patch in ${file.name}. Choose the stock firmware file (.BTF) from the radio maker's website.`);
    const plan = ssbWritePlan(patch);
    if (!plan) return void (this.error = `${file.name} has an SSB patch, but not the one Ferrite knows, so Console won't send it. Try another stock version.`);
    radio.busy = "Adding SSB";
    [this.done, this.total] = [0, plan.length];
    try {
      const did = await ssbSend(link, plan, (d, n) => ([this.done, this.total] = [d, n]));
      this.held = true;
      if (did === "held") {
        this.notice = "The radio already has SSB. Nothing was written.";
        return;
      }
      debugLog(`ssb: added over the link, ${patch.length / 8} records`);
      this.notice = "SSB added and checked. USB, LSB and CW are in HF mode now.";
    } catch (e) {
      const tooOld = e instanceof RadioError && e.status === 2;
      this.tooOld ||= tooOld;
      this.error = tooOld ? "This radio's Ferrite can't take SSB over the link yet: update it first, then add SSB." : `SSB didn't go in: ${(e as Error).message}. USB, LSB and CW stay hidden until it does.`;
      debugLog(`ssb: add failed: ${(e as Error).message}`);
    } finally {
      [this.done, this.total] = [0, 0];
      radio.busy = "";
    }
    if (this.error && !this.tooOld) await this.refresh(); // a write cut after its begin leaves none held
  }
}

export const ssb = new Ssb();
