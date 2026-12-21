# POW-O-METER published data: schema v1 (version 1.3)

This is the contract for the files under `v1/`. **Changes are add-only:**
columns and variables are never renamed, removed or reordered. A breaking
change gets a new `v2/` alongside `v1/`. All changes are listed in
`CHANGELOG.md`. Machine-readable version: `datapackage.json`.

## Files

| File | Content |
|---|---|
| `observations.csv` | Every point reading: all variables and statistics, with labels |
| `best.csv` | Best available readings: median distance and snow depth, plus the point variables. Values with quality `poor` or `missing` are left out |
| `best_hourly.csv` | `best.csv` interpolated to whole hours. **Not hourly means** |
| `recent.csv` | The rows of `best.csv` from the 30 days before its newest reading (small; added in 1.1) |
| `latest.json` | The most recent value of each variable in `best.csv`. **Each value has its own time and site:** values measured only on the SD card (air pressure, battery, enclosure temperature) are only as recent as the last site visit |
| `status.json` | Station health: last observation and message, clock offset, battery, decode errors, and `alarms` (a list of `{id, message}`; empty when all is well). `battery_v` comes from the SD card; its time is `battery_v_time_utc` (1.1). `battery_bucket` is the radio's current level, `battery_bucket_upper_v` its upper voltage (1.1). `nearby` (1.1): per nearby station, the newest observation and the last fetch that brought new data |
| `nearby_best.csv`, `nearby_recent.csv` | Nearby stations of other owners (1.1): same columns, published separately from POW-O-METER's own files. Each owner's licence applies (`sites.json`) |
| `nearby_latest.json` | The most recent value of each variable per nearby station (1.1) |
| `season.csv` | The charted variables since the season start (1 October, BC time) (1.3): `snow_depth`, `air_temperature`, `relative_humidity`, `wind_speed`, `wind_from_direction` and `precipitation_amount`, of POW-O-METER (from `best_hourly.csv`, so interpolated) and the nearby stations, one value every 3 hours at BC hours 00, 03, 06 …; `precipitation_amount` every hour. Same columns as the other CSV files. For the station page's "Season" range; for analysis use `best.csv` |
| `health.csv` | Station health per satellite message (1.2): `battery_level` and `clock_offset`, at the message's transmit time, the whole record (small). Same columns as the other CSV files |
| `sites.json` | Stations and sites: coordinates, periods, licence per source |
| `probes.json` | Snow depth probed by hand near the station (1.1), from `config/field_visits.yaml`. Per visit: `time_utc`, `station_id`, `site_id`, `who` (initials), `where` (`near_sensor`: a few metres from the sensor; `area`: around the station), `depths_cm` (every probe), and their `median_cm`, `min_cm`, `max_cm`. A check of how typical the sensor's spot is, **not** a calibration |
| `datapackage.json` | Column definitions, units, CF standard names, licence |

## Columns (all CSV files, in this order)

| Column | Meaning |
|---|---|
| `time_utc` | UTC instant of the reading, RFC 3339 with `Z`. In `best_hourly.csv`: the whole hour |
| `station_id` | `powometer`; in the `nearby_*` files `avcan_56` (Kasiks High), `avcan_57` (Kasiks Low), `avcan_58` (Shames, bottom of the hill) |
| `site_id` | `shames_top_a` (original site, until 2026-09-26) or `shames_top_b` (current site). **Never combine snow depth across sites** |
| `variable` | See below |
| `statistic` | `point`; or for the ultrasonic burst: `min`, `max`, `median`. Nearby stations (1.1): `mean` (average over the hour), `sum` (total over the hour) |
| `value` | Number; empty when missing |
| `unit` | See below |
| `source` | `sd` (SD card, authoritative), `radio` (satellite; fills where the SD card has no reading), `derived` (in `best_hourly.csv`: interpolated), `avcan` (nearby stations, via Avalanche Canada's station API). Snow depth keeps the source of the distance it comes from |
| `level` | `qc` (automatic checks applied) or `corrected` (a manual correction applied). Raw data is in `raw/` of the repository |
| `approval` | `working` (shown as **Provisional**), `in_review`, `approved` |
| `quality` | WaterML 2.0 codes (WMO "WaterML2"): `good`, `suspect`, `estimate`, `poor`, `unchecked`, `missing` |
| `qualifiers` | Semicolon-separated reasons, from the list below, plus correction ids such as `C002` |

Rows are sorted by `station_id`, `site_id`, `variable`, `statistic`, then
`time_utc` and `source`.

In `best_hourly.csv`, `quality` is the worse of the two readings either side
of the hour, `approval` the less approved, and `level` `corrected` if either
was corrected.

## Variables

| `variable` | CF standard name | Unit | Notes |
|---|---|---|---|
| `snow_depth` | `surface_snow_thickness` | cm (whole) | Mount reference − distance. `median` uses the median distance; `max` and `min` come from the burst's min and max distance. **Zero is the top of the alpine heather** under the sensor (ankle-high), not the soil: heather grows over a summer, and the first snow compresses it, so early-season values can read slightly negative |
| `distance_to_surface` | – | m | Sensor face to the snow or ground surface |
| `air_temperature` | `air_temperature` | degC | |
| `relative_humidity` | `relative_humidity` | % | |
| `air_pressure` | `surface_air_pressure` | hPa | Station level, SD card only |
| `battery_voltage` | – | V | SD card only |
| `enclosure_temperature` | – | degC | Inside the logger box (pressure sensor), SD card only. Diagnostic: LiPo charging stops below about 0 °C |
| `wind_speed` | `wind_speed` | km/h | Nearby stations only (1.1) |
| `wind_from_direction` | `wind_from_direction` | degree | Nearby stations only (1.1): direction the wind blows from |
| `precipitation_amount` | `precipitation_amount` | mm | Nearby stations only (1.1), statistic `sum` over the hour |
| `battery_level` | – | 1 | `health.csv` only (1.2). The battery level a satellite message reports: 0 = below 3.4 V, then 0.1 V steps (1 = 3.4–3.5 V … 8 = 4.1–4.2 V), 9 = 4.2 V or more |
| `clock_offset` | – | min | `health.csv` only (1.2). The station clock against the message's transmit time, in whole minutes: the first reading's time stamp minus the time expected from the transmit time. It includes how long the message waited to be sent, so a few minutes either way are normal; firmware v1.3 (from 2026-09-26) sets its clock at every transmission. Quality `missing` (qualifier `clock_unreadable`) when the time stamp cannot be read |

**Nearby stations: time convention.** Their values are hourly (`mean` or
`sum`); `time_utc` is the time the source gives. Whether that marks the start
or the end of the hour is **not yet verified**. Their snow depth (when the
station reports one) is the station's own measurement, statistic `point`.

## Qualifiers

| Qualifier | Meaning |
|---|---|
| `no_echo` | The sensor received no echo; no distance |
| `too_close` | The sensor's minimum-range reading (0.50 m): something nearer than 50 cm, in storms usually falling snow; no distance |
| `sensor_fault` | The temperature/humidity sensor returned no reading |
| `out_of_range` | Physically implausible value |
| `spike` | Departs sharply from neighbouring readings (nearby stations: a temperature jumping away from the hours either side) |
| `site_visit` | People were at the station |
| `negative_depth` | Snow depth below −15 cm (sensor scatter is about ±8 cm on bare ground) |
| `reference_estimate` | The snow-depth reference for this mounting is an estimate |
| `timestamp_repaired` | Time recovered from clock syncs (the station clock was wrong) |
| `timestamp_estimated` | Time reconstructed (frozen clock 2025-01-31 → 02-17) |
| `timed_by_transmit` | Radio reading timed from the satellite transmit time |
| `interpolated` | Hourly value interpolated between readings (a reading exactly on the hour is used as is, without this qualifier) |
| `gap_filled` | Value filled by a `gap_fill` correction |
| `stuck` | Nearby stations: temperature unchanged for 12 h or more (1.1) |
| `neighbour` | Nearby stations: temperature agrees with none of the other stations, allowing for elevation and inversions (1.1) |
| `negative_amount` | Nearby stations: small negative precipitation, gauge noise (1.1) |
| `clock_unreadable` | `health.csv`: the message's time stamp could not be read, so no clock offset (1.2) |
| `C001`, `C002` … | Ids of manual corrections (`config/corrections.yaml` in the repository) |

## Licence

POW-O-METER data: CC BY 4.0, credit "Mount Remo Backcountry Society". Data
from other stations keeps its owner's terms, given per source in
`sites.json` (`licence`): for the BC Ministry of Transportation &
Infrastructure stations, credit to the Ministry and a statement that it is
not liable. Station data are not a forecast; see
<https://avalanche.ca>.
