import {
  SpedC100Record,
  SpedParseResult,
  SpedRegistro0000,
} from '../types';
import { sanitizeCNPJ } from '../utils';
import {
  normalizeCfop,
  normalizeChaveNfe,
  normalizeNotaNumero,
  normalizeSerie,
  parseMonetaryToCentsStrict,
  toTightUint8Array,
} from './dominioParserService';

/**
 * Converte data no padrão SPED (DDMMAAAA) para ISO YYYY-MM-DD sem deslocamento de fuso.
 */
export function parseSpedDateDdMmYyyy(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const digits = raw.trim().replace(/\D/g, '');
  if (digits.length !== 8) return null;
  const dd = digits.slice(0, 2);
  const mm = digits.slice(2, 4);
  const yyyy = digits.slice(4, 8);
  const mNum = Number(mm);
  const dNum = Number(dd);
  if (mNum < 1 || mNum > 12 || dNum < 1 || dNum > 31) return null;
  return `${yyyy}-${mm}-${dd}`;
}

export function decodeSpedBuffer(input: ArrayBuffer | ArrayBufferView | string): {
  text: string;
  encoding: 'utf-8' | 'windows-1252';
} {
  if (typeof input === 'string') {
    return {
      text: input.replace(/^\uFEFF/, ''),
      encoding: 'utf-8',
    };
  }

  let bytes = toTightUint8Array(input);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    bytes = bytes.slice(3);
  }

  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return {
      text: decoder.decode(bytes),
      encoding: 'utf-8',
    };
  } catch {
    const fallbackDecoder = new TextDecoder('windows-1252');
    return {
      text: fallbackDecoder.decode(bytes),
      encoding: 'windows-1252',
    };
  }
}

/**
 * Faz o parsing completo de arquivo SPED EFD ICMS/IPI (TXT):
 * - Registro 0000 (empresa, CNPJ, DT_INI, DT_FIN)
 * - Registros C100 com IND_OPER = '1' (saídas)
 * - Registros C190 filhos vinculados ao respectivo C100
 * Preserva números de linha 1-based do arquivo original.
 */
export function parseSpedTxt(input: ArrayBuffer | ArrayBufferView | string): SpedParseResult {
  const { text, encoding } = decodeSpedBuffer(input);
  const lines = text.split(/\r?\n/);

  let registro0000: SpedRegistro0000 | null = null;
  const c100Saidas: SpedC100Record[] = [];
  const warnings: string[] = [];

  let activeC100: SpedC100Record | null = null;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine || rawLine.trim() === '') continue;

    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('|')) continue;

    const parts = trimmed.split('|');
    const reg = (parts[1] || '').trim().toUpperCase();
    const linha = i + 1; // 1-based

    if (reg === '0000') {
      activeC100 = null;
      if (!registro0000) {
        const dtIni = parseSpedDateDdMmYyyy(parts[4]);
        const dtFin = parseSpedDateDdMmYyyy(parts[5]);
        const nome = (parts[6] || '').trim() || null;
        const cnpj = sanitizeCNPJ(parts[7]) || sanitizeCNPJ(parts[8]) || null;

        registro0000 = {
          empresaNome: nome,
          empresaCnpj: cnpj,
          competenciaInicio: dtIni,
          competenciaFim: dtFin,
          linha,
        };
      }
      continue;
    }

    if (reg === 'C100') {
      const indOper = (parts[2] || '').trim();
      if (indOper !== '1') {
        // Entradas (IND_OPER = '0') não participam do confronto de saídas
        activeC100 = null;
        continue;
      }

      const indEmit = (parts[3] || '').trim();
      const codMod = (parts[5] || '').trim() || null;
      const codSit = (parts[6] || '').trim() || null;
      const serieOriginal = (parts[7] || '').trim();
      const serie = normalizeSerie(serieOriginal);
      const numeroOriginal = (parts[8] || '').trim();
      const numeroNota = normalizeNotaNumero(numeroOriginal);
      const chaveNfe = normalizeChaveNfe(parts[9]);
      const dataDocumento = parseSpedDateDdMmYyyy(parts[10]);

      const vlDocRaw = (parts[12] || '').trim();
      let vlDocCentavos: number | null = null;
      let invalidVlDocRaw: string | undefined;
      if (vlDocRaw !== '') {
        const parsed = parseMonetaryToCentsStrict(vlDocRaw);
        if (parsed === null || Number.isNaN(parsed)) {
          warnings.push(`Linha ${linha} (C100 Nota ${numeroNota || '?'}): VL_DOC inválido ("${vlDocRaw}").`);
          invalidVlDocRaw = vlDocRaw;
          vlDocCentavos = null;
        } else {
          vlDocCentavos = parsed;
        }
      }

      activeC100 = {
        linha,
        indOper,
        indEmit,
        codMod,
        codSit,
        serie,
        serieOriginal,
        numeroNota,
        numeroNotaOriginal: numeroOriginal,
        chaveNfe,
        dataDocumento,
        vlDocCentavos,
        invalidVlDocRaw,
        invalidVlOprDetails: [],
        c190List: [],
      };
      c100Saidas.push(activeC100);
      continue;
    }

    if (reg === 'C190') {
      if (!activeC100) continue;
      const cstIcms = (parts[2] || '').trim() || null;
      const cfop = normalizeCfop(parts[3]);
      const vlOprRaw = (parts[5] || '').trim();
      const vlOprParsed = parseMonetaryToCentsStrict(vlOprRaw);

      if (!cfop) {
        warnings.push(`Linha ${linha} (C190): CFOP inválido ("${parts[3] || ''}").`);
        continue;
      }

      if (vlOprParsed === null || Number.isNaN(vlOprParsed)) {
        warnings.push(`Linha ${linha} (C190 CFOP ${cfop}): VL_OPR inválido ("${vlOprRaw}").`);
        activeC100.invalidVlOprDetails?.push({
          linha,
          cfop,
          raw: vlOprRaw,
        });
        continue;
      }

      activeC100.c190List.push({
        linha,
        cfop,
        vlOprCentavos: vlOprParsed,
        cstIcms,
      });
      continue;
    }

    // Registros filhos de C100 (C101..C199) mantêm activeC100; demais registros encerram o bloco C100 atual
    if (!/^C1\d{2}$/.test(reg)) {
      activeC100 = null;
    }
  }

  return {
    registro0000,
    c100Saidas,
    encoding,
    warnings,
  };
}
