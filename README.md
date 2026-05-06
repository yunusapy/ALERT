# ALERT v1.0 — Automated Landslide Early Risk Tracker

A Google Earth Engine (GEE)-based system for **near-real-time landslide early warning, runout modeling, and building exposure assessment**.

Developed for regional (Western Ghats) and global applications.

---

## 🌍 Overview

ALERT v1.0 is an integrated geospatial workflow that combines:

- Satellite rainfall (IMERG + ECMWF forecasts)
- Landslide susceptibility models (DNN / Global GLS)
- DEM-based runout modeling
- Building exposure analysis

The system provides **end-to-end hazard assessment** through three modules:

1. ⚠ **Warning** – rainfall-triggered landslide risk  
2. ↘ **Runout** – debris flow / landslide propagation  
3. 🏠 **Buildings** – exposure and risk estimation  

---

## 🚀 Key Features

- Near-real-time landslide early warning  
- Integration of **observed + forecast rainfall**
- Physics-based **runout modeling (reach-angle method)**
- Building exposure using **Google Open Buildings dataset**
- Modular UI with interactive workflow
- Supports:
  - Regional model (Western Ghats DNN)
  - Global model (NASA GLS)

---

## 🧩 Workflow

### Step 1: Warning Module
- Uses:
  - IMERG rainfall (observed)
  - ECMWF forecast (6h, 12h, 24h)
- Applies **Intensity–Duration (ID) threshold**
- Combines with susceptibility → warning levels (1–4)

---

### Step 2: Runout Module
- Uses DEM (NASADEM)
- Applies **Fahrböschung / reach-angle model**
- Computes:
  - Source zones
  - Runout extent
  - Runout intensity

---

### Step 3: Building Exposure
- Uses Google Open Buildings dataset
- Identifies:
  - Buildings in runout zone
  - Buildings in high susceptibility zones
  - Maximum risk (overlap)

---

## 📊 Data Sources

| Dataset | Source |
|--------|-------|
| Rainfall (observed) | NASA IMERG |
| Rainfall (forecast) | ECMWF IFS |
| DEM | NASADEM |
| Flow accumulation | HydroSHEDS |
| Buildings | Google Open Buildings |
| Susceptibility | DNN (WG) / NASA GLS |

---

## ⚙️ Model Components

### 🔹 Warning Model
- ID Threshold:  
  **I = a · D^b**
- Combines rainfall exceedance with susceptibility

---

### 🔹 Runout Model
- Reach-angle (Fahrböschung) approach  
- Terrain-driven propagation using DEM

---

### 🔹 Exposure Model
- Raster + vector-based building intersection  
- Pixel-level exposure estimation

---

## 🖥️ How to Use

### 1. Open Google Earth Engine
https://code.earthengine.google.com/

### 2. Copy and paste the script

### 3. Run modules sequentially:
- Run **Warning**
- Then **Runout**
- Then **Buildings**

---

## 📌 Inputs

- Susceptibility dataset (WG / GLS)
- ID threshold parameters (a, b)
- Date (real-time or historical)
- Region of interest
- Runout parameters:
  - Reach angle
  - Trigger level
  - Search radius

---

## 📈 Outputs

- Landslide warning maps
- Forecast hazard layers
- Runout zones
- Runout intensity maps
- Building exposure layers
- Risk statistics

---

## ⚠️ Notes

- ECMWF forecast uses corrected accumulation windows  
- Bias correction applied only in regional mode  
- Global mode uses raw forecast (no bias correction)  

---

## 🧠 Applications

- Landslide early warning systems  
- Disaster risk reduction  
- Infrastructure risk assessment  
- Regional hazard mapping  
- Climate and extreme rainfall studies  

---

## 📚 Future Work

- Integration with deep learning prediction models  
- Real-time API deployment  
- Mobile alert systems  
- Earthquake-triggered landslide extension  

---

## 👤 Author

**Dr. Yunus Ali Pulpadan**  
Indian Institute of Science Education and Research (IISER) Mohali  

---

## 📜 License

Open for research and academic use. Please cite appropriately.

---

## ⭐ Acknowledgement

This work is developed as part of ongoing research on landslide early warning systems and geohazard modeling.

