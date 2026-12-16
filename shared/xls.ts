/*
 * Reads the first sheet of an old-style Excel file (.xls) into rows of text, for the biometric upload.
 *
 * The ZKTeco software saves its attendance report as a very old .xls (BIFF2-4): a plain list of
 * "records" (a 2-byte type, a 2-byte length, then the data), one record per cell. Only text and
 * number cells are needed, so this small reader handles those and nothing else, instead of pulling
 * in a big spreadsheet library. Newer .xls files (Excel 97 and later) are packed differently; for
 * those it says to save the file as CSV instead.
 */

/** Record types used here (from Microsoft's "Excel 97-2007 Binary File Format" notes). */
const REC = {
  INTEGER2: 0x0002, // BIFF2 whole number
  NUMBER2: 0x0003, // BIFF2 number
  LABEL2: 0x0004, // BIFF2 text
  EOF: 0x000a, // end of the sheet
  NUMBER: 0x0203, // BIFF3+ number
  LABEL: 0x0204, // BIFF3+ text
  RK: 0x027e, // BIFF3+ compressed number
} as const;

/** The first bytes of an Excel 97+ (OLE) file. */
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0];

export class XlsReadError extends Error {}

/** Latin-1 text: what ZKTeco writes (Ñ in names comes out right). */
function latin1(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    out += String.fromCharCode(b);
  }
  return out;
}

/** Numbers come back as text too ("380", not "380.0"). */
const numberText = (value: number): string => String(value);

/** Excel's "RK" number: 30 bits of value plus two flags (÷100, integer). */
function rkValue(rk: number): number {
  const div100 = (rk & 1) !== 0;
  let value: number;
  if ((rk & 2) !== 0) {
    value = rk >> 2;
  } else {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(4, rk & 0xfffffffc, true);
    value = buf.getFloat64(0, true);
  }
  return div100 ? value / 100 : value;
}

/** Starts with a BIFF2, 3, 4 or 5 "beginning of file" record (type 0x0009, 0x0209, 0x0409, 0x0809). */
export function isOldXls(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x09 && [0x00, 0x02, 0x04, 0x08].includes(bytes[1] ?? -1);
}

/**
 * The first sheet's cells as rows of text (missing cells are ''). Throws XlsReadError with a message
 * HR can act on when the file is not a readable old-style .xls.
 */
export function readXls(bytes: Uint8Array): string[][] {
  if (OLE_SIGNATURE.every((b, i) => bytes[i] === b)) {
    throw new XlsReadError(
      'This .xls was saved by a newer Excel. Open it in Excel, choose File → Save As → CSV, and upload the CSV.',
    );
  }
  if (!isOldXls(bytes)) {
    throw new XlsReadError('This is not an Excel (.xls) file from the biometric device.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rows: string[][] = [];
  const put = (row: number, col: number, value: string) => {
    while (rows.length <= row) {
      rows.push([]);
    }
    const line = rows[row] as string[];
    while (line.length < col) {
      line.push('');
    }
    line[col] = value;
  };

  let at = 0;
  while (at + 4 <= bytes.length) {
    const type = view.getUint16(at, true);
    const length = view.getUint16(at + 2, true);
    const start = at + 4;
    if (start + length > bytes.length) {
      throw new XlsReadError('The .xls file is cut off. Export it from the device again.');
    }
    if (type === REC.EOF) {
      break;
    }
    if (length >= 4) {
      const row = view.getUint16(start, true);
      const col = view.getUint16(start + 2, true);
      if (type === REC.LABEL2 && length >= 8) {
        const n = view.getUint8(start + 7);
        put(row, col, latin1(bytes.subarray(start + 8, start + 8 + n)));
      } else if (type === REC.LABEL && length >= 8) {
        const n = view.getUint16(start + 6, true);
        put(row, col, latin1(bytes.subarray(start + 8, start + 8 + n)));
      } else if (type === REC.NUMBER2 && length >= 15) {
        put(row, col, numberText(view.getFloat64(start + 7, true)));
      } else if (type === REC.INTEGER2 && length >= 9) {
        put(row, col, String(view.getUint16(start + 7, true)));
      } else if (type === REC.NUMBER && length >= 14) {
        put(row, col, numberText(view.getFloat64(start + 6, true)));
      } else if (type === REC.RK && length >= 10) {
        put(row, col, numberText(rkValue(view.getInt32(start + 6, true))));
      }
    }
    at = start + length;
  }
  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...Array<string>(width - r.length).fill('')]);
}
