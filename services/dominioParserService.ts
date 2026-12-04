import * as XLSX from 'xlsx';
import * as CFB from 'cfb';
import {
  DominioParseResult,
  DominioParseWarning,
  DominioSaidaNota,
} from '../types';
import { normalizeHeader, sanitizeCNPJ } from '../utils';

export const XLS_READ_FALLBACK_ERROR =
  'Não foi possível ler a planilha XLS. Abra o relatório no Excel ou LibreOffice, salve como XLSX e selecione o novo arquivo.';

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];

const BIFF_BOF_OPCODES = new Set([0x0809, 0x0009, 0x0209, 0x0409]);
const BIFF_BOUNDSHEET_OPCODE = 0x0085;
const BIFF_EOF_OPCODE = 0x000a;

/**
 * Converte ArrayBuffer ou ArrayBufferView (como Uint8Array com byteOffset/byteLength)
 * em um Uint8Array independente e alinhado em offset 0.
 */
export function toTightUint8Array(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (!input) {
    throw new Error('Arquivo vazio ou inválido.');
  }
  if (ArrayBuffer.isView(input)) {
    const sliced = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
    return new Uint8Array(sliced);
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input.slice(0));
  }
  throw new Error('Formato binário não suportado para leitura da planilha.');
}

export function hasOleSignature(bytes: Uint8Array): boolean {
  if (bytes.length < OLE_SIGNATURE.length) return false;
  for (let i = 0; i < OLE_SIGNATURE.length; i++) {
    if (bytes[i] !== OLE_SIGNATURE[i]) return false;
  }
  return true;
}

export function hasZipSignature(bytes: Uint8Array): boolean {
  if (bytes.length < ZIP_SIGNATURE.length) return false;
  for (let i = 0; i < ZIP_SIGNATURE.length; i++) {
    if (bytes[i] !== ZIP_SIGNATURE[i]) return false;
  }
  return true;
}

function readUInt16LE(buf: Uint8Array, offset: number): number {
  return buf[offset] | (buf[offset + 1] << 8);
}

function readUInt32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset] |
      (buf[offset + 1] << 8) |
      (buf[offset + 2] << 16) |
      (buf[offset + 3] << 24)) >>>
    0
  );
}

function writeUInt32LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

interface BiffBoundsheetRef {
  payloadOffset: number;
  lbPlyPos: number;
  sheetType: number; // 0x00 worksheet, 0x01 macro, 0x02 chart, 0x06 VB
}

interface BiffBofRef {
  offset: number;
  substreamType: number; // 0x0005 globals, 0x0010 worksheet, 0x0020 chart, 0x0040 macro
}

function isCompatibleBiffSheetType(boundsheetType: number, bofType: number): boolean {
  if (boundsheetType === 0x00 && bofType === 0x0010) return true;
  if (boundsheetType === 0x01 && bofType === 0x0040) return true;
  if (boundsheetType === 0x02 && bofType === 0x0020) return true;
  if (boundsheetType === 0x06 && bofType === 0x0010) return true;
  return false;
}

/**
 * Tenta reparar deslocamentos inválidos de BOUNDSHEET no stream Workbook/Book
 * estritamente em uma cópia em memória, respeitando todos os limites binários.
 */
export function tryRepairOleXlsInMemory(rawBytes: Uint8Array): Uint8Array | null {
  if (!hasOleSignature(rawBytes)) return null;

  let container: CFB.CFB$Container;
  try {
    container = CFB.read(rawBytes, { type: 'array' });
  } catch {
    return null;
  }

  if (!container || !Array.isArray(container.FullPaths) || !Array.isArray(container.FileIndex)) {
    return null;
  }

  const targetIndex = container.FullPaths.findIndex((p, i) => {
    const leaf = (p || '').split('/').filter(Boolean).pop()?.toLowerCase() || '';
    const entryName = (container.FileIndex[i]?.name || '').toLowerCase();
    return leaf === 'workbook' || leaf === 'book' || entryName === 'workbook' || entryName === 'book';
  });

  if (targetIndex < 0) return null;
  const targetEntry = container.FileIndex[targetIndex];
  if (!targetEntry || !targetEntry.content) return null;

  const contentAny = targetEntry.content as unknown;
  const streamCopy =
    contentAny instanceof Uint8Array
      ? new Uint8Array(contentAny.buffer.slice(contentAny.byteOffset, contentAny.byteOffset + contentAny.byteLength))
      : Array.isArray(contentAny)
        ? new Uint8Array(contentAny)
        : null;

  if (!streamCopy || streamCopy.length < 8) return null;

  const boundsheets: BiffBoundsheetRef[] = [];
  const bofRefs: BiffBofRef[] = [];

  let pos = 0;
  let reachedValidStart = false;

  while (pos + 4 <= streamCopy.length) {
    const opcode = readUInt16LE(streamCopy, pos);
    const len = readUInt16LE(streamCopy, pos + 2);
    const payloadStart = pos + 4;
    const nextPos = payloadStart + len;

    if (nextPos > streamCopy.length) {
      // Registro truncado além do limite do stream: interromper com segurança
      break;
    }

    if (pos === 0 && !BIFF_BOF_OPCODES.has(opcode)) {
      return null;
    }

    if (BIFF_BOF_OPCODES.has(opcode) && len >= 4) {
      reachedValidStart = true;
      const substreamType = readUInt16LE(streamCopy, payloadStart + 2);
      bofRefs.push({ offset: pos, substreamType });
    } else if (opcode === BIFF_BOUNDSHEET_OPCODE && len >= 6) {
      const lbPlyPos = readUInt32LE(streamCopy, payloadStart);
      const sheetType = streamCopy[payloadStart + 5];
      boundsheets.push({
        payloadOffset: payloadStart,
        lbPlyPos,
        sheetType,
      });
    } else if (opcode === BIFF_EOF_OPCODE && len === 0) {
      // EOF normal de substream; continuamos percorrendo porque os BOFs das planilhas vêm em seguida
    }

    pos = nextPos;
  }

  if (!reachedValidStart || boundsheets.length === 0) {
    return null;
  }

  const substreamBofs = bofRefs.filter((b) => b.offset > 0 && b.substreamType !== 0x0005);
  if (substreamBofs.length !== boundsheets.length) {
    // Tentativa segura apenas quando a quantidade exata de planilhas coincide
    const worksheetBounds = boundsheets.filter((b) => b.sheetType === 0x00);
    const worksheetBofs = substreamBofs.filter((b) => b.substreamType === 0x0010);
    if (
      worksheetBounds.length === boundsheets.length &&
      worksheetBofs.length === boundsheets.length
    ) {
      for (let i = 0; i < boundsheets.length; i++) {
        writeUInt32LE(streamCopy, boundsheets[i].payloadOffset, worksheetBofs[i].offset);
      }
    } else {
      return null;
    }
  } else {
    for (let i = 0; i < boundsheets.length; i++) {
      if (!isCompatibleBiffSheetType(boundsheets[i].sheetType, substreamBofs[i].substreamType)) {
        return null;
      }
      writeUInt32LE(streamCopy, boundsheets[i].payloadOffset, substreamBofs[i].offset);
    }
  }

  // Reempacotar o container CFB em memória preservando os streams válidos
  try {
    const rebuilt = CFB.utils.cfb_new();
    for (let i = 0; i < container.FileIndex.length; i++) {
      const entry = container.FileIndex[i];
      const fullPath = container.FullPaths[i];
      // type === 2 indica stream CFB
      if (!entry || entry.type !== 2 || !fullPath) continue;
      const relSegments = fullPath.split('/').slice(1).filter(Boolean);
      const relPath = '/' + (relSegments.length > 0 ? relSegments.join('/') : entry.name);
      const bytesToWrite =
        i === targetIndex
          ? streamCopy
          : entry.content instanceof Uint8Array
            ? new Uint8Array(entry.content.buffer.slice(entry.content.byteOffset, entry.content.byteOffset + entry.content.byteLength))
            : new Uint8Array(entry.content || []);
      CFB.utils.cfb_add(rebuilt, relPath, bytesToWrite);
    }
    const out = CFB.write(rebuilt, { type: 'array', fileType: 'cfb' });
    return toTightUint8Array(out instanceof ArrayBuffer || ArrayBuffer.isView(out) ? out : new Uint8Array(out));
  } catch {
    return null;
  }
}

function countWorkbookDataRows(workbook: XLSX.WorkBook): number {
  if (!workbook || !Array.isArray(workbook.SheetNames)) return 0;
  let total = 0;
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet || !sheet['!ref']) continue;
    const range = XLSX.utils.decode_range(sheet['!ref']);
    for (let r = range.s.r; r <= range.e.r; r++) {
      let rowHasValue = false;
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c })];
        if (cell && cell.v !== undefined && cell.v !== null && String(cell.v).trim() !== '') {
          rowHasValue = true;
          break;
        }
      }
      if (rowHasValue) total++;
    }
  }
  return total;
}

export interface WorkbookReadResult {
  workbook: XLSX.WorkBook;
  recoveredViaCfb: boolean;
}

/**
 * Lê um arquivo Excel (.xls ou .xlsx) a partir de ArrayBuffer/ArrayBufferView,
 * aplicando recuperação em memória via CFB/BIFF quando necessário.
 */
export function readSpreadsheetWorkbook(
  input: ArrayBuffer | ArrayBufferView,
  fileName = ''
): WorkbookReadResult {
  const bytes = toTightUint8Array(input);
  if (bytes.length === 0) {
    throw new Error('O arquivo selecionado está vazio.');
  }

  const isOle = hasOleSignature(bytes);
  const isXlsExtension = fileName.toLowerCase().endsWith('.xls');

  let primaryWorkbook: XLSX.WorkBook | null = null;
  let primaryError: unknown = null;

  try {
    primaryWorkbook = XLSX.read(bytes, { type: 'array', cellDates: false, raw: false });
  } catch (err) {
    primaryError = err;
  }

  if (primaryWorkbook && countWorkbookDataRows(primaryWorkbook) > 0) {
    return { workbook: primaryWorkbook, recoveredViaCfb: false };
  }

  // Tentar recuperação segura em memória quando o arquivo for OLE/CFB (.xls)
  if (isOle) {
    const repairedBytes = tryRepairOleXlsInMemory(bytes);
    if (repairedBytes) {
      try {
        const recoveredWb = XLSX.read(repairedBytes, {
          type: 'array',
          cellDates: false,
          raw: false,
        });
        if (recoveredWb && countWorkbookDataRows(recoveredWb) > 0) {
          return { workbook: recoveredWb, recoveredViaCfb: true };
        }
      } catch {
        // Falha tratada abaixo com mensagem orientada ao usuário
      }
    }
    throw new Error(XLS_READ_FALLBACK_ERROR);
  }

  if (primaryError || isXlsExtension) {
    throw new Error(XLS_READ_FALLBACK_ERROR);
  }

  if (primaryWorkbook) {
    return { workbook: primaryWorkbook, recoveredViaCfb: false };
  }

  throw new Error('Não foi possível ler a planilha selecionada.');
}

// ==========================================
// NORMALIZADORES E PARSERS DE CAMPOS DOMÍNIO
// ==========================================

export function normalizeCfop(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const digits = String(value).replace(/\D/g, '');
  if (digits.length === 4) return digits;
  return null;
}

export function normalizeNotaNumero(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw = String(value).trim();
  if (!raw) return '';
  // Preservar se houver apenas dígitos (removendo zeros à esquerda, mantendo "0")
  if (/^\d+$/.test(raw)) {
    const stripped = raw.replace(/^0+/, '');
    return stripped === '' ? '0' : stripped;
  }
  // Caso venha formatado com pontos de milhar ex: "9.944" ou "009.944"
  if (/^\d{1,3}(\.\d{3})+$/.test(raw)) {
    const digitsOnly = raw.replace(/\./g, '').replace(/^0+/, '');
    return digitsOnly === '' ? '0' : digitsOnly;
  }
  return raw;
}

export function normalizeSerie(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw = String(value).trim();
  if (raw === '') return '';
  if (/^\d+$/.test(raw)) {
    const stripped = raw.replace(/^0+/, '');
    return stripped === '' ? '0' : stripped;
  }
  return raw.toUpperCase();
}

export function normalizeChaveNfe(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const digits = String(value).replace(/\D/g, '');
  return digits.length === 44 ? digits : null;
}

/**
 * Converte valor monetário (número ou texto brasileiro) em centavos inteiros seguros.
 * Retorna null quando ausente/vazio, ou NaN quando inválido/não numérico.
 */
export function parseMonetaryToCentsStrict(
  rawValue: unknown,
  formattedValue?: string
): number | null {
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) return NaN;
    const cents = Math.round(rawValue * 100);
    return Number.isSafeInteger(cents) ? (cents === 0 ? 0 : cents) : NaN;
  }

  const candidate =
    rawValue !== undefined && rawValue !== null && String(rawValue).trim() !== ''
      ? String(rawValue)
      : formattedValue || '';

  let clean = candidate
    .replace(/\u00a0/g, ' ')
    .replace(/R\$/gi, '')
    .replace(/BRL/gi, '')
    .trim();

  if (!clean) return null;

  let negative = false;
  if (clean.startsWith('(') && clean.endsWith(')')) {
    negative = true;
    clean = clean.slice(1, -1).trim();
  }
  if (clean.startsWith('-')) {
    negative = true;
    clean = clean.slice(1).trim();
  } else if (clean.startsWith('+')) {
    clean = clean.slice(1).trim();
  }

  clean = clean.replace(/\s+/g, '');
  if (!clean || !/^[\d.,]+$/.test(clean)) return NaN;

  const lastComma = clean.lastIndexOf(',');
  const lastDot = clean.lastIndexOf('.');

  let intPart = '';
  let fracPart = '';

  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // Formato brasileiro: 1.234,56
      const before = clean.slice(0, lastComma);
      fracPart = clean.slice(lastComma + 1);
      if (before.includes(',')) return NaN;
      intPart = before.replace(/\./g, '');
    } else {
      // Formato internacional: 1,234.56
      const before = clean.slice(0, lastDot);
      fracPart = clean.slice(lastDot + 1);
      if (before.includes('.')) return NaN;
      intPart = before.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    // Somente vírgula
    if (clean.indexOf(',') !== lastComma) {
      // Múltiplas vírgulas -> separador de milhar
      intPart = clean.replace(/,/g, '');
    } else {
      intPart = clean.slice(0, lastComma);
      fracPart = clean.slice(lastComma + 1);
    }
  } else if (lastDot !== -1) {
    // Somente ponto(s)
    if (clean.indexOf('.') !== lastDot) {
      // Múltiplos pontos: ex 1.234.567 -> milhar BR
      intPart = clean.replace(/\./g, '');
    } else {
      const after = clean.slice(lastDot + 1);
      if (after.length === 1 || after.length === 2) {
        intPart = clean.slice(0, lastDot);
        fracPart = after;
      } else if (after.length === 3) {
        // Ex.: "1.234" sem decimais -> milhar BR
        intPart = clean.replace(/\./g, '');
      } else {
        return NaN;
      }
    }
  } else {
    intPart = clean;
  }

  if (!/^\d+$/.test(intPart) || (fracPart !== '' && !/^\d+$/.test(fracPart))) {
    return NaN;
  }

  let centsFromFrac = 0;
  if (fracPart.length === 0) {
    centsFromFrac = 0;
  } else if (fracPart.length === 1) {
    centsFromFrac = Number(fracPart) * 10;
  } else if (fracPart.length === 2) {
    centsFromFrac = Number(fracPart);
  } else {
    // Mais de 2 casas decimais: arredondamento padrão
    centsFromFrac = Math.round(Number(fracPart.slice(0, 2) + '.' + fracPart.slice(2)));
  }

  const totalCents = Number(intPart) * 100 + centsFromFrac;
  if (!Number.isSafeInteger(totalCents)) return NaN;

  return negative ? (totalCents === 0 ? 0 : -totalCents) : totalCents;
}

export function parseDateToIsoYmd(cell: XLSX.CellObject | undefined): string | null {
  if (!cell || cell.v === undefined || cell.v === null) return null;

  if (cell.v instanceof Date) {
    const d = cell.v;
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  if (cell.t === 'n' && typeof cell.v === 'number' && cell.v > 20000 && cell.v < 90000) {
    const parsed = XLSX.SSF.parse_date_code(cell.v);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
  }

  const str = String(cell.w || cell.v).trim();
  const brMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{2,4})/);
  if (brMatch) {
    const dd = brMatch[1];
    const mm = brMatch[2];
    const yyyy = brMatch[3].length === 2 ? `20${brMatch[3]}` : brMatch[3];
    return `${yyyy}-${mm}-${dd}`;
  }

  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  return null;
}

function getCellText(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.v === undefined || cell.v === null) return '';
  if (cell.t === 's') return String(cell.v).trim();
  if (cell.t === 'n' && typeof cell.v === 'number') {
    // Para identificadores numéricos sem separador decimal
    if (Number.isInteger(cell.v) && cell.w && /^\d+$/.test(cell.w.trim())) {
      return cell.w.trim();
    }
    if (Number.isInteger(cell.v)) {
      return String(cell.v);
    }
  }
  return String(cell.w ?? cell.v).trim();
}

interface ColumnMap {
  nota: number;
  serie: number | null;
  data: number | null;
  cliente: number | null;
  cfop: number | null;
  valorContabil: number;
  chave: number | null;
}

const NOTA_HEADERS = new Set([
  'nota',
  'n_nota',
  'nr_nota',
  'no_nota',
  'numero',
  'numero_nota',
  'numero_da_nota',
  'num_nota',
  'num_doc',
  'documento',
  'doc',
  'nf',
  'n_nf',
]);

const SERIE_HEADERS = new Set(['serie', 'ser', 'sr']);
const DATA_HEADERS = new Set([
  'emissao',
  'data',
  'dt_emissao',
  'data_emissao',
  'data_documento',
  'dt_doc',
  'saida',
  'data_saida',
  'dt_saida',
]);
const CLIENTE_HEADERS = new Set([
  'cliente',
  'destinatario',
  'razao_social',
  'nome',
  'participante',
  'cliente_destinatario',
  'nome_cliente',
  'fornecedor_cliente',
  'nome_razao_social',
]);
const CFOP_HEADERS = new Set(['cfop', 'nat_oper', 'natureza', 'cod_fiscal', 'codigo_fiscal']);
const CHAVE_HEADERS = new Set(['chave', 'chave_nfe', 'chave_de_acesso', 'chave_acesso', 'chv_nfe']);
const VALOR_CONTABIL_EXACT = new Set([
  'valor_contabil',
  'vlr_contabil',
  'vr_contabil',
  'val_contabil',
  'vl_contabil',
  'valor_total',
  'total_nota',
  'vl_doc',
  'valor_da_nota',
  'valor',
]);
const VALOR_FORBIDDEN_TOKENS = [
  'icms',
  'ipi',
  'base',
  'bc_',
  '_bc',
  'subst',
  'st',
  'pis',
  'cofins',
  'desconto',
  'frete',
  'seguro',
  'iss',
  'aliquota',
  'aliq',
  'unitario',
  'unit',
];

function detectHeaderMap(rowTexts: string[]): ColumnMap | null {
  let nota: number | null = null;
  let serie: number | null = null;
  let data: number | null = null;
  let cliente: number | null = null;
  let cfop: number | null = null;
  let valorContabil: number | null = null;
  let chave: number | null = null;

  rowTexts.forEach((raw, idx) => {
    const h = normalizeHeader(raw);
    if (!h) return;

    if (nota === null && (NOTA_HEADERS.has(h) || (h.includes('nota') && !h.includes('total') && !h.includes('valor') && !h.includes('chave') && !h.includes('data')))) {
      nota = idx;
    } else if (serie === null && SERIE_HEADERS.has(h)) {
      serie = idx;
    } else if (data === null && (DATA_HEADERS.has(h) || h.includes('emissao'))) {
      data = idx;
    } else if (cliente === null && (CLIENTE_HEADERS.has(h) || h.includes('destinatario') || h.includes('cliente'))) {
      cliente = idx;
    } else if (cfop === null && CFOP_HEADERS.has(h)) {
      cfop = idx;
    } else if (chave === null && (CHAVE_HEADERS.has(h) || h.includes('chave'))) {
      chave = idx;
    } else {
      const isForbidden = VALOR_FORBIDDEN_TOKENS.some((tok) => h.includes(tok));
      if (!isForbidden) {
        if (VALOR_CONTABIL_EXACT.has(h) || h.includes('contabil')) {
          // Preferir "valor contabil" explícito sobre "valor" genérico
          if (valorContabil === null || h.includes('contabil')) {
            valorContabil = idx;
          }
        }
      }
    }
  });

  if (nota !== null && valorContabil !== null) {
    return { nota, serie, data, cliente, cfop, valorContabil, chave };
  }
  return null;
}

const NOISE_PREFIX_REGEX =
  /^(icms|ipi|base\s+de\s+calculo|bc\s+icms|substituicao|st\b|total\b|subtotal\b|resumo\b|pagina\b|folha\b|emitido\s+em|dominio\s+sistemas|pis\b|cofins\b|difal\b|fcp\b)/i;

const SUMMARY_SECTION_REGEX = /^(resumo\s+por\s+cfop|total\s+geral|total\s+das\s+saidas|totais\s+do\s+periodo)/i;

/**
 * Faz o parsing completo do relatório "Acompanhamento de Saídas" do Domínio Sistemas.
 */
export function parseDominioSaidasWorkbook(
  input: ArrayBuffer | ArrayBufferView,
  fileName = ''
): DominioParseResult {
  const { workbook, recoveredViaCfb } = readSpreadsheetWorkbook(input, fileName);

  const notas: DominioSaidaNota[] = [];
  const warnings: DominioParseWarning[] = [];
  const blockingErrors: string[] = [];

  let empresaNome: string | null = null;
  let empresaCnpj: string | null = null;
  let competenciaInicio: string | null = null;
  let competenciaFim: string | null = null;

  let headerFoundAnywhere = false;

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet || !sheet['!ref']) continue;

    const range = XLSX.utils.decode_range(sheet['!ref']);
    let currentCols: ColumnMap | null = null;
    let inSummarySection = false;

    for (let r = range.s.r; r <= range.e.r; r++) {
      const rowTexts: string[] = [];
      const rowCells: (XLSX.CellObject | undefined)[] = [];

      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
        rowCells.push(cell);
        rowTexts.push(getCellText(cell));
      }

      const nonEmptyTexts = rowTexts.filter((t) => t !== '');
      if (nonEmptyTexts.length === 0) continue;

      const joinedLine = nonEmptyTexts.join(' ');
      const excelLineNumber = r + 1;

      // Extrair metadados de cabeçalho da empresa / período
      if (!empresaCnpj) {
        const cnpjMatch = joinedLine.match(/\b(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\b/);
        if (cnpjMatch) {
          empresaCnpj = sanitizeCNPJ(cnpjMatch[1]);
        }
      }
      if (!competenciaInicio || !competenciaFim) {
        const periodMatch = joinedLine.match(
          /(\d{2}\/\d{2}\/\d{4})\s*(?:a|ate|até|-)\s*(\d{2}\/\d{2}\/\d{4})/i
        );
        if (periodMatch) {
          const [, d1, m1, y1] = periodMatch[1].match(/^(\d{2})\/(\d{2})\/(\d{4})$/) || [];
          const [, d2, m2, y2] = periodMatch[2].match(/^(\d{2})\/(\d{2})\/(\d{4})$/) || [];
          if (y1 && y2) {
            competenciaInicio = `${y1}-${m1}-${d1}`;
            competenciaFim = `${y2}-${m2}-${d2}`;
          }
        }
      }
      if (!empresaNome && !currentCols) {
        const empLabelMatch = joinedLine.match(/^(?:empresa|contribuinte|razao\s*social)\s*:\s*(.+)$/i);
        if (empLabelMatch && empLabelMatch[1].trim().length >= 3) {
          empresaNome = empLabelMatch[1].replace(/\s*cnpj.*$/i, '').trim();
        } else if (
          nonEmptyTexts.length === 1 &&
          nonEmptyTexts[0].length >= 4 &&
          !/acompanhamento\s+de\s+saidas|relatorio|pagina|folha|periodo|emissao|cnpj/i.test(
            normalizeHeader(nonEmptyTexts[0]).replace(/_/g, ' ')
          ) &&
          !/^\d+$/.test(nonEmptyTexts[0])
        ) {
          empresaNome = nonEmptyTexts[0].trim();
        }
      }

      // Detectar linha de cabeçalho (inicial ou repetido por quebra de página)
      const detectedCols = detectHeaderMap(rowTexts);
      if (detectedCols) {
        currentCols = detectedCols;
        headerFoundAnywhere = true;
        inSummarySection = false;
        continue;
      }

      if (!currentCols) continue;

      // Verificar início de seção de resumo ou totais finais
      if (SUMMARY_SECTION_REGEX.test(nonEmptyTexts[0]) || SUMMARY_SECTION_REGEX.test(joinedLine)) {
        inSummarySection = true;
        continue;
      }
      if (inSummarySection) {
        continue;
      }

      const notaText = rowTexts[currentCols.nota] || '';
      const clienteText = currentCols.cliente !== null ? rowTexts[currentCols.cliente] || '' : '';

      // Ignorar linhas de totais, rodapés e detalhamento de ICMS/IPI
      if (
        NOISE_PREFIX_REGEX.test(notaText) ||
        (!notaText && NOISE_PREFIX_REGEX.test(nonEmptyTexts[0])) ||
        /\b(total\s+do\s+dia|total\s+geral|subtotal|resumo\s+por|pagina\s*:?\s*\d+|folha\s*:?\s*\d+)\b/i.test(
          joinedLine
        )
      ) {
        continue;
      }

      // Se a célula da nota está vazia, é linha de continuação/imposto (ICMS, IPI etc.)
      if (!notaText) {
        continue;
      }

      const numeroNorm = normalizeNotaNumero(notaText);
      // Nota válida precisa conter ao menos um dígito e não ser rótulo de texto longo
      if (!numeroNorm || !/\d/.test(numeroNorm)) {
        continue;
      }

      const serieRaw = currentCols.serie !== null ? rowTexts[currentCols.serie] || '' : '';
      const serieNorm = normalizeSerie(serieRaw);
      const cfopRaw = currentCols.cfop !== null ? rowTexts[currentCols.cfop] || '' : '';
      const cfopNorm = normalizeCfop(cfopRaw);
      const dataIso =
        currentCols.data !== null ? parseDateToIsoYmd(rowCells[currentCols.data]) : null;
      const chaveNfe =
        currentCols.chave !== null ? normalizeChaveNfe(rowTexts[currentCols.chave]) : null;

      const valorCell = rowCells[currentCols.valorContabil];
      const valorCents = parseMonetaryToCentsStrict(valorCell?.v, valorCell?.w);

      if (valorCents === null) {
        blockingErrors.push(
          `Linha ${excelLineNumber} (Nota ${numeroNorm}): valor contábil ausente.`
        );
        warnings.push({
          linha: excelLineNumber,
          mensagem: `Nota ${numeroNorm}: valor contábil ausente.`,
        });
        continue;
      }

      if (Number.isNaN(valorCents)) {
        blockingErrors.push(
          `Linha ${excelLineNumber} (Nota ${numeroNorm}): valor contábil inválido ("${getCellText(valorCell)}").`
        );
        warnings.push({
          linha: excelLineNumber,
          mensagem: `Nota ${numeroNorm}: valor contábil inválido.`,
        });
        continue;
      }

      if (currentCols.cfop !== null && cfopRaw && !cfopNorm) {
        warnings.push({
          linha: excelLineNumber,
          mensagem: `Nota ${numeroNorm}: CFOP inválido ("${cfopRaw}").`,
        });
      }

      notas.push({
        numeroNota: numeroNorm,
        numeroNotaOriginal: notaText,
        serie: serieNorm,
        serieOriginal: serieRaw,
        dataDocumento: dataIso,
        clienteNome: clienteText ? clienteText.trim() : null,
        cfop: cfopNorm,
        chaveNfe,
        valorContabilCentavos: valorCents,
        linhaDominio: excelLineNumber,
      });
    }
  }

  if (!headerFoundAnywhere) {
    blockingErrors.push(
      'Cabeçalho do relatório Domínio ("Nota", "Valor Contábil") não foi identificado na planilha.'
    );
  }

  return {
    notas,
    empresaNome,
    empresaCnpj,
    competenciaInicio,
    competenciaFim,
    warnings,
    blockingErrors,
    recoveredViaCfb,
  };
}
