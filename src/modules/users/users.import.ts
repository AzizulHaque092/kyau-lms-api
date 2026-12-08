import { parse } from "csv-parse/sync";
import ExcelJS from "exceljs";
import { HttpError } from "../../lib/errors";

export const MAX_IMPORT_ROWS = 1000;
const COLUMNS = ["name", "email", "universityid", "role", "phone", "department"];
const REQUIRED = ["name", "email", "role"];

export type ImportRow = { row: number; values: Record<string, string> };

// CSV is read as text, so IDs and phone numbers keep their leading zeros.
function readCsv(buffer: Buffer): string[][] {
  return parse(buffer, { bom: true, relax_column_count: true, trim: true, to: MAX_IMPORT_ROWS + 2 });
}

async function readXlsx(buffer: Buffer): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  const sheet = workbook.worksheets[0];
  if (!sheet) return [];
  const rows: string[][] = [];
  for (let r = 1; r <= Math.min(sheet.rowCount, MAX_IMPORT_ROWS + 2); r++) {
    const cells: string[] = [];
    for (let c = 1; c <= sheet.columnCount; c++) cells.push(sheet.getRow(r).getCell(c).text.trim());
    rows.push(cells);
  }
  return rows;
}

export async function readImportFile(filename: string, buffer: Buffer): Promise<ImportRow[]> {
  const extension = filename.toLowerCase().split(".").pop();
  if (extension !== "csv" && extension !== "xlsx") throw new HttpError(400, "Upload a .csv or .xlsx file");

  let table: string[][];
  try {
    table = extension === "csv" ? readCsv(buffer) : await readXlsx(buffer);
  } catch {
    throw new HttpError(400, "The file could not be read");
  }

  const header = (table[0] ?? []).map((h) => h.toLowerCase().replace(/[\s_]/g, ""));
  const missing = REQUIRED.filter((column) => !header.includes(column));
  if (missing.length) throw new HttpError(400, `Missing column(s): ${missing.join(", ")}`);

  // "row" matches the line number the admin sees in the spreadsheet.
  const rows = table
    .slice(1)
    .map((cells, i) => ({
      row: i + 2,
      values: Object.fromEntries(COLUMNS.map((column) => [column, cells[header.indexOf(column)] ?? ""])),
    }))
    .filter(({ values }) => Object.values(values).some(Boolean));

  if (!rows.length) throw new HttpError(400, "The file has no users");
  if (table.length > MAX_IMPORT_ROWS + 1) throw new HttpError(400, `Import at most ${MAX_IMPORT_ROWS} users at a time`);
  return rows;
}
