// Console's RM-08 support (its radio choice, wizard, USB link, core, face and mirror): in every build since 0.9.21,
// marked Experimental (radios.ts). VITE_RM08=0 builds without it, as releases before that were: the bundler drops
// every RM-08 page and module behind `if (RM08_BUILD)`, and the RM-08 shows as coming soon (comingsoon.ts).
// vite.config.js defines __RM08__; outside Vite (node --test) it is on, so the unit tests keep the RM-08's code.
declare const __RM08__: boolean;
export const RM08_BUILD: boolean = typeof __RM08__ === "boolean" ? __RM08__ : true;
