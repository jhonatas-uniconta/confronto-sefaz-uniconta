export interface AccountingRecord {
  id: string; // Unique ID (usually key)
  numero: string;
  dataEmissao: string;
  valor: number;
  chave: string;
  sourceRow: any;
}

export interface SefazRecord {
  id: string; // Unique ID (usually key)
  chave: string;
  numero: string;
  serie: string;
  situacao: string; // Autorizada, Cancelada, etc.
  emitente: string;
  data: string;
  sourceRow: any;
}

export enum MatchStatus {
  MATCHED = 'Lançada',
  MISSING_IN_ACCOUNTING = 'Não Lançada',
  MISSING_IN_SEFAZ = 'Não encontrada na SEFAZ',
  CANCELLED = 'Cancelada'
}

export interface ComparisonResult {
  id: string;
  chave: string;
  numero: string;
  serie: string;
  data: string;
  valor: number | string;
  situacaoSefaz: string;
  status: MatchStatus;
  sefazRecord?: SefazRecord;
  accountingRecord?: AccountingRecord;
}

export interface SummaryStats {
  total: number;
  matched: number;
  missingInAccounting: number;
  cancelled: number;
  others: number;
}

// ==========================================
// CLIENTES & EDITAIS TYPES
// ==========================================

export interface Cliente {
  id: string;
  codigo?: string;
  cnpj?: string;
  inscricao_estadual?: string; // Normalized: e.g. "036942910" or empty/null
  inscricao_estadual_formatada?: string; // Formatted: e.g. "0369429-10" or "Sem IE"
  razao_social: string;
  nome_fantasia?: string;
  ativo: boolean;
  created_at: string;
  updated_at: string;
}

export enum TipoEdital {
  INTIMACAO_IE = 'Intimação – Inscrição Estadual',
  INTIMACAO_ANTECIPACAO = 'Intimação para Regularização de Débitos – Antecipação Tributária',
  DESCREDENCIAMENTO_ANTECIPACAO = 'Descredenciamento da Antecipação Tributária',
  OUTRO = 'Outro / Não identificado'
}

export type MetodoIdentificacao = 
  | 'CNPJ' 
  | 'Inscrição Estadual' 
  | 'Razão Social' 
  | 'Razão Social – conferir'
  | 'Correspondência ambígua por Razão Social';

export interface SituacaoVisualInfo {
  texto: string;
  tipo: 'warning' | 'danger' | 'info';
  cor: string;
}

export interface EditalMatchResult {
  id: string;
  consultaId?: string;
  clienteId?: string;
  cliente?: Cliente;
  clientesCandidatos?: Cliente[]; // Lista de clientes quando houver correspondência ambígua por Razão Social
  razaoSocial: string;
  razaoSocialPdf?: string;
  cnpj?: string;
  inscricaoEstadual?: string; // Normalized or empty
  inscricaoEstadualFormatada?: string; // Formatted or "Sem IE"
  tipoEdital: TipoEdital | string;
  numeroEdital: string;
  arquivo: string;
  pagina: number;
  trechoOriginal: string;
  dataProcessamento: string;
  encontradoPor: MetodoIdentificacao;
  similaridade?: number; // 0.0 - 1.0 (e.g. 0.98 = 98%)
  situacaoVisual: SituacaoVisualInfo;
}

export interface ConsultaEdital {
  id: string;
  data: string;
  nome_arquivo: string;
  numero_edital: string;
  tipo_documento: TipoEdital | string;
  quantidade_paginas: number;
  quantidade_ies: number;
  quantidade_clientes_encontrados: number;
  usuario: string;
  resultados: EditalMatchResult[];
  created_at: string;
}

export interface EditalProcessingStats {
  totalPdfs: number;
  totalPaginas: number;
  totalIes: number;
  clientesAtivos: number;
  clientesEncontrados: number;
}

export interface SpreadsheetColumnMapping {
  colunaPlanilha: string;
  campoDestino: keyof Cliente | 'ignorar';
}

export interface ImportValidationSummary {
  total: number;
  novos: number;
  existentesCnpj: number; // Existentes por CNPJ
  existentesIe: number;   // Existentes por Inscrição Estadual
  existentes: number;     // Total já existentes
  duplicidadesArquivo: number; // Duplicidades dentro da própria planilha
  duplicidadesDescricao: string[];
  erros: number;
  errosDescricao: string[];
}

// ==========================================
// CONFRONTO DOMÍNIO × SPED TYPES (CONTRATO v1)
// ==========================================

export type SituacaoSpedCode =
  | 'CONFERENTE'
  | 'VALOR_DIVERGENTE_CFOP'
  | 'TOTAL_NOTA_DIVERGENTE'
  | 'SOMENTE_DOMINIO'
  | 'SOMENTE_SPED'
  | 'CFOP_DIFERENTE_SPED'
  | 'CANCELADA_SEM_IMPACTO'
  | 'CANCELADA_COM_VALOR'
  | 'MULTIPLOS_CFOPS'
  | 'DUPLICIDADE_OU_AMBIGUIDADE'
  | 'DENEGADA'
  | 'INUTILIZADA';

export const SITUACAO_SPED_LABELS: Record<SituacaoSpedCode, string> = {
  CONFERENTE: 'Conferente',
  VALOR_DIVERGENTE_CFOP: 'Valor divergente no CFOP',
  TOTAL_NOTA_DIVERGENTE: 'Total da nota divergente',
  SOMENTE_DOMINIO: 'Somente no Domínio',
  SOMENTE_SPED: 'Somente no SPED',
  CFOP_DIFERENTE_SPED: 'CFOP diferente no SPED',
  CANCELADA_SEM_IMPACTO: 'Cancelada sem impacto',
  CANCELADA_COM_VALOR: 'Cancelada com valor no Domínio',
  MULTIPLOS_CFOPS: 'Nota com múltiplos CFOPs',
  DUPLICIDADE_OU_AMBIGUIDADE: 'Duplicidade ou associação ambígua',
  DENEGADA: 'Documento denegado',
  INUTILIZADA: 'Numeração inutilizada',
};

export const SPED_ALGORITMO_VERSAO = '1.0.0' as const;

export interface DominioSaidaNota {
  numeroNota: string;
  numeroNotaOriginal: string;
  serie: string;
  serieOriginal: string;
  dataDocumento: string | null; // YYYY-MM-DD
  clienteNome: string | null;
  cfop: string | null;
  chaveNfe: string | null;
  valorContabilCentavos: number;
  linhaDominio: number; // 1-based positive row index
}

export interface DominioParseWarning {
  linha: number;
  mensagem: string;
}

export interface DominioParseResult {
  notas: DominioSaidaNota[];
  empresaNome: string | null;
  empresaCnpj: string | null;
  competenciaInicio: string | null; // YYYY-MM-DD
  competenciaFim: string | null; // YYYY-MM-DD
  warnings: DominioParseWarning[];
  blockingErrors: string[];
  recoveredViaCfb: boolean;
}

export interface SpedC190Record {
  linha: number; // 1-based positive line number in SPED TXT
  cfop: string;
  vlOprCentavos: number;
  cstIcms: string | null;
}

export interface SpedC100Record {
  linha: number; // 1-based positive line number in SPED TXT
  indOper: string; // '1' for saída
  indEmit: string;
  codMod: string | null;
  codSit: string | null; // '00','01','02','03','04','05','06','07','08'
  serie: string;
  serieOriginal: string;
  numeroNota: string;
  numeroNotaOriginal: string;
  chaveNfe: string | null;
  dataDocumento: string | null; // YYYY-MM-DD
  vlDocCentavos: number | null;
  invalidVlDocRaw?: string;
  invalidVlOprDetails?: Array<{ linha: number; cfop: string; raw: string }>;
  c190List: SpedC190Record[];
}

export interface SpedRegistro0000 {
  empresaNome: string | null;
  empresaCnpj: string | null;
  competenciaInicio: string | null; // YYYY-MM-DD
  competenciaFim: string | null; // YYYY-MM-DD
  linha: number;
}

export interface SpedParseResult {
  registro0000: SpedRegistro0000 | null;
  c100Saidas: SpedC100Record[];
  encoding: 'utf-8' | 'windows-1252';
  warnings: string[];
}

export interface SpedResultadoPayload {
  numero_nota: string;
  serie: string;
  modelo: string | null;
  data_documento: string | null;
  cliente_nome: string | null;
  chave_nfe: string | null;
  valor_dominio_centavos: number | null;
  valor_c100_centavos: number | null;
  valor_c190_centavos: number | null;
  diferenca_centavos: number;
  situacao: SituacaoSpedCode;
  cod_sit_sped: string | null;
  linha_dominio: number | null;
  linha_c100: number | null;
  linhas_c190: number[];
  cfops_encontrados: string[];
}

export interface SpedResultadoViewItem extends SpedResultadoPayload {
  observacao?: string;
}

export interface SpedConsultaPayload {
  empresa_nome: string;
  empresa_cnpj: string | null;
  competencia_inicio: string;
  competencia_fim: string;
  cfop: string;
  arquivo_dominio_nome: string;
  arquivo_sped_nome: string;
  versao_algoritmo: string;
}

export interface SpedConfrontoSummary {
  quantidadeNotasDominio: number;
  quantidadeNotasSped: number;
  quantidadeDivergenciasFinanceiras: number;
  quantidadeRevisao: number;
  quantidadeCanceladasSemImpacto: number;
  totalDominioCentavos: number;
  totalC100Centavos: number;
  totalC190Centavos: number;
  diferencaCentavos: number;
  totalConferentes: number;
}

export interface SpedConfrontoExecutionResult {
  consulta: SpedConsultaPayload;
  resultados: SpedResultadoViewItem[];
  summary: SpedConfrontoSummary;
  alerts: string[];
  hasBlockingAmbiguity: boolean;
  blockingReasons: string[];
}

export interface ConsultaSpedHeader {
  id: string;
  execucao_id: string;
  criado_em: string;
  criado_por: string | null;
  responsavel_nome: string | null;
  empresa_nome: string;
  empresa_cnpj: string | null;
  competencia_inicio: string;
  competencia_fim: string;
  cfop: string;
  arquivo_dominio_nome: string;
  arquivo_sped_nome: string;
  versao_algoritmo: string;
  quantidade_notas_dominio: number;
  quantidade_notas_sped: number;
  quantidade_divergencias_financeiras: number;
  quantidade_revisao: number;
  quantidade_canceladas_sem_impacto: number;
  total_dominio_centavos: number;
  total_c100_centavos: number;
  total_c190_centavos: number;
  diferenca_centavos: number;
}

export interface ResultadoSpedRow extends SpedResultadoPayload {
  id?: string;
  consulta_id?: string;
  ordem?: number;
}

export interface SpedHistoryFilters {
  empresaOuCnpj?: string;
  competencia?: string; // YYYY-MM or YYYY-MM-DD
  cfop?: string;
  divergencia?: 'todas' | 'com' | 'sem';
}

