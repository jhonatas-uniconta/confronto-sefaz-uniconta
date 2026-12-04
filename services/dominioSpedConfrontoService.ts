import {
  DominioParseResult,
  DominioSaidaNota,
  SITUACAO_SPED_LABELS,
  SituacaoSpedCode,
  SPED_ALGORITMO_VERSAO,
  SpedC100Record,
  SpedConfrontoExecutionResult,
  SpedConfrontoSummary,
  SpedConsultaPayload,
  SpedParseResult,
  SpedResultadoPayload,
  SpedResultadoViewItem,
} from '../types';
import { formatCNPJ } from '../utils';
import { normalizeCfop } from './dominioParserService';

function makeDocKey(numeroNota: string, serie: string): string {
  return `${numeroNota}::${serie}`;
}

function compareTextOrNumeric(a: string, b: string): number {
  const aIsNum = /^\d+$/.test(a);
  const bIsNum = /^\d+$/.test(b);
  if (aIsNum && bIsNum) {
    const na = BigInt(a);
    const nb = BigInt(b);
    if (na < nb) return -1;
    if (na > nb) return 1;
    return 0;
  }
  return a.localeCompare(b, 'pt-BR');
}

export function formatIsoDateBr(isoYmd?: string | null): string {
  if (!isoYmd) return '-';
  const match = isoYmd.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return isoYmd;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function formatTimestampSaoPaulo(isoTimestamp?: string | null): string {
  if (!isoTimestamp) return '-';
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return isoTimestamp;
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(d);
}

export function formatCentsBr(cents: number | null | undefined, nullPlaceholder = '-'): string {
  if (cents === null || cents === undefined) return nullPlaceholder;
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(cents / 100);
}

export function isFinancialDivergenceItem(
  item: Pick<SpedResultadoPayload, 'diferenca_centavos' | 'situacao'>
): boolean {
  return item.diferenca_centavos !== 0 || item.situacao === 'TOTAL_NOTA_DIVERGENTE';
}

export function isRevisionItem(item: Pick<SpedResultadoPayload, 'situacao'>): boolean {
  return item.situacao !== 'CONFERENTE' && item.situacao !== 'CANCELADA_SEM_IMPACTO';
}

export function isDocumentoSemValorCfopNaoIdentificado(
  item: Pick<
    SpedResultadoPayload,
    | 'valor_dominio_centavos'
    | 'valor_c100_centavos'
    | 'valor_c190_centavos'
    | 'diferenca_centavos'
    | 'situacao'
    | 'cod_sit_sped'
    | 'linha_c100'
    | 'cfops_encontrados'
  >
): boolean {
  const codSit = typeof item.cod_sit_sped === 'string' ? item.cod_sit_sped.trim() : '';
  const compatibleStatus =
    (item.situacao === 'CANCELADA_SEM_IMPACTO' && (codSit === '02' || codSit === '03')) ||
    (item.situacao === 'DENEGADA' && codSit === '04') ||
    (item.situacao === 'INUTILIZADA' && codSit === '05');

  return (
    item.valor_dominio_centavos === null &&
    item.valor_c100_centavos === null &&
    item.valor_c190_centavos === null &&
    item.diferenca_centavos === 0 &&
    typeof item.linha_c100 === 'number' &&
    Number.isSafeInteger(item.linha_c100) &&
    item.linha_c100 > 0 &&
    Array.isArray(item.cfops_encontrados) &&
    item.cfops_encontrados.length === 0 &&
    compatibleStatus
  );
}

/**
 * Calcula o resumo consolidado usando exatamente as mesmas definições do banco (Contrato v1).
 */
export function computeSpedSummary(resultados: SpedResultadoPayload[]): SpedConfrontoSummary {
  let quantidadeNotasDominio = 0;
  let quantidadeNotasSped = 0;
  let quantidadeDivergenciasFinanceiras = 0;
  let quantidadeRevisao = 0;
  let quantidadeCanceladasSemImpacto = 0;
  let totalDominioCentavos = 0;
  let totalC100Centavos = 0;
  let totalC190Centavos = 0;
  let totalConferentes = 0;

  for (const r of resultados) {
    if (r.valor_dominio_centavos !== null) {
      quantidadeNotasDominio++;
      totalDominioCentavos += r.valor_dominio_centavos;
    }

    if (r.valor_c190_centavos !== null) {
      quantidadeNotasSped++;
      totalC190Centavos += r.valor_c190_centavos;
      if (r.valor_c100_centavos !== null) {
        totalC100Centavos += r.valor_c100_centavos;
      }
    }

    if (isFinancialDivergenceItem(r)) {
      quantidadeDivergenciasFinanceiras++;
    }

    if (isRevisionItem(r)) {
      quantidadeRevisao++;
    }

    if (r.situacao === 'CANCELADA_SEM_IMPACTO') {
      quantidadeCanceladasSemImpacto++;
    }

    if (r.situacao === 'CONFERENTE') {
      totalConferentes++;
    }
  }

  return {
    quantidadeNotasDominio,
    quantidadeNotasSped,
    quantidadeDivergenciasFinanceiras,
    quantidadeRevisao,
    quantidadeCanceladasSemImpacto,
    totalDominioCentavos,
    totalC100Centavos,
    totalC190Centavos,
    diferencaCentavos: totalDominioCentavos - totalC190Centavos,
    totalConferentes,
  };
}

/**
 * Executa o confronto completo entre o relatório Domínio (Acompanhamento de Saídas)
 * e o arquivo SPED EFD ICMS/IPI (TXT) para o CFOP informado.
 */
export function confrontarDominioSped(params: {
  dominio: DominioParseResult;
  sped: SpedParseResult;
  cfop: string;
  arquivoDominioNome: string;
  arquivoSpedNome: string;
}): SpedConfrontoExecutionResult {
  const targetCfop = normalizeCfop(params.cfop);
  if (!targetCfop) {
    throw new Error('Informe um CFOP válido com 4 dígitos (ex.: 6105).');
  }

  const { dominio, sped, arquivoDominioNome, arquivoSpedNome } = params;

  const alerts: string[] = [];
  const blockingReasons: string[] = [];

  if (dominio.blockingErrors.length > 0) {
    blockingReasons.push(...dominio.blockingErrors);
  }

  if (
    !sped.registro0000 ||
    !sped.registro0000.empresaNome ||
    !sped.registro0000.competenciaInicio ||
    !sped.registro0000.competenciaFim
  ) {
    blockingReasons.push(
      'O arquivo SPED não possui Registro 0000 completo (Nome da empresa e período DT_INI/DT_FIN).'
    );
  }

  // Validação de inconsistências de CNPJ e competência entre Domínio e SPED
  const domCnpj = dominio.empresaCnpj;
  const spedCnpj = sped.registro0000?.empresaCnpj || null;
  if (domCnpj && spedCnpj && domCnpj !== spedCnpj) {
    alerts.push(
      `CNPJ divergente entre os arquivos: Domínio (${formatCNPJ(domCnpj)}) × SPED (${formatCNPJ(spedCnpj)}).`
    );
  }

  const spedIni = sped.registro0000?.competenciaInicio || null;
  const spedFim = sped.registro0000?.competenciaFim || null;
  if (
    dominio.competenciaInicio &&
    dominio.competenciaFim &&
    spedIni &&
    spedFim &&
    (dominio.competenciaInicio !== spedIni || dominio.competenciaFim !== spedFim)
  ) {
    alerts.push(
      `Competência divergente: Domínio (${formatIsoDateBr(dominio.competenciaInicio)} a ${formatIsoDateBr(dominio.competenciaFim)}) × SPED (${formatIsoDateBr(spedIni)} a ${formatIsoDateBr(spedFim)}).`
    );
  }

  if (dominio.warnings.length > 0) {
    alerts.push(
      `Avisos na leitura do Domínio: ${dominio.warnings.slice(0, 3).map((w) => `Linha ${w.linha}: ${w.mensagem}`).join(' | ')}`
    );
  }

  if (sped.warnings.length > 0) {
    alerts.push(
      `Avisos na leitura do SPED: ${sped.warnings.slice(0, 3).join(' | ')}`
    );
  }

  // Escopo do Domínio: filtrar pelo CFOP selecionado caso a planilha contenha coluna CFOP,
  // preservando linhas sem CFOP (ex.: canceladas com 0,00) apenas quando corresponderem
  // a notas do CFOP selecionado ou a documentos especiais no SPED sem C190 de outro CFOP.
  const specialOrTargetSpedKeys = new Set<string>();
  for (const c100 of sped.c100Saidas) {
    const isSpecial =
      c100.codSit === '02' ||
      c100.codSit === '03' ||
      c100.codSit === '04' ||
      c100.codSit === '05';
    const hasTarget = c100.c190List.some((x) => x.cfop === targetCfop);
    const hasNoC190 = c100.c190List.length === 0;
    if (hasTarget || (isSpecial && hasNoC190)) {
      specialOrTargetSpedKeys.add(makeDocKey(c100.numeroNota, c100.serie));
    }
  }

  const hasAnyCfopInDominio = dominio.notas.some((n) => n.cfop !== null);
  const dominioScoped = hasAnyCfopInDominio
    ? dominio.notas.filter(
        (n) =>
          n.cfop === targetCfop ||
          (n.cfop === null &&
            specialOrTargetSpedKeys.has(makeDocKey(n.numeroNota, n.serie)))
      )
    : dominio.notas;

  const dominioByKey = new Map<string, DominioSaidaNota[]>();
  for (const nota of dominioScoped) {
    const key = makeDocKey(nota.numeroNota, nota.serie);
    const list = dominioByKey.get(key);
    if (list) list.push(nota);
    else dominioByKey.set(key, [nota]);
  }

  const spedByKey = new Map<string, SpedC100Record[]>();
  for (const c100 of sped.c100Saidas) {
    const key = makeDocKey(c100.numeroNota, c100.serie);
    const list = spedByKey.get(key);
    if (list) list.push(c100);
    else spedByKey.set(key, [c100]);
  }

  // Detectar chaves NF-e compartilhadas por chaves (numero, serie) diferentes
  const chaveToKeys = new Map<string, Set<string>>();
  for (const n of dominioScoped) {
    if (n.chaveNfe) {
      const k = makeDocKey(n.numeroNota, n.serie);
      const set = chaveToKeys.get(n.chaveNfe) || new Set<string>();
      set.add(k);
      chaveToKeys.set(n.chaveNfe, set);
    }
  }
  for (const c of sped.c100Saidas) {
    if (c.chaveNfe) {
      const k = makeDocKey(c.numeroNota, c.serie);
      const set = chaveToKeys.get(c.chaveNfe) || new Set<string>();
      set.add(k);
      chaveToKeys.set(c.chaveNfe, set);
    }
  }
  const ambiguousKeysFromChave = new Set<string>();
  for (const [chave, keySet] of chaveToKeys.entries()) {
    if (keySet.size > 1) {
      for (const k of keySet) ambiguousKeysFromChave.add(k);
      blockingReasons.push(
        `A chave NF-e ${chave} aparece associada a mais de um número/série (${Array.from(keySet).join(', ')}).`
      );
    }
  }

  const allRelevantKeys = new Set<string>();
  for (const k of dominioByKey.keys()) {
    allRelevantKeys.add(k);
  }
  for (const [k, c100List] of spedByKey.entries()) {
    if (dominioByKey.has(k)) {
      allRelevantKeys.add(k);
      continue;
    }
    if (c100List.length > 1) {
      // Inclui duplicidade no SPED se envolver o CFOP alvo ou documento especial sem C190 de outro CFOP
      const touchesTargetOrUnidentifiedSpecial = c100List.some((c) => {
        const hasTarget = c.c190List.some((x) => x.cfop === targetCfop);
        const isSpecial =
          c.codSit === '02' ||
          c.codSit === '03' ||
          c.codSit === '04' ||
          c.codSit === '05';
        return hasTarget || (isSpecial && c.c190List.length === 0);
      });
      if (touchesTargetOrUnidentifiedSpecial) {
        allRelevantKeys.add(k);
      }
      continue;
    }
    const onlyC100 = c100List[0];
    const isSpecialStatus =
      onlyC100.codSit === '02' ||
      onlyC100.codSit === '03' ||
      onlyC100.codSit === '04' ||
      onlyC100.codSit === '05';
    const hasTargetCfop = onlyC100.c190List.some((c) => c.cfop === targetCfop);
    const hasAnyC190 = onlyC100.c190List.length > 0;
    // Documentos comprovadamente de outro CFOP (com C190 sem targetCfop) ficam fora do confronto.
    // Documentos especiais sem C190 (CFOP não identificado) permanecem como observação documental.
    if (hasTargetCfop || (isSpecialStatus && !hasAnyC190)) {
      allRelevantKeys.add(k);
    }
  }

  const resultados: SpedResultadoViewItem[] = [];

  const sortedKeys = Array.from(allRelevantKeys).sort((ka, kb) => {
    const [numA, serA] = ka.split('::');
    const [numB, serB] = kb.split('::');
    const cmpNum = compareTextOrNumeric(numA, numB);
    if (cmpNum !== 0) return cmpNum;
    return compareTextOrNumeric(serA, serB);
  });

  for (const key of sortedKeys) {
    const domList = dominioByKey.get(key) || [];
    const spedList = spedByKey.get(key) || [];

    const hasDupDom = domList.length > 1;
    const hasDupSped = spedList.length > 1;

    const firstDom = domList[0] || null;
    const firstSped = spedList[0] || null;

    const numeroNota = firstDom?.numeroNota ?? firstSped?.numeroNota ?? '';
    const serie = firstDom?.serie ?? firstSped?.serie ?? '';

    if (hasDupDom) {
      blockingReasons.push(
        `Duplicidade no Domínio para a Nota ${numeroNota} Série "${serie}" (${domList.length} lançamentos nas linhas ${domList.map((d) => d.linhaDominio).join(', ')}).`
      );
    }
    if (hasDupSped) {
      blockingReasons.push(
        `Duplicidade no SPED para a Nota ${numeroNota} Série "${serie}" (${spedList.length} registros C100 nas linhas ${spedList.map((s) => s.linha).join(', ')}).`
      );
    }

    const chaveDivergente =
      Boolean(firstDom?.chaveNfe && firstSped?.chaveNfe && firstDom.chaveNfe !== firstSped.chaveNfe);

    if (chaveDivergente) {
      blockingReasons.push(
        `Conflito de chave NF-e na Nota ${numeroNota} Série "${serie}" entre Domínio e SPED.`
      );
    }

    const isAmbiguous =
      hasDupDom || hasDupSped || chaveDivergente || ambiguousKeysFromChave.has(key);

    const uniqueCfops: string[] = [];
    const cfopSet = new Set<string>();
    const targetC190s = firstSped
      ? firstSped.c190List.filter((c) => c.cfop === targetCfop)
      : [];

    if (firstSped) {
      for (const c of firstSped.c190List) {
        if (!cfopSet.has(c.cfop)) {
          cfopSet.add(c.cfop);
          uniqueCfops.push(c.cfop);
        }
      }
    }

    if (firstSped?.invalidVlDocRaw !== undefined) {
      blockingReasons.push(
        `Nota ${numeroNota} Série "${serie}": VL_DOC inválido no SPED ("${firstSped.invalidVlDocRaw}").`
      );
    }

    const invalidTargetC190 = firstSped?.invalidVlOprDetails?.find(
      (detail) => detail.cfop === targetCfop
    );
    if (invalidTargetC190) {
      blockingReasons.push(
        `Nota ${numeroNota} Série "${serie}": VL_OPR inválido no C190 do SPED na linha ${invalidTargetC190.linha} ("${invalidTargetC190.raw}").`
      );
    }

    const valorDominio = hasDupDom
      ? null
      : firstDom
        ? firstDom.valorContabilCentavos
        : null;
    const valorC100 = hasDupSped
      ? null
      : firstSped
        ? firstSped.vlDocCentavos
        : null;

    const valorC190 = hasDupSped
      ? null
      : firstSped && targetC190s.length > 0
        ? targetC190s.reduce((acc, item) => acc + item.vlOprCentavos, 0)
        : null;

    const rawDiferenca = (valorDominio ?? 0) - (valorC190 ?? 0);
    const diferenca = rawDiferenca === 0 ? 0 : rawDiferenca;

    if (
      (valorDominio !== null && !Number.isSafeInteger(valorDominio)) ||
      (valorC100 !== null && !Number.isSafeInteger(valorC100)) ||
      (valorC190 !== null && !Number.isSafeInteger(valorC190)) ||
      !Number.isSafeInteger(diferenca)
    ) {
      blockingReasons.push(
        `Valor fora do limite inteiro seguro na Nota ${numeroNota} Série "${serie}".`
      );
    }

    const linhasC190 =
      hasDupSped || !firstSped
        ? []
        : targetC190s.length > 0
          ? targetC190s.map((c) => c.linha)
          : firstSped.c190List.map((c) => c.linha);

    const codSit = firstSped?.codSit ?? null;

    let situacao: SituacaoSpedCode;
    let observacao: string | undefined;

    if (isAmbiguous) {
      situacao = 'DUPLICIDADE_OU_AMBIGUIDADE';
      observacao = hasDupDom
        ? `Múltiplos lançamentos no Domínio (linhas ${domList.map((d) => d.linhaDominio).join(', ')})`
        : hasDupSped
          ? `Múltiplos registros C100 no SPED (linhas ${spedList.map((s) => s.linha).join(', ')})`
          : 'Chave NF-e divergente ou ambígua entre documentos';
    } else if (firstSped && !firstDom) {
      if (codSit === '02' || codSit === '03') {
        situacao = 'CANCELADA_SEM_IMPACTO';
      } else if (codSit === '04') {
        situacao = 'DENEGADA';
      } else if (codSit === '05') {
        situacao = 'INUTILIZADA';
      } else {
        situacao = 'SOMENTE_SPED';
      }
    } else if (firstDom && !firstSped) {
      situacao = 'SOMENTE_DOMINIO';
    } else if (firstDom && firstSped) {
      if (codSit === '02' || codSit === '03') {
        situacao =
          (valorDominio ?? 0) > 0 ? 'CANCELADA_COM_VALOR' : 'CANCELADA_SEM_IMPACTO';
      } else if (codSit === '04') {
        situacao = 'DENEGADA';
      } else if (codSit === '05') {
        situacao = 'INUTILIZADA';
      } else if (valorC190 === null) {
        situacao = 'CFOP_DIFERENTE_SPED';
        if (uniqueCfops.length > 0) {
          observacao = `SPED possui CFOP(s): ${uniqueCfops.join(', ')}`;
        }
      } else if (diferenca !== 0) {
        situacao = 'VALOR_DIVERGENTE_CFOP';
      } else {
        const sumAllC190 = firstSped.c190List.reduce((acc, item) => acc + item.vlOprCentavos, 0);
        if (uniqueCfops.length > 1) {
          if (valorC100 !== null && valorC100 !== sumAllC190) {
            situacao = 'TOTAL_NOTA_DIVERGENTE';
            observacao = `C100 (${formatCentsBr(valorC100)}) difere da soma dos C190 (${formatCentsBr(sumAllC190)})`;
          } else {
            situacao = 'MULTIPLOS_CFOPS';
            observacao = `CFOPs no C190: ${uniqueCfops.join(', ')}`;
          }
        } else if (valorC100 !== null && valorC100 !== valorC190) {
          situacao = 'TOTAL_NOTA_DIVERGENTE';
          observacao = `C100 (${formatCentsBr(valorC100)}) difere do C190 (${formatCentsBr(valorC190)})`;
        } else {
          situacao = 'CONFERENTE';
        }
      }
    } else {
      situacao = 'DUPLICIDADE_OU_AMBIGUIDADE';
    }

    const candidateItem: SpedResultadoViewItem = {
      numero_nota: numeroNota,
      serie,
      modelo: firstSped?.codMod ?? null,
      data_documento: firstDom?.dataDocumento ?? firstSped?.dataDocumento ?? null,
      cliente_nome: firstDom?.clienteNome ?? null,
      chave_nfe: firstDom?.chaveNfe ?? firstSped?.chaveNfe ?? null,
      valor_dominio_centavos: valorDominio,
      valor_c100_centavos: valorC100,
      valor_c190_centavos: valorC190,
      diferenca_centavos: diferenca,
      situacao,
      cod_sit_sped: codSit,
      linha_dominio: hasDupDom ? null : firstDom?.linhaDominio ?? null,
      linha_c100: hasDupSped ? null : firstSped?.linha ?? null,
      linhas_c190: linhasC190,
      cfops_encontrados: uniqueCfops,
      observacao,
    };

    if (!candidateItem.observacao && isDocumentoSemValorCfopNaoIdentificado(candidateItem)) {
      candidateItem.observacao = `Documento sem valor - CFOP não identificado (observação documental; CFOP ${targetCfop} é apenas o filtro da consulta)`;
    }

    resultados.push(candidateItem);
  }

  if (resultados.length === 0) {
    blockingReasons.push(
      `Nenhuma nota encontrada para o CFOP ${targetCfop} nos arquivos informados.`
    );
  } else if (resultados.length > 100000) {
    blockingReasons.push(
      `O confronto gerou ${resultados.length} linhas, acima do limite máximo de 100.000 itens permitido para salvamento.`
    );
  }

  const summary = computeSpedSummary(resultados);

  const consulta: SpedConsultaPayload = {
    empresa_nome:
      sped.registro0000?.empresaNome ||
      dominio.empresaNome ||
      'EMPRESA NÃO IDENTIFICADA',
    empresa_cnpj: sped.registro0000?.empresaCnpj ?? dominio.empresaCnpj ?? null,
    competencia_inicio:
      sped.registro0000?.competenciaInicio ||
      dominio.competenciaInicio ||
      '1970-01-01',
    competencia_fim:
      sped.registro0000?.competenciaFim ||
      dominio.competenciaFim ||
      '1970-01-01',
    cfop: targetCfop,
    arquivo_dominio_nome: arquivoDominioNome,
    arquivo_sped_nome: arquivoSpedNome,
    versao_algoritmo: SPED_ALGORITMO_VERSAO,
  };

  return {
    consulta,
    resultados,
    summary,
    alerts,
    hasBlockingAmbiguity: blockingReasons.length > 0,
    blockingReasons,
  };
}

/**
 * Neutraliza fórmulas de planilha (=, +, -, @, tab, CR) e escapa campos CSV com ";".
 */
export function sanitizeCsvTextCell(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  let str = String(raw);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[;"\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatCentsForCsv(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const intPart = Math.floor(abs / 100);
  const decPart = String(abs % 100).padStart(2, '0');
  return `${sign}${intPart},${decPart}`;
}

export function buildConfrontoSpedCsvContent(
  resultados: SpedResultadoPayload[],
  cfop: string
): string {
  const header = [
    'Nota',
    'Série',
    'Modelo',
    'Data',
    'Cliente',
    'Chave NF-e',
    'Valor Domínio (R$)',
    'Valor SPED C100 (R$)',
    `Valor SPED C190 CFOP ${cfop} (R$)`,
    'Diferença Domínio - C190 (R$)',
    'Situação',
    'COD_SIT SPED',
    'CFOPs no SPED',
    'Linha Domínio',
    'Linha C100',
    'Linhas C190',
    'Filtro CFOP da Consulta',
    'Enquadramento / Observação Documental',
  ]
    .map((h) => sanitizeCsvTextCell(h))
    .join(';');

  const lines = resultados.map((r) => {
    const isDocSemValor = isDocumentoSemValorCfopNaoIdentificado(r);
    const situacaoText = isDocSemValor
      ? `Documento sem valor - CFOP não identificado (${SITUACAO_SPED_LABELS[r.situacao] || r.situacao})`
      : SITUACAO_SPED_LABELS[r.situacao] || r.situacao;
    const obsText = isDocSemValor
      ? `Observação documental sem impacto nos totais; CFOP ${cfop} no cabeçalho é apenas o filtro da consulta e não atribuição fiscal individual (C190 ausente).`
      : r.cfops_encontrados && r.cfops_encontrados.length === 0 && r.valor_c190_centavos === null
        ? `CFOP não identificado no SPED; CFOP ${cfop} é apenas o filtro da consulta.`
        : `Confronto filtrado pelo CFOP ${cfop}.`;

    return [
      sanitizeCsvTextCell(r.numero_nota),
      sanitizeCsvTextCell(r.serie),
      sanitizeCsvTextCell(r.modelo || ''),
      sanitizeCsvTextCell(formatIsoDateBr(r.data_documento)),
      sanitizeCsvTextCell(r.cliente_nome || ''),
      sanitizeCsvTextCell(r.chave_nfe || ''),
      formatCentsForCsv(r.valor_dominio_centavos),
      formatCentsForCsv(r.valor_c100_centavos),
      formatCentsForCsv(r.valor_c190_centavos),
      formatCentsForCsv(r.diferenca_centavos),
      sanitizeCsvTextCell(situacaoText),
      sanitizeCsvTextCell(r.cod_sit_sped || ''),
      sanitizeCsvTextCell((r.cfops_encontrados || []).join(', ')),
      r.linha_dominio !== null ? String(r.linha_dominio) : '',
      r.linha_c100 !== null ? String(r.linha_c100) : '',
      sanitizeCsvTextCell((r.linhas_c190 || []).join(', ')),
      sanitizeCsvTextCell(cfop),
      sanitizeCsvTextCell(obsText),
    ].join(';');
  });

  return '\uFEFF' + [header, ...lines].join('\r\n');
}

export function downloadConfrontoSpedCsv(
  resultados: SpedResultadoPayload[],
  fileName: string,
  cfop: string
): void {
  const content = buildConfrontoSpedCsvContent(resultados, cfop);
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
