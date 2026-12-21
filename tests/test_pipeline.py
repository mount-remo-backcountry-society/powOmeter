"""Snow depth, quality control, corrections, approval, hourly values and the
full build. Most tests use small synthetic tables so each rule is checked in
isolation; the last ones run the real build."""
import csv
import dataclasses
import hashlib
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd
import pytest

from powometer import approval, build, corrections, hourly, qc
from powometer.config import Config, load

T0 = datetime(2026, 1, 1, tzinfo=timezone.utc)
FIX = Path(__file__).parent / "fixtures"


def cfg(**kw) -> Config:
    base = dict(stations=[{"id": "powometer"}], sites=[], eras=[], no_echo_cm=[498, 499, 500],
                mounts=[{"id": "MX", "site": "s", "from": T0 - timedelta(days=1), "until": None,
                         "reference_m": 4.0, "quality": "good"}],
                visits=[], corrections=[], approvals=[], monitoring={})
    base.update(kw)
    return Config(**base)


def table(values, variable="distance_to_surface", statistic="median", step_min=17):
    return pd.DataFrame({
        "station_id": "powometer", "site_id": "s",
        "time_utc": [T0 + timedelta(minutes=step_min * i) for i in range(len(values))],
        "variable": variable, "statistic": statistic, "value": values,
        "unit": "m", "source": "sd", "time_method": "synced", "message_utc": None, "qualifiers": "",
    })


def full(df, c):
    """The pipeline's QC sequence: checks, measured corrections, snow depth,
    snow-depth corrections (pipeline.process without the I/O)."""
    out = corrections.apply(qc.run(df, c), c, "measured")
    out = qc.derive_snow_depth(out, c, qc.visit_steps(out, c))
    return corrections.apply(out, c, "derived")


# --- snow depth and QC ----------------------------------------------------

def visit_table(jump):
    """A day of readings either side of a visit window on day 3, with the
    distance jumping by `jump` m during the visit."""
    t = [T0 + timedelta(days=2, hours=12) + timedelta(minutes=17 * i) for i in range(30)] + \
        [T0 + timedelta(days=3, hours=4) + timedelta(minutes=17 * i) for i in range(30)]
    df = table([2.0] * 30 + [2.0 + jump] * 30)
    df["time_utc"] = t
    return df


VISIT = {"date": (T0 + timedelta(days=3)).date(),
         "disturbed": {"from": T0 + timedelta(days=3), "until": T0 + timedelta(days=3, hours=3)}}


def test_unrecorded_remount_is_alarmed_and_labelled():
    """F9: the distance jumps 0.40 m at a visit with no mount change."""
    c = cfg(visits=[VISIT])
    steps = qc.visit_steps(qc.run(visit_table(0.40), c), c)
    assert [(s["step_m"], s["until"]) for s in steps] == [(0.4, None)]
    sd = full(visit_table(0.40), c)
    sd = sd[sd.variable == "snow_depth"]
    after = sd[sd.time_utc >= T0 + timedelta(days=3)]
    assert set(after.quality) == {"estimate"} and all("unrecorded_remount" in q for q in after.qualifiers)
    assert set(sd[sd.time_utc < T0 + timedelta(days=3)].quality) == {"good"}


def test_recorded_remount_or_small_step_is_quiet():
    c = cfg(visits=[VISIT])
    assert qc.visit_steps(qc.run(visit_table(0.10), c), c) == []
    c.mounts.append({"id": "MY", "site": "s", "from": T0 + timedelta(days=3, hours=3), "until": None,
                     "reference_m": 4.4, "quality": "good"})
    c.mounts[0]["until"] = T0 + timedelta(days=3, hours=3)
    assert qc.visit_steps(qc.run(visit_table(0.40), c), c) == []

def test_snow_depth_is_reference_minus_distance_in_whole_cm():
    out = full(table([1.234, 2.0, 3.995]), cfg())
    sd = out[out.variable == "snow_depth"]
    assert list(sd.value) == [277, 200, 0]           # 4.0 - d, cm, rounded
    assert set(sd.unit) == {"cm"} and set(sd.statistic) == {"median"}


def test_min_distance_gives_max_depth():
    out = full(table([1.0], statistic="min"), cfg())
    assert out[out.variable == "snow_depth"].statistic.iloc[0] == "max"


def test_estimate_mount_labels_depth():
    c = cfg(mounts=[{"id": "MX", "site": "s", "from": T0, "until": None, "reference_m": 4.0,
                     "quality": "estimate"}])
    sd = full(table([1.0]), c)
    sd = sd[sd.variable == "snow_depth"].iloc[0]
    assert sd.quality == "estimate" and "reference_estimate" in sd.qualifiers


def test_no_echo_and_out_of_range():
    out = qc.run(table([4.95, 5.5, 2.0]), cfg())
    d = out[out.variable == "distance_to_surface"].reset_index()
    assert d.quality.tolist() == ["missing", "poor", "good"]
    assert "no_echo" in d.qualifiers[0] and pd.isna(d.value[0])
    assert "out_of_range" in d.qualifiers[1]


def test_too_close_is_missing_never_deep_snow():
    """0.50 m is the MB7374's minimum-range reading: in storms, echoes off
    falling snow (JK). A run of them must not become 3.5 m of snow (F1)."""
    vals = [2.0, 0.5, 0.5, 0.5, 0.5, 0.5, 2.0]
    out = full(table(vals), cfg())
    d = out[out.variable == "distance_to_surface"].reset_index()
    assert d.value.isna().tolist() == [False] + [True] * 5 + [False]
    assert (d.quality[1:6] == "missing").all() and all("too_close" in q for q in d.qualifiers[1:6])
    sd = out[out.variable == "snow_depth"].reset_index()
    assert sd.value.isna().sum() == 5 and set(sd.quality[1:6]) == {"missing"}
    best = sd[~sd.quality.isin(["poor", "missing"]) & sd.quality.notna()]
    assert best.value.max() == 200


def test_spike_window_is_time_based():
    """Neighbours are readings within +/-1 h: a value after a 2-day gap is
    not judged against readings from before the gap (F13)."""
    df = table([2.0, 2.0, 2.0, 3.0, 3.0, 3.0])
    df.loc[3:, "time_utc"] += timedelta(days=2)
    out = qc.run(df, cfg())
    assert (out.quality == "good").all()


def test_spike_is_suspect_not_deleted():
    out = qc.run(table([2.0, 2.01, 2.02, 0.9, 2.03, 2.02, 2.01]), cfg())
    d = out[out.variable == "distance_to_surface"].reset_index()
    assert d.quality[3] == "suspect" and "spike" in d.qualifiers[3]
    assert d.value[3] == 0.9 and len(d) == 7


def test_negative_depth_flagged_not_clipped():
    out = full(table([4.30, 4.05]), cfg())        # depths -30, -5 cm
    sd = out[out.variable == "snow_depth"].reset_index()
    assert sd.value.tolist() == [-30, -5]
    assert sd.quality.tolist() == ["suspect", "good"]


def test_dead_temperature_sensor():
    out = qc.run(table([-99.9, 3.2], variable="air_temperature", statistic="point"), cfg())
    assert out.quality.tolist() == ["missing", "good"] and "sensor_fault" in out.qualifiers.iloc[0]


def test_site_visit_window():
    c = cfg(visits=[{"date": T0.date(), "disturbed": {"from": T0 + timedelta(minutes=10),
                                                       "until": T0 + timedelta(minutes=40)}}])
    out = qc.run(table([2.0, 2.0, 2.0, 2.0]), c)
    d = out[out.variable == "distance_to_surface"].reset_index()
    assert d.quality.tolist() == ["good", "suspect", "suspect", "good"]


# --- corrections ----------------------------------------------------------

def corr(**kw):
    c = {"id": "C9", "station": "powometer", "variable": "distance_to_surface",
         "reason": "test", "by": "JK", "date": T0.date()}
    c.update(kw)
    return c


def run_corr(values, *cs):
    df = qc.run(table(values), cfg())
    matched = set()
    out = corrections.apply(df, cfg(corrections=list(cs)), "measured", matched)
    return out.reset_index(drop=True), [c["id"] for c in cs if c["id"] not in matched]


def test_distance_correction_reaches_snow_depth():
    """F2: an offset on the distance must change the snow depth derived
    from it, and the snow depth carries the correction's labels."""
    c = cfg(corrections=[corr(op="offset", params={"value": 0.5}, **{"from": T0})])
    sd = full(table([1.0, 1.0]), c)
    sd = sd[sd.variable == "snow_depth"]
    assert sd.value.tolist() == [250, 250]                 # 4.0 - (1.0 + 0.5)
    assert set(sd.level) == {"corrected"} and all("C9" in q for q in sd.qualifiers)


def test_delete_on_distance_removes_depth_from_best():
    c = cfg(corrections=[corr(op="delete", **{"from": T0, "until": T0 + timedelta(minutes=1)})])
    sd = full(table([1.0, 1.0]), c)
    sd = sd[sd.variable == "snow_depth"]
    assert sd.quality.tolist() == ["poor", "good"]


def test_snow_depth_correction_applies_after_derivation():
    c = cfg(corrections=[corr(variable="snow_depth", op="offset", params={"value": -10}, **{"from": T0})])
    out = full(table([1.0]), c)
    assert out[out.variable == "snow_depth"].value.tolist() == [290]
    assert out[out.variable == "distance_to_surface"].value.tolist() == [1.0]


def test_delete_keeps_value_marks_poor():
    out, _ = run_corr([2.0, 2.01, 2.02], corr(op="delete", **{"from": T0 + timedelta(minutes=10),
                                                               "until": T0 + timedelta(minutes=30)}))
    assert out.value.tolist() == [2.0, 2.01, 2.02]
    assert out.quality.tolist() == ["good", "poor", "good"]
    assert out.level.tolist() == ["qc", "corrected", "qc"] and "C9" in out.qualifiers[1]


def test_offset_and_drift():
    out, _ = run_corr([1.0, 1.0, 1.0], corr(op="offset", params={"value": 0.5}, **{"from": T0}))
    assert out.value.tolist() == [1.5, 1.5, 1.5]
    out, _ = run_corr([1.0, 1.0, 1.0], corr(op="drift", params={"start": 0, "end": 0.34},
                                            **{"from": T0, "until": T0 + timedelta(minutes=34)}))
    assert out.value.round(3).tolist() == [1.0, 1.17, 1.0]   # until is exclusive


def test_threshold_and_spike_filter():
    out, _ = run_corr([1.0, 9.0, 2.0], corr(op="threshold", params={"min": 0, "max": 5}, **{"from": T0}))
    assert out.quality.tolist() == ["good", "poor", "good"]
    out, _ = run_corr([2.0, 2.0, 3.5, 2.0, 2.0],
                      corr(op="spike_filter", params={"max_step": 0.5, "window": 3}, **{"from": T0}))
    assert out.quality.tolist() == ["good", "good", "poor", "good", "good"]


def test_gap_fill():
    out, _ = run_corr([1.0, 4.95, 2.0], corr(op="gap_fill", params={"max_gap": "1h"}, **{"from": T0}))
    assert out.value.round(3).tolist() == [1.0, 1.5, 2.0]
    assert out.quality[1] == "estimate" and "gap_filled" in out.qualifiers[1]


def test_unmatched_correction_reported():
    _, unmatched = run_corr([1.0], corr(op="delete", message=T0 + timedelta(days=99)))
    assert unmatched == ["C9"]


# --- approval -------------------------------------------------------------

def test_approved_snapshot_published_and_mismatch_alarmed(tmp_path):
    df = qc.run(table([1.0, 2.0, 3.0]), cfg())
    df = df[df.variable == "distance_to_surface"].reset_index(drop=True)
    snap = tmp_path / "approved" / "x.csv"
    sha = approval.write_snapshot(df, "powometer", "distance_to_surface", T0, T0 + timedelta(days=1), snap)
    ap = {"station": "powometer", "variable": "distance_to_surface", "from": T0,
          "until": T0 + timedelta(days=1), "snapshot": "approved/x.csv", "sha256": sha}
    out, alarms = approval.apply(df, cfg(approvals=[ap]), root=tmp_path)
    assert alarms == [] and set(out.approval) == {"approved"}
    changed = df.copy(); changed.loc[1, "value"] = 2.5        # e.g. a later code change
    out, alarms = approval.apply(changed, cfg(approvals=[ap]), root=tmp_path)
    assert len(alarms) == 1 and "differs from its snapshot" in alarms[0]
    assert out.value.tolist() == [1.0, 2.0, 3.0]            # snapshot wins


@pytest.fixture
def approved(tmp_path):
    """Three readings approved; returns (df, config, root)."""
    df = qc.run(table([2.0, 2.01, 2.02]), cfg()).reset_index(drop=True)
    snap = tmp_path / "approved" / "x.csv"
    sha = approval.write_snapshot(df, "powometer", "distance_to_surface", T0, T0 + timedelta(days=1), snap)
    ap = {"station": "powometer", "variable": "distance_to_surface", "from": T0,
          "until": T0 + timedelta(days=1), "snapshot": "approved/x.csv", "sha256": sha}
    return df, cfg(approvals=[ap]), tmp_path


def test_row_not_in_snapshot_stays_provisional(approved):
    """F4: a reading found later (e.g. a new SD download) was never
    reviewed: it keeps its own value and is not labelled approved."""
    df, c, root = approved
    extra = df.iloc[[0]].assign(time_utc=T0 + timedelta(minutes=5), value=2.005)
    out, alarms = approval.apply(pd.concat([df, extra], ignore_index=True), c, root=root)
    new = out[out.time_utc == T0 + timedelta(minutes=5)].iloc[0]
    assert new.value == 2.005 and new.approval == "working" and new.quality == "good"
    assert (out.approval == "approved").sum() == 3
    assert len(alarms) == 1 and "1 not in the snapshot" in alarms[0]


def test_row_missing_from_rebuild_is_alarmed(approved):
    df, c, root = approved
    out, alarms = approval.apply(df.iloc[[0, 2]].reset_index(drop=True), c, root=root)
    assert len(out) == 2 and set(out.approval) == {"approved"}
    assert len(alarms) == 1 and "1 missing from the rebuild" in alarms[0]


def test_quality_change_is_alarmed_and_snapshot_kept(approved):
    df, c, root = approved
    changed = df.copy()
    changed.loc[1, "quality"] = "suspect"
    out, alarms = approval.apply(changed, c, root=root)
    assert out.quality.tolist() == ["good", "good", "good"]
    assert len(alarms) == 1 and "1 changed" in alarms[0]


# --- hourly ---------------------------------------------------------------

def test_hourly_interpolates_points_and_respects_gaps():
    t = [T0 + timedelta(minutes=m) for m in (-30, 30, 50, 70)] + [T0 + timedelta(hours=5)]
    df = pd.DataFrame({"station_id": "powometer", "site_id": "s", "variable": "air_temperature",
                       "statistic": "point", "unit": "degC", "time_utc": t,
                       "value": [0.0, 2.0, 4.0, 6.0, 9.0], "quality": "good",
                       "approval": "working", "level": "qc"})
    h = hourly.to_hourly(df)
    # 02:00-04:00 have no close neighbours; 05:00 is a reading exactly on the hour
    assert h.time_utc.tolist() == [T0, T0 + timedelta(hours=1), T0 + timedelta(hours=5)]
    assert h.value.round(3).tolist() == [1.0, 5.0, 9.0]
    assert h.qualifiers.tolist() == ["interpolated", "interpolated", ""]
    assert set(h.statistic) == {"point"}


def test_hourly_labels_are_the_worse_neighbour_or_the_exact_reading():
    """F13: approval and level come from both neighbours, not the later one;
    a reading exactly on the hour keeps its own value and labels."""
    t = [T0 - timedelta(minutes=10), T0 + timedelta(minutes=10), T0 + timedelta(hours=1)]
    df = pd.DataFrame({"station_id": "powometer", "site_id": "s", "variable": "air_temperature",
                       "statistic": "point", "unit": "degC", "time_utc": t, "value": [1.0, 3.0, 7.0],
                       "quality": ["suspect", "good", "good"], "approval": ["working", "approved", "approved"],
                       "level": ["corrected", "qc", "qc"]})
    h = hourly.to_hourly(df).set_index("time_utc")
    assert h.loc[T0, ["value", "quality", "approval", "level", "qualifiers"]].tolist() == \
        [2.0, "suspect", "working", "corrected", "interpolated"]
    assert h.loc[T0 + timedelta(hours=1), ["value", "quality", "approval", "level", "qualifiers"]].tolist() == \
        [7.0, "good", "approved", "qc", ""]


# --- real build -----------------------------------------------------------

@pytest.fixture(scope="module")
def built(tmp_path_factory):
    out = tmp_path_factory.mktemp("out")
    assert build.build(out) == 0
    return out / "v1"


def test_build_outputs_exist(built):
    for f in ("observations.csv", "best.csv", "best_hourly.csv", "latest.json", "status.json",
              "sites.json", "datapackage.json"):
        assert (built / f).stat().st_size > 0


def test_v1_1_only_adds(built):
    """Contract v1.1 adds files and fields; nothing of v1.0 changes."""
    import json
    header = ",".join(build.COLUMNS) + "\n"
    for f in ("recent.csv", "nearby_best.csv", "nearby_recent.csv"):
        assert open(built / f, encoding="utf-8").readline() == header
    best = set(open(built / "best.csv", encoding="utf-8"))
    recent = list(open(built / "recent.csv", encoding="utf-8"))
    assert len(recent) > 1 and set(recent) <= best
    st = json.load(open(built / "status.json", encoding="utf-8"))
    v10 = {"last_observation_utc", "last_message_utc", "last_message_momsn", "clock_offset_min",
           "battery_v", "battery_bucket", "decode_errors"}
    assert v10 <= set(st["stations"]["powometer"]) and {"alarms", "built_utc", "info", "schema_version"} <= set(st)
    assert st["stations"]["powometer"]["battery_v_time_utc"] <= st["stations"]["powometer"]["last_observation_utc"]
    assert set(st["nearby"]) == {"avcan_56", "avcan_57", "avcan_58"}       # switched on with permission
    assert all({"last_observation_utc", "last_new_data_fetched_utc"} <= set(v) for v in st["nearby"].values())
    assert set(json.load(open(built / "nearby_latest.json", encoding="utf-8"))["stations"]) \
        <= {"avcan_56", "avcan_57", "avcan_58"}


def test_no_moti_data_published(built):
    stations = {r["station_id"] for r in csv.DictReader(open(built / "best.csv", encoding="utf-8"))}
    assert stations == {"powometer"}


def sheet_rows():
    """The sheet export (2026-09-26 to 2026-09-29), and the UTC time just
    after its last reading: radio readings that arrive later are not in it,
    so the comparisons stop there."""
    sheet = list(csv.DictReader(open(FIX / "sheet_data_since_2026-09-26.csv", encoding="utf-8")))
    last = max(datetime.strptime(r["measurement_pst"], "%Y-%m-%d %H:%M:%S") for r in sheet)
    return sheet, (last + timedelta(hours=8, minutes=30)).strftime("%Y-%m-%dT%H:%M:%SZ")


def radio_since_move(end):
    """The decoded radio readings of the sheet period, straight from the
    radio route (not from best.csv: since the 2026-12-20 SD download the SD
    card covers these days, and the matching radio copies are merged away).
    Snow depth from the M5 reference, as the sheet did (3.82 m)."""
    from powometer import assemble, radio
    out = []
    for r in assemble.radio_points(load(), radio.load_all()):
        t = r["time_utc"].strftime("%Y-%m-%dT%H:%M:%SZ")
        if not ("2026-09-26T20:45" <= t < end) or r["value"] is None:
            continue
        out.append({"time_utc": t, "variable": r["variable"], "value": r["value"]})
        if r["variable"] == "distance_to_surface":
            out.append({"time_utc": t, "variable": "snow_depth", "value": round((3.82 - r["value"]) * 100)})
    return out


def test_matches_sheet_since_the_move():
    """Radio readings since the move: same values as the sheet (which used
    the same decoder), and snow depth within 1 cm (sheet: metres, 3.82 m)."""
    sheet, end = sheet_rows()
    best = radio_since_move(end)
    by_var = {}
    for r in best:
        by_var.setdefault(r["variable"], []).append(float(r["value"]))
    assert len(by_var["snow_depth"]) == len(sheet)
    sheet_depth = sorted(round(float(r["snow_depth_m"]) * 100) for r in sheet)
    assert max(abs(a - b) for a, b in zip(sorted(by_var["snow_depth"]), sheet_depth)) <= 1
    assert sorted(by_var["air_temperature"]) == sorted(float(r["air_temp_c"]) for r in sheet)


def test_rebuild_is_identical(built, tmp_path):
    assert build.build(tmp_path) == 0
    for f in built.iterdir():
        a, b = f.read_bytes(), (tmp_path / "v1" / f.name).read_bytes()
        if f.name == "status.json":
            a, b = (x.decode().split('"built_utc"')[0] for x in (a, b))
            assert a == b
        else:
            assert hashlib.sha256(a).digest() == hashlib.sha256(b).digest(), f.name


SHEET_INTERVAL_MS = 1.12094444443937 * 3600 * 1000     # deployed Apps Script (repo Code.gs: 4 x 998 s, not deployed)


def test_times_match_sheet_since_the_move():
    """F10: radio reading times agree with the sheet to the second, except
    for one known difference: the deployed Apps Script spaced a message's
    readings 1.12094444443937 h (4,035.4 s) apart and cut the result to
    whole seconds; the station's measured interval is 4 x 998 = 3,992 s.
    Reading i of a message (i = 0 at the header time) therefore differs by
    floor(4035.4 i) - 3992 i seconds: 0, 43, 86, 130, 173 ..."""
    sheet, end = sheet_rows()
    expected = set()
    by_msg = {}
    for r in sheet:
        by_msg.setdefault(r["transmit_pst"], []).append(r["measurement_pst"])
    for times in by_msg.values():
        for i, t in enumerate(sorted(times)):
            sheet_step = math.floor(i * SHEET_INTERVAL_MS / 1000) - 3992 * i
            utc = datetime.strptime(t, "%Y-%m-%d %H:%M:%S") + timedelta(hours=8, seconds=-sheet_step)
            expected.add(utc.strftime("%Y-%m-%dT%H:%M:%SZ"))
    ours = {r["time_utc"] for r in radio_since_move(end) if r["variable"] == "air_temperature"}
    assert ours == expected


def test_no_negative_zero_in_output():
    assert [build._num(x) for x in (-0.0, 0.0, -3.0, 2.5, float("nan"))] == ["0", "0", "-3", "2.5", ""]


def test_health_csv(built):
    """1.2: health.csv, one battery_level and one clock_offset per decodable
    message, standard columns, listed in datapackage.json; nothing of the
    other files changes."""
    import json
    lines = open(built / "health.csv", encoding="utf-8").read().splitlines()
    assert lines[0] == ",".join(build.COLUMNS)
    rows = list(csv.DictReader(lines))
    by_var = {}
    for r in rows:
        by_var.setdefault(r["variable"], []).append(r)
    assert set(by_var) == {"battery_level", "clock_offset"}
    assert len(by_var["battery_level"]) == len(by_var["clock_offset"]) > 2000
    assert {r["unit"] for r in by_var["battery_level"]} == {"1"}
    assert {int(r["value"]) for r in by_var["battery_level"]} <= set(range(10))
    assert all(r["source"] == "radio" and r["station_id"] == "powometer" for r in rows)
    # v1.3 (from 2026-09-26): the clock is set at every transmission, so the
    # offset is send delay only, a few minutes
    v13 = [int(r["value"]) for r in by_var["clock_offset"] if r["time_utc"] >= "2026-09-27" and r["value"]]
    assert len(v13) > 500 and max(abs(x) for x in v13) <= 30
    dp = json.load(open(built / "datapackage.json", encoding="utf-8"))
    assert dp["version"] >= "1.2" and "health" in {r["name"] for r in dp["resources"]}
    assert {"battery_level", "clock_offset"} <= set(dp["variables"])


def test_health_rows_from_messages():
    """A message's battery level and clock offset at its transmit time; an
    undecodable message gives nothing."""
    from powometer import radio
    cfg = load()
    msgs = [m for m in radio.load_all() if m.transmit_utc >= datetime(2026, 12, 20, tzinfo=timezone.utc)][:3]
    df = build.health(cfg, msgs)
    assert len(df) == 2 * len(msgs)
    assert sorted(set(df.time_utc)) == sorted({m.transmit_utc for m in msgs})
    bad = dataclasses.replace(msgs[0], payload_text="garbage")
    assert build.health(cfg, [bad]).empty


def test_season_csv(built):
    """1.3: season.csv, the charted variables since 1 October (BC midnight),
    every 3 h on BC hours, precipitation hourly; standard columns."""
    import json
    lines = open(built / "season.csv", encoding="utf-8").read().splitlines()
    assert lines[0] == ",".join(build.COLUMNS)
    rows = list(csv.DictReader(lines))
    assert {r["variable"] for r in rows} <= set(build.SEASON_VARIABLES)
    assert {"snow_depth", "air_temperature"} <= {r["variable"] for r in rows if r["station_id"] == "powometer"}
    times = [datetime.strptime(r["time_utc"], "%Y-%m-%dT%H:%M:%SZ") for r in rows]
    start = build.season_start(load(), pd.Timestamp(max(times), tz="UTC")).tz_localize(None)
    assert min(times) >= start
    for r, t in zip(rows, times):
        if r["variable"] != "precipitation_amount":
            assert (t.hour - 7) % 3 == 0 and t.minute == 0, r
    dp = json.load(open(built / "datapackage.json", encoding="utf-8"))
    assert dp["version"] == "1.3" and "season" in {r["name"] for r in dp["resources"]}


def test_season_start():
    """BC midnight of 1 October, on or before the newest reading."""
    cfg = load()
    ts = lambda s: pd.Timestamp(s)
    assert build.season_start(cfg, ts("2026-12-21T18:00Z")) == ts("2026-10-01T07:00Z")
    assert build.season_start(cfg, ts("2027-03-05T12:00Z")) == ts("2026-10-01T07:00Z")
    assert build.season_start(cfg, ts("2026-10-01T07:30Z")) == ts("2026-10-01T07:00Z")
    assert build.season_start(cfg, ts("2026-10-01T06:30Z")) == ts("2025-10-01T07:00Z")
