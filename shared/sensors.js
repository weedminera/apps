'use strict';
/**
 * sensors.js - what a readout slot can show (both apps). Only values the car really sends us (hud.js reads them);
 * nothing is made up. A layout names its slots ("slots": [{ id, where, default }]) and its text widgets show
 *   {{slot:<id>}}      the value            {{slotHead:<id>}}   the name, upper case (the box's heading)
 *   {{slotUnit:<id>}}  the unit, upper case {{slotSuffix:<id>}} '°' for temperatures, else nothing
 *   {{slotHeadU:<id>}} the name and, unless the value carries a °, its unit ("FUEL %": a slot with no unit box)
 *   {{slotHeadS:<id>}} the short name where a theme has less room ("short", else the name: M's slot rows)
 * The pick per layout and slot is kept in <data>/slots.json (hud.js slotSensor / setSlot).
 *
 * Each sensor: id, name (the page), cat (the page's chips), head (upper case, the cluster's heading fonts), tok (a
 * hud.js token, the value; digits, '.', ':' and '-' only, so it fits every value font), unit(us) (upper case; its
 * .kind says which units setting `us` comes from, see imperial).
 * Plain Node 8 (the car's 8.16.2).
 */
const CATS = ['Engine', 'Temps', 'Chassis', 'Fuel', 'Tyres', 'Drive'];
const T = (us) => (us ? '°F' : '°C');
const P = (us) => (us ? 'PSI' : 'BAR');
const KW = (us) => (us ? 'HP' : 'KW');
T.kind = 'temp'; P.kind = 'pressure'; KW.kind = 'power';      // which units setting their `us` follows (imperial below)

/**
 * Whether `kind` ('temp', 'pressure', anything else = speed) shows in US units. get(key) -> a setting. Cluster Themes
 * has Temperature, Pressure and Power settings (issues #24, #32, #37: mph with °C and psi in the UK, km/h with hp); "speed" (Match speed, the
 * default) or no such setting (HUD Widgets) follows Units.
 */
function imperial(get, kind) {
    const v = kind === 'temp' ? get('tempUnits') : kind === 'pressure' ? get('pressureUnits') : kind === 'power' ? get('powerUnits') : null;
    if (v === 'f' || v === 'psi' || v === 'hp') return true;
    if (v === 'c' || v === 'bar' || v === 'kw') return false;
    return get('units') === 'us';
}

const LIST = [
    { id: 'rpm', name: 'Engine speed', cat: 'Engine', head: 'RPM', tok: 'rpm', unit: () => '' },
    { id: 'boost', name: 'Boost', cat: 'Engine', head: 'BOOST', tok: 'boost', unit: P },
    // knock control's ignition retard, the worst cylinder (hud.js KNOCK_CYL; MHD's "Cyl1..6 Timing Cor"), degrees, 0 or negative
    { id: 'knock', name: 'Timing correction (knock), worst cylinder', cat: 'Engine', head: 'TIMING CORR', short: 'TIMING', tok: 'knock', unit: () => '', suffix: '°' },
    { id: 'torque', name: 'Engine torque', cat: 'Engine', head: 'TORQUE', tok: 'torque', unit: (us) => (us ? 'LB-FT' : 'NM') },
    { id: 'power', name: 'Power', cat: 'Engine', head: 'POWER', tok: 'power', unit: KW },
    { id: 'torquePct', name: 'Torque, % of max', cat: 'Engine', head: 'TORQUE', tok: 'torquePct', unit: () => '%' },
    { id: 'powerPct', name: 'Power, % of max', cat: 'Engine', head: 'POWER', tok: 'powerPct', unit: () => '%' },
    { id: 'oil', name: 'Oil temperature', cat: 'Temps', head: 'OIL', tok: 'oil', unit: T, suffix: '°' },
    { id: 'coolant', name: 'Coolant temperature', cat: 'Temps', head: 'COOLANT', tok: 'coolant', unit: T, suffix: '°' },
    { id: 'intake', name: 'Intake air temperature', cat: 'Temps', head: 'INTAKE', tok: 'intake', unit: T, suffix: '°' },
    { id: 'ambient', name: 'Outside temperature', cat: 'Temps', head: 'OUTSIDE', tok: 'ambientN', unit: T, suffix: '°' },
    { id: 'speed', name: 'Speed', cat: 'Chassis', head: 'SPEED', tok: 'speed', unit: (us) => (us ? 'MPH' : 'KM/H') },
    { id: 'gLat', name: 'Cornering g', cat: 'Chassis', head: 'LAT G', tok: 'gLat', unit: () => 'G' },
    { id: 'gLong', name: 'Braking / accel g', cat: 'Chassis', head: 'LONG G', tok: 'gLong', unit: () => 'G' },
    { id: 'fuel', name: 'Fuel level', cat: 'Fuel', head: 'FUEL', tok: 'fuelPct', unit: () => '%' },
    { id: 'range', name: 'Range', cat: 'Fuel', head: 'RANGE', tok: 'range', unit: (us) => (us ? 'MI' : 'KM') },
    // flex fuel: the ethanol content the engine unit runs on (ethanol.js: an MHD flex-fuel ROM's memory, or OBD PID 52)
    { id: 'ethanol', name: 'Ethanol content', cat: 'Fuel', head: 'ETHANOL', tok: 'ethanol', unit: () => '%' },
    // plug-in hybrids (330e, X5 45e ...): the high-voltage battery's charge, read from its battery unit (hud.js HV_SOC)
    { id: 'hvSoc', name: 'Hybrid battery (plug-in hybrids)', cat: 'Fuel', head: 'BATTERY', tok: 'hvSoc', unit: () => '%' },
    { id: 'tyrePFL', name: 'Tyre pressure, front left', cat: 'Tyres', head: 'FL', tok: 'tyreP:FL', unit: P },
    { id: 'tyrePFR', name: 'Tyre pressure, front right', cat: 'Tyres', head: 'FR', tok: 'tyreP:FR', unit: P },
    { id: 'tyrePRL', name: 'Tyre pressure, rear left', cat: 'Tyres', head: 'RL', tok: 'tyreP:RL', unit: P },
    { id: 'tyrePRR', name: 'Tyre pressure, rear right', cat: 'Tyres', head: 'RR', tok: 'tyreP:RR', unit: P },
    { id: 'tyreTFL', name: 'Tyre temperature, front left', cat: 'Tyres', head: 'FL', tok: 'tyreT:FL', unit: T, suffix: '°' },
    { id: 'tyreTFR', name: 'Tyre temperature, front right', cat: 'Tyres', head: 'FR', tok: 'tyreT:FR', unit: T, suffix: '°' },
    { id: 'tyreTRL', name: 'Tyre temperature, rear left', cat: 'Tyres', head: 'RL', tok: 'tyreT:RL', unit: T, suffix: '°' },
    { id: 'tyreTRR', name: 'Tyre temperature, rear right', cat: 'Tyres', head: 'RR', tok: 'tyreT:RR', unit: T, suffix: '°' },
    { id: 'shiftAt', name: 'Shift point', cat: 'Drive', head: 'SHIFT AT', tok: 'shiftAt', unit: () => '' },
    { id: 'lastShift', name: 'Last shift', cat: 'Drive', head: 'LAST SHIFT', short: 'SHIFTED', tok: 'lastShift', unit: () => '' },
    { id: 'time', name: 'Clock', cat: 'Drive', head: 'TIME', tok: 'time', unit: null },
];
const BY_ID = {};
LIST.forEach((s) => { BY_ID[s.id] = s; });

module.exports = { CATS, LIST, get: (id) => BY_ID[id] || null, imperial };
