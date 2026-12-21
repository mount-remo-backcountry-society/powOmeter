# Changelog: published data contract

Consumers (Avalanche Canada, powWX, anyone else) can watch this file for
changes to the published format. See `SCHEMA.md`.

## v1.3: 2026-12 (not yet published)

Additions only; nothing of v1.2 changes.
- `season.csv`: the charted variables since the season start (1 October),
  every 3 hours (precipitation hourly), POW-O-METER and the nearby stations,
  same columns as the other CSV files. Used by the station page's "Season"
  range.

## v1.2: 2026-12-21

Additions only; nothing of v1.1 changes.
- `health.csv`: station health per satellite message, same columns as the
  other CSV files. New variables `battery_level` (the radio's 0.1 V steps,
  unit `1`) and `clock_offset` (minutes); qualifier `clock_unreadable`.
  Shown as two charts in the station page's "Station health" section.

## v1.1: not yet published (phase 3)

Additions only; nothing of v1.0 changes.
- `recent.csv`: the rows of `best.csv` from the 30 days before its newest
  reading (small enough for a phone).
- `status.json`: `battery_v_time_utc` (the SD-card voltage `battery_v` is
  only as recent as the last site visit), `battery_bucket_upper_v`, and
  `nearby`.
- Nearby stations of the BC Ministry of Transportation & Infrastructure,
  published separately (other owner, other licence): `nearby_best.csv`,
  `nearby_recent.csv`, `nearby_latest.json`. New variables `wind_speed`,
  `wind_from_direction`, `precipitation_amount`; statistics `mean` and
  `sum`; source `avcan`; qualifiers `stuck`, `neighbour`,
  `negative_amount`. Switched on with the Ministry's written permission
  (2026-10); their `licence` in `sites.json` gives the Ministry's credit and
  says it is not liable.
- `probes.json`: snow depth probed by hand near the station, drawn on the
  station page's snow chart.
- `sites.json`: sites of the nearby stations.

## v1.0: 2026-10-04 (published 2026-10-04)

First version (variables: snow_depth, distance_to_surface, air_temperature,
relative_humidity, air_pressure, battery_voltage, enclosure_temperature):
`observations.csv`, `best.csv`, `best_hourly.csv`,
`latest.json`, `status.json`, `sites.json`, `datapackage.json`.

Compared with the Google Sheet it will eventually replace:
- Times are true UTC. The sheet's "(PST)" columns were America/Los_Angeles
  before 2026-09-22.
- Snow depth is in whole centimetres, per site and mounting period, with
  data-derived references. See `docs/DIFFERENCES_v0.md`.
- Every value carries level, approval, quality and qualifier labels.
- Distances of 0.50 m (the sensor's minimum-range reading, usually falling
  snow) are `missing` with qualifier `too_close`; the sheet showed them as
  deep snow.
