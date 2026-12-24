// Which radio the pages are for (radios.ts), picked once: on the welcome, or the first time a page asks (a link
// straight to #/install), then kept on this computer. A connected radio (HELLO's model, or an RM-08 found on USB)
// always wins, and becomes the kept pick. Install, Update and Back to stock open on that radio's group; their "Other
// radio" (for someone with both) brings the pick back, and a new pick holds for every page.
// In the RM-08 tester build the RM-08's own install state (rm08install.chosen, kept for the visit, set by its wizard
// too) follows the pick, so its wizard and the pages agree. A release build has none of the RM-08's state (vite.config.js
// rm08Off); there a kept RM-08 pick is a locked card: its coming-soon line, no steps.
import { radio } from "./radio.svelte";
import { RM08_BUILD } from "./rm08build";
import { chooseRm08, rm08install } from "./rm08install.svelte";
import { radioCard } from "./radios";

const KEY = "ferrite-console-radio";

function readKept(): string {
  try {
    const v = localStorage.getItem(KEY) ?? "";
    return radioCard(v) ? v : "";
  } catch {
    return "";
  }
}

class RadioPick {
  /** The kept pick ("" none yet). */
  kept = $state(readKept());
  /** The pick is open again ("Other radio"). */
  choosing = $state(false);

  constructor() {
    // the tester build's RM-08 state, for a pick kept from an earlier visit
    if (RM08_BUILD && this.kept === "rm08" && !rm08install.chosen) chooseRm08(true);
  }

  /** The radio's slug the pages are for ("" none picked, none connected). */
  get slug(): string {
    const m = radio.shownModel;
    if (m) return m.slug;
    if (radio.cableSession) return "rt950"; // the cable is the RT-950 Pro's only
    if (RM08_BUILD && (rm08install.holds || rm08install.chosen)) return "rm08";
    // the tester build's RM-08 pick is rm08install.chosen (above; the pages' RM-08 steps go by it): a kept RM-08 it
    // no longer holds (its wizard put back) is the RT-950 Pro's pages, as they show
    return RM08_BUILD && this.kept === "rm08" ? "rt950" : this.kept;
  }
  /** A radio connected (or found on USB): it is the radio, no pick to make. */
  get known(): boolean {
    return !!radio.shownModel;
  }
  /** The cards are what the page shows: nothing picked yet, or "Other radio". */
  get asking(): boolean {
    return !this.known && (this.choosing || !this.slug);
  }
  /** The page's own steps can show: a radio, not a locked one, and no pick open. */
  get ready(): boolean {
    return !this.asking && !!this.slug && !radioCard(this.slug)?.soon;
  }

  /** The owner picked a radio (a locked one is no pick). */
  pick(slug: string) {
    const r = radioCard(slug);
    if (!r || r.soon) return;
    this.choosing = false;
    this.keep(slug);
    if (RM08_BUILD) chooseRm08(slug === "rm08");
  }

  /** "Other radio": the cards again. */
  other() {
    this.choosing = true;
  }

  private keep(slug: string) {
    if (this.kept === slug) return;
    this.kept = slug;
    try {
      localStorage.setItem(KEY, slug);
    } catch {
      /* this page load only */
    }
  }

  /** A connected radio, or the RM-08's wizard, decided it: kept for next time. */
  follow() {
    const s = this.slug;
    if (s && s !== this.kept && radioCard(s) && !radioCard(s)!.soon && (this.known || radio.cableSession || (RM08_BUILD && s === "rm08"))) this.keep(s);
    // an RT-950 Pro's session (sessionkind.ts): the RM-08's pick (its wizard's state) lets go
    if (RM08_BUILD && radio.cableSession && rm08install.chosen && !rm08install.holds) chooseRm08(false);
    if (this.known) this.choosing = false;
  }
}

export const radioPick = new RadioPick();
$effect.root(() => {
  $effect(() => radioPick.follow());
});
