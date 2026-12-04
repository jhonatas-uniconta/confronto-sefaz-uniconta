import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import * as CFB from 'cfb';
import {
  XLS_READ_FALLBACK_ERROR,
  normalizeCfop,
  normalizeNotaNumero,
  normalizeSerie,
  parseDominioSaidasWorkbook,
  parseMonetaryToCentsStrict,
  readSpreadsheetWorkbook,
  toTightUint8Array,
} from '../services/dominioParserService';
import { parseSpedTxt } from '../services/spedParserService';
import {
  buildConfrontoSpedCsvContent,
  confrontarDominioSped,
  formatIsoDateBr,
  formatTimestampSaoPaulo,
  isDocumentoSemValorCfopNaoIdentificado,
  sanitizeCsvTextCell,
} from '../services/dominioSpedConfrontoService';
import {
  getConsultaSpedDetalhe,
  isValidDocumentoSemValorSped,
  listConsultasSped,
  sanitizeResultadosPayload,
  saveConfrontoSpedRpc,
  validateResultadosForRpc,
} from '../services/spedHistoryService';

function buildSheetAoA(): any[][] {
  return [
    ['EMPRESA: EMPRESA TESTE LTDA', '', '', '', '', 'CNPJ: 12.345.678/0001-99'],
    ['Acompanhamento de Saídas', '', '', 'Período: 01/11/2026 a 30/11/2026'],
    [],
    ['Nota', 'Série', '', 'Emissão', 'Cliente', 'CFOP', 'Valor Contábil'],
    ['009944', '3', '', '29/11/2026', 'CLIENTE EXEMPLO LTDA', '6.105', '73,16'],
    ['ICMS', '', '', '', 'Base ICMS 73,16 | IPI 8,03', '', '13,17'],
    ['Nota', 'Série', '', 'Emissão', 'Cliente', 'CFOP', 'Valor Contábil'], // Cabeçalho repetido
    ['9945', '0', '', '30/11/2026', 'CLIENTE SERIE ZERO SA', '6-105', '100,00'],
    ['Total do Dia', '', '', '', '', '', '173,16'],
    ['Total Geral', '', '', '', '', '', '173,16'],
    ['Resumo por CFOP', '', '', '', '', '6105', '173,16'],
  ];
}

function buildWorkbookBytes(aoa: any[][], bookType: 'xlsx' | 'biff8'): Uint8Array {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  XLSX.utils.book_append_sheet(wb, ws, 'Saidas');
  const out = XLSX.write(wb, { type: 'array', bookType });
  return new Uint8Array(out);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function corruptBiff8BoundsheetOffset(xlsBytes: Uint8Array): ArrayBuffer {
  const cfb = CFB.read(xlsBytes, { type: 'array' });
  const idx = cfb.FullPaths.findIndex((p, i) => {
    const leaf = (p || '').split('/').filter(Boolean).pop()?.toLowerCase() || '';
    const name = (cfb.FileIndex[i]?.name || '').toLowerCase();
    return leaf === 'workbook' || name === 'workbook';
  });
  assert.ok(idx >= 0);

  const origContent = cfb.FileIndex[idx].content as Uint8Array;
  const stream = new Uint8Array(origContent);

  let pos = 0;
  let patched = false;
  while (pos + 4 <= stream.length) {
    const opcode = stream[pos] | (stream[pos + 1] << 8);
    const len = stream[pos + 2] | (stream[pos + 3] << 8);
    if (opcode === 0x0085 && len >= 6) {
      stream[pos + 4] = 0xff;
      stream[pos + 5] = 0xff;
      stream[pos + 6] = 0xff;
      stream[pos + 7] = 0x7f;
      patched = true;
      break;
    }
    pos += 4 + len;
  }
  assert.equal(patched, true);

  const rebuilt = CFB.utils.cfb_new();
  for (let i = 0; i < cfb.FileIndex.length; i++) {
    const entry = cfb.FileIndex[i];
    if (!entry || entry.type !== 2) continue;
    const relSegments = cfb.FullPaths[i].split('/').slice(1).filter(Boolean);
    const relPath = '/' + (relSegments.length > 0 ? relSegments.join('/') : entry.name);
    CFB.utils.cfb_add(rebuilt, relPath, i === idx ? stream : entry.content);
  }
  const out = CFB.write(rebuilt, { type: 'array', fileType: 'cfb' });
  return toArrayBuffer(new Uint8Array(out));
}

test('respeita byteOffset e byteLength em Uint8Array parcial', () => {
  const backing = new Uint8Array([0xaa, 0xbb, 0x10, 0x20, 0x30, 0xcc]);
  const sliceView = new Uint8Array(backing.buffer, 2, 3);
  const tight = toTightUint8Array(sliceView);

  assert.equal(tight.byteOffset, 0);
  assert.equal(tight.byteLength, 3);
  assert.deepEqual(Array.from(tight), [0x10, 0x20, 0x30]);

  tight[0] = 0x99;
  assert.equal(backing[2], 0x10);
});

test('lê XLSX e XLS BIFF8 válidos ignorando cabeçalhos repetidos, ICMS/IPI e totais', () => {
  const aoa = buildSheetAoA();
  const xlsxAb = toArrayBuffer(buildWorkbookBytes(aoa, 'xlsx'));
  const xlsAb = toArrayBuffer(buildWorkbookBytes(aoa, 'biff8'));

  const resXlsx = parseDominioSaidasWorkbook(xlsxAb, 'Saidas.xlsx');
  const resXls = parseDominioSaidasWorkbook(xlsAb, 'Saidas.xls');

  for (const res of [resXlsx, resXls]) {
    assert.deepEqual(res.blockingErrors, []);
    assert.equal(res.empresaCnpj, '12345678000199');
    assert.equal(res.competenciaInicio, '2026-11-01');
    assert.equal(res.competenciaFim, '2026-11-30');
    assert.equal(res.notas.length, 2);
    assert.equal(res.notas[0].numeroNota, '9944');
    assert.equal(res.notas[0].serie, '3');
    assert.equal(res.notas[0].cfop, '6105');
    assert.equal(res.notas[0].valorContabilCentavos, 7316);
    assert.equal(res.notas[0].dataDocumento, '2026-11-29');
    assert.equal(res.notas[1].numeroNota, '9945');
    assert.equal(res.notas[1].serie, '0');
    assert.equal(res.notas[1].valorContabilCentavos, 10000);
  }
});

test('recupera XLS OLE/CFB com BOUNDSHEET corrompido passado como ArrayBuffer sem mutar o buffer original', () => {
  const xlsBytes = buildWorkbookBytes(buildSheetAoA(), 'biff8');
  const corruptedAb = corruptBiff8BoundsheetOffset(xlsBytes);
  const snapshotBefore = Array.from(new Uint8Array(corruptedAb));

  const parsed = parseDominioSaidasWorkbook(corruptedAb, 'Saidas_corrompido.xls');
  assert.equal(parsed.recoveredViaCfb, true);
  assert.equal(parsed.notas.length, 2);
  assert.equal(parsed.notas[0].valorContabilCentavos, 7316);
  assert.deepEqual(Array.from(new Uint8Array(corruptedAb)), snapshotBefore);
});

test('falha com mensagem exata quando XLS é irrecuperável', () => {
  const fakeOle = new Uint8Array(512);
  fakeOle.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  assert.throws(
    () => readSpreadsheetWorkbook(toArrayBuffer(fakeOle), 'quebrado.xls'),
    (err: any) => err?.message === XLS_READ_FALLBACK_ERROR
  );
});

test('não zera valor monetário inválido silenciosamente e normaliza CFOP/Série', () => {
  assert.equal(normalizeCfop('6.105'), '6105');
  assert.equal(normalizeCfop('6-105'), '6105');
  assert.equal(normalizeSerie('0'), '0');
  assert.equal(normalizeSerie('00'), '0');
  assert.equal(normalizeSerie('003'), '3');
  assert.equal(normalizeNotaNumero('009944'), '9944');
  assert.equal(parseMonetaryToCentsStrict('R$ 112.700,70'), 11270070);
  assert.equal(parseMonetaryToCentsStrict('0,00'), 0);
  assert.equal(parseMonetaryToCentsStrict(''), null);
  assert.equal(Number.isNaN(parseMonetaryToCentsStrict('ERRO')), true);

  const badAoa = [
    ['Nota', 'Série', 'Emissão', 'Cliente', 'CFOP', 'Valor Contábil'],
    ['100', '1', '10/11/2026', 'CLIENTE A', '6105', 'INVALIDO'],
  ];
  const parsed = parseDominioSaidasWorkbook(buildWorkbookBytes(badAoa, 'xlsx'), 'bad.xlsx');
  assert.equal(parsed.notas.length, 0);
  assert.ok(parsed.blockingErrors.length > 0);
});

test('decodifica Windows-1252, ignora entradas e preserva números de linha 1-based', () => {
  const lines = [
    '|0000|018|0|01112026|30112026|COMÉRCIO JOÃO LTDA|12345678000199||PE|',
    '|C100|0|1|P1|55|00|1|10||01112026|01112026|500,00|',
    '|C190|000|1102|0|500,00|',
    '|C100|1|0|P2|55|00|0|20||05112026|05112026|150,00|',
    '|C190|000|6105|12|100,00|',
    '|C190|060|6105|0|50,00|',
  ].join('\r\n');

  const win1252Bytes = new Uint8Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const code = lines.charCodeAt(i);
    win1252Bytes[i] = code <= 255 ? code : 0x3f;
  }

  const parsed = parseSpedTxt(win1252Bytes);
  assert.equal(parsed.encoding, 'windows-1252');
  assert.equal(parsed.registro0000?.empresaNome, 'COMÉRCIO JOÃO LTDA');
  assert.equal(parsed.registro0000?.competenciaInicio, '2026-11-01');
  assert.equal(parsed.registro0000?.competenciaFim, '2026-11-30');
  assert.equal(parsed.c100Saidas.length, 1);
  assert.equal(parsed.c100Saidas[0].linha, 4);
  assert.equal(parsed.c100Saidas[0].serie, '0');
  assert.equal(parsed.c100Saidas[0].numeroNota, '20');
  assert.equal(parsed.c100Saidas[0].vlDocCentavos, 15000);
  assert.deepEqual(
    parsed.c100Saidas[0].c190List.map((c) => c.linha),
    [5, 6]
  );
});

test('reproduz exatamente o caso de referência (Nota 9944 série 3, totais 112.700,70 / 112.692,67 / dif 8,03 + 20 canceladas)', () => {
  const domAoa: any[][] = [
    ['EMPRESA: EMPRESA REFERENCIA LTDA', '', '', 'CNPJ: 12.345.678/0001-99'],
    ['Período: 01/11/2026 a 30/11/2026'],
    ['Nota', 'Série', 'Emissão', 'Cliente', 'CFOP', 'Valor Contábil'],
    ['9944', '3', '29/11/2026', 'CLIENTE DIVERGENTE', '6105', '73,16'],
  ];

  const spedLines: string[] = [
    '|0000|018|0|01112026|30112026|EMPRESA REFERENCIA LTDA|12345678000199||PE|',
    '|C100|1|0|P1|55|00|3|9944||29112026|29112026|73,16|',
    '|C190|000|6105|12|65,13|',
  ];

  for (let i = 1; i <= 100; i++) {
    const num = String(1000 + i);
    domAoa.push([num, '1', '15/11/2026', `CLIENTE ${i}`, '6105', '1.126,27']);
    spedLines.push(`|C100|1|0|P${i}|55|00|1|${num}||15112026|15112026|1126,27|`);
    spedLines.push('|C190|000|6105|12|1126,27|');
  }
  domAoa.push(['1101', '1', '16/11/2026', 'CLIENTE 101', '6105', '0,54']);
  spedLines.push('|C100|1|0|P101|55|00|1|1101||16112026|16112026|0,54|');
  spedLines.push('|C190|000|6105|12|0,54|');

  for (let j = 1; j <= 20; j++) {
    const num = String(2000 + j);
    spedLines.push(`|C100|1|0||55|02|1|${num}||20112026||0,00|`);
  }

  const domParsed = parseDominioSaidasWorkbook(buildWorkbookBytes(domAoa, 'xlsx'), 'Saidas.xlsx');
  const spedParsed = parseSpedTxt(spedLines.join('\n'));
  const result = confrontarDominioSped({
    dominio: domParsed,
    sped: spedParsed,
    cfop: '6105',
    arquivoDominioNome: 'Saidas.xlsx',
    arquivoSpedNome: 'SPED.txt',
  });

  assert.equal(result.hasBlockingAmbiguity, false);
  assert.equal(result.summary.totalDominioCentavos, 11270070);
  assert.equal(result.summary.totalC100Centavos, 11270070);
  assert.equal(result.summary.totalC190Centavos, 11269267);
  assert.equal(result.summary.diferencaCentavos, 803);
  assert.equal(result.summary.quantidadeDivergenciasFinanceiras, 1);
  assert.equal(result.summary.quantidadeCanceladasSemImpacto, 20);

  const nota9944 = result.resultados.find((r) => r.numero_nota === '9944' && r.serie === '3');
  if (!nota9944) {
    assert.fail('Nota 9944 série 3 não encontrada no resultado');
  }
  assert.equal(nota9944.valor_dominio_centavos, 7316);
  assert.equal(nota9944.valor_c100_centavos, 7316);
  assert.equal(nota9944.valor_c190_centavos, 6513);
  assert.equal(nota9944.diferenca_centavos, 803);
  assert.equal(nota9944.situacao, 'VALOR_DIVERGENTE_CFOP');
});

test('cobre todas as situações especiais, séries distintas, duplicidades e divergência de CNPJ/competência', () => {
  const domAoa: any[][] = [
    ['EMPRESA: OUTRA EMPRESA', '', '', 'CNPJ: 99.999.999/0001-99'],
    ['Período: 01/10/2026 a 31/10/2026'],
    ['Nota', 'Série', 'Emissão', 'Cliente', 'CFOP', 'Valor Contábil'],
    ['10', '0', '10/11/2026', 'MULTIPLO CFOP', '6105', '100,00'],
    ['10', '3', '10/11/2026', 'SERIE 3 SOMENTE DOM', '6105', '50,00'],
    ['11', '1', '10/11/2026', 'CFOP DIFERENTE', '6105', '80,00'],
    ['12', '1', '10/11/2026', 'CANCELADA COM VALOR', '6105', '40,00'],
    ['13', '1', '10/11/2026', 'TOTAL DIVERGENTE', '6105', '60,00'],
    ['14', '1', '10/11/2026', 'DUPLICADA DOM', '6105', '10,00'],
    ['14', '1', '10/11/2026', 'DUPLICADA DOM', '6105', '10,00'],
  ];

  const spedTxt = [
    '|0000|018|0|01112026|30112026|EMPRESA SPED|12345678000199||PE|',
    '|C100|1|0|P1|55|00|0|10||10112026|10112026|150,00|',
    '|C190|000|6105|12|100,00|',
    '|C190|060|6404|0|50,00|',
    '|C100|1|0|P2|55|00|1|11||10112026|10112026|80,00|',
    '|C190|000|5102|12|80,00|',
    '|C100|1|0|P3|55|02|1|12||10112026||0,00|',
    '|C100|1|0|P4|55|00|1|13||10112026|10112026|90,00|',
    '|C190|000|6105|12|60,00|',
    '|C100|1|0|P5|55|00|1|15||10112026|10112026|25,00|',
    '|C190|000|6105|12|25,00|',
    '|C100|1|0||55|04|1|16||10112026|||',
    '|C100|1|0||55|05|1|17||10112026|||',
  ].join('\n');

  const res = confrontarDominioSped({
    dominio: parseDominioSaidasWorkbook(buildWorkbookBytes(domAoa, 'xlsx'), 'Dom.xlsx'),
    sped: parseSpedTxt(spedTxt),
    cfop: '6105',
    arquivoDominioNome: 'Dom.xlsx',
    arquivoSpedNome: 'SPED.txt',
  });

  assert.equal(res.hasBlockingAmbiguity, true);
  assert.ok(res.alerts.some((a) => a.includes('CNPJ divergente')));
  assert.ok(res.alerts.some((a) => a.includes('Competência divergente')));

  const byKey = (num: string, ser: string) =>
    res.resultados.find((r) => r.numero_nota === num && r.serie === ser);

  assert.equal(byKey('10', '0')?.situacao, 'MULTIPLOS_CFOPS');
  assert.deepEqual(byKey('10', '0')?.cfops_encontrados, ['6105', '6404']);
  assert.equal(byKey('10', '3')?.situacao, 'SOMENTE_DOMINIO');
  assert.equal(byKey('11', '1')?.situacao, 'CFOP_DIFERENTE_SPED');
  assert.equal(byKey('11', '1')?.valor_c190_centavos, null);
  assert.equal(byKey('12', '1')?.situacao, 'CANCELADA_COM_VALOR');
  assert.equal(byKey('13', '1')?.situacao, 'TOTAL_NOTA_DIVERGENTE');
  assert.equal(byKey('14', '1')?.situacao, 'DUPLICIDADE_OU_AMBIGUIDADE');
  assert.equal(byKey('15', '1')?.situacao, 'SOMENTE_SPED');
  assert.equal(byKey('16', '1')?.situacao, 'DENEGADA');
  assert.equal(byKey('17', '1')?.situacao, 'INUTILIZADA');
});

test('exporta CSV com BOM UTF-8, separador ;, proteção contra fórmulas e datas corretas', () => {
  assert.equal(sanitizeCsvTextCell('=CMD()'), "'=CMD()");
  assert.equal(sanitizeCsvTextCell('+100'), "'+100");
  assert.equal(sanitizeCsvTextCell('-EVIL'), "'-EVIL");
  assert.equal(sanitizeCsvTextCell('@SUM'), "'@SUM");
  assert.equal(formatIsoDateBr('2026-11-01'), '01/11/2026');
  assert.match(formatTimestampSaoPaulo('2026-11-30T15:00:00.000Z'), /30\/11\/2026/);

  const csv = buildConfrontoSpedCsvContent(
    [
      {
        numero_nota: '9944',
        serie: '3',
        modelo: '55',
        data_documento: '2026-11-29',
        cliente_nome: '=PROCV(1)',
        chave_nfe: null,
        valor_dominio_centavos: 7316,
        valor_c100_centavos: 7316,
        valor_c190_centavos: null,
        diferenca_centavos: 7316,
        situacao: 'CFOP_DIFERENTE_SPED',
        cod_sit_sped: '00',
        linha_dominio: 5,
        linha_c100: 10,
        linhas_c190: [],
        cfops_encontrados: ['5102'],
      },
    ],
    '6105'
  );

  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.ok(csv.includes("'=PROCV(1)"));
  assert.ok(csv.includes(';73,16;73,16;;73,16;'));
});

test('reutiliza UUID/payload na nova tentativa RPC, valida releitura e pagina > 1000 itens', async () => {
  const rpcCalls: any[] = [];
  const headerRecord = {
    id: '11111111-1111-4111-8111-111111111111',
    execucao_id: 'exec-uuid-1',
    criado_em: '2026-12-01T12:00:00Z',
    criado_por: 'user-1',
    responsavel_nome: 'Operador',
    empresa_nome: 'EMPRESA TESTE',
    empresa_cnpj: '12345678000199',
    competencia_inicio: '2026-11-01',
    competencia_fim: '2026-11-30',
    cfop: '6105',
    arquivo_dominio_nome: 'Saidas.xls',
    arquivo_sped_nome: 'SPED.txt',
    versao_algoritmo: '1.0.0',
    quantidade_notas_dominio: 1,
    quantidade_notas_sped: 1,
    quantidade_divergencias_financeiras: 1,
    quantidade_revisao: 1,
    quantidade_canceladas_sem_impacto: 0,
    total_dominio_centavos: 7316,
    total_c100_centavos: 7316,
    total_c190_centavos: 6513,
    diferenca_centavos: 803,
  };

  const mockRows = Array.from({ length: 1250 }, (_, idx) => ({
    id: `r-${idx}`,
    consulta_id: headerRecord.id,
    ordem: idx + 1,
    numero_nota: String(idx + 1),
    serie: '1',
    modelo: '55',
    data_documento: '2026-11-10',
    cliente_nome: 'CLI',
    chave_nfe: null,
    valor_dominio_centavos: 1000,
    valor_c100_centavos: 1000,
    valor_c190_centavos: 1000,
    diferenca_centavos: 0,
    situacao: 'CONFERENTE',
    cod_sit_sped: '00',
    linha_dominio: idx + 1,
    linha_c100: idx + 1,
    linhas_c190: [idx + 2],
    cfops_encontrados: ['6105'],
  }));

  const rangeQueries: Array<{ from: number; to: number }> = [];
  const gtFilters: Array<{ col: string; val: any }> = [];

  const mockSupabase: any = {
    rpc: async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      if (rpcCalls.length === 1) {
        return { data: null, error: { message: 'timeout', status: 504 } };
      }
      return { data: headerRecord.id, error: null };
    },
    from: (table: string) => {
      if (table === 'consultas_sped') {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          or: () => chain,
          lte: () => chain,
          gte: () => chain,
          gt: (col: string, val: any) => {
            gtFilters.push({ col, val });
            return chain;
          },
          order: () => chain,
          single: async () => ({ data: headerRecord, error: null }),
          range: async () => ({
            data: [headerRecord],
            count: 1,
            error: null,
          }),
        };
        return chain;
      }
      if (table === 'resultados_sped') {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          range: async (from: number, to: number) => {
            rangeQueries.push({ from, to });
            return { data: mockRows.slice(from, to + 1), error: null };
          },
        };
        return chain;
      }
      throw new Error(`Tabela inesperada: ${table}`);
    },
  };

  const payload = sanitizeResultadosPayload([
    {
      numero_nota: '9944',
      serie: '3',
      modelo: '55',
      data_documento: '2026-11-29',
      cliente_nome: 'CLIENTE',
      chave_nfe: null,
      valor_dominio_centavos: 7316,
      valor_c100_centavos: 7316,
      valor_c190_centavos: 6513,
      diferenca_centavos: 803,
      situacao: 'VALOR_DIVERGENTE_CFOP',
      cod_sit_sped: '00',
      linha_dominio: 25,
      linha_c100: 100,
      linhas_c190: [101],
      cfops_encontrados: ['6105'],
    },
  ]);

  const consulta = {
    empresa_nome: 'EMPRESA TESTE',
    empresa_cnpj: '12345678000199',
    competencia_inicio: '2026-11-01',
    competencia_fim: '2026-11-30',
    cfop: '6105',
    arquivo_dominio_nome: 'Saidas.xls',
    arquivo_sped_nome: 'SPED.txt',
    versao_algoritmo: '1.0.0',
  };

  const firstAttempt = await saveConfrontoSpedRpc({
    execucaoId: 'exec-uuid-1',
    consulta,
    resultados: payload,
    client: mockSupabase,
  });
  assert.equal(firstAttempt.success, false);

  const retryAttempt = await saveConfrontoSpedRpc({
    execucaoId: 'exec-uuid-1',
    consulta,
    resultados: payload,
    client: mockSupabase,
  });
  assert.equal(retryAttempt.success, true);
  assert.equal(retryAttempt.header?.id, headerRecord.id);
  assert.deepEqual(rpcCalls[0].args, rpcCalls[1].args);

  const listRes = await listConsultasSped({
    page: 1,
    pageSize: 20,
    filters: { divergencia: 'com', cfop: '6105' },
    client: mockSupabase,
  });
  assert.equal(listRes.items.length, 1);
  assert.ok(
    gtFilters.some(
      (f) => f.col === 'quantidade_divergencias_financeiras' && f.val === 0
    )
  );

  const detailRes = await getConsultaSpedDetalhe({
    consultaId: headerRecord.id,
    batchSize: 1000,
    client: mockSupabase,
  });
  assert.equal(detailRes.resultados.length, 1250);
  assert.deepEqual(rangeQueries, [
    { from: 0, to: 999 },
    { from: 1000, to: 1999 },
  ]);
});

function createRpcCapturingClient(consultaId = '22222222-2222-4222-8222-222222222222') {
  const rpcCalls: Array<{ fn: string; args: any }> = [];

  const client: any = {
    rpc: async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      return { data: consultaId, error: null };
    },
    from: (table: string) => {
      if (table === 'consultas_sped') {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          single: async () => ({
            data: {
              id: consultaId,
              execucao_id: 'exec-zero-test',
              criado_em: '2026-12-01T12:00:00Z',
              criado_por: 'user-1',
              responsavel_nome: 'Operador',
              empresa_nome: 'EMPRESA TESTE',
              empresa_cnpj: '12345678000199',
              competencia_inicio: '2026-11-01',
              competencia_fim: '2026-11-30',
              cfop: '6105',
              arquivo_dominio_nome: 'Saidas.xlsx',
              arquivo_sped_nome: 'SPED.txt',
              versao_algoritmo: '1.0.0',
              quantidade_notas_dominio: 0,
              quantidade_notas_sped: 0,
              quantidade_divergencias_financeiras: 0,
              quantidade_revisao: 0,
              quantidade_canceladas_sem_impacto: 0,
              total_dominio_centavos: 0,
              total_c100_centavos: 0,
              total_c190_centavos: 0,
              diferenca_centavos: 0,
            },
            error: null,
          }),
        };
        return chain;
      }
      throw new Error(`Tabela inesperada: ${table}`);
    },
  };

  return { client, rpcCalls };
}

test('preserva zero estrito, null ausente e valores positivos no payload exato da RPC salvar_confronto_sped', async () => {
  // Cenários em um confronto completo:
  // 1) Nota 100: Domínio = 0,00 | SPED C100 = 0,00 | SPED C190 = 0,00 (ambos zero)
  // 2) Nota 101: Cancelada no Domínio com 0,00 e CFOP em branco | SPED COD_SIT=02 sem VL_DOC (Domínio 0, C100 null)
  // 3) Nota 102: Ausente no Domínio | SPED COD_SIT=02 com VL_DOC=0,00 (Domínio null, C100 0)
  // 4) Nota 103: Valores positivos (Domínio 150,00 | C100 150,00 | C190 120,00 | dif 30,00)
  const domAoa: any[][] = [
    ['EMPRESA: EMPRESA ZERO TESTE LTDA', '', '', 'CNPJ: 12.345.678/0001-99'],
    ['Período: 01/11/2026 a 30/11/2026'],
    ['Nota', 'Série', 'Emissão', 'Cliente', 'CFOP', 'Valor Contábil'],
    ['100', '1', '10/11/2026', 'NOTA ZERO AMBOS', '6105', '0,00'],
    ['101', '0', '11/11/2026', 'CANCELADA', '', 0],
    ['103', '2', '12/11/2026', 'CLIENTE POSITIVO', '6105', '150,00'],
  ];

  const spedTxt = [
    '|0000|018|0|01112026|30112026|EMPRESA ZERO TESTE LTDA|12345678000199||PE|',
    '|C100|1|0|P1|55|00|1|100||10112026|10112026|0,00|',
    '|C190|000|6105|0|0,00|',
    '|C100|1|0||55|02|0|101||11112026|||',
    '|C100|1|0||55|02|1|102||11112026||0,00|',
    '|C100|1|0|P2|55|00|2|103||12112026|12112026|150,00|',
    '|C190|000|6105|12|120,00|',
  ].join('\n');

  const execRes = confrontarDominioSped({
    dominio: parseDominioSaidasWorkbook(buildWorkbookBytes(domAoa, 'xlsx'), 'Saidas.xlsx'),
    sped: parseSpedTxt(spedTxt),
    cfop: '6105',
    arquivoDominioNome: 'Saidas.xlsx',
    arquivoSpedNome: 'SPED.txt',
  });

  assert.equal(execRes.hasBlockingAmbiguity, false);
  assert.equal(execRes.resultados.length, 4);

  const { client, rpcCalls } = createRpcCapturingClient();
  const saveRes = await saveConfrontoSpedRpc({
    execucaoId: 'exec-zero-ok',
    consulta: execRes.consulta,
    resultados: sanitizeResultadosPayload(execRes.resultados),
    client,
  });

  assert.equal(saveRes.success, true);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].fn, 'salvar_confronto_sped');

  const pResultados = rpcCalls[0].args.p_resultados as any[];
  assert.equal(pResultados.length, 4);

  const expectedKeys = [
    'numero_nota',
    'serie',
    'modelo',
    'data_documento',
    'cliente_nome',
    'chave_nfe',
    'valor_dominio_centavos',
    'valor_c100_centavos',
    'valor_c190_centavos',
    'diferenca_centavos',
    'situacao',
    'cod_sit_sped',
    'linha_dominio',
    'linha_c100',
    'linhas_c190',
    'cfops_encontrados',
  ].sort();

  for (const row of pResultados) {
    assert.deepEqual(Object.keys(row).sort(), expectedKeys);
  }

  const byNota = (n: string) => pResultados.find((r) => r.numero_nota === n);

  // 1) Ambos iguais a 0
  assert.equal(byNota('100').valor_dominio_centavos, 0);
  assert.equal(byNota('100').valor_c100_centavos, 0);
  assert.equal(byNota('100').valor_c190_centavos, 0);
  assert.equal(byNota('100').diferenca_centavos, 0);

  // 2) Cancelada com 0 no Domínio e C100 sem VL_DOC -> 0 no Domínio e null no C100
  assert.equal(byNota('101').serie, '0');
  assert.equal(byNota('101').situacao, 'CANCELADA_SEM_IMPACTO');
  assert.equal(byNota('101').valor_dominio_centavos, 0);
  assert.equal(byNota('101').valor_c100_centavos, null);
  assert.equal(byNota('101').valor_c190_centavos, null);
  assert.equal(byNota('101').diferenca_centavos, 0);

  // 3) Ausente no Domínio e C100 = 0
  assert.equal(byNota('102').situacao, 'CANCELADA_SEM_IMPACTO');
  assert.equal(byNota('102').valor_dominio_centavos, null);
  assert.equal(byNota('102').valor_c100_centavos, 0);
  assert.equal(byNota('102').valor_c190_centavos, null);
  assert.equal(byNota('102').diferenca_centavos, 0);

  // 4) Positivos preservados
  assert.equal(byNota('103').valor_dominio_centavos, 15000);
  assert.equal(byNota('103').valor_c100_centavos, 15000);
  assert.equal(byNota('103').valor_c190_centavos, 12000);
  assert.equal(byNota('103').diferenca_centavos, 3000);
});

test('aceita canceladas 02/03, denegada 04 e inutilizada 05 sem valores com origem real no C100, separa CFOP desconhecido e exclui outro CFOP comprovado', async () => {
  const domAoa: any[][] = [
    ['EMPRESA: EMPRESA DOC SEM VALOR LTDA', '', '', 'CNPJ: 12.345.678/0001-99'],
    ['Período: 01/11/2026 a 30/11/2026'],
    ['Nota', 'Série', 'Emissão', 'Cliente', 'CFOP', 'Valor Contábil'],
    ['10', '1', '10/11/2026', 'CLIENTE REGULAR', '6105', '100,00'],
  ];

  // Notas no SPED:
  // - 10 (00, CFOP 6105): regular 100,00
  // - 2001 (02, sem VL_DOC, sem C190): cancelada sem valor / CFOP não identificado -> aceita e separada
  // - 2002 (03, sem VL_DOC, sem C190): cancelada extemporânea sem valor -> aceita e separada
  // - 2003 (04, sem VL_DOC, sem C190): denegada sem valor -> aceita e separada
  // - 2004 (05, sem VL_DOC, sem C190): inutilizada sem valor -> aceita e separada
  // - 2005 (02, com C190 CFOP 5102): comprovadamente fora do CFOP 6105 -> fica fora do confronto!
  const spedTxt = [
    '|0000|018|0|01112026|30112026|EMPRESA DOC SEM VALOR LTDA|12345678000199||PE|',
    '|C100|1|0|P1|55|00|1|10||10112026|10112026|100,00|',
    '|C190|000|6105|12|100,00|',
    '|C100|1|0||55|02|3|2001||15112026|||',
    '|C100|1|0||55|03|1|2002||16112026|||',
    '|C100|1|0||55|04|1|2003||17112026|||',
    '|C100|1|0||55|05|1|2004||18112026|||',
    '|C100|1|0||55|02|1|2005||19112026|||',
    '|C190|000|5102|0|0,00|',
  ].join('\n');

  const execRes = confrontarDominioSped({
    dominio: parseDominioSaidasWorkbook(buildWorkbookBytes(domAoa, 'xlsx'), 'Saidas.xlsx'),
    sped: parseSpedTxt(spedTxt),
    cfop: '6105',
    arquivoDominioNome: 'Saidas.xlsx',
    arquivoSpedNome: 'SPED.txt',
  });

  assert.equal(execRes.hasBlockingAmbiguity, false);

  // Nota 2005 (CFOP 5102) fica fora do confronto do CFOP 6105
  assert.equal(execRes.resultados.some((r) => r.numero_nota === '2005'), false);
  assert.equal(execRes.resultados.length, 5);

  // Totais e contagens de notas com valores permanecem intactos (somente nota 10 entra)
  assert.equal(execRes.summary.quantidadeNotasDominio, 1);
  assert.equal(execRes.summary.quantidadeNotasSped, 1);
  assert.equal(execRes.summary.totalDominioCentavos, 10000);
  assert.equal(execRes.summary.totalC100Centavos, 10000);
  assert.equal(execRes.summary.totalC190Centavos, 10000);
  assert.equal(execRes.summary.diferencaCentavos, 0);
  assert.equal(execRes.summary.quantidadeDivergenciasFinanceiras, 0);

  const docsSemValor = execRes.resultados.filter(isDocumentoSemValorCfopNaoIdentificado);
  assert.equal(docsSemValor.length, 4);

  for (const doc of docsSemValor) {
    assert.equal(doc.valor_dominio_centavos, null);
    assert.equal(doc.valor_c100_centavos, null);
    assert.equal(doc.valor_c190_centavos, null);
    assert.equal(doc.diferenca_centavos, 0);
    assert.deepEqual(doc.cfops_encontrados, []); // Nunca atribui 6105 automaticamente
    assert.ok(doc.linha_c100 && doc.linha_c100 > 0);
    assert.equal(isValidDocumentoSemValorSped(doc).valid, true);
  }

  // Envia com sucesso via RPC sem inventar valores nem alterar linhas
  const { client, rpcCalls } = createRpcCapturingClient();
  const sanitized = sanitizeResultadosPayload(execRes.resultados);
  const saveRes = await saveConfrontoSpedRpc({
    execucaoId: 'exec-doc-sem-valor-ok',
    consulta: execRes.consulta,
    resultados: sanitized,
    client,
  });

  assert.equal(saveRes.success, true);
  assert.equal(rpcCalls.length, 1);

  // Recuperação da separação a partir dos resultados salvos (sem campo observacao em memória)
  const persistedSim = sanitized.map((r) => ({ ...r }));
  assert.equal(persistedSim.filter(isDocumentoSemValorCfopNaoIdentificado).length, 4);

  // Exportação CSV coerente: CFOPs vazio nas observações, explica filtro da consulta e valores coerentes
  const csv = buildConfrontoSpedCsvContent(sanitized, '6105');
  assert.ok(csv.includes('Filtro CFOP da Consulta;Enquadramento / Observação Documental'));
  assert.ok(csv.includes('Documento sem valor - CFOP não identificado (Cancelada sem impacto)'));
  assert.ok(csv.includes('Documento sem valor - CFOP não identificado (Documento denegado)'));
  assert.ok(csv.includes('Documento sem valor - CFOP não identificado (Numeração inutilizada)'));
  assert.ok(csv.includes('CFOP 6105 no cabeçalho é apenas o filtro da consulta'));
});

test('bloqueia antes da RPC quando ambos nulos não comprovam documento sem valor válido (situação regular, código incompatível/ausente, linha ausente ou C190 existente)', async () => {
  const baseRow = {
    numero_nota: '3001',
    serie: '1',
    modelo: '55',
    data_documento: '2026-11-10',
    cliente_nome: null,
    chave_nfe: null,
    valor_dominio_centavos: null,
    valor_c100_centavos: null,
    valor_c190_centavos: null,
    diferenca_centavos: 0,
    situacao: 'CANCELADA_SEM_IMPACTO' as const,
    cod_sit_sped: '02',
    linha_dominio: null,
    linha_c100: 12,
    linhas_c190: [],
    cfops_encontrados: [],
  };

  const invalidCases: Array<{ label: string; row: any }> = [
    {
      label: 'situação regular com ambos nulos',
      row: { ...baseRow, numero_nota: '3001', situacao: 'CONFERENTE', cod_sit_sped: '00' },
    },
    {
      label: 'SOMENTE_SPED com ambos nulos',
      row: { ...baseRow, numero_nota: '3002', situacao: 'SOMENTE_SPED', cod_sit_sped: '00' },
    },
    {
      label: 'COD_SIT incompatível (CANCELADA_SEM_IMPACTO com 04)',
      row: { ...baseRow, numero_nota: '3003', situacao: 'CANCELADA_SEM_IMPACTO', cod_sit_sped: '04' },
    },
    {
      label: 'COD_SIT ausente (DENEGADA com null)',
      row: { ...baseRow, numero_nota: '3004', situacao: 'DENEGADA', cod_sit_sped: null },
    },
    {
      label: 'COD_SIT incompatível (INUTILIZADA com 02)',
      row: { ...baseRow, numero_nota: '3005', situacao: 'INUTILIZADA', cod_sit_sped: '02' },
    },
    {
      label: 'linha_c100 ausente',
      row: { ...baseRow, numero_nota: '3006', linha_c100: null },
    },
    {
      label: 'linha_c100 zero ou negativa',
      row: { ...baseRow, numero_nota: '3007', linha_c100: 0 },
    },
    {
      label: 'C190 existente com valor 0 e ambos principais nulos',
      row: { ...baseRow, numero_nota: '3008', valor_c190_centavos: 0 },
    },
    {
      label: 'C190 existente positivo e diferenca diferente de zero',
      row: { ...baseRow, numero_nota: '3009', valor_c190_centavos: 500, diferenca_centavos: -500 },
    },
  ];

  for (const tc of invalidCases) {
    const val = validateResultadosForRpc([tc.row]);
    assert.equal(val.valid, false, `Esperava bloqueio para: ${tc.label}`);
    assert.ok(val.errorMessage?.includes(tc.row.numero_nota), tc.label);
    assert.ok(val.errorMessage?.includes(`Série "${tc.row.serie}"`), tc.label);
    assert.ok(val.errorMessage?.includes(tc.row.situacao), tc.label);

    const { client, rpcCalls } = createRpcCapturingClient();
    const res = await saveConfrontoSpedRpc({
      execucaoId: `exec-block-${tc.row.numero_nota}`,
      consulta: {
        empresa_nome: 'EMPRESA TESTE',
        empresa_cnpj: '12345678000199',
        competencia_inicio: '2026-11-01',
        competencia_fim: '2026-11-30',
        cfop: '6105',
        arquivo_dominio_nome: 'Saidas.xlsx',
        arquivo_sped_nome: 'SPED.txt',
        versao_algoritmo: '1.0.0',
      },
      resultados: [tc.row],
      client,
    });
    assert.equal(res.success, false, `RPC deveria ser bloqueada para: ${tc.label}`);
    assert.equal(rpcCalls.length, 0, `RPC não deveria ser chamada para: ${tc.label}`);
  }
});

test('rejeita campo monetário inválido sem substituir por zero nem chamar a RPC', async () => {
  const invalidPayload: any[] = [
    {
      numero_nota: '555',
      serie: '0',
      modelo: '55',
      data_documento: '2026-11-10',
      cliente_nome: 'CLIENTE',
      chave_nfe: null,
      valor_dominio_centavos: Number.NaN,
      valor_c100_centavos: 1000,
      valor_c190_centavos: 1000,
      diferenca_centavos: 0,
      situacao: 'CONFERENTE',
      cod_sit_sped: '00',
      linha_dominio: 5,
      linha_c100: 10,
      linhas_c190: [11],
      cfops_encontrados: ['6105'],
    },
  ];

  const validation = validateResultadosForRpc(invalidPayload);
  assert.equal(validation.valid, false);
  assert.equal(validation.issues.length, 1);
  assert.equal(validation.issues[0].numero_nota, '555');
  assert.equal(validation.issues[0].serie, '0');
  assert.equal(validation.issues[0].situacao, 'CONFERENTE');

  const { client, rpcCalls } = createRpcCapturingClient();
  const saveRes = await saveConfrontoSpedRpc({
    execucaoId: 'exec-invalid-field',
    consulta: {
      empresa_nome: 'EMPRESA TESTE',
      empresa_cnpj: '12345678000199',
      competencia_inicio: '2026-11-01',
      competencia_fim: '2026-11-30',
      cfop: '6105',
      arquivo_dominio_nome: 'Saidas.xlsx',
      arquivo_sped_nome: 'SPED.txt',
      versao_algoritmo: '1.0.0',
    },
    resultados: invalidPayload,
    client,
  });

  assert.equal(saveRes.success, false);
  assert.equal(rpcCalls.length, 0);
  assert.ok(saveRes.error?.includes('555'));

  // sanitizeResultadosPayload não deve converter diferenca_centavos null/"" em 0
  const sanitizedBadDiff = sanitizeResultadosPayload([
    {
      ...invalidPayload[0],
      valor_dominio_centavos: 1000,
      diferenca_centavos: null as any,
    },
  ]);
  assert.equal(Number.isNaN(sanitizedBadDiff[0].diferenca_centavos), true);

  // SPED com VL_DOC inválido não é tratado como ausente nem zerado no confronto
  const spedBadVlDoc = parseSpedTxt(
    [
      '|0000|018|0|01112026|30112026|EMPRESA|12345678000199||PE|',
      '|C100|1|0|P1|55|00|1|777||10112026|10112026|ABC|',
      '|C190|000|6105|12|100,00|',
    ].join('\n')
  );
  const domOk = parseDominioSaidasWorkbook(
    buildWorkbookBytes(
      [
        ['Nota', 'Série', 'Emissão', 'Cliente', 'CFOP', 'Valor Contábil'],
        ['777', '1', '10/11/2026', 'CLI', '6105', '100,00'],
      ],
      'xlsx'
    ),
    'Dom.xlsx'
  );
  const execBadSped = confrontarDominioSped({
    dominio: domOk,
    sped: spedBadVlDoc,
    cfop: '6105',
    arquivoDominioNome: 'Dom.xlsx',
    arquivoSpedNome: 'SPED.txt',
  });
  assert.equal(execBadSped.hasBlockingAmbiguity, true);
  assert.ok(execBadSped.blockingReasons.some((r) => r.includes('VL_DOC inválido')));
});

