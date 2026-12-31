// The radios Console works with, as the owner picks one (step one, before anything for it: the welcome, Install,
// Update and Back to stock while nothing is connected; a connected radio's HELLO says which, and skips the pick).
// Data only, beside FLAVOURS (flavours.ts): a radio's name, its line, the ways to connect it, and whether it is
// locked. Its picture is RadioGrid.svelte's, by slug (src/assets/radios/, scripts/radio-pictures.mjs).
// A release build (RM08_BUILD off) shows the RM-08 locked with only its coming-soon line (comingsoon.ts).
import { RM08_BUILD } from "./rm08build.ts";
import { RM08_SOON_LINE } from "./comingsoon.ts";

/** A way to reach a radio (the welcome's step two): a transport, or the RM-08 through a Ferrite Touch panel. */
export type RadioWay = "cable" | "bluetooth" | "usb" | "touch";

export type RadioCard = {
  /** The model's slug (core/src/model.rs). */
  slug: string;
  name: string;
  /** One line under its name. */
  about: string;
  /** Not yet: the line it shows instead, and it can't be picked (""). */
  soon: string;
  /** How settled Ferrite is on it, a tag beside its name ("Experimental"); none for a settled radio. */
  stage?: string;
  /** The ways to connect it, in order. */
  ways: RadioWay[];
};

const RT950_CARD: RadioCard = { slug: "rt950", name: "RT-950 Pro", about: "The handheld, and radios built on the same hardware.", soon: "", ways: ["cable", "bluetooth"] };
/** The RM-08 in its tester build (RM08_BUILD): kept out of a release build's bundle (check-release.mjs). */
export const RM08_CARD: RadioCard = { slug: "rm08", name: "RM-08", about: "The mobile radio, over USB-C, Bluetooth or your network.", soon: "", stage: "Experimental", ways: ["usb", "bluetooth", "touch"] };
/** The RM-08 in a release build: locked, its coming-soon line and nothing else. */
export const rm08Locked = (soon: string): RadioCard => ({ slug: "rm08", name: "RM-08", about: "", soon, ways: [] });

/** The radios, in the order the pick shows them. */
export const RADIOS: RadioCard[] = [RT950_CARD, RM08_BUILD ? RM08_CARD : rm08Locked(RM08_SOON_LINE)];

export const radioCard = (slug: string): RadioCard | undefined => RADIOS.find((r) => r.slug === slug);
