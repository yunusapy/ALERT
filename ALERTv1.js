// =============================================================================
// ALERT v1.0: Automated Landslide Early Risk Tracker
//             ID Threshold + Runout Model + Building Exposure
// =============================================================================
// Author      : Yunus
// Version     : 1.0
// Last Updated: 2026/04/29
//
// CHANGES FROM v1:
//   • Susceptibility dropdown: Western Ghats DNN  or  Global NASA GLS
//   • GLS mode: bias correction disabled (identity factor = 1.0)
//   • Three independent tabbed UIs: Warning | Runout | Buildings
//   • ECMWF forecast window fixed: increments now filtered from `end`
//     (i.e. from the current moment forward), not from forecast init time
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
var DEFAULT_A             = 9.24;
var DEFAULT_B             = -0.35;
var DEFAULT_REACH_ANGLE   = 11;
var DEFAULT_TRIGGER_LVL   = 3;
var DEFAULT_MAX_SEARCH    = 3000;
var DEFAULT_SUS_THRESHOLD = 3;

// Kernel safety: kernel px = maxSearchM / RUNOUT_SCALE  (must stay < 512)
// At 3000 m / 90 m = 33 px — well within limit.
var RUNOUT_SCALE = 90;

var WARN_PALETTE = ['#00b050','#ffff00','#ff9900','#ff0000'];
var WARN_NAMES   = ['1 – Advisory','2 – Watch','3 – Warning','4 – Emergency'];
var SUS_PALETTE  = ['#edf8fb','#b2e2e2','#66c2a4','#2ca25f','#006d2c'];
var SUS_NAMES    = ['1 – Very Low','2 – Low','3 – Moderate','4 – High','5 – Very High'];
var DATE_REGEX   = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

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

panel.add(ui.Label('ALERT v1.0', {fontWeight: 'bold', fontSize: '17px', margin: '0 0 2px 0'}));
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
  value: 'wg',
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
var aRow  = makeInput('Coefficient a  (mm/hr at D = 1 hr)', DEFAULT_A,  'e.g. 9.24');
var bRow  = makeInput('Exponent b  (must be negative)',      DEFAULT_B,  'e.g. -0.35');
panel.add(aRow.widget);
panel.add(bRow.widget);
var aBox = aRow.box, bBox = bRow.box;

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
  style: {position: 'bottom-left', padding: '8px 12px',
          backgroundColor: 'white', width: '215px'}
});

function legendRow(color, label) {
  var row = ui.Panel({layout: ui.Panel.Layout.Flow('horizontal'), style: {margin: '1px 0'}});
  row.add(ui.Label('', {backgroundColor: color, padding: '7px', margin: '0 7px 0 0'}));
  row.add(ui.Label(label, {fontSize: '11px'}));
  legend.add(row);
}

legend.add(ui.Label('Warning levels',
  {fontWeight: 'bold', fontSize: '12px', margin: '0 0 4px 0'}));
for (var i = 0; i < 4; i++) legendRow(WARN_PALETTE[i], WARN_NAMES[i]);

legend.add(ui.Label('Susceptibility',
  {fontWeight: 'bold', fontSize: '12px', margin: '7px 0 4px 0'}));
for (var j = 0; j < 5; j++) legendRow(SUS_PALETTE[j], SUS_NAMES[j]);

legend.add(ui.Label('Runout zones',
  {fontWeight: 'bold', fontSize: '12px', margin: '7px 0 4px 0'}));
legendRow('#3B8BD4', 'Runout zone (current)');
legendRow('#185FA5', 'Runout zone (24 h fc)');

legend.add(ui.Label('Building exposure',
  {fontWeight: 'bold', fontSize: '12px', margin: '7px 0 4px 0'}));
legendRow('#888888', 'All buildings');
legendRow('#FFD700', 'High susceptibility');
legendRow('#FF8C00', 'In runout zone');
legendRow('#FF0000', 'Runout + high sus (max risk)');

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
// ECMWF FORECAST RISK  —  FIXED WINDOW
//
// FIX vs v1: In v1, fcWindow was filtered from `startTime` (= forecast init time),
// so it captured rainfall in the first `hours` of the forecast run — which could
// be entirely in the past when the run was initialized hours ago.
//
// v2 filters increments from `end` (= current moment) forward, so the 6/12/24 h
// windows correctly represent the FUTURE forecast from the time of execution.
//
// ECMWF NRT total_precipitation_sfc is cumulative from forecast init (in metres).
// Steps are hourly; we difference consecutive images to recover increments.
// Bias image = ee.Image.constant(1) in GLS mode → no correction applied.
// =============================================================================
// ✅ Get latest forecast cycle only
function forecastRisk(hours, end, roi, biasImg) {

  // ── 1. Load ECMWF — date-bounded to avoid full archive scan ───────────────
  var fcAll = ee.ImageCollection('ECMWF/NRT_FORECAST/IFS/OPER')
    .filterBounds(roi)
    .select('total_precipitation_sfc')
    .filterDate(end.advance(-2, 'day'), end.advance(hours + 6, 'hour'));

  // ── 2. Get latest forecast run init time ──────────────────────────────────
  var latest  = ee.Image(fcAll.sort('system:time_start', false).first());
  var refTime = latest.get('forecast_reference_time');

  // ── 3. Keep ONLY that single run, sorted by forecast_hours ────────────────
  var fcRun = fcAll
    .filter(ee.Filter.eq('forecast_reference_time', refTime))
    .sort('forecast_hours');

  // DEBUG (remove after confirming)
  print('fcRun size:', fcRun.size());
  print('forecast_hours available:', fcRun.aggregate_array('forecast_hours'));

  // ── 4. Baseline — step 0 if present, else constant 0 ─────────────────────
  // (total_precipitation_sfc is cumulative from run init, so step-0 = 0 mm)
  // Using constant(0) is always safe and avoids wrong subtraction
  var baselinePool = fcRun.filter(ee.Filter.eq('forecast_hours', 0));

  var baseline = ee.Image(
    ee.Algorithms.If(
      baselinePool.size().gt(0),          // ✅ Boolean condition
      baselinePool.first(),
      ee.Image.constant(0).rename('total_precipitation_sfc')  // ✅ safe fallback
    )
  ).rename('total_precipitation_sfc').unmask(0);

  // ── 5. Target — earliest step at or beyond requested hours ────────────────
  var targetPool = fcRun.filter(ee.Filter.gte('forecast_hours', hours))
                        .sort('forecast_hours');   // nearest step >= hours

  print(hours + 'h target step:',
    ee.Algorithms.If(
      targetPool.size().gt(0),
      ee.Number(ee.Image(targetPool.first()).get('forecast_hours')),
      'No forecast available'
    )
  );

  // ── 6. Net rainfall = P(target) − P(baseline), same run ──────────────────
  var rain = ee.Image(
    ee.Algorithms.If(
      targetPool.size().gt(0),             // ✅ Boolean condition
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

  warnStatus.setValue('Running… fetching rainfall and computing warning levels.');
  map.layers().reset();

  // ── Load susceptibility ────────────────────────────────────────────────────
  var userSusVal = userSusBox.getValue().trim();

var susAsset = (userSusVal !== '')
  ? userSusVal
  : ((v.susMode === 'wg') ? ASSET_WG : ASSET_GLS);

_sus = ee.Image(susAsset).rename('sus').round().clamp(1, 5);
  // ── Bias image ─────────────────────────────────────────────────────────────
  // GLS mode → constant 1.0 (multiplicative identity = no correction)
  // WG mode  → user-supplied pixel-wise correction layer
  var userBiasVal = userBiasBox.getValue().trim();

var biasImg = (userBiasVal !== '')
  ? ee.Image(userBiasVal).rename('bias')
  : ((v.susMode === 'wg')
      ? ee.Image(v.biasVal).rename('bias')
      : ee.Image.constant(1).rename('bias'));
  // ── Region of interest ─────────────────────────────────────────────────────
  // ── Region of interest (robust handling for GLS vs WG) ──
if (v.geomVal !== '') {
  // User-defined geometry
  _roi = ee.FeatureCollection(v.geomVal).geometry();

} else {

  // No geometry provided → fallback depends on dataset
  if (v.susMode === 'wg') {
    _roi = _sus.geometry();   // regional asset → safe
  } else {
    // GLS is global → must avoid using full global geometry (too heavy)
    _roi = ee.Geometry.Rectangle([25, -10, 180, 80], null, false);
  }
}

  map.centerObject(_roi, (v.susMode === 'wg') ? 10 : 4);

  // ── Time window ────────────────────────────────────────────────────────────
  var historical = (v.dateVal !== '');
  var end   = historical ? ee.Date(v.dateVal).advance(1, 'day') : ee.Date(Date.now());
  var start = end.advance(-24, 'hour');

  // ── IMERG (hindcast / real-time observation) ───────────────────────────────
  // Each 30-min granule is in mm/hr; ×0.5 converts to mm per step.
  var imergAll = ee.ImageCollection('NASA/GPM_L3/IMERG_V07')
    .filterDate(start, end)
    .filterBounds(_roi)
    .select('precipitation')
    .map(function(img) { return img.multiply(0.5).rename('rain'); });

  // 24-hour and 6-hour accumulations
  var P24 = safeSum(imergAll, 'rain');
  var P6  = safeSum(imergAll.filterDate(end.advance(-6, 'hour'), end), 'rain');

  // Exceedance ratios for both durations; take the more critical
  var R6    = P6.divide(6).divide(v.a * Math.pow(6,  v.b));
  var R24   = P24.divide(24).divide(v.a * Math.pow(24, v.b));
  var R_now = R6.max(R24);

  _warn_now = makeWarning(R_now, _sus, _roi);
  _warn_24h = null;   // reset from any previous run

  // ── Display: current observation ──────────────────────────────────────────
  var wVis = {min: 1, max: 4, palette: WARN_PALETTE, opacity: 0.65};
  map.addLayer(_warn_now, wVis, 'Current Risk  (IMERG last 24 h)');

  // ── ECMWF forecast (real-time mode only) ──────────────────────────────────
  if (!historical) {
    // forecastRisk returns the exceedance ratio for the NEXT `hours` from `end`
    var P6f  = forecastRisk(6,  end, _roi, biasImg);
    var P12f = forecastRisk(12, end, _roi, biasImg);
    var P24f = forecastRisk(24, end, _roi, biasImg);

    var R6f  = P6f.divide(6).divide(v.a * Math.pow(6,  v.b));
    var R12f = P12f.divide(12).divide(v.a * Math.pow(12, v.b));
    var R24f = P24f.divide(24).divide(v.a * Math.pow(24, v.b));

    var warn_6h  = makeWarning(R6f,  _sus, _roi);
    var warn_12h = makeWarning(R12f, _sus, _roi);
    _warn_24h    = makeWarning(R24f, _sus, _roi);

    map.addLayer(warn_6h,   wVis, 'Forecast Risk — next 6 h  (ECMWF)');
    map.addLayer(warn_12h,  wVis, 'Forecast Risk — next 12 h  (ECMWF)');
    map.addLayer(_warn_24h, wVis, 'Forecast Risk — next 24 h  (ECMWF)');
    map.addLayer(P24f, {min:0, max:100}, 'Rain check24');
    map.addLayer(P12f, {min:0, max:100}, 'Rain check12');
    map.addLayer(P6f, {min:0, max:100}, 'Rain check6');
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
