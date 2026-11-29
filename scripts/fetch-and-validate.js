import fs from "node:fs/promises";
import path from "node:path";

const DATA_PATH = path.resolve("data/countries.json");

const WORLD_BANK_INDICATORS = {
  homicideRate: { code: "VC.IHR.PSRC.P5", min: 0, max: 150, decimals: 1 },
  suicideRate: { code: "SH.STA.SUIC.P5", min: 0, max: 120, decimals: 1 },
  pm25: { code: "EN.ATM.PM25.MC.M3", min: 1, max: 250, decimals: 1 },
  popDensity: { code: "SP.POP.DNST", min: 0.05, max: 50000, decimals: 1 }
};

function isValidNumber(value, min, max) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

async function fetchJsonWithTimeout(url, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLatestWorldBankSeries(indicatorCode) {
  const url = `https://api.worldbank.org/v2/country/all/indicator/${indicatorCode}?format=json&per_page=20000&MRV=5`;
  const payload = await fetchJsonWithTimeout(url);
  if (!Array.isArray(payload) || !Array.isArray(payload[1])) {
    throw new Error(`Unexpected World Bank response structure for ${indicatorCode}`);
  }

  const latestByIso3 = new Map();
  for (const row of payload[1]) {
    const iso3 = row?.countryiso3code;
    const val = row?.value;
    if (!iso3 || val === null || val === undefined) continue;
    if (!latestByIso3.has(iso3)) {
      latestByIso3.set(iso3, Number(val));
    }
  }
  return latestByIso3;
}

async function main() {
  const rawExisting = await fs.readFile(DATA_PATH, "utf8");
  const dataset = JSON.parse(rawExisting);

  if (!Array.isArray(dataset.countries) || dataset.countries.length === 0) {
    throw new Error("Existing data/countries.json is empty or malformed; aborting write.");
  }

  const fetchedMaps = {};
  for (const [metricKey, cfg] of Object.entries(WORLD_BANK_INDICATORS)) {
    try {
      fetchedMaps[metricKey] = await fetchLatestWorldBankSeries(cfg.code);
      console.log(`Fetched ${metricKey} (${cfg.code}) for ${fetchedMaps[metricKey].size} entities.`);
    } catch (err) {
      console.warn(`Warning: failed to fetch ${metricKey} (${cfg.code}). Keeping prior values. Reason: ${err.message}`);
      fetchedMaps[metricKey] = new Map();
    }
  }

  let updatedCount = 0;

  for (const entry of dataset.countries) {
    if (!entry || typeof entry !== "object" || !entry.iso3) continue;
    entry.metrics = entry.metrics || {};

    for (const [metricKey, cfg] of Object.entries(WORLD_BANK_INDICATORS)) {
      const candidate = fetchedMaps[metricKey].get(entry.iso3);
      if (isValidNumber(candidate, cfg.min, cfg.max)) {
        const rounded = Number(candidate.toFixed(cfg.decimals));
        if (entry.metrics[metricKey] !== rounded) {
          entry.metrics[metricKey] = rounded;
          updatedCount += 1;
        }
      }
    }
  }

  const validRows = dataset.countries.filter((c) => c && c.name && c.metrics);
  if (validRows.length < dataset.countries.length * 0.95) {
    throw new Error("Validation failed: too many missing rows; refusing to overwrite data/countries.json.");
  }

  dataset.lastUpdated = new Date().toISOString();
  dataset.sources = [
    "World Bank Open Data (MRV)",
    "Curated Baseline & Fallback Dataset"
  ];

  await fs.writeFile(DATA_PATH, JSON.stringify(dataset, null, 2) + "\n", "utf8");
  console.log(`Done. Updated ${updatedCount} metric values across ${validRows.length} countries.`);
}

main().catch((err) => {
  console.error("Sync failed:", err);
  process.exit(1);
});