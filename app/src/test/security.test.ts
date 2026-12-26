import { describe, it, expect } from "vitest";
import {
  assertSortOrder,
  assertExpenseSortColumn,
  sanitizeHexColor,
  escapeLikePattern,
  sanitizeFilenameSegment,
  escapeOperationText,
  splitEscapedOperations,
  sanitizeCsvCell,
  unsanitizeCsvCell,
  validateLogoDataUrl,
  parseCsvContent,
  MAX_CSV_ROWS,
} from "../utils/security";

describe("security utilities", () => {
  it("enforces strict SQL ORDER BY allowlists", () => {
    expect(assertSortOrder("ASC")).toBe("ASC");
    expect(assertSortOrder("DESC")).toBe("DESC");
    expect(() => assertSortOrder("DESC; DROP TABLE clients")).toThrow();

    expect(assertExpenseSortColumn("date")).toBe("date");
    expect(assertExpenseSortColumn("cost")).toBe("cost");
    expect(() => assertExpenseSortColumn("1; --")).toThrow();
  });

  it("sanitizes hex colors and expands 3-digit hex", () => {
    expect(sanitizeHexColor("#1e3a8a", "#000000")).toBe("#1e3a8a");
    expect(sanitizeHexColor("#abc", "#000000")).toBe("#aabbcc");
    expect(sanitizeHexColor("url(https://evil.example)", "#6366f1")).toBe("#6366f1");
    expect(sanitizeHexColor(undefined, "#6366f1")).toBe("#6366f1");
  });

  it("escapes SQL LIKE wildcards and sanitizes filename segments", () => {
    expect(escapeLikePattern("100%_test\\a")).toBe("100\\%\\_test\\\\a");
    expect(sanitizeFilenameSegment("AA-24-XX", "fallback")).toBe("AA-24-XX");
    expect(sanitizeFilenameSegment("../AA:24*XX?", "fallback")).toBe("AA-24-XX");
    expect(sanitizeFilenameSegment("///", "fallback")).toBe("fallback");
  });

  it("neutralizes CSV formulas while preserving Portuguese phone numbers and numbers", () => {
    expect(sanitizeCsvCell("+351 912 345 678")).toBe("+351 912 345 678");
    expect(sanitizeCsvCell("-12.50")).toBe("-12.50");
    expect(sanitizeCsvCell("=SUM(A1:A5)")).toBe("'=SUM(A1:A5)");
    expect(sanitizeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(sanitizeCsvCell("@SUM(1,2)")).toBe("'@SUM(1,2)");
    expect(sanitizeCsvCell("\t1+1")).toBe("'\t1+1");

    expect(unsanitizeCsvCell("'=SUM(A1:A5)")).toBe("=SUM(A1:A5)");
    expect(unsanitizeCsvCell("'O'Connor")).toBe("'O'Connor");
  });

  it("validates raster logo data URLs and blocks SVG or non-data URLs", () => {
    expect(validateLogoDataUrl("data:image/png;base64,iVBORw0KGgo=")).toBeTruthy();
    expect(validateLogoDataUrl("data:image/jpeg;base64,/9j/4AAQ")).toBeTruthy();
    expect(validateLogoDataUrl("data:image/webp;base64,UklGRg==")).toBeTruthy();
    expect(validateLogoDataUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(validateLogoDataUrl("javascript:alert(1)")).toBeNull();
    expect(validateLogoDataUrl("https://example.com/logo.png")).toBeNull();
  });

  it("parses RFC-4180 multiline quoted CSV and enforces row cap", () => {
    const csv = '\uFEFFNome,Observações\r\n"João","Linha 1\nLinha 2 ""ok"""\r\n';
    const rows = parseCsvContent(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(["Nome", "Observações"]);
    expect(rows[1]).toEqual(["João", 'Linha 1\nLinha 2 "ok"']);

    const oversized = ["Nome", ...Array(MAX_CSV_ROWS + 2).fill("A")].join("\n");
    expect(() => parseCsvContent(oversized)).toThrow();
  });

  it("round-trips escaped pipes and backslashes in service operation descriptions", () => {
    const joined = [
      `${escapeOperationText("Óleo 5W30 | Sintético")}: 55.00`,
      `${escapeOperationText("Filtro \\ Bosch")}: 15.00`,
    ].join(" | ");
    const parts = splitEscapedOperations(joined);
    expect(parts).toHaveLength(2);
    expect(parts[0].trim()).toBe("Óleo 5W30 | Sintético: 55.00");
    expect(parts[1].trim()).toBe("Filtro \\ Bosch: 15.00");
  });
});
