// Options shared by Update and Install (ferrite decision 335, UPD-21): an unsigned update file (.ffw, a
// local build of Ferrite) is refused unless this is on. Off at every start: never remembered.
class DevOpts {
  allowUnsigned = $state(false);
  /** An update writes all its SPI data again, what the radio already holds too: for one update, then off. */
  reloadAll = $state(false);
}

export const devOpts = new DevOpts();
