// =============================================================================
// ALERT v1.1: Automated Landslide Early Risk Tracker
//             ID Threshold + Runout Model + Building Exposure
// =============================================================================
// Author      : Yunus
// Version     : 1.1
// Last Updated: 2026/08/12
//
// CHANGES FROM v1.0:
//   • forecastRisk(): fixed "latest cycle" selection — now sorts by
//     forecast_reference_time (most recent INIT time) instead of
//     system:time_start (which could lock onto a stale cycle whose far-out
//     steps had a later valid time than the newest cycle's early steps).
//   • forecastRisk(): baseline is no longer fixed at forecast_hours = 0.
//     It now uses the step nearest to elapsed hours since init, so
//     target − baseline correctly represents "next N hours from NOW",
//     not "next N hours from whenever the cycle happened to initialize".
//   • Antecedent rainfall: simple 3-day IMERG sum (no decay/saturation
//     curve), added to P6/P24/forecast totals via a single weight slider.
//   • Added a susceptibility min/max diagnostic print + status warning to
//     help catch the "current risk always green" issue, which is almost
//     always caused by the susceptibility asset not being on a clean 1–5
//     integer scale (e.g. GLS stores probabilities/continuous values, and
//     .round().clamp(1,5) silently collapses everything to class 1).
//
// ── DATA SOURCES ──────────────────────────────────────────────────────────────
//   Rainfall (obs) : NASA/GPM_L3/IMERG_V07                   30-min, ~0.1°
//   Rainfall (fc)  : ECMWF/NRT_FORECAST/IFS/OPER             total_precipitation (m)
//   Susceptibility : projects/ee-yunusiiser/assets/dnnKerala  (WG DNN)
//                  : projects/ee-yunusiiser/assets/gls         (Global GLS)
//   Bias           : projects/ee-yunusiiser/assets/bias_asset  (WG only)
//   DEM            : NASA/NASADEM_HGT/001                     30 m
//   Flow accum.    : WWF/HydroSHEDS/15ACC                     15 arc-sec
//   Buildings      : GOOGLE/Research/open-buildings/v3/polygons
//
// ── WORKFLOW ──────────────────────────────────────────────────────────────────
//   Step 1 → Warning tab  : run IMERG + ECMWF warning layers
//   Step 2 → Runout tab   : run runout model (requires Warning)
//   Step 3 → Buildings tab: run exposure (requires Runout)
// =============================================================================

ui.root.clear();

// =============================================================================
// CONSTANTS & DEFAULTS
// =============================================================================

var ASSET_WG   = 'projects/ee-yunusiiser/assets/dnnKerala';
var ASSET_GLS  = 'projects/ee-yunusiiser/assets/gls';
var DEFAULT_BIAS          = 'projects/ee-yunusiiser/assets/bias_asset';
var DEFAULT_A             = 9.16;
var DEFAULT_B             = -0.35;
var DEFAULT_REACH_ANGLE   = 11;
var DEFAULT_TRIGGER_LVL   = 3;
var DEFAULT_MAX_SEARCH    = 3000;
var DEFAULT_SUS_THRESHOLD = 3;
var DEFAULT_ANT_WEIGHT    = 0.3;

// Kernel safety: kernel px = maxSearchM / RUNOUT_SCALE  (must stay < 512)
// At 3000 m / 90 m = 33 px — well within limit.
var RUNOUT_SCALE = 90;

var WARN_PALETTE = ['#00b050','#ffff00','#ff9900','#ff0000'];
var WARN_NAMES   = ['1 – Advisory','2 – Watch','3 – Warning','4 – Emergency'];
var SUS_PALETTE  = ['#08306b','#4292c6','#9ecae1','#fb6a4a','#cb181d'];
var SUS_NAMES    = ['1 – Very Low','2 – Low','3 – Moderate','4 – High','5 – Very High'];
var DATE_REGEX   = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

// =============================================================================
// REGION THRESHOLD PRESETS
//
// Each entry: { label, a, b, ref, durRange }
//   label    — shown in the dropdown
//   a / b    — I = a · D^b  coefficients
//   ref      — citation shown in the info label
//   durRange — valid duration range (hours) shown as a hint
//
// Sources drawn from the published catalogue supplied by the user.
// Western Ghats uses the project-specific DNN-calibrated values (default).
// =============================================================================

var REGION_PRESETS = {
  // ── Western Ghats (project default) ───────────────────────────────────────
  'wg_dnn': {
    label:    'Western Ghats / Kerala — DNN calibrated (project default)',
    a: 9.16,  b: -0.35,
    ref:      'Project-specific DNN calibration (IISER)',
    durRange: '6–24 h',
    lon: 76.5, lat: 10.5, zoom: 7
  },

  // ── Global ─────────────────────────────────────────────────────────────────
  'global_caine1980': {
    label:    'Global — Caine (1980)',
    a: 14.82, b: -0.39,
    ref:      'Caine (1980), N=73, global',
    durRange: '0.167–500 h',
    lon: 0, lat: 20, zoom: 2
  },
  'global_guzzetti2008': {
    label:    'Global — Guzzetti et al. (2008)',
    a: 2.20,  b: -0.44,
    ref:      'Guzzetti et al. (2008), N=2626, 1% exceedance, global',
    durRange: '0.1–1000 h',
    lon: 0, lat: 20, zoom: 2
  },
  'global_jia2020': {
    label:    'Global — Jia et al. (2020)',
    a: 2.57,  b: -0.48,
    ref:      'Jia et al. (2020), N=5045, 22% exceedance, global',
    durRange: '3–1000 h',
    lon: 0, lat: 20, zoom: 2
  },

  // ── Italy (national / continental) ────────────────────────────────────────
  'italy_guzzetti2025': {
    label:    'Italy — Guzzetti et al. (2025)  [recommended for Italy]',
    a: 5.30,  b: -0.61,
    ref:      'Guzzetti et al. (2025), N=2000, 1% exceedance, Italy national',
    durRange: '1–1212 h',
    lon: 12.5, lat: 42.5, zoom: 6
  },
  'italy_brunetti2010': {
    label:    'Italy — Brunetti et al. (2010)',
    a: 12.17, b: -0.64,
    ref:      'Brunetti et al. (2010), N=753, 5% exceedance, Italy national',
    durRange: '0.2–1440 h',
    lon: 12.5, lat: 42.5, zoom: 6
  },
  'italy_peruccacci2017': {
    label:    'Italy — Peruccacci et al. (2017)',
    a: 7.70,  b: -0.61,
    ref:      'Peruccacci et al. (2017), N=2309, 5% exceedance, Italy national',
    durRange: '1–1212 h',
    lon: 12.5, lat: 42.5, zoom: 6
  },
  'italy_guzzetti2007_cadses': {
    label:    'Central-East Europe (CADSES) — Guzzetti et al. (2007)',
    a: 9.40,  b: -0.56,
    ref:      'Guzzetti et al. (2007), N=663, 2% exceedance, CADSES continental',
    durRange: '0.1–10000 h',
    lon: 20.0, lat: 45.0, zoom: 4
  },

  // ── Japan ─────────────────────────────────────────────────────────────────
  'japan_jibson1989': {
    label:    'Japan — Jibson (1989)',
    a: 39.71, b: -0.62,
    ref:      'Jibson (1989), Japan national',
    durRange: '0.5–12 h',
    lon: 138.0, lat: 36.5, zoom: 5
  },
  'japan_saito2010': {
    label:    'Japan — Saito et al. (2010)',
    a: 2.18,  b: -0.26,
    ref:      'Saito et al. (2010), N=1174, 2% exceedance, Japan national',
    durRange: '3–537 h',
    lon: 138.0, lat: 36.5, zoom: 5
  },

  // ── Taiwan-China ─────────────────────────────────────────────────────────────────
  'taiwan_chen2015': {
    label:    'Taiwan — Chen (2015)',
    a: 18.10, b: -0.17,
    ref:      'Chen et al. (2015), Taiwan national',
    durRange: '2–71 h',
    lon: 121.0, lat: 23.5, zoom: 5
  },
  'China_Li2025': {
    label:    'China — Li et al. (2025)',
    a: 28.07,  b: -0.77,
    ref:      'Li et al. (2025), Southwest China',
    durRange: '3–473 h',
    lon: 97.0, lat: 26.5, zoom: 5
  },

  // ── India ─────────────────────────────────────────────────────────────────
  'india_darjeeling_mandal2021': {
    label:    'India — Darjeeling-Sikkim Himalayas, Mandal & Sarkar (2021)',
    a: 20.10, b: -0.45,
    ref:      'Mandal & Sarkar (2021), N=267, 0% exceedance, NH-10 corridor India',
    durRange: '24–216 h',
    lon: 88.4, lat: 27.1, zoom: 9
  },
  'india_sikkim_harilal2019': {
    label:    'India — Sikkim, Harilal et al. (2019)',
    a: 43.26, b: -0.78,
    ref:      'Harilal et al. (2019), N=88, 0% exceedance, Sikkim India',
    durRange: '24–720 h',
    lon: 88.5, lat: 27.5, zoom: 9
  },
  'india_wayanad_abraham2020': {
    label:    'India — Wayanad District, Abraham et al. (2020b)',
    a: 2.09,  b: -0.24,
    ref:      'Abraham et al. (2020b), N=123, 5% exceedance, Wayanad India',
    durRange: '24–913 h',
    lon: 76.1, lat: 11.6, zoom: 10
  },
  'india_idukki_abraham2019': {
    label:    'India — Idukki District, Abraham et al. (2019)',
    a: 0.90,  b: -0.16,
    ref:      'Abraham et al. (2019), N=225, 5% exceedance, Idukki India',
    durRange: '24–744 h',
    lon: 77.0, lat: 10.0, zoom: 9
  },
  'india_kashmir_shah2024': {
    label:    'India — Kashmir Valley, Shah et al. (2024)',
    a: 1.1953, b: -0.352,
    ref:      'Shah et al. (2024), N=156, 1% exceedance, Kashmir India',
    durRange: '24–360 h',
    lon: 74.8, lat: 34.1, zoom: 8
  },

  // ── South Korea ───────────────────────────────────────────────────────────
  'korea_kim2021': {
    label:    'South Korea — Kim et al. (2021)',
    a: 10.40, b: -0.31,
    ref:      'Kim et al. (2021), N=613, 2% exceedance, South Korea national',
    durRange: '4–84 h',
    lon: 127.5, lat: 36.5, zoom: 7
  },

  // ── China ─────────────────────────────────────────────────────────────────
  'china_ma2015_zhejiang': {
    label:    'China — Zhejiang Province, Ma et al. (2015)',
    a: 52.86, b: -0.45,
    ref:      'Ma et al. (2015), N=1569, Zhejiang China regional',
    durRange: '1–24 h',
    lon: 120.2, lat: 29.1, zoom: 7
  },
  'china_he2020': {
    label:    'China — He et al. (2020)',
    a: 0.53,  b: -0.30,
    ref:      'He et al. (2020), N=276, 10% exceedance, China national',
    durRange: '1–44 h',
    lon: 104.0, lat: 35.0, zoom: 4
  },

  // ── Slovenia ──────────────────────────────────────────────────────────────
  'slovenia_jordanova2020': {
    label:    'Slovenia — Jordanova et al. (2020)',
    a: 6.80,  b: -0.60,
    ref:      'Jordanova et al. (2020), N=368, 5% exceedance, Slovenia national',
    durRange: '2–1149 h',
    lon: 14.8, lat: 46.1, zoom: 8
  },

  // ── Malaysia ──────────────────────────────────────────────────────────────
  'malaysia_maturidi2021': {
    label:    'Malaysia — Peninsular, Maturidi et al. (2021)',
    a: 17.50, b: -0.722,
    ref:      'Maturidi et al. (2021), N=37, Peninsular Malaysia',
    durRange: '1–263 h',
    lon: 102.5, lat: 3.8, zoom: 7
  },

  // ── Sri Lanka ─────────────────────────────────────────────────────────────
  'srilanka_nawagamuwa2017': {
    label:    'Sri Lanka — Nawagamuwa & Perera (2017)',
    a: 14.02, b: -0.30,
    ref:      'Nawagamuwa & Perera (2017), N=7, Sri Lanka national',
    durRange: '1–12 h',
    lon: 80.7, lat: 7.8, zoom: 8
  },

  // ── France (Alps) ─────────────────────────────────────────────────────────
  'france_alps_barthelemy2025': {
    label:    'France — Alpes-Maritimes, Barthélemy et al. (2025)',
    a: 8.29,  b: -0.69,
    ref:      'Barthélemy et al. (2025), N=218, 5% exceedance, French Alps',
    durRange: '3–169 h',
    lon: 7.2, lat: 43.9, zoom: 9
  },

  // ── Spain (Pyrenees) ──────────────────────────────────────────────────────
  'spain_pyrenees_oorthuis2023': {
    label:    'Spain — Central Pyrenees, Oorthuis et al. (2023)',
    a: 11.03, b: -0.75,
    ref:      'Oorthuis et al. (2023), N=37, 13.5% exceedance, Pyrenees Spain',
    durRange: '0.3–7 h',
    lon: 1.0, lat: 42.5, zoom: 9
  }
};

// =============================================================================
// SHARED STATE  (Warning → Runout → Buildings pipeline)
// =============================================================================

var _sus          = null;   // ee.Image susceptibility
var _roi          = null;   // ee.Geometry region of interest
var _warn_now     = null;   // ee.Image current warning (IMERG)
var _warn_24h     = null;   // ee.Image 24 h forecast warning (ECMWF), null in historical mode
var _runoutResult = null;   // object returned by computeRunout()

// =============================================================================
// UI LAYOUT
// =============================================================================

var panel = ui.Panel({style: {width: '430px', padding: '10px'}});
var map   = ui.Map();
map.setOptions('HYBRID');
ui.root.insert(0, panel);
ui.root.add(map);

// ── Helpers ───────────────────────────────────────────────────────────────────

function sectionLabel(txt) {
  return ui.Label(txt, {
    fontSize: '11px', fontWeight: 'bold', color: '#555',
    margin: '10px 0 4px 0', padding: '2px 6px', backgroundColor: '#f0f0f0'
  });
}

// Returns {widget, box} — caller adds widget to the panel/tab
function makeInput(labelTxt, defaultVal, placeholder) {
  var box = ui.Textbox({value: String(defaultVal !== undefined ? defaultVal : ''),
                        placeholder: placeholder || ''});
  var widget = ui.Panel([
    ui.Label(labelTxt, {fontSize: '11px', fontWeight: 'bold',
                        color: '#333', margin: '5px 0 2px 0'}),
    box
  ]);
  return {widget: widget, box: box};
}

// ── Title ─────────────────────────────────────────────────────────────────────

panel.add(ui.Label('ALERT v1.1', {fontWeight: 'bold', fontSize: '17px', margin: '0 0 2px 0'}));
panel.add(ui.Label(
  'Automated Landslide Early Risk Tracker  ·  Warning | Runout | Buildings',
  {fontSize: '11px', color: '#666', margin: '0 0 8px 0'}
));

// =============================================================================
// SECTION A: SHARED CONFIGURATION (above tabs)
// =============================================================================

// ── Susceptibility dropdown ───────────────────────────────────────────────────

panel.add(sectionLabel('── Susceptibility Dataset ──'));
panel.add(ui.Label('Select model:', {fontSize: '11px', fontWeight: 'bold',
                                     color: '#333', margin: '4px 0 2px var0'}));

var susSelect = ui.Select({
  items: [
    {label: 'Western Ghats — DNN (regional, Kerala/WG)', value: 'wg'},
    {label: 'Global — NASA GLS (1 km, worldwide)',        value: 'gls'}
  ],
  value: 'gls',
  style: {width: '100%', margin: '0 0 4px 0'}
});
panel.add(susSelect);

// ── Optional: User-specified assets ─────────────────────────────────────────

panel.add(ui.Label('Optional override assets (advanced users)', {
  fontSize: '11px', fontWeight: 'bold', color: '#333', margin: '6px 0 2px 0'
}));

var userSusRow = makeInput(
  'Custom susceptibility asset (overrides selection above)',
  '',
  'projects/.../assets/custom_sus'
);
panel.add(userSusRow.widget);
var userSusBox = userSusRow.box;

var userBiasRow = makeInput(
  'Custom bias asset (overrides bias input above)',
  '',
  'projects/.../assets/custom_bias'
);
panel.add(userBiasRow.widget);
var userBiasBox = userBiasRow.box;

// Bias asset (WG only)
var biasRow = makeInput('Bias correction asset  (ECMWF ↔ IMERG)', DEFAULT_BIAS);
panel.add(biasRow.widget);
var biasBox = biasRow.box;

var glsBiasNote = ui.Label(
  '⚠ Global (GLS) mode: bias correction is disabled — raw ECMWF precipitation used.',
  {fontSize: '10px', color: '#884400', margin: '0 0 4px 0', shown: false}
);
panel.add(glsBiasNote);

susSelect.onChange(function(val) {
  var isWG = (val === 'wg');
  biasRow.widget.style().set('shown', isWG);
  glsBiasNote.style().set('shown', !isWG);
});

// ── ID Threshold ──────────────────────────────────────────────────────────────

panel.add(sectionLabel('── ID Threshold  I = a · D^b ──'));

panel.add(ui.Label('Region / literature preset:', {
  fontSize: '11px', fontWeight: 'bold', color: '#333', margin: '4px 0 2px 0'
}));

// Build dropdown items list from REGION_PRESETS object
var presetItems = [];
presetItems.push({label: '— Select a region preset —', value: 'none'});
var presetKeys = Object.keys(REGION_PRESETS);
for (var pi = 0; pi < presetKeys.length; pi++) {
  presetItems.push({
    label: REGION_PRESETS[presetKeys[pi]].label,
    value: presetKeys[pi]
  });
}

var regionPresetSelect = ui.Select({
  items:  presetItems,
  value:  'wg_dnn',         // default = Western Ghats
  style:  {width: '100%', margin: '0 0 2px 0'}
});
panel.add(regionPresetSelect);

// Info label — shows citation + valid duration range after selection
var presetInfoLabel = ui.Label(
  'Ref: Project-specific DNN calibration (IISER)  |  Valid: 6–24 h',
  {fontSize: '10px', color: '#336699', margin: '0 0 6px 2px'}
);
panel.add(presetInfoLabel);

// onChange handler — update a/b boxes, info label, and fly the map to the region
regionPresetSelect.onChange(function(key) {
  if (key === 'none' || !REGION_PRESETS[key]) {
    presetInfoLabel.setValue('Select a preset to auto-fill a and b.');
    return;
  }
  var p = REGION_PRESETS[key];
  aBox.setValue(String(p.a));
  bBox.setValue(String(p.b));
  presetInfoLabel.setValue('Ref: ' + p.ref + '  |  Valid: ' + p.durRange);
  map.setCenter(p.lon, p.lat, p.zoom);
});

// ── a / b inputs (unchanged — preset just writes values into these) ───────────
var aRow  = makeInput('Coefficient a  (mm/hr at D = 1 hr)', DEFAULT_A,  'e.g. 9.16');
var bRow  = makeInput('Exponent b  (must be negative)',      DEFAULT_B,  'e.g. -0.35');
panel.add(aRow.widget);
panel.add(bRow.widget);
var aBox = aRow.box, bBox = bRow.box;

// ── Antecedent Rainfall (3-day, simple sum) ────────────────────────────────────

//panel.add(sectionLabel('── Antecedent Rainfall (3-day) ──'));

var awRow = makeInput('Antecedent weight  (0–1; fraction of 3-day rain added to totals)',
                      DEFAULT_ANT_WEIGHT, 'e.g. 0.3');
//panel.add(awRow.widget);
var antWeightBox = awRow.box;

var antNote = ui.Label(
  '3-day antecedent rainfall (IMERG, prior to current storm window) is summed ' +
  'directly and added to P6/P24 (and forecast totals), scaled by this weight.',
  {fontSize: '10px', color: '#666', margin: '0 0 6px 0'}
);
//panel.add(antNote);

// ── Time & Region ─────────────────────────────────────────────────────────────

panel.add(sectionLabel('── Time & Region ──'));
var dateRow = makeInput('Historical date  YYYY-MM-DD  (leave empty = real-time)', '', 'YYYY-MM-DD');
var geomRow = makeInput('Clip geometry asset  (leave empty = susceptibility extent)', '',
                        'projects/.../assets/boundary');
panel.add(dateRow.widget);
panel.add(geomRow.widget);
var dateBox = dateRow.box, geomBox = geomRow.box;

// =============================================================================
// TAB BAR
// =============================================================================

panel.add(ui.Label('── Run Modules ──', {
  fontSize: '11px', fontWeight: 'bold', color: '#555',
  margin: '12px 0 4px 0', padding: '2px 6px', backgroundColor: '#f0f0f0'
}));

var tabBar = ui.Panel({
  layout: ui.Panel.Layout.Flow('horizontal'),
  style: {margin: '4px 0 0 0'}
});
panel.add(tabBar);

var contentArea = ui.Panel({style: {margin: '0', padding: '0'}});
panel.add(contentArea);

var TAB_LABELS = ['⚠  Warning', '↘  Runout', '🏠  Buildings'];
var tabBtns   = [];
var tabPanels = [ui.Panel(), ui.Panel(), ui.Panel()];

function activateTab(idx) {
  contentArea.clear();
  contentArea.add(tabPanels[idx]);
  for (var i = 0; i < tabBtns.length; i++) {
    tabBtns[i].style().set(
      'backgroundColor', i === idx ? '#d0e8ff' : '#ffffff'
    );
  }
}

for (var ti = 0; ti < 3; ti++) {
  (function(idx) {
    var btn = ui.Button({
      label: TAB_LABELS[idx],
      style: {margin: '0 3px 0 0', fontSize: '11px', backgroundColor: '#ffffff'}
    });
    btn.onClick(function() { activateTab(idx); });
    tabBar.add(btn);
    tabBtns.push(btn);
  })(ti);
}

// =============================================================================
// TAB 1 — WARNING
// =============================================================================

var warnTab    = tabPanels[0];
var warnStatus = ui.Label('Configure settings above, then click Run.',
                           {fontSize: '11px', color: '#444'});
var warnRunBtn = ui.Button({label: '▶  Run Warning Levels', style: {margin: '10px 0 4px 0'}});
warnTab.add(warnRunBtn);
warnTab.add(warnStatus);

// =============================================================================
// TAB 2 — RUNOUT
// =============================================================================

var runoutTab = tabPanels[1];

runoutTab.add(sectionLabel('── Runout Model Parameters ──'));

var raRow  = makeInput('Reach angle θ (°)  —  8–15° debris flow, 15–25° slides',
                       DEFAULT_REACH_ANGLE, 'e.g. 11');
var tlRow  = makeInput('Min warning level to initiate runout  (1–4)',
                       DEFAULT_TRIGGER_LVL, 'e.g. 3');
var msRow  = makeInput('Max runout search radius  (metres; max 10 000)',
                       DEFAULT_MAX_SEARCH, 'e.g. 3000');
runoutTab.add(raRow.widget);
runoutTab.add(tlRow.widget);
runoutTab.add(msRow.widget);
var reachAngleBox = raRow.box, triggerLvlBox = tlRow.box, maxSearchBox = msRow.box;

runoutTab.add(ui.Label('Flow channeling  (HydroSHEDS ACC)',
  {fontSize: '11px', fontWeight: 'bold', color: '#333', margin: '5px 0 2px 0'}));
var channelingCheck = ui.Checkbox({
  label: 'Reduce reach angle in channels (longer runout in valleys)',
  value: true
});
runoutTab.add(channelingCheck);

var runoutStatus = ui.Label('⚠ Run the Warning tab first.',
                             {fontSize: '11px', color: '#b05000'});
var runoutRunBtn = ui.Button({label: '▶  Run Runout Model', style: {margin: '10px 0 4px 0'}});
runoutTab.add(runoutRunBtn);
runoutTab.add(runoutStatus);

// =============================================================================
// TAB 3 — BUILDINGS
// =============================================================================

var bldgTab = tabPanels[2];

bldgTab.add(sectionLabel('── Building Exposure Parameters ──'));

var stRow = makeInput('Min susceptibility class to flag buildings  (1–5)',
                      DEFAULT_SUS_THRESHOLD, 'e.g. 3');
var cfRow = makeInput('Min building confidence score  (0–1; 0.7 recommended)',
                      0.7, 'e.g. 0.7');
bldgTab.add(stRow.widget);
bldgTab.add(cfRow.widget);
var susThreshBox = stRow.box, confBox = cfRow.box;

var bldgStatus   = ui.Label('⚠ Run the Runout tab first.',
                              {fontSize: '11px', color: '#b05000'});
var bldgRunBtn   = ui.Button({label: '▶  Run Building Exposure', style: {margin: '10px 0 4px 0'}});
var exposurePanel = ui.Panel({style: {margin: '6px 0 0 0', padding: '6px',
                                      backgroundColor: '#fff8e1'}});
bldgTab.add(bldgRunBtn);
bldgTab.add(bldgStatus);
bldgTab.add(exposurePanel);

// Activate Warning tab by default
activateTab(0);

// =============================================================================
// LEGEND
// =============================================================================

var legend = ui.Panel({
  layout: ui.Panel.Layout.flow('horizontal'),
  style: {
    position: 'bottom-right',
    padding: '6px 10px',
    backgroundColor: 'rgba(255,255,255,0.82)',
    border: '1px solid lightgray'
  }
});

function legendRow(color, label) {
  var row = ui.Panel({
    layout: ui.Panel.Layout.flow('horizontal'),
    style: {margin: '1px 0'}
  });

  row.add(ui.Label('', {
    backgroundColor: color,
    padding: '6px',
    margin: '0 5px 0 0'
  }));

  row.add(ui.Label(label, {
    fontSize: '10px',
    margin: '0 8px 0 0'
  }));

  return row;
}

function legendSection(title) {

  var panel = ui.Panel({
    style: {margin: '0 18px 0 0'}
  });

  panel.add(ui.Label(title, {
    fontWeight: 'bold',
    fontSize: '11px',
    margin: '0 0 3px 0'
  }));

  return panel;
}

// ── Warning levels ─────────────────────────────────────────────────────────

var warningPanel = legendSection('Warning levels');
for (var i = 0; i < 4; i++) {
  warningPanel.add(legendRow(WARN_PALETTE[i], WARN_NAMES[i]));
}
legend.add(warningPanel);

// ── Susceptibility ────────────────────────────────────────────────────────

var susPanel = legendSection('Susceptibility');
for (var j = 0; j < 5; j++) {
  susPanel.add(legendRow(SUS_PALETTE[j], SUS_NAMES[j]));
}
legend.add(susPanel);

// ── Runout zones ──────────────────────────────────────────────────────────

var runoutPanel = legendSection('Runout zones');
runoutPanel.add(legendRow('#3B8BD4', 'Current'));
runoutPanel.add(legendRow('#185FA5', '24 h forecast'));
legend.add(runoutPanel);

// ── Building exposure ─────────────────────────────────────────────────────

var buildingPanel = legendSection('Building exposure');
buildingPanel.add(legendRow('#888888', 'All buildings'));
buildingPanel.add(legendRow('#FFD700', 'High susceptibility'));
buildingPanel.add(legendRow('#FF8C00', 'In runout zone'));
buildingPanel.add(legendRow('#FF0000', 'Maximum risk'));
legend.add(buildingPanel);

// ── Rainfall ───────────────────────────────────────────────────────────────

var rainPanel = legendSection('Rainfall (mm)');

var rainPalette = [
 '#d4f0ff','#92c5de','#4393c3','#2166ac',
  '#1a9850','#66bd63','#d9ef8b','#fee08b',
  '#fdae61','#f46d43','#d73027','#a50026'
];

var gradient = ee.Image.pixelLonLat().select('longitude');
var legendImage = gradient.visualize({min: 0, max: 100, palette: rainPalette});

rainPanel.add(ui.Thumbnail({
  image: legendImage,
  params: {bbox: '0,0,100,10', dimensions: '180x14'},
  style: {stretch: 'horizontal', margin: '2px 0'}
}));

rainPanel.add(ui.Panel([
  ui.Label('0', {fontSize: '9px'}),
  ui.Label('50', {stretch: 'horizontal', textAlign: 'center', fontSize: '9px'}),
  ui.Label('100', {fontSize: '9px'})
], ui.Panel.Layout.flow('horizontal')));

legend.add(rainPanel);

map.add(legend);

// =============================================================================
// INPUT VALIDATION
// =============================================================================

function getSharedInputs() {
  return {
    susMode: susSelect.getValue(),
    biasVal: biasBox.getValue().trim(),
    a:       parseFloat(aBox.getValue()),
    b:       parseFloat(bBox.getValue()),
    dateVal: dateBox.getValue().trim(),
    geomVal: geomBox.getValue().trim()
  };
}

function validateShared(v) {
  if (isNaN(v.a) || aBox.getValue() === '') return '"a" must be a valid number.';
  if (isNaN(v.b) || bBox.getValue() === '') return '"b" must be a valid number.';
  if (v.a <= 0)  return '"a" must be positive.';
  if (v.b >= 0)  return '"b" must be negative (e.g. -0.35).';
  if (v.susMode === 'wg' && v.biasVal === '')
    return 'Bias asset path is required for Western Ghats mode.';
  if (v.dateVal !== '' && !DATE_REGEX.test(v.dateVal))
    return 'Date must be YYYY-MM-DD (e.g. 2024-07-29).';
  if (v.dateVal !== '' && isNaN(new Date(v.dateVal).getTime()))
    return 'Invalid calendar date.';
  return null;
}

function validateAntecedent() {
  var w = parseFloat(antWeightBox.getValue());
  if (isNaN(w) || w < 0 || w > 1) return 'Antecedent weight must be 0–1.';
  return null;
}

function validateRunoutInputs() {
  var ra = parseFloat(reachAngleBox.getValue());
  var tl = parseInt(triggerLvlBox.getValue());
  var ms = parseFloat(maxSearchBox.getValue());
  if (isNaN(ra) || ra < 1  || ra > 45)       return 'Reach angle must be 1°–45°.';
  if (isNaN(tl) || tl < 1  || tl > 4)        return 'Trigger level must be 1, 2, 3, or 4.';
  if (isNaN(ms) || ms < 100 || ms > 10000)   return 'Search radius must be 100–10 000 m.';
  if (ms / RUNOUT_SCALE > 480)
    return ('Search radius (' + ms + ' m) / scale (' + RUNOUT_SCALE +
            ' m) = ' + Math.ceil(ms / RUNOUT_SCALE) +
            ' px, exceeds 480 px safety limit. Reduce radius or increase RUNOUT_SCALE.');
  return null;
}

// =============================================================================
// SAFE SUM HELPER
// =============================================================================

function safeSum(col, bandName) {
  var bn = bandName || 'rain';
  return ee.Image(
    ee.Algorithms.If(
      col.size().gt(0),
      col.sum(),
      ee.Image.constant(0).rename(bn)
    )
  );
}

// =============================================================================
// 1-DAY ANTECEDENT RAINFALL  (simple sum, no decay/saturation)
//
// Sums IMERG rainfall over the 24 hr immediately preceding the current
// storm evaluation window. No exponential weighting — every mm in the
// 24 hr window counts equally.
// =============================================================================

function computeAntecedent1Day(roi, stormStart) {
  var antEnd   = stormStart;                 // ends where the storm window begins
  var antStart = antEnd.advance(-1, 'day');

  var imergAnt = ee.ImageCollection('NASA/GPM_L3/IMERG_V07')
    .filterDate(antStart, antEnd)
    .filterBounds(roi)
    .select('precipitation')
    .map(function(img) { return img.multiply(0.5).rename('rain'); });

  return safeSum(imergAnt, 'rain').rename('P1day');
}

// =============================================================================
// ECMWF FORECAST RISK  —  ELAPSED-TIME CORRECTED
//
// Fixes vs v1.0:
//   1. Selects latest cycle by forecast_reference_time (not system:time_start),
//      so we don't accidentally lock onto an older run whose far-out steps
//      happen to have a later valid time than the newest run's early steps.
//   2. Baseline is no longer fixed at forecast_hours = 0 (init time). Instead
//      it's the step nearest "now" (elapsed hours since init), so that
//      target − baseline truly represents rainfall over the NEXT `hours`
//      from the moment the script runs, not from whenever the cycle happened
//      to initialize.
//
// ECMWF NRT total_precipitation_sfc is cumulative from forecast init (in metres).
// Steps are hourly (coarser further out); we difference two steps to recover
// the accumulated rainfall over the requested future window.
// Bias image = ee.Image.constant(1) in GLS mode → no correction applied.
// =============================================================================

function forecastRisk(hours, end, roi, biasImg) {

  // ── 1. Load ECMWF — date-bounded to avoid full archive scan ───────────────
  var fcAll = ee.ImageCollection('ECMWF/NRT_FORECAST/IFS/OPER')
    .filterBounds(roi)
    .select('total_precipitation_sfc')
    .filterDate(end.advance(-2, 'day'), end.advance(hours + 6, 'hour'));

  // ── 2. Identify the latest INITIALIZED cycle (not latest valid time) ──────
  // ── 2. Get latest ECMWF forecast cycle ─────────────────────────────────────

var latest = ee.Image(
  fcAll.sort('system:time_start', false).first()
);

print('Latest ECMWF image:', latest);

// Use system:time_start as the forecast-cycle initialization time.
// forecast_reference_time is NULL in the current ECMWF NRT collection.

var refTime = ee.Date(
  latest.get('system:time_start')
);

print('Selected forecast cycle:', refTime);

// ── 3. Keep ONLY that forecast cycle ───────────────────────────────────────

// The current ECMWF collection contains forecast steps from the same
// initialized run sharing the same system:time_start.

var fcRun = fcAll
  .filter(
    ee.Filter.eq(
      'system:time_start',
      latest.get('system:time_start')
    )
  )
  .sort('forecast_hours');

print('fcRun size:', fcRun.size());
print(
  'forecast_hours available:',
  fcRun.aggregate_array('forecast_hours')
);

  // ── 3. Elapsed hours between cycle init and "now" (end) ───────────────────
  var elapsedHrs = end.difference(ee.Date(refTime), 'hour');   // can be fractional
  print('Cycle init:', ee.Date(refTime));
  print('Elapsed hours since init:', elapsedHrs);

  // ── 4. Baseline — step nearest to `elapsed` (i.e. "now" within the run) ───
  //     Using the nearest available step >= elapsed avoids picking a step
  //     before "now" (which would double count already-fallen rain) or a
  //     step so far past "now" that near-term rainfall is lost entirely.
  var baselinePool = fcRun.filter(ee.Filter.gte('forecast_hours', elapsedHrs))
                          .sort('forecast_hours');

  var baseline = ee.Image(
    ee.Algorithms.If(
      baselinePool.size().gt(0),
      baselinePool.first(),
      ee.Image.constant(0).rename('total_precipitation_sfc')
    )
  ).rename('total_precipitation_sfc').unmask(0);

  print('Baseline step used (forecast_hours):',
    ee.Algorithms.If(
      baselinePool.size().gt(0),
      ee.Image(baselinePool.first()).get('forecast_hours'),
      'fallback: 0'
    )
  );

  // ── 5. Target — earliest step at or beyond (elapsed + hours) ──────────────
  var targetPool = fcRun.filter(ee.Filter.gte('forecast_hours', elapsedHrs.add(hours)))
                        .sort('forecast_hours');

  print(hours + 'h target step (forecast_hours):',
    ee.Algorithms.If(
      targetPool.size().gt(0),
      ee.Number(ee.Image(targetPool.first()).get('forecast_hours')),
      'No forecast available — window exceeds cycle range'
    )
  );

  // ── 6. Net rainfall = P(target) − P(baseline), same run ───────────────────
  var rain = ee.Image(
    ee.Algorithms.If(
      targetPool.size().gt(0),
      ee.Image(targetPool.first())
        .subtract(baseline)
        .max(0)
        .multiply(1000)                    // m → mm
        .multiply(biasImg.unmask(1)),      // bias correction
      ee.Image.constant(0).rename('total_precipitation_sfc')
    )
  );

  return rain.rename('rain').clamp(0, 300);
}

// =============================================================================
// WARNING CLASSIFIER
// Couples rainfall exceedance ratio R with susceptibility class.
// =============================================================================

function makeWarning(R, sus, roi) {
  var rainClass =
      R.lt(0.6)                    .multiply(1)
  .add(R.gte(0.6).and(R.lt(1.0))  .multiply(2))
  .add(R.gte(1.0).and(R.lt(1.3))  .multiply(3))
  .add(R.gte(1.3)                  .multiply(4));

  // Cap warning level by susceptibility class
  var w = rainClass.min(sus);
  w = w.where(sus.lte(2), w.min(2));   // low sus → max Watch
  w = w.where(sus.eq(3),  w.min(3));   // moderate sus → max Warning
  return w.clamp(1, 4).clip(roi);
}

// =============================================================================
// RUNOUT MODEL  (Fahrböschung / reach-angle method)
// =============================================================================

function computeRunout(warnImg, roi, reachAngleDeg, minWarnLevel, maxSearchM, useChanneling) {

  var dem30 = ee.Image('NASA/NASADEM_HGT/001').select('elevation');
  var proj  = dem30.projection();

  var dem = dem30.reproject({crs: proj, scale: RUNOUT_SCALE}).clip(roi);

  // Binary source mask: pixels at or above the trigger warning level
  var sourcePx = warnImg.gte(minWarnLevel)
    .reproject({crs: proj, scale: RUNOUT_SCALE});

  // Maximum source elevation within search radius (focal max)
  var maxSourceElev = dem.updateMask(sourcePx)
    .focal_max(maxSearchM, 'circle', 'meters');

  // Planimetric distance to nearest source pixel
  var distToSource = sourcePx
    .distance(ee.Kernel.euclidean(maxSearchM, 'meters'));

  var heightDrop = maxSourceElev.subtract(dem);

  // θ = atan(ΔH / D_plan)  in degrees
  var reachAngleImg = heightDrop
    .divide(distToSource.max(1))
    .atan()
    .multiply(180.0 / Math.PI);

  // Effective threshold reach angle (optionally reduced in channels)
  var effThresh = ee.Image.constant(reachAngleDeg);

  if (useChanneling) {
    var flowAcc = ee.Image('WWF/HydroSHEDS/15ACC')
      .select('b1')
      .reproject({crs: proj, scale: RUNOUT_SCALE})
      .clip(roi)
      .max(1);
    // Normalise log10(accumulation) to [0,1] over 4 decades
    var normAcc = flowAcc.log10().clamp(0, 4).divide(4);
    // Channels reduce effective reach angle by up to 30%
    effThresh = ee.Image.constant(reachAngleDeg)
      .multiply(ee.Image.constant(1.0).subtract(normAcc.multiply(0.30)));
  }

  // Three conditions that must all be true for a pixel to enter the runout zone
  var ok_angle = reachAngleImg.gte(effThresh).unmask(0);
  var ok_down  = heightDrop.gt(0).unmask(0);          // downslope only
  var ok_dist  = distToSource.unmask(0).gt(10);        // not the source itself

  var runoutZone = ok_angle.multiply(ok_down).multiply(ok_dist)
    .updateMask(maxSourceElev.mask())
    .selfMask()
    .clip(roi);

  var runoutIntensity = reachAngleImg
    .divide(effThresh)
    .clamp(0, 1)
    .updateMask(runoutZone.mask())
    .clip(roi);

  return {
    zone:          runoutZone,
    intensity:     runoutIntensity,
    reachAngleMap: reachAngleImg.clip(roi),
    sourceMask:    sourcePx.selfMask().clip(roi)
  };
}

// =============================================================================
// BUILDING EXPOSURE
// =============================================================================

function computeBuildingExposure(runoutZone, sus, roi, susThreshold, minConfidence) {

  var buildings = ee.FeatureCollection('GOOGLE/Research/open-buildings/v3/polygons')
    .filterBounds(roi)
    .filter(ee.Filter.gte('confidence', minConfidence));

  var proj30 = ee.Image('NASA/NASADEM_HGT/001').select('elevation').projection();

  var bldgConf = buildings.reduceToImage({
    properties: ['confidence'],
    reducer:    ee.Reducer.max()
  }).reproject({crs: proj30, scale: 30}).unmask(0);

  var allBldg    = bldgConf.gt(0).unmask(0).clip(roi);
  var runoutBin  = runoutZone.unmask(0).gt(0);
  var highSusBin = sus.gte(susThreshold).unmask(0);

  var inRunout  = allBldg.multiply(runoutBin);
  var inHighSus = allBldg.multiply(highSusBin);
  var maxRisk   = allBldg.multiply(runoutBin).multiply(highSusBin);

  var stack = allBldg.rename('all')
    .addBands(inRunout.rename('runout'))
    .addBands(inHighSus.rename('highsus'))
    .addBands(maxRisk.rename('maxrisk'));

  var counts = stack.reduceRegion({
    reducer:    ee.Reducer.sum(),
    geometry:   roi,
    scale:      30,
    bestEffort: true,
    tileScale:  4,
    maxPixels:  1e9
  });

  return {
    buildings:  buildings,
    allBldg:    allBldg.selfMask(),
    inRunout:   inRunout.selfMask(),
    inHighSus:  inHighSus.selfMask(),
    maxRisk:    maxRisk.selfMask(),
    maxRiskVec: buildings.filterBounds(roi),
    counts:     counts
  };
}

// =============================================================================
// TAB 1 HANDLER: WARNING
// =============================================================================

warnRunBtn.onClick(function() {

  var v   = getSharedInputs();
  var err = validateShared(v);
  if (err) { warnStatus.setValue('⚠  ' + err); return; }

  var antErr = validateAntecedent();
  if (antErr) { warnStatus.setValue('⚠  ' + antErr); return; }

  warnStatus.setValue('Running… fetching rainfall and computing warning levels.');
  map.layers().reset();

  // ── Load susceptibility ────────────────────────────────────────────────────
  var userSusVal = userSusBox.getValue().trim();

  var susAsset = (userSusVal !== '')
    ? userSusVal
    : ((v.susMode === 'wg') ? ASSET_WG : ASSET_GLS);

  _sus = ee.Image(susAsset).rename('sus').round().clamp(1, 5);

  // Diagnostic: if the susceptibility asset isn't on a clean 1–5 scale
  // (e.g. GLS storing probabilities/continuous values), rounding + clamping
  // silently collapses it to class 1 everywhere — which is the #1 cause of
  // "current risk always green". Print min/max so it's visible in the Console.
  ee.Image(susAsset).reduceRegion({
    reducer:    ee.Reducer.minMax(),
    geometry:   (v.geomVal !== '') ? ee.FeatureCollection(v.geomVal).geometry()
                                    : ee.Geometry.Rectangle([-165, -53, 176, 71], null, false),
    scale:      5000,
    bestEffort: true,
    maxPixels:  1e8
  }).evaluate(function(d) {
    print('RAW susceptibility asset min/max (pre-round/clamp):', d);
    if (d) {
      var vals = [];
      for (var k in d) { if (d[k] !== null) vals.push(d[k]); }
      var maxVal = Math.max.apply(null, vals);
      if (maxVal <= 1) {
        print('⚠ WARNING: raw susceptibility max ≤ 1 — this looks like a ' +
              'probability/continuous layer, not a 1–5 class map. ' +
              '.round().clamp(1,5) will force everything to class 1 (green). ' +
              'Rescale/reclassify this asset into 1–5 classes before use.');
      }
    }
  });

  // ── Bias image ─────────────────────────────────────────────────────────────
  // GLS mode → constant 1.0 (multiplicative identity = no correction)
  // WG mode  → user-supplied pixel-wise correction layer
  var userBiasVal = userBiasBox.getValue().trim();

  var biasImg = (userBiasVal !== '')
    ? ee.Image(userBiasVal).rename('bias')
    : ((v.susMode === 'wg')
        ? ee.Image(v.biasVal).rename('bias')
        : ee.Image.constant(1).rename('bias'));

  // ── Region of interest (robust handling for GLS vs WG) ──────────────────────
  if (v.geomVal !== '') {
    _roi = ee.FeatureCollection(v.geomVal).geometry();
  } else {
    if (v.susMode === 'wg') {
      _roi = _sus.geometry();   // regional asset → safe
    } else {
      // GLS is global → must avoid using full global geometry (too heavy)
      _roi = ee.Geometry.Rectangle([-165, -53, 176, 71], null, false);
    }
  }

  // ── Time window ────────────────────────────────────────────────────────────
  var historical = (v.dateVal !== '');
  var end   = historical ? ee.Date(v.dateVal).advance(1, 'day') : ee.Date(Date.now());
  var start = end.advance(-24, 'hour');

  // ── IMERG (hindcast / real-time observation) ───────────────────────────────
  var imergAll = ee.ImageCollection('NASA/GPM_L3/IMERG_V07')
    .filterDate(start, end)
    .filterBounds(_roi)
    .select('precipitation')
    .map(function(img) { return img.multiply(0.5).rename('rain'); });

  // 24-hour and 6-hour accumulations
  var P24 = safeSum(imergAll, 'rain');
  var P6  = safeSum(imergAll.filterDate(end.advance(-6, 'hour'), end), 'rain');

 // ── 1-day antecedent rainfall ───────────────────────────────────────────────
var antWeight = parseFloat(antWeightBox.getValue());
var P1day = computeAntecedent1Day(_roi, start);

// Antecedent rainfall is included in CURRENT risk
var P6_eff  = P6.add(P1day.multiply(antWeight));
var P24_eff = P24.add(P1day.multiply(antWeight));

// Exceedance ratios
var R6 = P6_eff
  .divide(6)
  .divide(v.a * Math.pow(6, v.b));

var R24 = P24_eff
  .divide(24)
  .divide(v.a * Math.pow(24, v.b));

var R_now = R6.max(R24);

_warn_now = makeWarning(R_now, _sus, _roi);
_warn_24h = null;


  // ── Display: current observation ──────────────────────────────────────────
  var wVis = {min: 1, max: 4, palette: WARN_PALETTE, opacity: 0.65};
  map.addLayer(_warn_now, wVis, 'Current Risk  (IMERG last 24 h + antecedent)');
  
  
  map.addLayer(P1day,
    {min: 0, max: 100, palette: ['#d4f0ff','#92c5de','#4393c3','#2166ac',
      '#1a9850','#66bd63','#d9ef8b','#fee08b',
      '#fdae61','#f46d43','#d73027','#a50026'], opacity: 0.5},
    '24-hr Antecedent Rainfall (mm)', false);

  // ── ECMWF forecast (real-time mode only) ──────────────────────────────────
  if (!historical) {
    // forecastRisk returns the accumulated rainfall for the NEXT `hours` from `end` (now)
    var P6f  = forecastRisk(6,  end, _roi, biasImg);
var P12f = forecastRisk(12, end, _roi, biasImg);
var P24f = forecastRisk(24, end, _roi, biasImg);

// ── ECMWF forecast risk ────────────────────────────────────────────────────
// IMPORTANT:
// No antecedent rainfall is added to the forecast.
// ECMWF forecast rainfall is evaluated directly against the ID thresholds.

var R6f = P6f
  .divide(6)
  .divide(v.a * Math.pow(6, v.b));

var R12f = P12f
  .divide(12)
  .divide(v.a * Math.pow(12, v.b));

var R24f = P24f
  .divide(24)
  .divide(v.a * Math.pow(24, v.b));
  
  
    var warn_6h  = makeWarning(R6f,  _sus, _roi);
    var warn_12h = makeWarning(R12f, _sus, _roi);
    _warn_24h    = makeWarning(R24f, _sus, _roi);

    var rainPalette = [
      '#d4f0ff','#92c5de','#4393c3','#2166ac',
      '#1a9850','#66bd63','#d9ef8b','#fee08b',
      '#fdae61','#f46d43','#d73027','#a50026'
    ];
    var rainVis = {min: 0, max: 50, palette: rainPalette, opacity: 0.55};

    map.addLayer(P24f, rainVis, 'Rain Forecast 24 h ECMWF');
    map.addLayer(P12f, rainVis, 'Rain Forecast 12 h ECMWF', false);
    map.addLayer(P6f, rainVis, 'Rain Forecast 6 h ECMWF', false);
    map.addLayer(warn_6h,   wVis, 'Landslide Forecast Risk — next 6 h', false);
    map.addLayer(warn_12h,  wVis, 'Landslide Forecast Risk — next 12 h', false);
    map.addLayer(_warn_24h, wVis, 'Landslide Forecast Risk — next 24 h');
  }

  // ── Display: susceptibility ────────────────────────────────────────────────
  var susLabel = (v.susMode === 'wg') ? 'WG DNN' : 'Global GLS';
  map.addLayer(_sus,
    {min: 1, max: 5, palette: SUS_PALETTE, opacity: 0.40},
    'Susceptibility (' + susLabel + ')', false);

  // ── Status message ─────────────────────────────────────────────────────────
  var modeStr   = historical
    ? 'Historical — ' + v.dateVal
    : 'Real-time — ' + new Date().toUTCString();
  var fcStr     = historical ? 'Hindcast only (no forecast in historical mode).' : 'ECMWF 6/12/24 h forecast layers added.';
  var biasStr   = (v.susMode === 'gls') ? '  |  No bias correction (GLS mode).' : '';

  warnStatus.setValue(
    '✓ Warning layers loaded\n' +
    modeStr + biasStr + '\n' +
    fcStr + '\n' +
    'Antecedent weight: ' + antWeight + ' (3-day IMERG sum)\n' +
    'Check Console for susceptibility min/max diagnostic.\n' +
    'Proceed to the Runout tab →'
  );
});

// =============================================================================
// TAB 2 HANDLER: RUNOUT
// =============================================================================

runoutRunBtn.onClick(function() {

  if (!_warn_now || !_sus || !_roi) {
    runoutStatus.setValue('⚠  Run the Warning tab first, then return here.'); return;
  }

  var err = validateRunoutInputs();
  if (err) { runoutStatus.setValue('⚠  ' + err); return; }

  var reachAngleDeg = parseFloat(reachAngleBox.getValue());
  var minWarnLevel  = parseInt(triggerLvlBox.getValue());
  var maxSearchM    = parseFloat(maxSearchBox.getValue());
  var useChanneling = channelingCheck.getValue();

  runoutStatus.setValue('Running runout model…');

  // ── Current runout (from IMERG observation) ────────────────────────────────
  _runoutResult = computeRunout(
    _warn_now, _roi, reachAngleDeg, minWarnLevel, maxSearchM, useChanneling
  );

  map.addLayer(_runoutResult.sourceMask,
    {min: 1, max: 1, palette: ['#ff0000'], opacity: 0.85},
    'Source pixels (warn ≥ ' + minWarnLevel + ')', false);

  map.addLayer(_runoutResult.zone,
    {min: 1, max: 1, palette: ['#3B8BD4'], opacity: 0.55},
    'Runout Zone — current');

  map.addLayer(_runoutResult.intensity,
    {min: 0, max: 1,
     palette: ['#EEEDFE','#AFA9EC','#7F77DD','#534AB7','#3C3489'], opacity: 0.70},
    'Runout Intensity — current', false);

  map.addLayer(_runoutResult.reachAngleMap,
    {min: 0, max: 45, palette: ['white','#B5D4F4','#378ADD','#0C447C'], opacity: 0.45},
    'Reach Angle Map (diagnostic)', false);

  // ── 24 h forecast runout (real-time mode only) ────────────────────────────
  if (_warn_24h) {
    var runout24f = computeRunout(
      _warn_24h, _roi, reachAngleDeg, minWarnLevel, maxSearchM, useChanneling
    );
    map.addLayer(runout24f.zone,
      {min: 1, max: 1, palette: ['#185FA5'], opacity: 0.40},
      'Runout Zone — 24 h forecast', false);
    map.addLayer(runout24f.intensity,
      {min: 0, max: 1,
       palette: ['#EEEDFE','#AFA9EC','#534AB7','#26215C'], opacity: 0.60},
      'Runout Intensity — 24 h forecast', false);
  }

  runoutStatus.setValue(
    '✓ Runout layers loaded\n' +
    'θ = ' + reachAngleDeg + '°  |  trigger ≥ ' + minWarnLevel +
    '  |  radius = ' + maxSearchM + ' m  |  scale = ' + RUNOUT_SCALE + ' m\n' +
    (useChanneling ? 'Flow channeling ON' : 'Flow channeling OFF') + '\n' +
    'Proceed to the Buildings tab →'
  );
});

// =============================================================================
// TAB 3 HANDLER: BUILDINGS
// =============================================================================

bldgRunBtn.onClick(function() {

  if (!_runoutResult || !_sus || !_roi) {
    bldgStatus.setValue('⚠  Run the Runout tab first, then return here.'); return;
  }

  var st = parseInt(susThreshBox.getValue());
  var cf = parseFloat(confBox.getValue());
  if (isNaN(st) || st < 1 || st > 5) { bldgStatus.setValue('⚠  Sus threshold must be 1–5.'); return; }
  if (isNaN(cf) || cf < 0 || cf > 1) { bldgStatus.setValue('⚠  Confidence must be 0.0–1.0.'); return; }

  bldgStatus.setValue('Running building exposure analysis…');
  exposurePanel.clear();

  var bldgExp = computeBuildingExposure(
    _runoutResult.zone, _sus, _roi, st, cf
  );

  // ── Raster layers (ordered low → high severity for correct draw order) ─────
  map.addLayer(bldgExp.allBldg,
    {min: 1, max: 1, palette: ['#888888'], opacity: 0.55},
    'All buildings  (Google Open Buildings v3)');

  map.addLayer(bldgExp.inHighSus,
    {min: 1, max: 1, palette: ['#FFD700'], opacity: 0.75},
    'Buildings — high susceptibility (sus ≥ ' + st + ')');

  map.addLayer(bldgExp.inRunout,
    {min: 1, max: 1, palette: ['#FF8C00'], opacity: 0.80},
    'Buildings — in runout zone');

  map.addLayer(bldgExp.maxRisk,
    {min: 1, max: 1, palette: ['#FF0000'], opacity: 0.90},
    'Buildings — runout + high sus  (MAX RISK)');

  // ── Vector outlines (useful at zoom ≥ 14) ─────────────────────────────────
  map.addLayer(bldgExp.maxRiskVec,
    {color: '#CC0000'},
    'Building outlines — max risk (zoom ≥ 14)', false);

  map.addLayer(bldgExp.buildings,
    {color: '#555555'},
    'All building outlines — vector (zoom ≥ 14)', false);

  bldgStatus.setValue('Fetching pixel counts…  (may take ~15 s for large ROI)');

  // ── Exposure counts ────────────────────────────────────────────────────────
  bldgExp.counts.evaluate(function(dict) {

    if (!dict) {
      bldgStatus.setValue(
        '✓ Layers loaded\n(Count fetch failed — check quota or reduce ROI size.)'
      );
      return;
    }

    var nAll    = Math.round(dict['all']     || 0);
    var nRunout = Math.round(dict['runout']  || 0);
    var nSus    = Math.round(dict['highsus'] || 0);
    var nMax    = Math.round(dict['maxrisk'] || 0);

    bldgStatus.setValue('✓ Building exposure complete.');

    exposurePanel.clear();
    exposurePanel.add(ui.Label(
      'Building Exposure Summary  (conf ≥ ' + cf + ')',
      {fontWeight: 'bold', fontSize: '12px', margin: '0 0 5px 0'}
    ));

    var rows = [
      ['All buildings in region',               nAll,    '#777777'],
      ['In runout zone',                         nRunout, '#FF8C00'],
      ['High sus (class ≥ ' + st + ')',          nSus,    '#C8A000'],
      ['Runout + high sus  (MAX RISK)',           nMax,    '#CC0000']
    ];

    for (var k = 0; k < rows.length; k++) {
      var row = ui.Panel({
        layout: ui.Panel.Layout.Flow('horizontal'),
        style:  {margin: '2px 0'}
      });
      row.add(ui.Label('', {backgroundColor: rows[k][2],
                             padding: '6px', margin: '0 8px 0 0'}));
      row.add(ui.Label(rows[k][0] + ':  ', {fontSize: '11px', color: '#333'}));
      row.add(ui.Label(String(rows[k][1]) + ' pixels', {
        fontSize: '11px', fontWeight: 'bold',
        color: (rows[k][2] === '#777777') ? '#333' : rows[k][2]
      }));
      exposurePanel.add(row);
    }

    exposurePanel.add(ui.Label(
      'Pixel counts at 30 m resolution (bestEffort).\n' +
      'Enable vector outline layers at zoom ≥ 14 for individual footprints.',
      {fontSize: '10px', color: '#888', margin: '5px 0 0 0'}
    ));
  });
});
