import assert from "node:assert/strict";
import test from "node:test";

import {
  buildKmzBlob,
  cgcs2000ToWgs84,
  normalizeRows,
  parseDdmCoordinate,
  parseDmsCoordinate,
  utmToWgs84,
  wgs84ToCgcs2000,
  wgs84ToUtm,
} from "../src/coordinate-core.ts";
import {
  convertKmlPointsToTxt,
  readCoordinateFile,
} from "../src/coordinate-files.ts";
import * as XLSX from "xlsx";

test("parses signed and directed DMS/DDM coordinates correctly", () => {
  assert.equal(parseDmsCoordinate("-73°30′0″", "lng"), -73.5);
  assert.equal(parseDmsCoordinate("73°30′0″W", "lng"), -73.5);
  assert.equal(parseDdmCoordinate("39°30.5′N", "lat"), 39 + 30.5 / 60);
  assert.throws(() => parseDdmCoordinate("39°30.5′E", "lat"), /纬度不能使用 E\/W/);
});

test("round-trips Beijing through UTM 50N and CGCS2000 39 zone", () => {
  const beijing = { lat: 39.916527, lng: 116.397128 };
  const utm = wgs84ToUtm(beijing, 50, true);
  const fromUtm = utmToWgs84(utm);
  assert.ok(Math.hypot(fromUtm.lat - beijing.lat, fromUtm.lng - beijing.lng) < 1e-7);

  const cgcs = wgs84ToCgcs2000(beijing, 117, true);
  const fromCgcs = cgcs2000ToWgs84(
    { id: "B", v1: cgcs.northing, v2: cgcs.easting },
    117,
  );
  assert.ok(Math.hypot(fromCgcs.lat - beijing.lat, fromCgcs.lng - beijing.lng) < 1e-7);
  assert.match(String(Math.trunc(cgcs.easting)), /^39/);
});

test("normalizes named rows and produces a real zipped KMZ", async () => {
  const normalized = normalizeRows(
    [{ id: "T1", v1: "39°54′59.5″N", v2: "116°23′49.7″E" }],
    "dms",
  );
  assert.equal(normalized.errors.length, 0);
  assert.equal(normalized.points.length, 1);
  assert.equal(normalized.points[0].name, "T1");

  const buffer = new Uint8Array(await (await buildKmzBlob(normalized.points)).arrayBuffer());
  assert.deepEqual(Array.from(buffer.slice(0, 2)), [0x50, 0x4b]);
});

test("reads an Excel coordinate table in the browser file format", async () => {
  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet([
    ["编号", "纬度", "经度"],
    ["T1", 39.916527, 116.397128],
  ]);
  XLSX.utils.book_append_sheet(workbook, worksheet, "点位");
  const bytes = XLSX.write(workbook, { type: "array", bookType: "xlsx" });

  const table = await readCoordinateFile(new File([bytes], "points.xlsx"));
  assert.deepEqual(table.headers, ["编号", "纬度", "经度"]);
  assert.equal(table.records.length, 1);
  assert.equal(table.records[0]["编号"], "T1");
  assert.deepEqual(table.errors, []);
});

test("converts KML-style WGS84 points to projected TXT rows", () => {
  const result = convertKmlPointsToTxt(
    [{ name: "T1", lat: 39.916527, lng: 116.397128 }],
    { format: "utm", utmZone: 50, utmNorth: true, hubHeight: 130 },
  );
  assert.equal(result.count, 1);
  assert.equal(result.errors.length, 0);
  assert.match(result.text, /^T1\t\d+\.\d{2}\t\d+\.\d{2}\t130$/m);
});
