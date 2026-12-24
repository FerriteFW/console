//! The radios Console knows, as run-time data: one Console for every radio Ferrite runs on. Which one is connected
//! comes from `HELLO` (its trailing model byte, [`crate::answers::Hello::model`]; none = the RT-950 Pro) or from the
//! transport (a USB HID connection with stock's 2E3C:5745 is an RM-08 before any `HELLO`).
//!
//! The values are `ferrite_core::model`'s for each radio (a build of ferrite is for one radio, so Console keeps its
//! own table): the tests check the entry for the radio this core was built against, the RT-950's in the default build
//! and the RM-08's with the `radio-rm08` feature (`cargo test -p ferrite-console-core --features radio-rm08 model`).
//! What comes from ferrite's per-radio code (help texts, settings entries, the demo radio's radio side) comes from the
//! matching wasm build instead (scripts/build-wasm.mjs).

use serde::Serialize;

/// The RT-950 Pro's id on the link: what a `HELLO` without a model byte means.
pub const RT950: u8 = 1;
/// The RM-08's.
pub const RM08: u8 = 2;

/// How a radio's firmware is updated.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Update {
    /// A `.btf` through the stock UART bootloader on the programming cable (tools/btf.py, flash.py).
    Btf,
    /// A `.binX` through Radtel's USB HID bootloader (tools/rm08.py flash).
    Binx,
}

/// What powers a radio (`ferrite_core::model::Supply`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Supply {
    /// A 2S Li-ion pack: a percentage (the readback's `battery`, `low`, `cutoff`).
    Battery,
    /// A 13.8 V supply in volts (the readback's `supply`, mV, and `tier`): amber at or below `amber_mv`, red under
    /// `red_mv`. Updates refuse below `amber_mv` (a supply that sags under load may brown the radio out mid-write).
    Fixed { amber_mv: u16, red_mv: u16 },
}

/// One radio's facts as Console uses them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct RadioModel {
    /// The radio on the link (`ferrite_core::model::MODEL.id`).
    pub id: u8,
    /// The name people know it by.
    pub name: &'static str,
    /// A short lower-case name: the wasm build's and files' suffix.
    pub slug: &'static str,
    /// The screen, width x height in pixels as the radio is used.
    pub screen: (u16, u16),
    /// Where the stock bootloader starts the app.
    pub app_base: u32,
    /// The model tag at image offsets 0x3E0 and 0x7E0 (12 characters, space-padded).
    pub tag: &'static str,
    /// How its firmware is updated.
    pub update: Update,
    pub supply: Supply,
    /// Console may write the radio's SPI flash (channels, zones, settings, lists). Every radio does since GOAL-14
    /// was lifted for storing (Dec 7, 2026: the RM-08 writes layout 3's `WRITABLE` as the RT-950 Pro does); kept so
    /// a radio whose build stores nothing is said up front rather than failing part way.
    pub spi_writes: bool,
    /// The Install page's flows (the reader backup, the SSB patch, back to stock): they need the UART bootloader.
    pub install: bool,
    /// The link over Bluetooth (the RT-950 Pro's BT513; the RM-08's module, ferrite LINK-36.2).
    pub bluetooth: bool,
    /// The radio's own name at the start of backup files (`rt950pro-backup-...`).
    pub backup_prefix: &'static str,
}

/// The radios, by id.
pub const MODELS: [RadioModel; 2] = [
    RadioModel {
        id: RT950,
        name: "RT-950 Pro",
        slug: "rt950",
        screen: (240, 320),
        app_base: 0x0800_3000,
        tag: "RT-950      ",
        update: Update::Btf,
        supply: Supply::Battery,
        spi_writes: true,
        install: true,
        bluetooth: true,
        backup_prefix: "rt950pro",
    },
    RadioModel {
        id: RM08,
        name: "RM-08",
        slug: "rm08",
        screen: (320, 240),
        app_base: 0x0800_4000,
        tag: "C8000       ",
        update: Update::Binx,
        supply: Supply::Fixed { amber_mv: 11_700, red_mv: 10_600 },
        spi_writes: true,
        install: false,
        bluetooth: true,
        backup_prefix: "rm08",
    },
];

/// The radio with this id, or None (a radio newer than this Console).
pub fn by_id(id: u8) -> Option<&'static RadioModel> {
    MODELS.iter().find(|m| m.id == id)
}

/// The radio the ferrite crates this core was built against are for (the wasm build's own radio).
pub fn built_for() -> &'static RadioModel {
    by_id(ferrite_core::model::MODEL.id).expect("Console knows the radio it is built for")
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferrite_core::model::{Supply as FSupply, MODEL};

    /// Console's entry for the radio this build is for matches `ferrite_core::model` field for field. The default
    /// build checks the RT-950's; `--features radio-rm08` the RM-08's.
    #[test]
    fn table_matches_ferrite() {
        let m = built_for();
        assert_eq!((m.id, m.name, m.slug), (MODEL.id, MODEL.name, MODEL.slug));
        assert_eq!(m.screen, MODEL.screen);
        assert_eq!(m.app_base, MODEL.app_base);
        assert_eq!(m.tag.as_bytes(), &MODEL.tag[..12]);
        assert_eq!(MODEL.tag[12..], [0; 4]);
        match (m.supply, MODEL.supply) {
            (Supply::Battery, FSupply::Battery2S) => {}
            (Supply::Fixed { amber_mv, red_mv }, FSupply::Fixed13v8 { amber_mv: a, red_mv: r }) => {
                assert_eq!((amber_mv, red_mv), (a, r))
            }
            (c, f) => panic!("supply: Console {c:?}, ferrite {f:?}"),
        }
        // Every radio's link writes layout 3's writable ranges (GOAL-14 lifted for storing).
        assert_eq!(m.spi_writes, !ferrite_core::layout::WRITABLE.is_empty());
        assert_eq!(m.update == Update::Btf, m.id == RT950);
    }

    /// The RT-950's entry is the one the firmware checks (`.btf`) already use.
    #[test]
    fn rt950_is_the_btf_radio() {
        let m = by_id(RT950).unwrap();
        assert_eq!(m.app_base, crate::firmware::APP_BASE);
        assert_eq!(m.tag.as_bytes(), crate::firmware::MODEL_TAG);
        assert!(m.spi_writes && m.install && m.bluetooth);
    }

    #[test]
    fn ids_unique_and_known() {
        for (i, m) in MODELS.iter().enumerate() {
            assert!(MODELS[i + 1..].iter().all(|n| n.id != m.id && n.slug != m.slug));
            assert_eq!(m.tag.len(), 12);
        }
        assert_eq!(by_id(RM08).unwrap().screen, (320, 240));
        assert!(by_id(0).is_none() && by_id(3).is_none());
    }
}
