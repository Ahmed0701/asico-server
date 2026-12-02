import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

// The company's Payment Application form (src/assets/templates/payment-application.xlsx), filled for one payment of a
// villa: a payment already made, or what the contractor is owed now. The Excel file is the form itself with its blanks
// written in (its letterhead, logos, signature boxes and print setup kept, and its own formulas working out the
// amounts); the PDF (payment-application-pdf.ts) draws the same form.
export const TEMPLATE = fileURLToPath(
  new URL("../../../assets/templates/payment-application.xlsx", import.meta.url),
);

export type PaymentApplicationData = {
  // The payment's number on the villa: 1 for its first, by date.
  orderNumber: number;
  date: Date;
  villaNumber: string;
  // The villa's plot: the form's Villa #.
  plot: string;
  areaName: string;
  // The villa's work order (or contract) number; null when not entered.
  workOrderNumber: string | null;
  contractorName: string | null;
  // The contractor's Kuwaiti Civil ID; null when not entered.
  civilId: string | null;
  // The Work Order Value the payment is worked out from, and the progress it is paid up to (0..100).
  workOrderMinor: number;
  ratio: number;
  // All the villa's variation orders, for the header; they are paid apart, so they are not in the amount.
  variationOrdersMinor: number;
  // What the payments before this one paid, in all.
  previousPaidMinor: number;
  note: string | null;
};

// The amounts the form shows, in KD (3 decimals): its formulas give the same.
export type PaymentApplicationAmounts = {
  contractValue: number;
  variations: number;
  totalContract: number;
  share: number;
  executed: number;
  previous: number;
  net: number;
};

// The work line's description, as the company writes it ("Electrical Works 1932").
export const workDescription = (data: PaymentApplicationData): string =>
  `Electrical Works ${data.villaNumber}`.trim();

const kd = (minor: number): number => minor / 1000;
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

export function amountsOf(data: PaymentApplicationData): PaymentApplicationAmounts {
  const contractValue = kd(data.workOrderMinor);
  const variations = kd(data.variationOrdersMinor);
  const share = data.ratio / 100;
  const executed = round3(contractValue * share);
  const previous = kd(data.previousPaidMinor);
  return {
    contractValue,
    variations,
    totalContract: round3(contractValue + variations),
    share,
    executed,
    previous,
    net: round3(executed - previous),
  };
}

const escapeXml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// A day as Excel counts it: days since 30 December 1899.
const excelDay = (date: Date): number =>
  Math.round(
    (Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(1899, 11, 30)) /
      86_400_000,
  );

type CellValue =
  | { kind: "blank" }
  | { kind: "text"; text: string }
  | { kind: "number"; value: number }
  | { kind: "formula"; formula: string; result: number };

// One sheet of a workbook of forms: its tab's name and what it shows.
export type PaymentApplicationSheet = { title: string; data: PaymentApplicationData };

// A tab's name as Excel takes it: no [ ] : * ? / \, at most 31 characters, and not twice in one workbook.
export function sheetTitles(wanted: readonly string[]): string[] {
  const used = new Set<string>();
  return wanted.map((raw) => {
    const base = (
      raw
        .replace(/[[\]:*?/\\]/g, "-")
        .replace(/^'+|'+$/g, "")
        .trim() || "Payment"
    ).slice(0, 31);
    let title = base;
    for (let n = 2; used.has(title.toLowerCase()); n += 1) {
      const suffix = ` (${n})`;
      title = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    }
    used.add(title.toLowerCase());
    return title;
  });
}

const WORKSHEET_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const SHEET_CONTENT = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
const DRAWING_CONTENT = "application/vnd.openxmlformats-officedocument.drawing+xml";

/** One payment's form: a workbook with one sheet. */
export function fillPaymentApplication(data: PaymentApplicationData): Promise<Buffer> {
  return fillPaymentApplicationWorkbook([{ title: "Payment", data }]);
}

/**
 * The forms of several payments in one workbook, one sheet (tab) each, in the order given: a contractor's villas. Every
 * sheet is the company's form with its blanks written straight into the XML Excel saved, so the letterhead, the logos,
 * the merged boxes, the borders and the print setup stay exactly as they were. (A workbook read and written again by a
 * spreadsheet library comes out in a shape Excel refuses to open.) Each sheet gets its own copy of the logos' drawing
 * and of the print settings, as Excel wants; the images themselves are shared.
 */
export async function fillPaymentApplicationWorkbook(
  sheets: readonly PaymentApplicationSheet[],
): Promise<Buffer> {
  if (sheets.length === 0) throw new Error("a workbook of forms needs at least one sheet");
  const zip = await JSZip.loadAsync(await readFile(TEMPLATE));
  const part = async (path: string): Promise<string> => {
    const file = zip.file(path);
    if (!file) throw new Error(`the payment application template has no ${path}`);
    return file.async("string");
  };
  const template = await part("xl/worksheets/sheet1.xml");
  const sheetRels = await part("xl/worksheets/_rels/sheet1.xml.rels");
  const drawing = await part("xl/drawings/drawing1.xml");
  const drawingRels = await part("xl/drawings/_rels/drawing1.xml.rels");
  const printer = await zip.file("xl/printerSettings/printerSettings1.bin")?.async("nodebuffer");
  let styles = await part("xl/styles.xml");

  // A copy of a cell's style with another number format: one more entry in the style sheet. Returns its index.
  const withFormat = (styleIndex: number, formatCode: string): number => {
    const ids = [...styles.matchAll(/numFmtId="(\d+)"/g)].map((m) => Number(m[1]));
    const formatId = Math.max(163, ...ids) + 1;
    const format = `<numFmt numFmtId="${formatId}" formatCode="${escapeXml(formatCode)}"/>`;
    styles = /<numFmts count="\d+">/.test(styles)
      ? styles.replace(/<numFmts count="(\d+)">/, (_m, n) => `<numFmts count="${Number(n) + 1}">${format}`)
      : styles.replace(/<fonts /, `<numFmts count="1">${format}</numFmts><fonts `);
    const xfs = styles.match(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/);
    if (!xfs) throw new Error("the template's styles have no cell formats");
    const entries = xfs[2]!.match(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g) ?? [];
    const base = entries[styleIndex];
    if (!base) throw new Error(`the template has no style ${styleIndex}`);
    const copy = base
      .replace(/numFmtId="\d+"/, `numFmtId="${formatId}"`)
      .replace(/<xf\b/, (tag) => (base.includes("applyNumberFormat") ? tag : `${tag} applyNumberFormat="1"`))
      .replace(/applyNumberFormat="0"/, 'applyNumberFormat="1"');
    const count = Number(xfs[1]);
    styles = styles.replace(xfs[0], `<cellXfs count="${count + 1}">${xfs[2]}${copy}</cellXfs>`);
    return count;
  };
  const styleOf = (address: string): number =>
    Number(template.match(new RegExp(`<c r="${address}"[^>]*?\\ss="(\\d+)"`))?.[1] ?? 0);
  // The same styles for every sheet: the money of the header, the progress with one decimal, the previous payments
  // with the fils.
  const money = styleOf("E14");
  const percent = withFormat(styleOf("J20"), "0.0%");
  const fils = withFormat(styleOf("L51"), "#,##0.000");

  const titles = sheetTitles(sheets.map((sheet) => sheet.title));
  const sheetEntries: string[] = [];
  const printAreas: string[] = [];
  const bookRels: string[] = [];
  const overrides: string[] = [];
  for (const [index, { data }] of sheets.entries()) {
    const n = index + 1;
    let sheet = template;
    // Only the first tab is the one shown on opening.
    if (index > 0) sheet = sheet.replace(/\stabSelected="1"/, "");
    const set = (address: string, value: CellValue, styleOverride?: number) => {
      const pattern = new RegExp(`<c r="${address}"((?:\\s[a-z]+="[^"]*")*)\\s*(?:/>|>[\\s\\S]*?</c>)`);
      const found = sheet.match(pattern);
      if (!found) throw new Error(`the template has no cell ${address}`);
      const style = styleOverride ?? Number(found[1]!.match(/\ss="(\d+)"/)?.[1] ?? 0);
      const s = ` s="${style}"`;
      let cell: string;
      if (value.kind === "blank") cell = `<c r="${address}"${s}/>`;
      else if (value.kind === "text") {
        cell = value.text
          ? `<c r="${address}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value.text)}</t></is></c>`
          : `<c r="${address}"${s}/>`;
      } else if (value.kind === "number") cell = `<c r="${address}"${s}><v>${value.value}</v></c>`;
      // A formula keeps its result, so a viewer that does not calculate (a phone, a mail preview) still shows the
      // amounts; Excel works them out again on opening.
      else cell = `<c r="${address}"${s}><f>${escapeXml(value.formula)}</f><v>${value.result}</v></c>`;
      sheet = sheet.replace(found[0], cell);
    };
    const text = (t: string | null): CellValue => ({ kind: "text", text: t ?? "" });
    const number = (value: number): CellValue => ({ kind: "number", value });
    const formula = (f: string, result: number): CellValue => ({ kind: "formula", formula: f, result });
    const a = amountsOf(data);

    // The header.
    set("E9", text(data.villaNumber));
    set("L9", number(data.orderNumber));
    set("E10", text(data.plot));
    set("L10", number(excelDay(data.date)));
    set("E11", text(data.contractorName));
    set("L11", text(data.civilId));
    set("L12", text(data.areaName));
    set("L14", text(data.workOrderNumber));
    set("E15", number(a.variations), money);
    set("E16", formula("E14+E15", a.totalContract), money);

    // The one line of work: the electrical works of the villa as a lump sum, paid up to the payment's progress.
    set("C20", text(workDescription(data)));
    set("I20", number(a.contractValue));
    set("J20", number(a.share), percent);
    set("E14", formula("I20", a.contractValue));
    set("L20", formula("G20*I20*J20", a.executed));

    // The totals. No reduction unless one is written in by hand.
    set("L43", formula("SUM(L20:L42)", a.executed));
    set("L44", formula("L43*K44", 0));
    set("L45", formula("SUM(L43:L44)", a.executed));
    set("L51", number(a.previous), fils);
    set("L53", formula("L45-L51", a.net));
    if (data.note) set("C43", text(data.note));

    zip.file(`xl/worksheets/sheet${n}.xml`, sheet);
    if (n > 1) {
      zip.file(
        `xl/worksheets/_rels/sheet${n}.xml.rels`,
        sheetRels
          .replace("../drawings/drawing1.xml", `../drawings/drawing${n}.xml`)
          .replace("../printerSettings/printerSettings1.bin", `../printerSettings/printerSettings${n}.bin`),
      );
      zip.file(`xl/drawings/drawing${n}.xml`, drawing);
      zip.file(`xl/drawings/_rels/drawing${n}.xml.rels`, drawingRels);
      if (printer) zip.file(`xl/printerSettings/printerSettings${n}.bin`, printer);
      bookRels.push(
        `<Relationship Id="rIdSheet${n}" Type="${WORKSHEET_TYPE}" Target="worksheets/sheet${n}.xml"/>`,
      );
      overrides.push(
        `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${SHEET_CONTENT}"/>`,
        `<Override PartName="/xl/drawings/drawing${n}.xml" ContentType="${DRAWING_CONTENT}"/>`,
      );
    }
    const name = escapeXml(titles[index]!);
    sheetEntries.push(`<sheet name="${name}" sheetId="${n}" r:id="${n === 1 ? "rId1" : `rIdSheet${n}`}"/>`);
    printAreas.push(
      `<definedName name="_xlnm.Print_Area" localSheetId="${index}">'${name.replace(/'/g, "''")}'!$B$1:$L$59</definedName>`,
    );
  }
  zip.file("xl/styles.xml", styles);

  // The workbook: its sheets, their print areas, every formula worked out again on opening (its saved order of
  // formulas is dropped), and no trace of the folder the template was saved from.
  zip.remove("xl/calcChain.xml");
  const book = (await part("xl/workbook.xml"))
    .replace(/<mc:AlternateContent\b[\s\S]*?<\/mc:AlternateContent>/, "")
    .replace(/<sheets>[\s\S]*?<\/sheets>/, `<sheets>${sheetEntries.join("")}</sheets>`)
    .replace(/<definedNames>[\s\S]*?<\/definedNames>/, `<definedNames>${printAreas.join("")}</definedNames>`)
    .replace(
      /<calcPr\b([^>]*?)\/>/,
      (_m, attrs: string) => `<calcPr${attrs.replace(/\sfullCalcOnLoad="[^"]*"/, "")} fullCalcOnLoad="1"/>`,
    );
  zip.file("xl/workbook.xml", book);
  const rels = (await part("xl/_rels/workbook.xml.rels"))
    .replace(/<Relationship [^>]*calcChain[^>]*\/>/, "")
    .replace("</Relationships>", `${bookRels.join("")}</Relationships>`);
  zip.file("xl/_rels/workbook.xml.rels", rels);
  const types = (await part("[Content_Types].xml"))
    .replace(/<Override [^>]*calcChain[^>]*\/>/, "")
    .replace("</Types>", `${overrides.join("")}</Types>`);
  zip.file("[Content_Types].xml", types);
  // The document's list of sheets and named ranges, as Excel keeps it.
  const app = await zip.file("docProps/app.xml")?.async("string");
  if (app) {
    const names = titles.map(escapeXml);
    zip.file(
      "docProps/app.xml",
      app
        .replace(
          /<HeadingPairs>[\s\S]*?<\/HeadingPairs>/,
          `<HeadingPairs><vt:vector size="4" baseType="variant"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>${names.length}</vt:i4></vt:variant><vt:variant><vt:lpstr>Named Ranges</vt:lpstr></vt:variant><vt:variant><vt:i4>${names.length}</vt:i4></vt:variant></vt:vector></HeadingPairs>`,
        )
        .replace(
          /<TitlesOfParts>[\s\S]*?<\/TitlesOfParts>/,
          `<TitlesOfParts><vt:vector size="${names.length * 2}" baseType="lpstr">${names.map((n) => `<vt:lpstr>${n}</vt:lpstr>`).join("")}${names.map((n) => `<vt:lpstr>'${n}'!Print_Area</vt:lpstr>`).join("")}</vt:vector></TitlesOfParts>`,
        ),
    );
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// The template's two logos, in the order they sit on the form (the company's, then the group's).
let logos: Promise<Buffer[]> | undefined;
export function templateLogos(): Promise<Buffer[]> {
  logos ??= (async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(TEMPLATE);
    const sheet = workbook.worksheets[0];
    const images = sheet ? sheet.getImages() : [];
    return images
      .slice()
      .sort((x, y) => x.range.tl.col - y.range.tl.col)
      .flatMap((image) => {
        const buffer = workbook.getImage(Number(image.imageId)).buffer;
        return buffer ? [Buffer.from(buffer)] : [];
      });
  })();
  return logos;
}
