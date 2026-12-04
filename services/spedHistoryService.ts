import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ConsultaSpedHeader,
  ResultadoSpedRow,
  SITUACAO_SPED_LABELS,
  SituacaoSpedCode,
  SpedConfrontoSummary,
  SpedConsultaPayload,
  SpedHistoryFilters,
  SpedResultadoPayload,
} from '../types';
import { getSupabaseClient } from './supabaseService';

export const CONSULTAS_SPED_COLUMNS = [
  'id',
  'execucao_id',
  'criado_em',
  'criado_por',
  'responsavel_nome',
  'empresa_nome',
  'empresa_cnpj',
  'competencia_inicio',
  'competencia_fim',
  'cfop',
  'arquivo_dominio_nome',
  'arquivo_sped_nome',
  'versao_algoritmo',
  'quantidade_notas_dominio',
  'quantidade_notas_sped',
  'quantidade_divergencias_financeiras',
  'quantidade_revisao',
  'quantidade_canceladas_sem_impacto',
  'total_dominio_centavos',
  'total_c100_centavos',
  'total_c190_centavos',
  'diferenca_centavos',
].join(', ');

export const RESULTADOS_SPED_COLUMNS = [
  'id',
  'consulta_id',
  'ordem',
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
].join(', ');

export function sanitizeResultadosPayload(
  resultados: SpedResultadoPayload[]
): SpedResultadoPayload[] {
  return resultados.map((item) => ({
    numero_nota: String(item.numero_nota ?? ''),
    serie: String(item.serie ?? ''),
    modelo: item.modelo ?? null,
    data_documento: item.data_documento ?? null,
    cliente_nome: item.cliente_nome ?? null,
    chave_nfe: item.chave_nfe ?? null,
    valor_dominio_centavos:
      item.valor_dominio_centavos === 0 ? 0 : item.valor_dominio_centavos ?? null,
    valor_c100_centavos:
      item.valor_c100_centavos === 0 ? 0 : item.valor_c100_centavos ?? null,
    valor_c190_centavos:
      item.valor_c190_centavos === 0 ? 0 : item.valor_c190_centavos ?? null,
    diferenca_centavos:
      typeof item.diferenca_centavos === 'number'
        ? item.diferenca_centavos === 0
          ? 0
          : item.diferenca_centavos
        : Number.NaN,
    situacao: item.situacao,
    cod_sit_sped: item.cod_sit_sped ?? null,
    linha_dominio: item.linha_dominio ?? null,
    linha_c100: item.linha_c100 ?? null,
    linhas_c190: Array.isArray(item.linhas_c190) ? [...item.linhas_c190] : [],
    cfops_encontrados: Array.isArray(item.cfops_encontrados)
      ? [...item.cfops_encontrados]
      : [],
  }));
}

export interface SpedValidationIssue {
  index: number;
  numero_nota: string;
  serie: string;
  situacao: string;
  reason: string;
}

export interface SpedPreRpcValidationResult {
  valid: boolean;
  issues: SpedValidationIssue[];
  errorMessage: string | null;
}

function isValidNullableSafeInt(value: unknown): value is number | null | undefined {
  if (value === null || value === undefined) return true;
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/**
 * Verifica se o item com ambos valor_dominio_centavos e valor_c100_centavos nulos
 * atende integralmente à restrição resultados_sped_valores_ou_documento_sem_valor_check:
 * - linha_c100 é inteiro positivo (registro C100 realmente lido no SPED)
 * - valor_c190_centavos é null
 * - diferenca_centavos é 0
 * - situacao e cod_sit_sped são compatíveis:
 *   CANCELADA_SEM_IMPACTO ('02' | '03'), DENEGADA ('04'), INUTILIZADA ('05')
 */
export function isValidDocumentoSemValorSped(item: SpedResultadoPayload): {
  valid: boolean;
  failureReasons: string[];
} {
  const failureReasons: string[] = [];

  if (
    typeof item?.linha_c100 !== 'number' ||
    !Number.isSafeInteger(item.linha_c100) ||
    item.linha_c100 <= 0
  ) {
    failureReasons.push('linha_c100 ausente ou não positiva');
  }

  if (item?.valor_c190_centavos !== null && item?.valor_c190_centavos !== undefined) {
    failureReasons.push('valor_c190_centavos deve ser null');
  }

  if (item?.diferenca_centavos !== 0) {
    failureReasons.push('diferenca_centavos deve ser 0');
  }

  const codSit = typeof item?.cod_sit_sped === 'string' ? item.cod_sit_sped.trim() : '';
  const situacao = item?.situacao;
  const compatible =
    (situacao === 'CANCELADA_SEM_IMPACTO' && (codSit === '02' || codSit === '03')) ||
    (situacao === 'DENEGADA' && codSit === '04') ||
    (situacao === 'INUTILIZADA' && codSit === '05');

  if (!compatible) {
    failureReasons.push(
      `situação "${String(situacao ?? '')}" incompatível com COD_SIT "${codSit || '(ausente)'}"`
    );
  }

  return {
    valid: failureReasons.length === 0,
    failureReasons,
  };
}

/**
 * Valida todos os itens de p_resultados antes da chamada RPC salvar_confronto_sped:
 * - Garante que campos monetários não sejam inválidos (NaN, float, string, etc.)
 * - Garante diferenca_centavos consistente com (valor_dominio_centavos ?? 0) - (valor_c190_centavos ?? 0)
 * - Valida a restrição resultados_sped_valores_ou_documento_sem_valor_check
 * Nunca descarta notas nem inventa linha, código de situação ou valores zero ausentes.
 */
export function validateResultadosForRpc(
  resultados: SpedResultadoPayload[]
): SpedPreRpcValidationResult {
  if (!Array.isArray(resultados)) {
    return {
      valid: false,
      issues: [],
      errorMessage: 'Lista de resultados inválida para salvamento no histórico.',
    };
  }

  const issues: SpedValidationIssue[] = [];

  for (let i = 0; i < resultados.length; i++) {
    const item = resultados[i];
    const numeroNota = String(item?.numero_nota ?? '').trim();
    const serie = String(item?.serie ?? '');
    const situacaoRaw = String(item?.situacao ?? '').trim();
    const situacaoLabel =
      situacaoRaw && situacaoRaw in SITUACAO_SPED_LABELS
        ? SITUACAO_SPED_LABELS[situacaoRaw as SituacaoSpedCode]
        : null;
    const idPrefix = `Nota ${numeroNota || '(sem número)'}, Série "${serie}", Situação ${situacaoRaw || '(sem situação)'}${situacaoLabel ? ` (${situacaoLabel})` : ''}`;

    if (!situacaoLabel) {
      issues.push({
        index: i,
        numero_nota: numeroNota,
        serie,
        situacao: situacaoRaw,
        reason: `${idPrefix}: situação do confronto inválida.`,
      });
    }

    const domValid = isValidNullableSafeInt(item?.valor_dominio_centavos);
    const c100Valid = isValidNullableSafeInt(item?.valor_c100_centavos);
    const c190Valid = isValidNullableSafeInt(item?.valor_c190_centavos);
    const diffValid =
      typeof item?.diferenca_centavos === 'number' &&
      Number.isSafeInteger(item.diferenca_centavos);

    if (!domValid) {
      issues.push({
        index: i,
        numero_nota: numeroNota,
        serie,
        situacao: situacaoRaw,
        reason: `${idPrefix}: valor_dominio_centavos inválido (esperado inteiro em centavos ou null).`,
      });
    }
    if (!c100Valid) {
      issues.push({
        index: i,
        numero_nota: numeroNota,
        serie,
        situacao: situacaoRaw,
        reason: `${idPrefix}: valor_c100_centavos inválido (esperado inteiro em centavos ou null).`,
      });
    }
    if (!c190Valid) {
      issues.push({
        index: i,
        numero_nota: numeroNota,
        serie,
        situacao: situacaoRaw,
        reason: `${idPrefix}: valor_c190_centavos inválido (esperado inteiro em centavos ou null).`,
      });
    }
    if (!diffValid) {
      issues.push({
        index: i,
        numero_nota: numeroNota,
        serie,
        situacao: situacaoRaw,
        reason: `${idPrefix}: diferenca_centavos inválido (esperado inteiro em centavos).`,
      });
    }

    if (domValid && c190Valid && diffValid) {
      const expectedRaw =
        (item.valor_dominio_centavos ?? 0) - (item.valor_c190_centavos ?? 0);
      const expectedDiff = expectedRaw === 0 ? 0 : expectedRaw;
      if (item.diferenca_centavos !== expectedDiff) {
        issues.push({
          index: i,
          numero_nota: numeroNota,
          serie,
          situacao: situacaoRaw,
          reason: `${idPrefix}: diferenca_centavos (${item.diferenca_centavos}) diverge do cálculo esperado (${expectedDiff}).`,
        });
      }
    }

    if (domValid && c100Valid && c190Valid && diffValid) {
      const domAbsent =
        item.valor_dominio_centavos === null || item.valor_dominio_centavos === undefined;
      const c100Absent =
        item.valor_c100_centavos === null || item.valor_c100_centavos === undefined;
      if (domAbsent && c100Absent) {
        const docSemValorCheck = isValidDocumentoSemValorSped(item);
        if (!docSemValorCheck.valid) {
          issues.push({
            index: i,
            numero_nota: numeroNota,
            serie,
            situacao: situacaoRaw,
            reason: `${idPrefix}: valor_dominio_centavos e valor_c100_centavos estão ambos ausentes (null) sem comprovação documental válida (${docSemValorCheck.failureReasons.join('; ')}).`,
          });
        }
      }
    }
  }

  if (issues.length === 0) {
    return { valid: true, issues: [], errorMessage: null };
  }

  const preview = issues
    .slice(0, 5)
    .map((issue) => issue.reason)
    .join(' | ');
  const suffix =
    issues.length > 5 ? ` (+${issues.length - 5} ocorrência(s) adicional(is))` : '';

  return {
    valid: false,
    issues,
    errorMessage: `Validação pré-salvamento falhou para ${issues.length} item(ns): ${preview}${suffix}`,
  };
}

function normalizeHeaderRow(row: any): ConsultaSpedHeader {
  return {
    id: String(row.id),
    execucao_id: String(row.execucao_id || ''),
    criado_em: String(row.criado_em || ''),
    criado_por: row.criado_por ?? null,
    responsavel_nome: row.responsavel_nome ?? null,
    empresa_nome: String(row.empresa_nome || ''),
    empresa_cnpj: row.empresa_cnpj ?? null,
    competencia_inicio: String(row.competencia_inicio || ''),
    competencia_fim: String(row.competencia_fim || ''),
    cfop: String(row.cfop || ''),
    arquivo_dominio_nome: String(row.arquivo_dominio_nome || ''),
    arquivo_sped_nome: String(row.arquivo_sped_nome || ''),
    versao_algoritmo: String(row.versao_algoritmo || ''),
    quantidade_notas_dominio: Number(row.quantidade_notas_dominio ?? 0),
    quantidade_notas_sped: Number(row.quantidade_notas_sped ?? 0),
    quantidade_divergencias_financeiras: Number(row.quantidade_divergencias_financeiras ?? 0),
    quantidade_revisao: Number(row.quantidade_revisao ?? 0),
    quantidade_canceladas_sem_impacto: Number(row.quantidade_canceladas_sem_impacto ?? 0),
    total_dominio_centavos: Number(row.total_dominio_centavos ?? 0),
    total_c100_centavos: Number(row.total_c100_centavos ?? 0),
    total_c190_centavos: Number(row.total_c190_centavos ?? 0),
    diferenca_centavos: Number(row.diferenca_centavos ?? 0),
  };
}

function normalizeResultadoRow(row: any): ResultadoSpedRow {
  return {
    id: row.id ? String(row.id) : undefined,
    consulta_id: row.consulta_id ? String(row.consulta_id) : undefined,
    ordem: row.ordem !== undefined && row.ordem !== null ? Number(row.ordem) : undefined,
    numero_nota: String(row.numero_nota ?? ''),
    serie: String(row.serie ?? ''),
    modelo: row.modelo ?? null,
    data_documento: row.data_documento ?? null,
    cliente_nome: row.cliente_nome ?? null,
    chave_nfe: row.chave_nfe ?? null,
    valor_dominio_centavos:
      row.valor_dominio_centavos !== null && row.valor_dominio_centavos !== undefined
        ? Number(row.valor_dominio_centavos)
        : null,
    valor_c100_centavos:
      row.valor_c100_centavos !== null && row.valor_c100_centavos !== undefined
        ? Number(row.valor_c100_centavos)
        : null,
    valor_c190_centavos:
      row.valor_c190_centavos !== null && row.valor_c190_centavos !== undefined
        ? Number(row.valor_c190_centavos)
        : null,
    diferenca_centavos: Number(row.diferenca_centavos ?? 0),
    situacao: row.situacao,
    cod_sit_sped: row.cod_sit_sped ?? null,
    linha_dominio:
      row.linha_dominio !== null && row.linha_dominio !== undefined
        ? Number(row.linha_dominio)
        : null,
    linha_c100:
      row.linha_c100 !== null && row.linha_c100 !== undefined ? Number(row.linha_c100) : null,
    linhas_c190: Array.isArray(row.linhas_c190) ? row.linhas_c190.map(Number) : [],
    cfops_encontrados: Array.isArray(row.cfops_encontrados)
      ? row.cfops_encontrados.map(String)
      : [],
  };
}

export function checkHeaderConsistency(
  expected: SpedConfrontoSummary,
  persisted: ConsultaSpedHeader
): string[] {
  const diffs: string[] = [];
  if (expected.quantidadeNotasDominio !== persisted.quantidade_notas_dominio) {
    diffs.push('quantidade_notas_dominio');
  }
  if (expected.quantidadeNotasSped !== persisted.quantidade_notas_sped) {
    diffs.push('quantidade_notas_sped');
  }
  if (expected.quantidadeDivergenciasFinanceiras !== persisted.quantidade_divergencias_financeiras) {
    diffs.push('quantidade_divergencias_financeiras');
  }
  if (expected.quantidadeRevisao !== persisted.quantidade_revisao) {
    diffs.push('quantidade_revisao');
  }
  if (expected.quantidadeCanceladasSemImpacto !== persisted.quantidade_canceladas_sem_impacto) {
    diffs.push('quantidade_canceladas_sem_impacto');
  }
  if (expected.totalDominioCentavos !== persisted.total_dominio_centavos) {
    diffs.push('total_dominio_centavos');
  }
  if (expected.totalC100Centavos !== persisted.total_c100_centavos) {
    diffs.push('total_c100_centavos');
  }
  if (expected.totalC190Centavos !== persisted.total_c190_centavos) {
    diffs.push('total_c190_centavos');
  }
  if (expected.diferencaCentavos !== persisted.diferenca_centavos) {
    diffs.push('diferenca_centavos');
  }
  return diffs;
}

export interface SaveConfrontoSpedResult {
  success: boolean;
  consultaId?: string;
  header?: ConsultaSpedHeader;
  discrepancyFields?: string[];
  error?: string;
}

function mapSaveErrorMessage(err: any): string {
  const msg = String(err?.message || err || '');
  const status = Number(err?.status || err?.code || 0);
  if (
    status === 413 ||
    /payload too large|request entity too large|body exceeded|size/i.test(msg)
  ) {
    return 'O volume de resultados excedeu o limite de tamanho da requisição no Supabase. Os dados continuam preservados na tela.';
  }
  if (/timeout|timed out|statement timeout|57014/i.test(msg)) {
    return 'O salvamento no Supabase excedeu o tempo limite. Os dados continuam preservados na tela; tente novamente.';
  }
  if (/row-level security|permission denied|not authenticated|jwt/i.test(msg)) {
    return 'Sessão sem permissão para gravar no histórico. Verifique seu login no Supabase.';
  }
  return msg || 'Falha ao salvar o confronto no Supabase.';
}

/**
 * Salva um confronto Domínio × SPED exclusivamente via RPC salvar_confronto_sped,
 * reutilizando p_execucao_id e payload idêntico em novas tentativas.
 * Em seguida lê o cabeçalho persistido em consultas_sped pelo UUID retornado.
 */
export async function saveConfrontoSpedRpc(params: {
  execucaoId: string;
  consulta: SpedConsultaPayload;
  resultados: SpedResultadoPayload[];
  expectedSummary?: SpedConfrontoSummary;
  client?: SupabaseClient | null;
}): Promise<SaveConfrontoSpedResult> {
  const supabase = params.client !== undefined ? params.client : getSupabaseClient();
  if (!supabase) {
    return {
      success: false,
      error: 'Conexão com o Supabase não configurada neste ambiente.',
    };
  }

  if (params.resultados.length < 1 || params.resultados.length > 100000) {
    return {
      success: false,
      error: 'A quantidade de itens deve estar entre 1 e 100.000 para salvamento no histórico.',
    };
  }

  const validation = validateResultadosForRpc(params.resultados);
  if (!validation.valid) {
    return {
      success: false,
      error:
        validation.errorMessage ||
        'Os resultados do confronto não atendem aos requisitos de validação antes do salvamento.',
    };
  }

  const sanitizedResultados = sanitizeResultadosPayload(params.resultados);

  try {
    const { data: consultaUuid, error: rpcError } = await supabase.rpc('salvar_confronto_sped', {
      p_execucao_id: params.execucaoId,
      p_consulta: params.consulta,
      p_resultados: sanitizedResultados,
    });

    if (rpcError) {
      return {
        success: false,
        error: mapSaveErrorMessage(rpcError),
      };
    }

    const returnedId = typeof consultaUuid === 'string' ? consultaUuid : String(consultaUuid || '');
    if (!returnedId) {
      return {
        success: false,
        error: 'A RPC não retornou o identificador da consulta salva.',
      };
    }

    // Ler cabeçalho consolidado diretamente de consultas_sped pelo UUID retornado
    const { data: headerRow, error: fetchError } = await supabase
      .from('consultas_sped')
      .select(CONSULTAS_SPED_COLUMNS)
      .eq('id', returnedId)
      .single();

    if (fetchError || !headerRow) {
      return {
        success: true,
        consultaId: returnedId,
        error: 'Consulta salva, mas não foi possível reler o cabeçalho consolidado.',
      };
    }

    const header = normalizeHeaderRow(headerRow);
    const discrepancyFields = params.expectedSummary
      ? checkHeaderConsistency(params.expectedSummary, header)
      : [];

    return {
      success: true,
      consultaId: returnedId,
      header,
      discrepancyFields,
    };
  } catch (err: any) {
    return {
      success: false,
      error: mapSaveErrorMessage(err),
    };
  }
}

export interface ListConsultasSpedResponse {
  items: ConsultaSpedHeader[];
  totalCount: number;
  error?: string;
}

function escapePostgrestLike(value: string): string {
  return value.replace(/[%_,()]/g, '').trim();
}

/**
 * Lista cabeçalhos de public.consultas_sped com paginação por range,
 * ordenação por criado_em DESC, id DESC e filtros do contrato.
 */
export async function listConsultasSped(params: {
  page: number;
  pageSize: number;
  filters?: SpedHistoryFilters;
  client?: SupabaseClient | null;
}): Promise<ListConsultasSpedResponse> {
  const supabase = params.client !== undefined ? params.client : getSupabaseClient();
  if (!supabase) {
    return {
      items: [],
      totalCount: 0,
      error: 'Supabase não configurado neste ambiente.',
    };
  }

  const safePage = Math.max(1, params.page);
  const safePageSize = Math.max(1, Math.min(100, params.pageSize));
  const from = (safePage - 1) * safePageSize;
  const to = from + safePageSize - 1;

  let query = supabase
    .from('consultas_sped')
    .select(CONSULTAS_SPED_COLUMNS, { count: 'exact' });

  const filters = params.filters;
  if (filters) {
    if (filters.empresaOuCnpj && filters.empresaOuCnpj.trim()) {
      const rawSearch = escapePostgrestLike(filters.empresaOuCnpj);
      const digitsOnly = rawSearch.replace(/\D/g, '');
      if (digitsOnly && digitsOnly.length >= 4 && /^\d+$/.test(rawSearch.replace(/[.\-\/]/g, ''))) {
        query = query.or(
          `empresa_cnpj.ilike.%${digitsOnly}%,empresa_nome.ilike.%${rawSearch}%`
        );
      } else if (rawSearch) {
        query = query.or(
          `empresa_nome.ilike.%${rawSearch}%,empresa_cnpj.ilike.%${rawSearch}%`
        );
      }
    }

    if (filters.cfop && filters.cfop.trim()) {
      const cleanCfop = filters.cfop.replace(/\D/g, '').trim();
      if (cleanCfop) {
        query = query.eq('cfop', cleanCfop);
      }
    }

    if (filters.competencia && filters.competencia.trim()) {
      const comp = filters.competencia.trim();
      const monthMatch = comp.match(/^(\d{4})-(\d{2})$/);
      if (monthMatch) {
        const year = Number(monthMatch[1]);
        const month = Number(monthMatch[2]);
        const lastDay = new Date(year, month, 0).getDate();
        const firstDate = `${monthMatch[1]}-${monthMatch[2]}-01`;
        const lastDate = `${monthMatch[1]}-${monthMatch[2]}-${String(lastDay).padStart(2, '0')}`;
        query = query
          .lte('competencia_inicio', lastDate)
          .gte('competencia_fim', firstDate);
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(comp)) {
        query = query.lte('competencia_inicio', comp).gte('competencia_fim', comp);
      }
    }

    if (filters.divergencia === 'com') {
      query = query.gt('quantidade_divergencias_financeiras', 0);
    } else if (filters.divergencia === 'sem') {
      query = query.eq('quantidade_divergencias_financeiras', 0);
    }
  }

  query = query
    .order('criado_em', { ascending: false })
    .order('id', { ascending: false })
    .range(from, to);

  const { data, count, error } = await query;
  if (error) {
    return {
      items: [],
      totalCount: 0,
      error: error.message || 'Falha ao consultar histórico Domínio × SPED.',
    };
  }

  return {
    items: Array.isArray(data) ? data.map(normalizeHeaderRow) : [],
    totalCount: typeof count === 'number' ? count : 0,
  };
}

export interface ConsultaSpedDetalheResponse {
  header: ConsultaSpedHeader | null;
  resultados: ResultadoSpedRow[];
  error?: string;
}

/**
 * Carrega o cabeçalho salvo e TODOS os itens de resultados_sped ordenados por ordem,
 * paginando via range em blocos de 1000 para nunca truncar consultas grandes.
 */
export async function getConsultaSpedDetalhe(params: {
  consultaId: string;
  batchSize?: number;
  client?: SupabaseClient | null;
}): Promise<ConsultaSpedDetalheResponse> {
  const supabase = params.client !== undefined ? params.client : getSupabaseClient();
  if (!supabase) {
    return {
      header: null,
      resultados: [],
      error: 'Supabase não configurado neste ambiente.',
    };
  }

  const { data: headerData, error: headerError } = await supabase
    .from('consultas_sped')
    .select(CONSULTAS_SPED_COLUMNS)
    .eq('id', params.consultaId)
    .single();

  if (headerError || !headerData) {
    return {
      header: null,
      resultados: [],
      error: headerError?.message || 'Consulta não encontrada no histórico.',
    };
  }

  const batchSize = Math.max(100, Math.min(1000, params.batchSize ?? 1000));
  const allRows: ResultadoSpedRow[] = [];
  let offset = 0;

  while (true) {
    const from = offset;
    const to = offset + batchSize - 1;
    const { data: batch, error: rowsError } = await supabase
      .from('resultados_sped')
      .select(RESULTADOS_SPED_COLUMNS)
      .eq('consulta_id', params.consultaId)
      .order('ordem', { ascending: true })
      .range(from, to);

    if (rowsError) {
      return {
        header: normalizeHeaderRow(headerData),
        resultados: allRows,
        error: rowsError.message || 'Falha ao carregar itens do confronto.',
      };
    }

    const list = Array.isArray(batch) ? batch : [];
    for (const row of list) {
      allRows.push(normalizeResultadoRow(row));
    }

    if (list.length < batchSize) {
      break;
    }
    offset += batchSize;
  }

  return {
    header: normalizeHeaderRow(headerData),
    resultados: allRows,
  };
}
