"use client";

import { useMemo, useState } from "react";

import {
  buildKmzBlob,
  DEFAULT_CONVERSION_SETTINGS,
  normalizeRows,
  type ConversionSettings,
  type CoordinateRow,
  type InputFormat,
  type NormalizeRowsResult,
} from "./coordinate-core";
import {
  buildCoordinateTxtFilename,
  convertKmlPointsToTxt,
  mapImportedTableToCoordinateRows,
  parseKmlOrKmzUpload,
  readCoordinateFile,
  type ColumnMapping,
  type ImportedTable,
  type KmlParseResult,
  type ProjectedTxtFormat,
  type ProjectedTxtResult,
} from "./coordinate-files";

type ToolMode = "manual" | "import" | "reverse";
type EditableRow = CoordinateRow & { id: string; v1: string; v2: string; zone: string; epsg: string };

const formatOptions: Array<{ value: InputFormat; label: string; note: string }> = [
  { value: "decimal", label: "Decimal 小数", note: "纬度、经度" },
  { value: "dms", label: "DMS 度分秒", note: "支持 N/S/E/W" },
  { value: "ddm", label: "DDM 度分", note: "支持中文方向" },
  { value: "cgcs2000", label: "CGCS2000 投影", note: "北坐标 X、东坐标 Y" },
  { value: "utm", label: "UTM（WGS84）", note: "Northing、Easting" },
];

const centralMeridians = Array.from({ length: 17 }, (_, index) => 75 + index * 3);
const utmZones = Array.from({ length: 60 }, (_, index) => index + 1);
const initialRows: EditableRow[] = [
  { id: "T1", v1: "39.916527", v2: "116.397128", zone: "", epsg: "" },
  { id: "T2", v1: "31.230416", v2: "121.473701", zone: "", epsg: "" },
];

const nameCandidates = ["编号", "ID", "id", "Name", "name", "No", "点号", "机位号"];
const firstCandidates = ["纬度/X", "纬度", "Latitude", "lat", "Lat", "X", "x", "LAT", "Lat(N)", "Northing", "N"];
const secondCandidates = ["经度/Y", "经度", "Longitude", "lon", "Lon", "Y", "y", "LON", "Lon(E)", "Easting", "E"];

function pickHeader(headers: string[], candidates: string[], fallback = "") {
  return candidates.find((candidate) => headers.includes(candidate)) ?? fallback;
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}

function resultSummary(result: NormalizeRowsResult | null) {
  if (!result) return "等待生成";
  if (!result.points.length) return "未找到有效点位";
  return `已生成 ${result.points.length} 个点位${result.errors.length ? `，跳过 ${result.errors.length} 行` : ""}`;
}

function inputLabels(format: InputFormat) {
  if (format === "cgcs2000") return ["北坐标 X", "东坐标 Y"];
  if (format === "utm") return ["北坐标 Northing", "东坐标 Easting"];
  return ["纬度 / Latitude", "经度 / Longitude"];
}

function FormatSettings({
  format,
  settings,
  onChange,
}: {
  format: InputFormat;
  settings: ConversionSettings;
  onChange: (settings: ConversionSettings) => void;
}) {
  if (format === "cgcs2000") {
    return <label className="tool-field"><span>中央经线</span><select value={settings.centralMeridian} onChange={(event) => onChange({ ...settings, centralMeridian: Number(event.target.value) })}>
      <option value={0}>自动识别带号前缀</option>
      {centralMeridians.map((meridian) => <option value={meridian} key={meridian}>{meridian}°（{meridian / 3} 带）</option>)}
    </select></label>;
  }
  if (format === "utm") {
    return <div className="tool-inline-settings">
      <label className="tool-field"><span>UTM 带号</span><select value={settings.utmZone} onChange={(event) => onChange({ ...settings, utmZone: Number(event.target.value) })}>
        <option value={0}>自动读取 EPSG / 带号</option>
        {utmZones.map((zone) => <option value={zone} key={zone}>{zone}</option>)}
      </select></label>
      <label className="tool-field"><span>缺省半球</span><select value={settings.utmNorth ? "north" : "south"} onChange={(event) => onChange({ ...settings, utmNorth: event.target.value === "north" })}>
        <option value="north">北半球 N</option><option value="south">南半球 S</option>
      </select></label>
    </div>;
  }
  return <div className="format-hint">支持正负号、N/S/E/W、东经/西经/北纬/南纬；坐标方向不会再按数值大小猜测。</div>;
}

function ErrorList({ errors }: { errors: Array<{ message?: string } | string> }) {
  if (!errors.length) return null;
  return <div className="tool-errors" role="alert"><strong>以下内容已跳过</strong><ul>{errors.slice(0, 12).map((error, index) => <li key={`${typeof error === "string" ? error : error.message}-${index}`}>{typeof error === "string" ? error : error.message}</li>)}</ul>{errors.length > 12 && <p>另有 {errors.length - 12} 条未显示</p>}</div>;
}

export function CoordinateWorkbench() {
  const [mode, setMode] = useState<ToolMode>("manual");
  const [format, setFormat] = useState<InputFormat>("decimal");
  const [settings, setSettings] = useState<ConversionSettings>(DEFAULT_CONVERSION_SETTINGS);
  const [rows, setRows] = useState<EditableRow[]>(initialRows);
  const [kmzResult, setKmzResult] = useState<NormalizeRowsResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [table, setTable] = useState<ImportedTable | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({ nameColumn: null, v1Column: "", v2Column: "" });
  const [reverseFile, setReverseFile] = useState<File | null>(null);
  const [kmlResult, setKmlResult] = useState<KmlParseResult | null>(null);
  const [txtFormat, setTxtFormat] = useState<ProjectedTxtFormat>("cgcs2000");
  const [txtCentralMeridian, setTxtCentralMeridian] = useState(0);
  const [txtUtmZone, setTxtUtmZone] = useState(0);
  const [txtNorth, setTxtNorth] = useState(true);
  const [namePrefix, setNamePrefix] = useState("");
  const [hubHeight, setHubHeight] = useState(130);
  const [txtResult, setTxtResult] = useState<ProjectedTxtResult | null>(null);

  const labels = inputLabels(format);
  const importedRows = useMemo(() => {
    if (!table || !mapping.v1Column || !mapping.v2Column) return [];
    return mapImportedTableToCoordinateRows(table, mapping);
  }, [mapping, table]);

  function updateRow(index: number, key: keyof EditableRow, value: string) {
    setRows((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: value } : row));
    setKmzResult(null);
  }

  function updateUtmReference(index: number, value: string) {
    const isEpsg = /^(?:EPSG\s*:\s*)?32[67]\d{2}$/i.test(value.trim());
    setRows((current) => current.map((row, rowIndex) => rowIndex === index
      ? { ...row, epsg: isEpsg ? value.replace(/^EPSG\s*:\s*/i, "") : "", zone: isEpsg ? "" : value }
      : row));
    setKmzResult(null);
  }

  function addRow() {
    setRows((current) => [...current, { id: `T${current.length + 1}`, v1: "", v2: "", zone: "", epsg: "" }]);
  }

  function removeRow(index: number) {
    setRows((current) => current.length === 1 ? current : current.filter((_, rowIndex) => rowIndex !== index));
    setKmzResult(null);
  }

  async function createKmz(sourceRows: CoordinateRow[], fileName: string) {
    setBusy(true);
    try {
      const normalized = normalizeRows(sourceRows, format, settings);
      setKmzResult(normalized);
      if (!normalized.points.length) return;
      const blob = await buildKmzBlob(normalized.points, { documentName: "力力坐标工具", includeOriginalDescription: true });
      downloadBlob(blob, fileName);
    } finally {
      setBusy(false);
    }
  }

  async function handleTableUpload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const nextTable = await readCoordinateFile(file);
      setTable(nextTable);
      setKmzResult(null);
      if (nextTable.headers.length) {
        setMapping({
          nameColumn: pickHeader(nextTable.headers, nameCandidates) || null,
          v1Column: pickHeader(nextTable.headers, firstCandidates, nextTable.headers[0]),
          v2Column: pickHeader(nextTable.headers, secondCandidates, nextTable.headers[1] ?? nextTable.headers[0]),
        });
      }
    } finally {
      setBusy(false);
    }
  }

  function loadImportIntoManual() {
    if (!importedRows.length) return;
    setRows(importedRows.map((row, index) => ({
      ...row,
      id: String(row.id ?? `P${index + 1}`),
      v1: String(row.v1 ?? ""),
      v2: String(row.v2 ?? ""),
      zone: String(row.zone ?? row["带号"] ?? row["UTM带号"] ?? ""),
      epsg: String(row.epsg ?? row["EPSG"] ?? ""),
    })));
    setMode("manual");
    setKmzResult(null);
  }

  async function handleKmlUpload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setReverseFile(file);
    setTxtResult(null);
    try {
      setKmlResult(await parseKmlOrKmzUpload(file));
    } finally {
      setBusy(false);
    }
  }

  function createTxt() {
    if (!kmlResult?.points.length || !reverseFile) return;
    const result = convertKmlPointsToTxt(kmlResult.points, {
      format: txtFormat,
      namePrefix,
      hubHeight,
      centralMeridian: txtCentralMeridian,
      utmZone: txtUtmZone,
      utmNorth: txtNorth,
    });
    setTxtResult(result);
    if (!result.text) return;
    const blob = new Blob([result.text], { type: "text/plain;charset=utf-8" });
    downloadBlob(blob, buildCoordinateTxtFilename(reverseFile.name, txtFormat, result));
  }

  return <section className="toolbox-section" id="toolbox">
    <div className="toolbox-heading">
      <div>
        <p className="eyebrow">Original Toolbox</p>
        <h2>选择要完成的操作</h2>
        <p>保留原版工具箱的三条工作流程，坐标算法与文件处理逻辑不变。</p>
      </div>
      <div className="privacy-badge"><span aria-hidden="true" /> 本地处理 · 不上传文件</div>
    </div>

    <div className="toolbox-card">
      <div className="tool-mode-tabs" role="tablist" aria-label="原版工具功能">
        <button type="button" className={mode === "manual" ? "active" : ""} onClick={() => setMode("manual")} role="tab" aria-selected={mode === "manual"}>
          <span className="tab-number">1</span>
          <span className="tab-copy"><strong>手动点位</strong><small>录入并生成 KMZ</small></span>
        </button>
        <button type="button" className={mode === "import" ? "active" : ""} onClick={() => setMode("import")} role="tab" aria-selected={mode === "import"}>
          <span className="tab-number">2</span>
          <span className="tab-copy"><strong>文件导入</strong><small>Excel / CSV / TXT</small></span>
        </button>
        <button type="button" className={mode === "reverse" ? "active" : ""} onClick={() => setMode("reverse")} role="tab" aria-selected={mode === "reverse"}>
          <span className="tab-number">3</span>
          <span className="tab-copy"><strong>KMZ 转坐标</strong><small>输出投影坐标 TXT</small></span>
        </button>
      </div>

      <div className="tool-panel-body">
        {mode !== "reverse" && <div className="tool-config-grid">
          <label className="tool-field"><span>输入坐标格式</span><select value={format} onChange={(event) => { setFormat(event.target.value as InputFormat); setKmzResult(null); }}>
            {formatOptions.map((option) => <option value={option.value} key={option.value}>{option.label} · {option.note}</option>)}
          </select></label>
          <FormatSettings format={format} settings={settings} onChange={(next) => { setSettings(next); setKmzResult(null); }} />
        </div>}

        {mode === "manual" && <div className="tool-mode-content">
          <div className="tool-content-heading"><div><h3>点位数据</h3><p>坐标列按表头语义读取，不再交换或猜测顺序。</p></div><button className="secondary-button" onClick={addRow}>＋ 添加点位</button></div>
          <div className="editable-table-wrap"><table className="editable-table"><thead><tr><th>编号</th><th>{labels[0]}</th><th>{labels[1]}</th>{format === "utm" && <th>带号 / EPSG</th>}<th aria-label="操作" /></tr></thead><tbody>
            {rows.map((row, index) => <tr key={index}>
              <td><input value={row.id} onChange={(event) => updateRow(index, "id", event.target.value)} aria-label={`第${index + 1}行编号`} /></td>
              <td><input value={row.v1} onChange={(event) => updateRow(index, "v1", event.target.value)} aria-label={`第${index + 1}行${labels[0]}`} /></td>
              <td><input value={row.v2} onChange={(event) => updateRow(index, "v2", event.target.value)} aria-label={`第${index + 1}行${labels[1]}`} /></td>
              {format === "utm" && <td><input value={row.epsg || row.zone} onChange={(event) => updateUtmReference(index, event.target.value)} placeholder="50N / 32650" aria-label={`第${index + 1}行带号或EPSG`} /></td>}
              <td><button className="row-remove" onClick={() => removeRow(index)} aria-label={`删除第${index + 1}行`}>×</button></td>
            </tr>)}
          </tbody></table></div>
          <div className="tool-action-row"><button className="primary-button tool-primary" disabled={busy} onClick={() => createKmz(rows, "lili-manual-points.kmz")}>{busy ? "正在生成…" : "生成并下载 KMZ"}<span aria-hidden="true">↗</span></button><div className="tool-result-summary"><strong>{resultSummary(kmzResult)}</strong><span>输出为标准 ZIP 压缩 KMZ，可直接用于 Google Earth。</span></div></div>
          <ErrorList errors={kmzResult?.errors ?? []} />
        </div>}

        {mode === "import" && <div className="tool-mode-content">
          <div className="upload-zone"><label><input type="file" accept=".csv,.txt,.xlsx,.xls" onChange={(event) => handleTableUpload(event.target.files?.[0])} /><span className="upload-icon" aria-hidden="true">⇧</span><strong>{table ? table.fileName : "选择 Excel / CSV / TXT 文件"}</strong><small>支持 .xlsx、.xls、.csv、.txt；首个工作表将在本地读取</small></label></div>
          {table && <>
            <ErrorList errors={table.errors} />
            {!!table.headers.length && <div className="mapping-grid">
              <label className="tool-field"><span>编号列</span><select value={mapping.nameColumn ?? ""} onChange={(event) => setMapping({ ...mapping, nameColumn: event.target.value || null })}><option value="">自动编号 P1…</option>{table.headers.map((header) => <option value={header} key={header}>{header}</option>)}</select></label>
              <label className="tool-field"><span>{labels[0]}列</span><select value={mapping.v1Column} onChange={(event) => setMapping({ ...mapping, v1Column: event.target.value })}>{table.headers.map((header) => <option value={header} key={header}>{header}</option>)}</select></label>
              <label className="tool-field"><span>{labels[1]}列</span><select value={mapping.v2Column} onChange={(event) => setMapping({ ...mapping, v2Column: event.target.value })}>{table.headers.map((header) => <option value={header} key={header}>{header}</option>)}</select></label>
            </div>}
            {!!importedRows.length && <><div className="import-preview"><div><strong>{table.records.length} 行数据</strong><span>{table.sheetName ? `工作表：${table.sheetName}` : `分隔符：${table.delimiter === "\t" ? "Tab" : table.delimiter ?? "自动"}`}</span></div><div className="preview-lines">{importedRows.slice(0, 4).map((row, index) => <span key={index}>{String(row.id)} <b>{String(row.v1)}</b> <b>{String(row.v2)}</b></span>)}</div></div>
              <div className="tool-action-row import-actions"><button className="primary-button tool-primary" disabled={busy} onClick={() => createKmz(importedRows, `${table.fileName.replace(/\.[^.]+$/, "") || "import"}.kmz`)}>生成并下载 KMZ <span aria-hidden="true">↗</span></button><button className="secondary-button" onClick={loadImportIntoManual}>载入点位表核对</button><div className="tool-result-summary"><strong>{resultSummary(kmzResult)}</strong><span>原始 EPSG 与带号列会保留，用于 UTM 自动识别。</span></div></div>
              <ErrorList errors={kmzResult?.errors ?? []} /></>}
          </>}
        </div>}

        {mode === "reverse" && <div className="tool-mode-content reverse-content">
          <div className="upload-zone compact-upload"><label><input type="file" accept=".kmz,.kml" onChange={(event) => handleKmlUpload(event.target.files?.[0])} /><span className="upload-icon" aria-hidden="true">⌁</span><strong>{reverseFile ? reverseFile.name : "选择 KMZ / KML 点位文件"}</strong><small>自动读取 Placemark 名称与 Point 坐标</small></label></div>
          {kmlResult && <><ErrorList errors={kmlResult.errors} />{!!kmlResult.points.length && <>
            <div className="reverse-status"><span className="live-dot">READY</span><strong>已读取 {kmlResult.points.length} 个有效点位</strong><small>首点：{kmlResult.points[0].lng.toFixed(6)}, {kmlResult.points[0].lat.toFixed(6)}</small></div>
            <div className="reverse-settings">
              <label className="tool-field"><span>输出坐标系</span><select value={txtFormat} onChange={(event) => { setTxtFormat(event.target.value as ProjectedTxtFormat); setTxtResult(null); }}><option value="cgcs2000">CGCS2000 三度带</option><option value="utm">UTM（WGS84）</option></select></label>
              {txtFormat === "cgcs2000" ? <label className="tool-field"><span>中央经线</span><select value={txtCentralMeridian} onChange={(event) => setTxtCentralMeridian(Number(event.target.value))}><option value={0}>按首点自动识别</option>{centralMeridians.map((meridian) => <option value={meridian} key={meridian}>{meridian}°（{meridian / 3} 带）</option>)}</select></label> : <>
                <label className="tool-field"><span>UTM 带号</span><select value={txtUtmZone} onChange={(event) => setTxtUtmZone(Number(event.target.value))}><option value={0}>按首点自动识别</option>{utmZones.map((zone) => <option value={zone} key={zone}>{zone}</option>)}</select></label>
                <label className="tool-field"><span>半球</span><select value={txtNorth ? "north" : "south"} onChange={(event) => setTxtNorth(event.target.value === "north")}><option value="north">北 N</option><option value="south">南 S</option></select></label>
              </>}
              <label className="tool-field"><span>点位名前缀</span><input value={namePrefix} onChange={(event) => setNamePrefix(event.target.value)} placeholder="例如 xj" /></label>
              <label className="tool-field"><span>轮毂高度（m）</span><input type="number" min={50} max={300} step={5} value={hubHeight} onChange={(event) => setHubHeight(Number(event.target.value))} /></label>
            </div>
            <div className="tool-action-row"><button className="primary-button tool-primary" onClick={createTxt}>生成并下载 TXT <span aria-hidden="true">↗</span></button><div className="tool-result-summary"><strong>{txtResult ? `已转换 ${txtResult.count} 个点位` : "等待转换"}</strong><span>TXT 顺序：点位名、东坐标、北坐标、轮毂高度。</span></div></div>
            {txtResult?.text && <pre className="txt-preview">{txtResult.text.split("\n").slice(0, 8).join("\n")}{txtResult.count > 8 ? "\n…" : ""}</pre>}
            <ErrorList errors={txtResult?.errors ?? []} />
          </>}</>}
        </div>}
      </div>
    </div>
  </section>;
}
