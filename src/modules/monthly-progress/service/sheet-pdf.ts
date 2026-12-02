import type ExcelJS from "exceljs";
import { fileURLToPath } from "node:url";
import type PDFDocument from "pdfkit";
import { visualRuns } from "../../../shared/export/bidi.js";

// Draws one worksheet's print area onto a PDF page the way Excel prints it: the same column widths and row heights
// (scaled to fit the page, centered), the merged boxes, the fills, the borders, the fonts, sizes and colours, the
// alignment, the number formats and the pictures. It covers what the Payment Application form uses, not every feature
// of a spreadsheet. Arial is drawn with Arimo (the same widths), Georgia with Times, and Arabic with Tajawal.

const FONT_DIR = fileURLToPath(new URL("../../../assets/fonts/", import.meta.url));
type Doc = InstanceType<typeof PDFDocument>;

export function registerSheetFonts(doc: Doc): void {
  doc.registerFont("sans", `${FONT_DIR}Arimo-400-normal.woff`);
  doc.registerFont("sans-bold", `${FONT_DIR}Arimo-700-normal.woff`);
  doc.registerFont("sans-italic", `${FONT_DIR}Arimo-400-italic.woff`);
  doc.registerFont("sans-bold-italic", `${FONT_DIR}Arimo-700-italic.woff`);
  doc.registerFont("arabic", `${FONT_DIR}Tajawal-Regular.ttf`);
  doc.registerFont("arabic-bold", `${FONT_DIR}Tajawal-Bold.ttf`);
}

// Excel's first colours by index (the ones a sheet names by number).
const INDEXED: Record<number, string> = {
  8: "#000000",
  9: "#FFFFFF",
  10: "#FF0000",
  11: "#00FF00",
  12: "#0000FF",
  13: "#FFFF00",
  16: "#800000",
  17: "#008000",
  18: "#000080",
  48: "#3366FF",
  64: "#000000",
};

function colourOf(color: Partial<ExcelJS.Color> | undefined, fallback: string): string {
  if (!color) return fallback;
  if (color.argb && color.argb.length === 8) return `#${color.argb.slice(2)}`;
  const indexed = (color as { indexed?: number }).indexed;
  if (indexed !== undefined) return INDEXED[indexed] ?? fallback;
  if (color.theme === 0) return "#FFFFFF";
  if (color.theme === 1) return "#000000";
  return fallback;
}

// A column's width in points, from Excel's characters (7 pixels a character, 5 of padding, 3/4 of a point a pixel).
const columnPoints = (width: number | undefined): number => (Math.trunc((width ?? 8.43) * 7 + 5) * 3) / 4;

const pad = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const grouped = (value: number, decimals: number): string =>
  value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

function dateText(date: Date, format: string): string {
  if (/mmm/i.test(format))
    return `${date.getUTCDate()}/${MONTHS[date.getUTCMonth()]}/${pad(date.getUTCFullYear() % 100)}`;
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
}

// A day as Excel counts it (days since 30 December 1899) to a date.
const fromExcelDay = (day: number): Date => new Date(Date.UTC(1899, 11, 30) + day * 86_400_000);

// The text a cell shows, by its number format: the formats the form uses.
export function displayText(value: ExcelJS.CellValue, format: string | undefined): string {
  let raw: unknown = value;
  if (raw && typeof raw === "object") {
    if ("formula" in raw || "sharedFormula" in raw) raw = (raw as { result?: unknown }).result;
    else if ("richText" in raw)
      raw = (raw as ExcelJS.CellRichTextValue).richText.map((part) => part.text).join("");
    else if ("text" in raw) raw = (raw as { text: string }).text;
  }
  if (raw === null || raw === undefined) return "";
  const fmt = format ?? "General";
  if (raw instanceof Date) return dateText(raw, fmt);
  if (typeof raw !== "number") return String(raw);
  if (/d\/mmm\/yy|d\/m/i.test(fmt)) return dateText(fromExcelDay(raw), fmt);
  const decimals = (fmt.match(/0\.(0+)/)?.[1] ?? "").length;
  if (fmt.includes("%")) return `${(raw * 100).toFixed(decimals)}%`;
  const body = fmt.includes("#,##") ? grouped(Math.abs(raw), decimals) : Math.abs(raw).toFixed(decimals);
  if (fmt.startsWith("KD"))
    return raw < 0 && fmt.includes("(") ? `(KD ${body})` : `KD ${raw < 0 ? "-" : ""}${body}`;
  if (fmt === "General") return String(raw);
  return `${raw < 0 ? "-" : ""}${body}`;
}

type Box = { left: number; top: number; width: number; height: number };

const BORDER_WIDTH: Record<string, number> = {
  hair: 0.25,
  thin: 0.5,
  medium: 1.2,
  thick: 1.8,
  double: 1.5,
  dotted: 0.5,
  dashed: 0.5,
};

function fontOf(font: Partial<ExcelJS.Font> | undefined): { name: string; heavy: boolean } {
  const family = (font?.name ?? "Arial").toLowerCase();
  const bold =
    Boolean(font?.bold) ||
    family.includes("black") ||
    family.includes("gothic") ||
    family.includes("avantgarde");
  const italic = Boolean(font?.italic);
  if (family.includes("georgia") || family.includes("times")) {
    return {
      name: bold ? (italic ? "Times-BoldItalic" : "Times-Bold") : italic ? "Times-Italic" : "Times-Roman",
      heavy: bold,
    };
  }
  return {
    name: bold ? (italic ? "sans-bold-italic" : "sans-bold") : italic ? "sans-italic" : "sans",
    heavy: bold,
  };
}

/**
 * Draws `sheet`'s print area (rows and columns from `area`, such as B1:L59) on the current page of `doc`, inside its
 * margins, as large as fits.
 */
export function drawSheet(
  doc: Doc,
  workbook: ExcelJS.Workbook,
  sheet: ExcelJS.Worksheet,
  area: { firstCol: number; lastCol: number; firstRow: number; lastRow: number },
  margins: { left: number; right: number; top: number; bottom: number },
): void {
  const widths: number[] = [];
  for (let c = area.firstCol; c <= area.lastCol; c += 1) widths.push(columnPoints(sheet.getColumn(c).width));
  const defaultHeight = sheet.properties.defaultRowHeight ?? 15;
  const heights: number[] = [];
  for (let r = area.firstRow; r <= area.lastRow; r += 1) {
    const row = sheet.getRow(r);
    heights.push(row.hidden ? 0 : (row.height ?? defaultHeight));
  }
  const totalWidth = widths.reduce((a, b) => a + b, 0);
  const totalHeight = heights.reduce((a, b) => a + b, 0);
  const pageWidth = doc.page.width;
  const pageHeight = doc.page.height;
  const scale = Math.min(
    (pageWidth - margins.left - margins.right) / totalWidth,
    (pageHeight - margins.top - margins.bottom) / totalHeight,
    1,
  );
  // Centred across the page, from the top margin, as the form's print setup asks.
  const originX = (pageWidth - totalWidth * scale) / 2;
  const originY = margins.top;
  const colX: number[] = [originX];
  for (const w of widths) colX.push(colX[colX.length - 1]! + w * scale);
  const rowY: number[] = [originY];
  for (const h of heights) rowY.push(rowY[rowY.length - 1]! + h * scale);
  const xOf = (col: number) => colX[col - area.firstCol]!;
  const yOf = (row: number) => rowY[row - area.firstRow]!;

  // The merged boxes: their master cell, and the cells they cover.
  const merges = new Map<string, { top: number; left: number; bottom: number; right: number }>();
  const covered = new Set<string>();
  for (const range of (sheet.model as { merges?: string[] }).merges ?? []) {
    const [a, b] = range.split(":");
    const tl = sheet.getCell(a!);
    const br = sheet.getCell(b!);
    const box = { top: Number(tl.row), left: Number(tl.col), bottom: Number(br.row), right: Number(br.col) };
    merges.set(`${box.top}:${box.left}`, box);
    for (let r = box.top; r <= box.bottom; r += 1)
      for (let c = box.left; c <= box.right; c += 1)
        if (r !== box.top || c !== box.left) covered.add(`${r}:${c}`);
  }
  const boxOf = (r: number, c: number): Box => {
    const m = merges.get(`${r}:${c}`);
    const right = Math.min(m?.right ?? c, area.lastCol);
    const bottom = Math.min(m?.bottom ?? r, area.lastRow);
    return { left: xOf(c), top: yOf(r), width: xOf(right + 1) - xOf(c), height: yOf(bottom + 1) - yOf(r) };
  };
  const isEmpty = (r: number, c: number) => {
    if (covered.has(`${r}:${c}`) || merges.has(`${r}:${c}`)) return false;
    return displayText(sheet.getCell(r, c).value, sheet.getCell(r, c).numFmt) === "";
  };

  // 1. Fills.
  for (let r = area.firstRow; r <= area.lastRow; r += 1)
    for (let c = area.firstCol; c <= area.lastCol; c += 1) {
      if (covered.has(`${r}:${c}`)) continue;
      const fill = sheet.getCell(r, c).fill as ExcelJS.FillPattern | undefined;
      if (fill?.type === "pattern" && fill.pattern === "solid") {
        const box = boxOf(r, c);
        doc.rect(box.left, box.top, box.width, box.height).fill(colourOf(fill.fgColor, "#FFFFFF"));
      }
    }

  // 2. Pictures (the logos), at their anchors.
  for (const image of sheet.getImages()) {
    const media = workbook.getImage(Number(image.imageId));
    if (!media?.buffer) continue;
    const at = (col: number, row: number) => {
      const c = Math.floor(col);
      const r = Math.floor(row);
      const x = c + 1 < area.firstCol ? colX[0]! : xOf(Math.min(c + 1, area.lastCol + 1));
      const nextX = xOf(Math.min(c + 2, area.lastCol + 1));
      const y = yOf(Math.min(r + 1, area.lastRow + 1));
      const nextY = yOf(Math.min(r + 2, area.lastRow + 1));
      return { x: x + (nextX - x) * (col - c), y: y + (nextY - y) * (row - r) };
    };
    const tl = at(image.range.tl.col, image.range.tl.row);
    const br = image.range.br ? at(image.range.br.col, image.range.br.row) : { x: tl.x + 60, y: tl.y + 40 };
    try {
      doc.image(Buffer.from(media.buffer as ArrayBuffer), tl.x, tl.y, { fit: [br.x - tl.x, br.y - tl.y] });
    } catch {
      // A picture the PDF cannot read is left out; the form is still whole.
    }
  }

  // 3. Borders: each cell's own sides; a merged box's outer edges from its master.
  const line = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    border: Partial<ExcelJS.Border> | undefined,
  ) => {
    if (!border?.style) return;
    doc
      .lineWidth((BORDER_WIDTH[border.style] ?? 0.5) * Math.max(scale, 0.6))
      .strokeColor(colourOf(border.color, "#000000"))
      .moveTo(x1, y1)
      .lineTo(x2, y2)
      .stroke();
  };
  for (let r = area.firstRow; r <= area.lastRow; r += 1)
    for (let c = area.firstCol; c <= area.lastCol; c += 1) {
      const key = `${r}:${c}`;
      if (covered.has(key)) continue;
      const border = sheet.getCell(r, c).border;
      if (!border) continue;
      const box = boxOf(r, c);
      line(box.left, box.top, box.left + box.width, box.top, border.top);
      line(box.left, box.top + box.height, box.left + box.width, box.top + box.height, border.bottom);
      line(box.left, box.top, box.left, box.top + box.height, border.left);
      line(box.left + box.width, box.top, box.left + box.width, box.top + box.height, border.right);
    }

  // 4. Text.
  for (let r = area.firstRow; r <= area.lastRow; r += 1)
    for (let c = area.firstCol; c <= area.lastCol; c += 1) {
      if (covered.has(`${r}:${c}`)) continue;
      const cell = sheet.getCell(r, c);
      const text = displayText(cell.value, cell.numFmt);
      if (!text) continue;
      const alignment = cell.alignment ?? {};
      const box = boxOf(r, c);
      let width = box.width;
      const left = box.left;
      let horizontal =
        alignment.horizontal ?? (typeof cellNumber(cell.value) === "number" ? "right" : "left");
      // "Centre across selection": centred over the empty cells beside it that are centred across too.
      if (horizontal === "centerContinuous") {
        let end = c;
        while (
          end + 1 <= area.lastCol &&
          isEmpty(r, end + 1) &&
          sheet.getCell(r, end + 1).alignment?.horizontal === "centerContinuous"
        )
          end += 1;
        width = xOf(end + 1) - box.left;
        horizontal = "center";
      }
      const { name, heavy } = fontOf(cell.font);
      let size = (cell.font?.size ?? 10) * scale;
      const runs = visualRuns(text);
      const arabic = runs.some((run) => run.rtl);
      const fontFor = (rtl: boolean) => (rtl ? (heavy ? "arabic-bold" : "arabic") : name);
      const measure = (fontSize: number) =>
        runs.reduce((sum, run) => {
          doc.font(fontFor(run.rtl)).fontSize(fontSize);
          return sum + doc.widthOfString(run.text, run.rtl ? ({ features: ["rtla"] } as never) : undefined);
        }, 0);
      const padding = 2 * scale;
      // Text that does not wrap runs on into the empty cells beside it, as on screen.
      if (!alignment.wrapText && horizontal === "left" && !merges.has(`${r}:${c}`)) {
        let end = c;
        while (end + 1 <= area.lastCol && isEmpty(r, end + 1)) end += 1;
        width = xOf(end + 1) - box.left;
      }
      if (alignment.shrinkToFit) while (size > 4 && measure(size) > width - 2 * padding) size -= 0.25;
      doc.fillColor(colourOf(cell.font?.color, "#000000"));
      if (alignment.wrapText && !arabic) {
        doc.font(name).fontSize(size);
        const textHeight = doc.heightOfString(text, { width: width - 2 * padding });
        const top =
          alignment.vertical === "top"
            ? box.top + padding
            : alignment.vertical === "middle"
              ? box.top + (box.height - textHeight) / 2
              : box.top + box.height - textHeight - padding;
        doc.text(text, left + padding, top, {
          width: width - 2 * padding,
          align: horizontal === "center" ? "center" : horizontal === "right" ? "right" : "left",
          lineGap: 0,
        });
        continue;
      }
      const total = measure(size);
      const lineHeight = size * 1.15;
      const top =
        alignment.vertical === "top"
          ? box.top + padding
          : alignment.vertical === "middle"
            ? box.top + (box.height - lineHeight) / 2
            : box.top + box.height - lineHeight - padding / 2;
      let x =
        horizontal === "center"
          ? left + (width - total) / 2
          : horizontal === "right"
            ? left + width - total - padding
            : left + padding;
      const startX = x;
      for (const run of runs) {
        doc.font(fontFor(run.rtl)).fontSize(size);
        doc.text(run.text, x, top, {
          lineBreak: false,
          ...(run.rtl ? ({ features: ["rtla"] } as object) : {}),
        } as never);
        x += doc.widthOfString(run.text, run.rtl ? ({ features: ["rtla"] } as never) : undefined);
      }
      if (cell.font?.underline) {
        doc
          .lineWidth(0.5 * scale)
          .strokeColor(colourOf(cell.font.color, "#000000"))
          .moveTo(startX, top + size * 1.02)
          .lineTo(x, top + size * 1.02)
          .stroke();
      }
    }
}

function cellNumber(value: ExcelJS.CellValue): number | undefined {
  if (typeof value === "number") return value;
  if (value && typeof value === "object" && "result" in value && typeof value.result === "number")
    return value.result;
  return undefined;
}
