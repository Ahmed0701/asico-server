import ExcelJS from "exceljs";
import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  amountsOf,
  fillPaymentApplication,
  fillPaymentApplicationWorkbook,
  sheetTitles,
  templateLogos,
  type PaymentApplicationData,
} from "../../../src/modules/monthly-progress/service/payment-application.js";
import { drawPaymentApplicationPdf } from "../../../src/modules/monthly-progress/service/payment-application-pdf.js";

const data: PaymentApplicationData = {
  orderNumber: 3,
  date: new Date("2026-12-02T00:00:00.000Z"),
  villaNumber: "1932",
  plot: "82",
  areaName: "Mutlaa",
  workOrderNumber: "10786",
  contractorName: "شركة النيل للمقاولات",
  civilId: "285010112345",
  workOrderMinor: 12_500_000,
  ratio: 62.5,
  variationOrdersMinor: 750_500,
  previousPaidMinor: 5_000_000,
  note: "Second floor done",
};

// Set SAVE_SAMPLES=<folder> to write the files out and look at them.
const save = (name: string, bytes: Buffer) => {
  const dir = process.env.SAVE_SAMPLES;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${name}`, bytes);
};

describe("the Payment Application form", () => {
  it("works out the amounts: paid up to the progress, less what was paid before", () => {
    expect(amountsOf(data)).toEqual({
      contractValue: 12_500,
      variations: 750.5,
      totalContract: 13_250.5,
      share: 0.625,
      executed: 7_812.5,
      previous: 5_000,
      net: 2_812.5,
    });
  });

  it("fills the company's Excel form, keeping its formulas and logos", async () => {
    const bytes = await fillPaymentApplication(data);
    save("payment-application.xlsx", bytes);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as never);
    const sheet = workbook.worksheets[0]!;
    const value = (address: string) => sheet.getCell(address).value;

    expect(value("B7")).toBe("PAYMENT APPLICATION ");
    expect(value("E9")).toBe("1932");
    expect(value("E10")).toBe("82");
    expect(value("C20")).toBe("Electrical Works 1932");
    expect(value("E11")).toBe("شركة النيل للمقاولات");
    expect(value("L9")).toBe(3);
    expect(value("L11")).toBe("285010112345");
    expect(value("L12")).toBe("Mutlaa");
    expect(value("L14")).toBe("10786");
    expect(value("I20")).toBe(12_500);
    expect(value("J20")).toBe(0.625);
    expect(value("E15")).toBe(750.5);
    expect(value("L51")).toBe(5_000);
    expect(value("L20")).toEqual({ formula: "G20*I20*J20", result: 7_812.5 });
    expect(value("L53")).toEqual({ formula: "L45-L51", result: 2_812.5 });
    expect(value("C43")).toBe("Second floor done");
    expect(sheet.getImages()).toHaveLength(2);
  });

  it("leaves the Civil ID blank when the contractor has none", async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await fillPaymentApplication({ ...data, civilId: null })) as never);
    expect(workbook.worksheets[0]!.getCell("L11").value).toBeNull();
  });

  it("draws the same form as a one-page PDF with the logos", async () => {
    expect(await templateLogos()).toHaveLength(2);
    const bytes = await drawPaymentApplicationPdf(data);
    save("payment-application.pdf", bytes);
    const text = bytes.toString("latin1");
    expect(text.startsWith("%PDF")).toBe(true);
    expect(text.match(/\/Type \/Page\b/g)).toHaveLength(1);
  });

  it("puts a contractor's villas in one workbook, one tab each with its own logos, the first one shown", async () => {
    const second = { ...data, villaNumber: "1933", plot: "83", orderNumber: 1 };
    const bytes = await fillPaymentApplicationWorkbook([
      { title: data.villaNumber, data },
      { title: second.villaNumber, data: second },
    ]);
    save("payment-applications.xlsx", bytes);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as never);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["1932", "1933"]);
    expect(workbook.worksheets.map((sheet) => sheet.getCell("E9").value)).toEqual(["1932", "1933"]);
    expect(workbook.worksheets.map((sheet) => sheet.getCell("E10").value)).toEqual(["82", "83"]);
    expect(workbook.worksheets.map((sheet) => sheet.getImages().length)).toEqual([2, 2]);
    expect(bytes.includes(Buffer.from("absPath"))).toBe(false);
  });

  it("names each tab as Excel allows: no [ ] : * ? / \\, 31 characters at most, never twice", () => {
    expect(sheetTitles(["V/12", "V:12", "A".repeat(40), "a".repeat(40)])).toEqual([
      "V-12",
      "V-12 (2)",
      "A".repeat(31),
      `${"a".repeat(27)} (2)`,
    ]);
  });

  it("draws a contractor's villas as one PDF, one page each", async () => {
    const bytes = await drawPaymentApplicationPdf([data, { ...data, villaNumber: "1933" }]);
    expect(bytes.toString("latin1").match(/\/Type \/Page\b/g)).toHaveLength(2);
  });
});
