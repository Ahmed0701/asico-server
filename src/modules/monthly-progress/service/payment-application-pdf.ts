import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { fillPaymentApplicationWorkbook, type PaymentApplicationData } from "./payment-application.js";
import { drawSheet, registerSheetFonts } from "./sheet-pdf.js";

// The form's print area and margins, as its print setup has them (B1:L59; 0.4 inch left and right, 0.25 top and
// bottom). Points: 72 an inch.
const AREA = { firstCol: 2, lastCol: 12, firstRow: 1, lastRow: 59 };
const MARGINS = { left: 28.8, right: 28.8, top: 18, bottom: 18 };

/**
 * The Payment Application form as a PDF that looks like the Excel form printed: the same workbook is filled first, then
 * each of its sheets is drawn on its own A4 page, with the form's widths, heights, boxes, borders, fills, fonts and
 * logos. One page per form, in the order given: one payment, or a contractor's villas.
 */
export async function drawPaymentApplicationPdf(
  forms: PaymentApplicationData | readonly PaymentApplicationData[],
): Promise<Buffer> {
  const list = Array.isArray(forms) ? forms : [forms as PaymentApplicationData];
  if (list.length === 0) throw new Error("a PDF of forms needs at least one form");
  const bytes = await fillPaymentApplicationWorkbook(list.map((data) => ({ title: data.villaNumber, data })));
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as never);

  const first = list[0]!;
  const doc = new PDFDocument({
    size: "A4",
    margin: 0,
    autoFirstPage: false,
    info: {
      Title:
        `Payment Application ${list.length === 1 ? first.villaNumber : (first.contractorName ?? "")}`.trim(),
    },
  });
  registerSheetFonts(doc);
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  for (const sheet of workbook.worksheets) {
    doc.addPage({ size: "A4", margin: 0 });
    drawSheet(doc, workbook, sheet, AREA, MARGINS);
  }
  doc.end();
  return done;
}
