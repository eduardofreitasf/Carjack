export const MAX_CSV_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_CSV_ROWS = 10_000;
export const MAX_LOGO_FILE_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_LOGO_DATA_URL_LENGTH = 3 * 1024 * 1024;

const ALLOWED_LOGO_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const SAFE_LOGO_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

const PLAIN_NUMBER_RE = /^[+-]?\d+(?:[.,]\d+)?$/;
const INTERNATIONAL_PHONE_RE = /^\+\d[\d\s()-]{5,}$/;
const FORMULA_TRIGGER_CHARS = new Set(["=", "+", "-", "@", "\t", "\r"]);
const HEX_COLOR_6_RE = /^#[0-9a-fA-F]{6}$/;
const HEX_COLOR_3_RE = /^#[0-9a-fA-F]{3}$/;

export function sanitizeHexColor(
  value: string | undefined,
  fallback: string
): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (HEX_COLOR_6_RE.test(trimmed)) return trimmed;
  if (HEX_COLOR_3_RE.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

export function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, "\\$&");
}

export function sanitizeFilenameSegment(
  value: string | undefined,
  fallback: string
): string {
  if (!value) return fallback;
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

export function escapeOperationText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

export function splitEscapedOperations(raw: string): string[] {
  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && (raw[i + 1] === "|" || raw[i + 1] === "\\")) {
      cur += raw[i + 1];
      i++;
    } else if (ch === "|") {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return parts;
}

export function assertSortOrder(order: string): "ASC" | "DESC" {
  if (order === "ASC" || order === "DESC") {
    return order;
  }
  throw new Error(`Invalid sort order: ${order}`);
}

export function assertExpenseSortColumn(col: string): "date" | "cost" {
  if (col === "date" || col === "cost") {
    return col;
  }
  throw new Error(`Invalid expense sort column: ${col}`);
}

export function sanitizeCsvCell(
  value: string | number | null | undefined
): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (str.length === 0) return "";

  const first = str[0];
  if (!FORMULA_TRIGGER_CHARS.has(first)) return str;

  if (
    (first === "+" || first === "-") &&
    (PLAIN_NUMBER_RE.test(str) || INTERNATIONAL_PHONE_RE.test(str))
  ) {
    return str;
  }

  return `'${str}`;
}

export function unsanitizeCsvCell(value: string): string {
  if (
    value.length >= 2 &&
    value[0] === "'" &&
    FORMULA_TRIGGER_CHARS.has(value[1])
  ) {
    return value.slice(1);
  }
  return value;
}

export function validateLogoFile(file: File): string | null {
  if (!ALLOWED_LOGO_MIME_TYPES.has(file.type)) {
    return "Formato de imagem não suportado. Use PNG, JPEG ou WebP.";
  }
  if (file.size > MAX_LOGO_FILE_BYTES) {
    return "O logótipo excede o limite máximo de 2 MB.";
  }
  return null;
}

export function validateLogoDataUrl(url?: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_LOGO_DATA_URL_LENGTH) {
    return null;
  }
  return SAFE_LOGO_DATA_URL_RE.test(trimmed) ? trimmed : null;
}

export function parseCsvContent(csv: string): string[][] {
  const input = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"' && input[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) {
        rows.push(row);
        if (rows.length > MAX_CSV_ROWS + 1) {
          throw new Error(
            `O ficheiro CSV excede o limite máximo de ${MAX_CSV_ROWS} linhas.`
          );
        }
      }
      row = [];
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  if (row.some((c) => c.trim() !== "")) {
    rows.push(row);
    if (rows.length > MAX_CSV_ROWS + 1) {
      throw new Error(
        `O ficheiro CSV excede o limite máximo de ${MAX_CSV_ROWS} linhas.`
      );
    }
  }

  return rows;
}
