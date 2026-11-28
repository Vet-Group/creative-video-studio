import { expect, test } from 'vitest';
import { parseCsv, toCsv } from './csv';

test('splits rows on CRLF or LF and fields on commas, dropping a byte order mark and a last line break', () => {
  expect(parseCsv('\uFEFFName,Pet Name\r\n#1001,Max\n#1002,Bella\r\n')).toEqual([['Name', 'Pet Name'], ['#1001', 'Max'], ['#1002', 'Bella']]);
  expect(parseCsv('a,b')).toEqual([['a', 'b']]);
  expect(parseCsv('a,,\n')).toEqual([['a', '', '']]);
  expect(parseCsv('')).toEqual([]);
});

test('reads a quoted field with commas, line breaks and doubled quotes inside it', () => {
  expect(parseCsv('Pet Name,Note\r\n"Max, Jr.","line one\r\nline two"\n"Say ""hi""",x')).toEqual([
    ['Pet Name', 'Note'],
    ['Max, Jr.', 'line one\r\nline two'],
    ['Say "hi"', 'x'],
  ]);
  expect(parseCsv('"",""')).toEqual([['', '']]);
  expect(parseCsv('"unclosed,still\nhere')).toEqual([['unclosed,still\nhere']]);
});

test('keeps a quote inside an unquoted field, and a blank line as one empty field', () => {
  expect(parseCsv('5" mug,ok\n\nlast')).toEqual([['5" mug', 'ok'], [''], ['last']]);
});

test('toCsv writes a byte order mark, CRLF line ends and RFC 4180 quoting', () => {
  const csv = toCsv([['Tệp', 'Prompt'], ['a.mp4', 'one, two'], ['b.mp4', 'say "hi"'], ['c.mp4', 'line\nbreak'], ['d.mp4', null]]);
  expect(csv).toBe('\uFEFFTệp,Prompt\r\na.mp4,"one, two"\r\nb.mp4,"say ""hi"""\r\nc.mp4,"line\nbreak"\r\nd.mp4,\r\n');
  expect(parseCsv(csv)[3]).toEqual(['c.mp4', 'line\nbreak']);
});

test('toCsv prefixes a quote to a cell that a spreadsheet would run as a formula, and leaves other cells alone', () => {
  const [, row] = parseCsv(toCsv([['h'], ['=SUM(A1)', '+1', '-2', '@x', '\tcmd', 'a=b']]));
  expect(row).toEqual(["'=SUM(A1)", "'+1", "'-2", "'@x", "'\tcmd", 'a=b']);
});
