import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { itemNameColor } from "../../../src/shared/export/item-color.js";
import { writePdf } from "../../../src/shared/export/pdf.js";
import { writeXlsx } from "../../../src/shared/export/xlsx.js";
import { col, document, readPdf, render } from "./helpers.js";

describe("itemNameColor", () => {
  it("finds a color word in English or Arabic, whatever its case", () => {
    expect(itemNameColor("Cable 4mm Red")).toBe("#DC2626");
    expect(itemNameColor("CABLE BLUE")).toBe("#2563EB");
    expect(itemNameColor("سلك احمر")).toBe("#DC2626");
    expect(itemNameColor("Gray box")).toBe("#6B7280");
  });

  it("takes the first color of a name with two, and only whole words", () => {
    expect(itemNameColor("Earth Yellow/Green")).toBe("#CA8A04");
    expect(itemNameColor("Redundant cable")).toBeUndefined();
    expect(itemNameColor("Box 3x3")).toBeUndefined();
  });

  it("leaves black and white in the usual color: black is the usual text, white would not show on the page", () => {
    expect(itemNameColor("Cable Black")).toBeUndefined();
    expect(itemNameColor("Box White Red")).toBeUndefined();
  });
});

describe("a column with a text color", () => {
  const columns = [{ ...col("item", "Item"), textColor: itemNameColor }, col("unit", "Unit")];
  const rows = [
    { item: "Cable 4mm Red", unit: "Roll" },
    { item: "Box 3x3", unit: "Pcs" },
  ];

  it("writes each cell of it in its color in a workbook, and leaves the others as they are", async () => {
    const { bytes } = await render(writeXlsx, document(columns, rows));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0]!;

    expect(sheet.getCell("A2").font?.color?.argb).toBe("FFDC2626");
    expect(sheet.getCell("A3").font?.color?.argb).toBeUndefined();
    expect(sheet.getCell("B2").font?.color?.argb).toBeUndefined();
    // The header keeps its own style.
    expect(sheet.getCell("A1").font?.bold).toBe(true);
  });

  it("still writes every value in a PDF", async () => {
    const { bytes } = await render(writePdf, document(columns, rows));
    const text = (await readPdf(bytes)).pages.flat().join(" ");

    expect(text).toContain("Cable 4mm Red");
    expect(text).toContain("Box 3x3");
  });
});
