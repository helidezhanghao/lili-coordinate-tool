import proj4 from "proj4";

export type InputFormat = "decimal" | "dms" | "ddm" | "cgcs2000" | "utm";
export type GeographicInputFormat = Extract<InputFormat, "decimal" | "dms" | "ddm">;
export type CoordinateAxis = "lat" | "lng";

export interface CoordinateRow {
  id?: unknown;
  v1?: unknown;
  v2?: unknown;
  epsg?: unknown;
  zone?: unknown;
  [column: string]: unknown;
}

export interface ConversionSettings {
  /** CGCS2000 3°带中央经线；0 表示从 8 位东坐标带号自动识别。 */
  centralMeridian: number;
  /** UTM 带号 1–60；0 表示从行内 EPSG/带号/东坐标前缀自动识别。 */
  utmZone: number;
  /** 未能从行内识别半球时使用的 UTM 半球。 */
  utmNorth: boolean;
}

export const DEFAULT_CONVERSION_SETTINGS: ConversionSettings = {
  centralMeridian: 0,
  utmZone: 0,
  utmNorth: true,
};

export interface Wgs84Point {
  lat: number;
  lng: number;
}

export interface Placemark extends Wgs84Point {
  name: string;
  rowIndex?: number;
  /** 输入坐标的可读说明；生成 KML 时可选择写入 description。 */
  original?: string;
}

export interface RowError {
  /** 从 0 开始的原始数组下标。 */
  rowIndex: number;
  /** 给用户看的、从 1 开始的行号。 */
  rowNumber: number;
  name: string;
  reason: string;
  message: string;
}

export interface NormalizeRowsResult {
  points: Placemark[];
  errors: RowError[];
  skipped: number;
}

export interface UtmReference {
  zone: number;
  /** 裸带号列可能不含半球，此时为 undefined。 */
  north?: boolean;
  epsg?: number;
  source: "epsg" | "zone";
}

export interface UtmCoordinate {
  northing: number;
  easting: number;
  zone: number;
  north: boolean;
  epsg: number;
}

export interface Cgcs2000Coordinate {
  northing: number;
  easting: number;
  centralMeridian: number;
  zone: number;
  zonePrefixed: boolean;
}

export interface BuildKmlOptions {
  documentName?: string;
  includeOriginalDescription?: boolean;
}

const WGS84_PROJ = "+proj=longlat +datum=WGS84 +no_defs +type=crs";
const NUMBER_PATTERN = "[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)";
const DIRECTION_MAP: Record<string, "N" | "S" | "E" | "W"> = {
  N: "N",
  S: "S",
  E: "E",
  W: "W",
  北: "N",
  南: "S",
  东: "E",
  西: "W",
};

const FORMAT_LABELS: Record<InputFormat, string> = {
  decimal: "Decimal",
  dms: "DMS",
  ddm: "DDM",
  cgcs2000: "CGCS2000",
  utm: "UTM",
};

function isBlank(value: unknown): boolean {
  return value == null
    || (typeof value === "number" && Number.isNaN(value))
    || String(value).trim() === "";
}

function readableValue(value: unknown): string {
  return isBlank(value) ? "" : String(value).trim();
}

function assertFinite(value: number, message: string): number {
  if (!Number.isFinite(value)) throw new Error(message);
  return value;
}

export function parseProjectedNumber(value: unknown, label = "坐标"): number {
  if (typeof value === "number") {
    return assertFinite(value, `${label}不是有效数字`);
  }
  if (isBlank(value)) throw new Error(`${label}为空`);

  const normalized = String(value)
    .normalize("NFKC")
    .trim()
    .replace(/[\s,，]/g, "");
  if (!new RegExp(`^${NUMBER_PATTERN}$`).test(normalized)) {
    throw new Error(`${label}“${String(value).trim()}”无法解析`);
  }
  return assertFinite(Number(normalized), `${label}不是有效数字`);
}

function normalizeDirectionWords(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/北纬/g, "N")
    .replace(/南纬/g, "S")
    .replace(/东经/g, "E")
    .replace(/西经/g, "W");
}

function ensureAxisDirection(
  direction: "N" | "S" | "E" | "W" | undefined,
  axis: CoordinateAxis | undefined,
): void {
  if (!direction || !axis) return;
  if (axis === "lat" && (direction === "E" || direction === "W")) {
    throw new Error("纬度不能使用 E/W 方向");
  }
  if (axis === "lng" && (direction === "N" || direction === "S")) {
    throw new Error("经度不能使用 N/S 方向");
  }
}

function directionSign(direction: "N" | "S" | "E" | "W"): 1 | -1 {
  return direction === "S" || direction === "W" ? -1 : 1;
}

function axisFromDirection(
  direction: "N" | "S" | "E" | "W" | undefined,
): CoordinateAxis | undefined {
  if (direction === "N" || direction === "S") return "lat";
  if (direction === "E" || direction === "W") return "lng";
  return undefined;
}

function applyAngleSign(
  magnitude: number,
  numericToken: string,
  direction: "N" | "S" | "E" | "W" | undefined,
): number {
  const explicitlyNegative = numericToken.trim().startsWith("-");
  if (!direction) return explicitlyNegative ? -magnitude : magnitude;

  const hemisphereSign = directionSign(direction);
  if (explicitlyNegative && hemisphereSign > 0) {
    throw new Error("负号与 N/E 方向冲突");
  }
  // “-39 S”或“-116 W”只应应用一次负号，不能被二次反转。
  return hemisphereSign * magnitude;
}

function validateAngleRange(value: number, axis: CoordinateAxis | undefined): number {
  const limit = axis === "lat" ? 90 : 180;
  if (value < -limit || value > limit) {
    throw new Error(axis === "lat" ? "纬度必须在 -90–90° 内" : "经度必须在 -180–180° 内");
  }
  return value;
}

function extractDecimalDirection(raw: string): {
  body: string;
  direction?: "N" | "S" | "E" | "W";
} {
  let body = normalizeDirectionWords(raw).trim();
  const found: Array<"N" | "S" | "E" | "W"> = [];

  const start = body.match(/^\s*[\[(]?([NSEW北南东西])[\])]?/i);
  if (start) {
    found.push(DIRECTION_MAP[start[1].toUpperCase()] ?? DIRECTION_MAP[start[1]]);
    body = body.slice(start[0].length);
  }
  const end = body.match(/([NSEW北南东西])[\])']?\s*$/i);
  if (end) {
    found.push(DIRECTION_MAP[end[1].toUpperCase()] ?? DIRECTION_MAP[end[1]]);
    body = body.slice(0, end.index);
  }

  if (found.length > 1 && found.some((item) => item !== found[0])) {
    throw new Error("坐标中包含互相冲突的方向");
  }
  return { body: body.trim(), direction: found[0] };
}

export function parseDecimalCoordinate(value: unknown, axis?: CoordinateAxis): number {
  if (typeof value === "number") {
    return validateAngleRange(assertFinite(value, "坐标不是有效数字"), axis);
  }
  if (isBlank(value)) throw new Error("坐标为空");

  const { body: directedBody, direction } = extractDecimalDirection(String(value));
  ensureAxisDirection(direction, axis);
  const body = directedBody
    .replace(/(?:degrees?|deg)/gi, "")
    .replace(/[°º˚度]/g, "")
    .trim();
  const decimalPattern = new RegExp(`^(${NUMBER_PATTERN}(?:[eE][-+]?\\d+)?)$`);
  const match = body.match(decimalPattern);
  if (!match) throw new Error(`小数坐标“${String(value).trim()}”无法解析`);

  const numeric = assertFinite(Number(match[1]), "坐标不是有效数字");
  const result = applyAngleSign(Math.abs(numeric), match[1], direction);
  return validateAngleRange(result, axis ?? axisFromDirection(direction));
}

function tokenizeSexagesimal(value: unknown): {
  tokens: string[];
  direction?: "N" | "S" | "E" | "W";
} {
  if (isBlank(value)) throw new Error("坐标为空");
  let body = normalizeDirectionWords(String(value))
    .replace(/(?:degrees?|deg|minutes?|mins?|seconds?|secs?)/gi, " ");

  const directions: Array<"N" | "S" | "E" | "W"> = [];
  body = body.replace(/[NSEW北南东西]/gi, (character) => {
    directions.push(DIRECTION_MAP[character.toUpperCase()] ?? DIRECTION_MAP[character]);
    return " ";
  });
  if (directions.length > 1 && directions.some((item) => item !== directions[0])) {
    throw new Error("坐标中包含互相冲突的方向");
  }

  const tokenRegex = new RegExp(NUMBER_PATTERN, "g");
  const tokens = body.match(tokenRegex) ?? [];
  const residue = body
    .replace(tokenRegex, " ")
    .replace(/[°º˚度'′’分"″”秒:：,，;；/\\()[\]{}\s]/g, "");
  if (residue) throw new Error(`坐标中包含无法识别的内容“${residue}”`);
  return { tokens, direction: directions[0] };
}

function parseSexagesimalCoordinate(
  value: unknown,
  expectedParts: 2 | 3,
  axis?: CoordinateAxis,
): number {
  if (typeof value === "number") {
    throw new Error(expectedParts === 3 ? "DMS 需要“度 分 秒”三部分" : "DDM 需要“度 十进制度分”两部分");
  }
  const { tokens, direction } = tokenizeSexagesimal(value);
  ensureAxisDirection(direction, axis);
  if (tokens.length !== expectedParts) {
    throw new Error(expectedParts === 3 ? "DMS 需要“度 分 秒”三部分" : "DDM 需要“度 十进制度分”两部分");
  }

  const degree = Number(tokens[0]);
  const minute = Number(tokens[1]);
  const second = expectedParts === 3 ? Number(tokens[2]) : 0;
  if (![degree, minute, second].every(Number.isFinite)) throw new Error("坐标不是有效数字");
  if (minute < 0 || minute >= 60) throw new Error("分必须在 0–60 之间");
  if (second < 0 || second >= 60) throw new Error("秒必须在 0–60 之间");

  const magnitude = Math.abs(degree) + minute / 60 + second / 3600;
  const result = applyAngleSign(magnitude, tokens[0], direction);
  return validateAngleRange(result, axis ?? axisFromDirection(direction));
}

export function parseDmsCoordinate(value: unknown, axis?: CoordinateAxis): number {
  return parseSexagesimalCoordinate(value, 3, axis);
}

export function parseDdmCoordinate(value: unknown, axis?: CoordinateAxis): number {
  return parseSexagesimalCoordinate(value, 2, axis);
}

export function parseGeographicCoordinate(
  value: unknown,
  format: GeographicInputFormat,
  axis: CoordinateAxis,
): number {
  if (format === "decimal") return parseDecimalCoordinate(value, axis);
  if (format === "dms") return parseDmsCoordinate(value, axis);
  return parseDdmCoordinate(value, axis);
}

export function utmZoneFromLongitude(longitude: number): number {
  assertFinite(longitude, "经度不是有效数字");
  if (longitude < -180 || longitude > 180) throw new Error("经度必须在 -180–180° 内");
  return Math.max(1, Math.min(60, Math.floor((longitude + 180) / 6) + 1));
}

export function autoCentralMeridian(longitude: number): number {
  assertFinite(longitude, "经度不是有效数字");
  if (longitude < -180 || longitude > 180) throw new Error("经度必须在 -180–180° 内");
  return Math.max(-177, Math.min(180, Math.floor((longitude + 1.5) / 3) * 3));
}

function validateCentralMeridian(value: number): number {
  if (!Number.isFinite(value) || value < -180 || value > 180 || value === 0) {
    throw new Error("请选择有效的 CGCS2000 中央经线");
  }
  if (Math.abs(value / 3 - Math.round(value / 3)) > 1e-9) {
    throw new Error("CGCS2000 3°带中央经线必须是 3 的整数倍");
  }
  return value;
}

function validateWgs84(point: Wgs84Point, rejectNearZero = false): Wgs84Point {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) {
    throw new Error("转换结果不是有效数字");
  }
  if (point.lat < -90 || point.lat > 90 || point.lng < -180 || point.lng > 180) {
    throw new Error(`结果经纬度超出范围 (lat=${point.lat.toFixed(4)}, lng=${point.lng.toFixed(4)})`);
  }
  if (rejectNearZero && Math.abs(point.lat) < 0.001 && Math.abs(point.lng) < 0.001) {
    throw new Error("结果接近 (0, 0)，疑似空值或无效坐标");
  }
  return point;
}

interface ZonePrefix {
  zone: number;
  localEasting: number;
  fullEasting: number;
}

function detectEightDigitZonePrefix(value: number): ZonePrefix | null {
  const absolute = Math.abs(value);
  if (value < 0 || absolute < 10_000_000 || absolute >= 61_000_000) return null;
  const zone = Math.floor(absolute / 1_000_000);
  const localEasting = absolute - zone * 1_000_000;
  if (zone < 10 || zone > 60 || localEasting < 100_000 || localEasting > 1_000_000) {
    return null;
  }
  return { zone, localEasting, fullEasting: absolute };
}

function projectedPair(
  rawV1: unknown,
  rawV2: unknown,
): {
  northing: number;
  easting: number;
  prefix: ZonePrefix | null;
} {
  const v1 = parseProjectedNumber(rawV1, "纬度/X/北坐标");
  const v2 = parseProjectedNumber(rawV2, "经度/Y/东坐标");
  const prefixV1 = detectEightDigitZonePrefix(v1);
  const prefixV2 = detectEightDigitZonePrefix(v2);
  if (prefixV1 && prefixV2) throw new Error("两个坐标都像带号前缀东坐标，无法判断北坐标");

  // 正常列语义是 v1=北坐标、v2=东坐标；只有明确前缀位于 v1 时才容错交换。
  if (prefixV1) return { northing: v2, easting: v1, prefix: prefixV1 };
  return { northing: v1, easting: v2, prefix: prefixV2 };
}

function cgcsProjection(centralMeridian: number, falseEasting: number): string {
  return [
    "+proj=tmerc",
    "+lat_0=0",
    `+lon_0=${centralMeridian}`,
    "+k=1",
    `+x_0=${falseEasting}`,
    "+y_0=0",
    "+ellps=GRS80",
    "+units=m",
    "+no_defs",
    "+type=crs",
  ].join(" ");
}

export function cgcs2000ToWgs84(
  row: Pick<CoordinateRow, "v1" | "v2">,
  centralMeridian = 0,
): Wgs84Point {
  const pair = projectedPair(row.v1, row.v2);
  const prefixedCentralMeridian = pair.prefix ? pair.prefix.zone * 3 : 0;
  if (pair.prefix && centralMeridian !== 0 && centralMeridian !== prefixedCentralMeridian) {
    throw new Error(`东坐标前缀表示中央经线 ${prefixedCentralMeridian}°，与所选 ${centralMeridian}° 不一致`);
  }
  const usedCentralMeridian = validateCentralMeridian(prefixedCentralMeridian || centralMeridian);
  const localEasting = pair.prefix?.localEasting ?? pair.easting;
  if (localEasting < 100_000 || localEasting > 1_000_000) {
    throw new Error("CGCS2000 东坐标超出合理范围");
  }
  if (pair.northing < 0 || pair.northing > 10_000_000) {
    throw new Error("CGCS2000 北坐标超出合理范围");
  }

  const falseEasting = pair.prefix ? pair.prefix.zone * 1_000_000 + 500_000 : 500_000;
  const projectionEasting = pair.prefix?.fullEasting ?? pair.easting;
  const converted = proj4(
    cgcsProjection(usedCentralMeridian, falseEasting),
    WGS84_PROJ,
    [projectionEasting, pair.northing],
  ) as [number, number];
  return validateWgs84({ lng: converted[0], lat: converted[1] });
}

export function wgs84ToCgcs2000(
  point: Wgs84Point,
  centralMeridian = 0,
  zonePrefixed = true,
): Cgcs2000Coordinate {
  validateWgs84(point);
  const usedCentralMeridian = validateCentralMeridian(
    centralMeridian || autoCentralMeridian(point.lng),
  );
  const zone = Math.round(usedCentralMeridian / 3);
  if (zonePrefixed && (zone < 10 || zone > 60)) {
    throw new Error("该中央经线无法生成两位 3°带号前缀");
  }
  const falseEasting = zonePrefixed ? zone * 1_000_000 + 500_000 : 500_000;
  const converted = proj4(
    WGS84_PROJ,
    cgcsProjection(usedCentralMeridian, falseEasting),
    [point.lng, point.lat],
  ) as [number, number];
  return {
    easting: converted[0],
    northing: converted[1],
    centralMeridian: usedCentralMeridian,
    zone,
    zonePrefixed,
  };
}

function normalizedKey(key: string): string {
  return key
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\s_\-/:：()（）]/g, "");
}

function epsgFromValue(value: unknown): { epsg: number; zone: number; north: boolean } | null {
  if (isBlank(value)) return null;
  const match = String(value).match(/(?:EPSG\s*[:：]?\s*)?(32[67]\d{2})/i);
  if (!match) return null;
  const epsg = Number(match[1]);
  if (epsg >= 32601 && epsg <= 32660) return { epsg, zone: epsg - 32600, north: true };
  if (epsg >= 32701 && epsg <= 32760) return { epsg, zone: epsg - 32700, north: false };
  return null;
}

function zoneFromValue(value: unknown): { zone: number; north?: boolean } | null {
  if (isBlank(value)) return null;
  const text = String(value).normalize("NFKC").trim();
  const epsg = epsgFromValue(text);
  if (epsg) return { zone: epsg.zone, north: epsg.north };
  const match = text.match(/(?:^|[^\d])(?:UTM|ZONE|带)?\s*0?(60|[1-5]\d|[1-9])(?!\d)/i);
  if (!match) return null;

  let north: boolean | undefined;
  if (/(?:\d\s*S(?:\b|$)|SOUTH|南)/i.test(text)) north = false;
  else if (/(?:\d\s*N(?:\b|$)|NORTH|北)/i.test(text)) north = true;
  return { zone: Number(match[1]), north };
}

export function detectUtmReference(row: CoordinateRow): UtmReference | null {
  const entries = Object.entries(row);
  for (const [key, value] of entries) {
    const normalized = normalizedKey(key);
    const isEpsgKey = normalized.includes("epsg")
      || normalized === "srid"
      || normalized === "crs"
      || normalized === "坐标系";
    if (isEpsgKey) {
      const parsed = epsgFromValue(value);
      if (parsed) return { ...parsed, source: "epsg" };
    }
  }

  const zoneKeys = new Set([
    "zone",
    "带号",
    "投影带号",
    "utm",
    "utm带号",
    "utmzone",
    "分带",
  ]);
  for (const [key, value] of entries) {
    if (zoneKeys.has(normalizedKey(key))) {
      const parsed = zoneFromValue(value);
      if (parsed) return { ...parsed, source: "zone" };
    }
  }
  return null;
}

function utmEpsg(zone: number, north: boolean): number {
  if (!Number.isInteger(zone) || zone < 1 || zone > 60) throw new Error("UTM 带号必须在 1–60 之间");
  return (north ? 32600 : 32700) + zone;
}

function ensureUtmDefinition(zone: number, north: boolean): string {
  const epsg = utmEpsg(zone, north);
  const code = `EPSG:${epsg}`;
  if (!proj4.defs(code)) {
    proj4.defs(
      code,
      `+proj=utm +zone=${zone}${north ? "" : " +south"} +datum=WGS84 +units=m +no_defs +type=crs`,
    );
  }
  return code;
}

export function utmToWgs84(coordinate: UtmCoordinate): Wgs84Point {
  const { northing, easting, zone, north } = coordinate;
  utmEpsg(zone, north);
  if (!Number.isFinite(easting) || easting < 100_000 || easting > 1_000_000) {
    throw new Error("UTM 东坐标必须在 100,000–1,000,000 m 之间");
  }
  if (!Number.isFinite(northing) || northing < 0 || northing > 10_000_000) {
    throw new Error("UTM 北坐标必须在 0–10,000,000 m 之间");
  }
  const converted = proj4(
    ensureUtmDefinition(zone, north),
    WGS84_PROJ,
    [easting, northing],
  ) as [number, number];
  return validateWgs84({ lng: converted[0], lat: converted[1] });
}

export function wgs84ToUtm(
  point: Wgs84Point,
  zone = 0,
  north: boolean = point.lat >= 0,
): UtmCoordinate {
  validateWgs84(point);
  const usedZone = zone || utmZoneFromLongitude(point.lng);
  const epsg = utmEpsg(usedZone, north);
  const converted = proj4(
    WGS84_PROJ,
    ensureUtmDefinition(usedZone, north),
    [point.lng, point.lat],
  ) as [number, number];
  return {
    easting: converted[0],
    northing: converted[1],
    zone: usedZone,
    north,
    epsg,
  };
}

function utmRowToWgs84(
  row: CoordinateRow,
  settings: ConversionSettings,
): Wgs84Point {
  const pair = projectedPair(row.v1, row.v2);
  const reference = detectUtmReference(row);
  const prefixZone = pair.prefix?.zone;
  const configuredZone = settings.utmZone;
  const detectedZone = reference?.zone;

  if (!configuredZone && prefixZone && detectedZone && prefixZone !== detectedZone) {
    throw new Error(`东坐标前缀带号 ${prefixZone} 与行内带号 ${detectedZone} 不一致`);
  }
  if (prefixZone && configuredZone && prefixZone !== configuredZone) {
    throw new Error(`东坐标前缀带号 ${prefixZone} 与所选带号 ${configuredZone} 不一致`);
  }
  const zone = configuredZone || detectedZone || prefixZone;
  if (!zone) {
    throw new Error("无法自动识别 UTM 带号；请提供 EPSG/带号列、8 位东坐标前缀，或手动选择带号");
  }
  const north = configuredZone ? settings.utmNorth : (reference?.north ?? settings.utmNorth);
  const easting = pair.prefix?.localEasting ?? pair.easting;
  return utmToWgs84({
    northing: pair.northing,
    easting,
    zone,
    north,
    epsg: utmEpsg(zone, north),
  });
}

function rowName(row: CoordinateRow, rowIndex: number): string {
  const name = readableValue(row.id);
  return name || `P${rowIndex + 1}`;
}

function rowError(rowIndex: number, name: string, error: unknown): RowError {
  const reason = error instanceof Error ? error.message : String(error);
  return {
    rowIndex,
    rowNumber: rowIndex + 1,
    name,
    reason,
    message: `第${rowIndex + 1}行（${name}）：${reason}`,
  };
}

export function normalizeRows(
  rows: CoordinateRow[],
  format: InputFormat,
  partialSettings: Partial<ConversionSettings> = {},
): NormalizeRowsResult {
  const settings: ConversionSettings = {
    ...DEFAULT_CONVERSION_SETTINGS,
    ...partialSettings,
  };
  const points: Placemark[] = [];
  const errors: RowError[] = [];
  let skipped = 0;

  rows.forEach((row, rowIndex) => {
    const name = rowName(row, rowIndex);
    if (isBlank(row.v1) && isBlank(row.v2)) {
      skipped += 1;
      return;
    }
    if (isBlank(row.v1) || isBlank(row.v2)) {
      errors.push(rowError(rowIndex, name, new Error("两个坐标值必须同时填写")));
      return;
    }

    try {
      let point: Wgs84Point;
      if (format === "cgcs2000") {
        point = cgcs2000ToWgs84(row, settings.centralMeridian);
      } else if (format === "utm") {
        point = utmRowToWgs84(row, settings);
      } else {
        // 固定语义：v1=纬度，v2=经度；不再按数值大小猜测。
        point = {
          lat: parseGeographicCoordinate(row.v1, format, "lat"),
          lng: parseGeographicCoordinate(row.v2, format, "lng"),
        };
      }
      validateWgs84(point, true);
      points.push({
        ...point,
        name,
        rowIndex,
        original: `${FORMAT_LABELS[format]}：${readableValue(row.v1)}, ${readableValue(row.v2)}`,
      });
    } catch (error) {
      errors.push(rowError(rowIndex, name, error));
    }
  });

  return { points, errors, skipped };
}

export function escapeXml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildKml(
  points: Placemark[],
  options: BuildKmlOptions = {},
): string {
  const documentName = options.documentName?.trim() || "力力坐标工具";
  const includeOriginal = options.includeOriginalDescription ?? true;
  const placemarks = points.map((point) => {
    validateWgs84(point);
    const description = includeOriginal && point.original
      ? `<description>${escapeXml(point.original)}</description>`
      : "";
    return [
      "<Placemark>",
      `<name>${escapeXml(point.name)}</name>`,
      description,
      "<Point>",
      `<coordinates>${point.lng},${point.lat},0</coordinates>`,
      "</Point>",
      "</Placemark>",
    ].filter(Boolean).join("");
  }).join("");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    "<Document>",
    `<name>${escapeXml(documentName)}</name>`,
    placemarks,
    "</Document>",
    "</kml>",
  ].join("");
}

export function buildKmlBlob(
  points: Placemark[],
  options: BuildKmlOptions = {},
): Blob {
  return new Blob([buildKml(points, options)], {
    type: "application/vnd.google-earth.kml+xml;charset=utf-8",
  });
}

export async function buildKmzBlob(
  points: Placemark[],
  options: BuildKmlOptions = {},
): Promise<Blob> {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  zip.file("doc.kml", buildKml(points, options));
  return zip.generateAsync({
    type: "blob",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
    mimeType: "application/vnd.google-earth.kmz",
  });
}
