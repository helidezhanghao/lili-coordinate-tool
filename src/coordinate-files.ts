import {
  autoCentralMeridian,
  type CoordinateRow,
  type Placemark,
  utmZoneFromLongitude,
  wgs84ToCgcs2000,
  wgs84ToUtm,
} from "./coordinate-core";

export type TableRecord = Record<string, unknown>;

export interface ImportedTable {
  headers: string[];
  records: TableRecord[];
  fileName: string;
  sheetName?: string;
  delimiter?: string;
  /** 读取失败时返回空表和可直接展示的错误，而不是让事件处理器崩溃。 */
  errors: string[];
}

export interface ColumnMapping {
  nameColumn?: string | null;
  v1Column: string;
  v2Column: string;
}

export interface KmlPoint extends Placemark {
  altitude?: number;
}

export interface KmlParseResult {
  points: KmlPoint[];
  errors: string[];
  sourceKmlName?: string;
}

export type ProjectedTxtFormat = "cgcs2000" | "utm";

export interface ProjectedTxtOptions {
  format: ProjectedTxtFormat;
  /** 添加到每个点位名称前，不影响坐标值。 */
  namePrefix?: string;
  hubHeight?: number;
  /** 0/undefined 时按首个有效点自动选 3°带中央经线。 */
  centralMeridian?: number;
  /** 0/undefined 时按首个有效点自动选 UTM 带号。 */
  utmZone?: number;
  /** undefined 时按首个有效点纬度判断半球。 */
  utmNorth?: boolean;
}

export interface ProjectedTxtResult {
  text: string;
  count: number;
  errors: string[];
  format: ProjectedTxtFormat;
  centralMeridian?: number;
  utmZone?: number;
  utmNorth?: boolean;
}

const DELIMITER_CANDIDATES = ["\t", ",", ";", "，"] as const;
const NUMBER_PATTERN = "[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?";

function fileExtension(fileName: string): string {
  const match = fileName.toLowerCase().match(/\.([^.]+)$/);
  return match?.[1] ?? "";
}

function countDelimiterOutsideQuotes(line: string, delimiter: string): number {
  let count = 0;
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') index += 1;
      else quoted = !quoted;
    } else if (!quoted && character === delimiter) {
      count += 1;
    }
  }
  return count;
}

export function detectTextDelimiter(text: string): string | null {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(0, 24);
  if (!lines.length) return null;

  let best: { delimiter: string; score: number } | null = null;
  for (const delimiter of DELIMITER_CANDIDATES) {
    const counts = lines.map((line) => countDelimiterOutsideQuotes(line, delimiter));
    const positive = counts.filter((count) => count > 0);
    if (!positive.length) continue;

    const frequencies = new Map<number, number>();
    positive.forEach((count) => frequencies.set(count, (frequencies.get(count) ?? 0) + 1));
    const stableCount = [...frequencies.values()].reduce((max, value) => Math.max(max, value), 0);
    const score = stableCount * 100 + positive.length * 10 + positive.reduce((sum, value) => sum + value, 0);
    if (!best || score > best.score) best = { delimiter, score };
  }
  return best?.delimiter ?? null;
}

export function parseDelimitedText(text: string, delimiter = detectTextDelimiter(text)): string[][] {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  const pushField = () => {
    row.push(field.trim());
    field = "";
  };
  const pushRow = () => {
    pushField();
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);
    row = [];
  };

  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index];
    if (character === '"') {
      if (quoted && normalized[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && delimiter && character === delimiter) {
      pushField();
    } else if (!quoted && character === "\n") {
      pushRow();
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error("文本中存在未闭合的引号");
  if (field !== "" || row.length) pushRow();
  return rows;
}

function uniqueHeaders(headerRow: unknown[], width: number): string[] {
  const used = new Map<string, number>();
  return Array.from({ length: width }, (_, index) => {
    const raw = String(headerRow[index] ?? "").trim() || `列${index + 1}`;
    const occurrence = (used.get(raw) ?? 0) + 1;
    used.set(raw, occurrence);
    return occurrence === 1 ? raw : `${raw} (${occurrence})`;
  });
}

function matrixToTable(
  matrix: unknown[][],
  fileName: string,
  extras: Pick<ImportedTable, "sheetName" | "delimiter"> = {},
): ImportedTable {
  const nonBlankRows = matrix.filter((row) => row.some((cell) => String(cell ?? "").trim() !== ""));
  if (!nonBlankRows.length) {
    return { headers: [], records: [], fileName, errors: ["文件中没有可读取的数据"], ...extras };
  }
  const width = nonBlankRows.reduce((max, row) => Math.max(max, row.length), 0);
  const headers = uniqueHeaders(nonBlankRows[0], width);
  const records = nonBlankRows.slice(1).map((row) => Object.fromEntries(
    headers.map((header, index) => [header, row[index] ?? ""]),
  ));
  return { headers, records, fileName, errors: [], ...extras };
}

export async function readCoordinateFile(file: File): Promise<ImportedTable> {
  const fileName = file.name || "upload";
  try {
    const extension = fileExtension(fileName);
    if (extension === "xlsx" || extension === "xls") {
      const XLSX = await import("xlsx");
      const workbook = XLSX.read(await file.arrayBuffer(), {
        type: "array",
        cellDates: false,
      });
      const sheetName = workbook.SheetNames[0];
      if (!sheetName) {
        return { headers: [], records: [], fileName, errors: ["Excel 文件中没有工作表"] };
      }
      const sheet = workbook.Sheets[sheetName];
      const matrix = XLSX.utils.sheet_to_json(sheet, {
        header: 1,
        raw: false,
        defval: "",
        blankrows: false,
      }) as unknown[][];
      return matrixToTable(matrix, fileName, { sheetName });
    }
    if (extension === "csv" || extension === "txt") {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(await file.arrayBuffer());
      const delimiter = detectTextDelimiter(text);
      return matrixToTable(parseDelimitedText(text, delimiter), fileName, {
        delimiter: delimiter ?? undefined,
      });
    }
    return {
      headers: [],
      records: [],
      fileName,
      errors: ["仅支持 CSV、TXT、XLSX 和 XLS 文件"],
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      headers: [],
      records: [],
      fileName,
      errors: [`读取“${fileName}”失败：${reason}`],
    };
  }
}

export function mapRecordsToCoordinateRows(
  records: TableRecord[],
  mapping: ColumnMapping,
): CoordinateRow[] {
  return records.map((record, index) => ({
    ...record,
    id: mapping.nameColumn ? record[mapping.nameColumn] : `P${index + 1}`,
    v1: record[mapping.v1Column],
    v2: record[mapping.v2Column],
  }));
}

export function mapImportedTableToCoordinateRows(
  table: Pick<ImportedTable, "records">,
  mapping: ColumnMapping,
): CoordinateRow[] {
  return mapRecordsToCoordinateRows(table.records, mapping);
}

function elementsByLocalName(parent: Document | Element, localName: string): Element[] {
  const namespaced = Array.from(parent.getElementsByTagNameNS("*", localName));
  if (namespaced.length) return namespaced;
  return Array.from(parent.getElementsByTagName(localName));
}

function firstElementByLocalName(parent: Document | Element, localName: string): Element | undefined {
  return elementsByLocalName(parent, localName)[0];
}

function validWgs84(point: { lat: number; lng: number }): boolean {
  return Number.isFinite(point.lat)
    && Number.isFinite(point.lng)
    && point.lat >= -90
    && point.lat <= 90
    && point.lng >= -180
    && point.lng <= 180
    && !(Math.abs(point.lat) < 0.001 && Math.abs(point.lng) < 0.001);
}

export function parseKmlText(kmlText: string): KmlParseResult {
  const errors: string[] = [];
  const points: KmlPoint[] = [];
  try {
    if (typeof DOMParser === "undefined") {
      return { points, errors: ["当前运行环境不支持 KML XML 解析"] };
    }
    const document = new DOMParser().parseFromString(kmlText, "application/xml");
    if (document.getElementsByTagName("parsererror").length) {
      return { points, errors: ["KML XML 格式无效或文件已损坏"] };
    }

    const placemarks = elementsByLocalName(document, "Placemark");
    placemarks.forEach((placemark, index) => {
      const fallbackName = `P${index + 1}`;
      const name = firstElementByLocalName(placemark, "name")?.textContent?.trim() || fallbackName;
      const pointElement = firstElementByLocalName(placemark, "Point");
      const coordinateElement = firstElementByLocalName(pointElement ?? placemark, "coordinates");
      const coordinateText = coordinateElement?.textContent?.trim();
      if (!coordinateText) {
        errors.push(`第${index + 1}个点位（${name}）：未找到 coordinates`);
        return;
      }

      const tuplePattern = new RegExp(
        `^\\s*(${NUMBER_PATTERN})\\s*,\\s*(${NUMBER_PATTERN})(?:\\s*,\\s*(${NUMBER_PATTERN}))?`,
      );
      const match = coordinateText.match(tuplePattern);
      if (!match) {
        errors.push(`第${index + 1}个点位（${name}）：coordinates 无法解析`);
        return;
      }
      const lng = Number(match[1]);
      const lat = Number(match[2]);
      const altitude = match[3] == null ? undefined : Number(match[3]);
      if (!validWgs84({ lat, lng })) {
        errors.push(`第${index + 1}个点位（${name}）：经纬度超出范围或接近 (0, 0)`);
        return;
      }
      points.push({
        name,
        lng,
        lat,
        altitude: Number.isFinite(altitude) ? altitude : undefined,
        original: `KML：${lng}, ${lat}`,
      });
    });

    if (!placemarks.length) errors.push("KML 中未找到 Placemark");
    else if (!points.length && !errors.length) errors.push("KML 中未找到有效点位");
    return { points, errors };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { points: [], errors: [`解析 KML 失败：${reason}`] };
  }
}

function looksLikeZip(buffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function decodeUtf8(buffer: ArrayBuffer): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(buffer).replace(/^\uFEFF/, "");
}

export async function parseKmlOrKmzUpload(file: File): Promise<KmlParseResult> {
  const fileName = file.name || "upload.kml";
  try {
    const buffer = await file.arrayBuffer();
    const isZip = looksLikeZip(buffer) || fileExtension(fileName) === "kmz";
    if (isZip) {
      try {
        const { default: JSZip } = await import("jszip");
        const zip = await JSZip.loadAsync(buffer);
        const kmlNames = Object.keys(zip.files)
          .filter((name) => !zip.files[name].dir && /\.kml$/i.test(name))
          .sort((left, right) => {
            const leftDoc = /(?:^|\/)doc\.kml$/i.test(left) ? 0 : 1;
            const rightDoc = /(?:^|\/)doc\.kml$/i.test(right) ? 0 : 1;
            return leftDoc - rightDoc || left.localeCompare(right);
          });
        const kmlName = kmlNames[0];
        if (!kmlName) return { points: [], errors: ["KMZ 压缩包中未找到 KML 文件"] };
        const parsed = parseKmlText(await zip.files[kmlName].async("string"));
        return { ...parsed, sourceKmlName: kmlName };
      } catch (zipError) {
        const rawText = decodeUtf8(buffer);
        if (!/<(?:\w+:)?kml[\s>]/i.test(rawText)) {
          const reason = zipError instanceof Error ? zipError.message : String(zipError);
          return { points: [], errors: [`无法解压 KMZ：${reason}`] };
        }
        return parseKmlText(rawText);
      }
    }
    return parseKmlText(decodeUtf8(buffer));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { points: [], errors: [`读取“${fileName}”失败：${reason}`] };
  }
}

/** 与 parseKmlOrKmzUpload 同义，便于文件上传组件直接调用。 */
export const parseKmlOrKmzFile = parseKmlOrKmzUpload;

function safeTxtName(value: string): string {
  return value.replace(/[\t\r\n]+/g, " ").trim();
}

export function convertKmlPointsToTxt(
  points: KmlPoint[],
  options: ProjectedTxtOptions,
): ProjectedTxtResult {
  const errors: string[] = [];
  const lines: string[] = [];
  const firstPoint = points.find(validWgs84);
  const hubHeight = options.hubHeight ?? 130;
  if (!firstPoint) {
    return {
      text: "",
      count: 0,
      errors: ["没有可转换的有效 KML 点位"],
      format: options.format,
    };
  }
  if (!Number.isFinite(hubHeight) || hubHeight < 0) {
    return {
      text: "",
      count: 0,
      errors: ["轮毂高度必须是大于或等于 0 的数字"],
      format: options.format,
    };
  }

  const namePrefix = safeTxtName(options.namePrefix ?? "");
  const centralMeridian = options.format === "cgcs2000"
    ? (options.centralMeridian || autoCentralMeridian(firstPoint.lng))
    : undefined;
  const utmZone = options.format === "utm"
    ? (options.utmZone || utmZoneFromLongitude(firstPoint.lng))
    : undefined;
  const utmNorth = options.format === "utm"
    ? (options.utmNorth ?? firstPoint.lat >= 0)
    : undefined;

  points.forEach((point, index) => {
    const name = `${namePrefix}${safeTxtName(point.name || `P${index + 1}`)}`;
    try {
      if (!validWgs84(point)) throw new Error("经纬度超出范围或接近 (0, 0)");
      if (options.format === "cgcs2000") {
        const projected = wgs84ToCgcs2000(point, centralMeridian, true);
        // 与原工具一致：TXT 列顺序为 名称、东坐标、北坐标、轮毂高度。
        lines.push(`${name}\t${projected.easting.toFixed(2)}\t${projected.northing.toFixed(2)}\t${hubHeight}`);
      } else {
        const projected = wgs84ToUtm(point, utmZone, utmNorth);
        lines.push(`${name}\t${projected.easting.toFixed(2)}\t${projected.northing.toFixed(2)}\t${hubHeight}`);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      errors.push(`第${index + 1}个点位（${name || `P${index + 1}`}）：${reason}`);
    }
  });

  return {
    text: lines.join("\n"),
    count: lines.length,
    errors,
    format: options.format,
    centralMeridian,
    utmZone,
    utmNorth,
  };
}

export function getCoordinateTxtFilenameSuffix(
  format: ProjectedTxtFormat,
  options: Pick<ProjectedTxtResult, "utmZone" | "utmNorth"> = {},
): string {
  if (format === "cgcs2000") return "_CGCS2000";
  const zone = options.utmZone;
  if (!zone || zone < 1 || zone > 60) return "_UTM";
  return `_UTM${zone}${options.utmNorth === false ? "S" : "N"}`;
}

export function buildCoordinateTxtFilename(
  sourceFileName: string,
  format: ProjectedTxtFormat,
  options: Pick<ProjectedTxtResult, "utmZone" | "utmNorth"> = {},
): string {
  const baseName = sourceFileName
    .replace(/^.*[\\/]/, "")
    .replace(/\.(?:kmz|kml)$/i, "")
    .trim() || "coordinates";
  return `${baseName}${getCoordinateTxtFilenameSuffix(format, options)}.txt`;
}
