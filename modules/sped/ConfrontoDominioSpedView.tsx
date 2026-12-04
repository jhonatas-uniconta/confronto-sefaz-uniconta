import React, { useState, useRef } from 'react';
import {
  FileSpreadsheet,
  FileText,
  Play,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  ConsultaSpedHeader,
  SpedConfrontoExecutionResult,
  SpedConfrontoSummary,
  SpedConsultaPayload,
  SpedResultadoPayload,
} from '../../types';
import {
  normalizeCfop,
  parseDominioSaidasWorkbook,
} from '../../services/dominioParserService';
import { parseSpedTxt } from '../../services/spedParserService';
import {
  confrontarDominioSped,
  formatIsoDateBr,
  isDocumentoSemValorCfopNaoIdentificado,
  isRevisionItem,
} from '../../services/dominioSpedConfrontoService';
import {
  sanitizeResultadosPayload,
  saveConfrontoSpedRpc,
} from '../../services/spedHistoryService';
import { formatCNPJ } from '../../utils';
import { Button, FileUpload } from '../../components/ui';
import { SpedResultsTable } from './SpedResultsTable';

type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed' | 'blocked';

interface FrozenSavePayload {
  execucaoId: string;
  consulta: SpedConsultaPayload;
  resultados: SpedResultadoPayload[];
  expectedSummary: SpedConfrontoSummary;
}

export const ConfrontoDominioSpedView: React.FC = () => {
  const [dominioFile, setDominioFile] = useState<File | null>(null);
  const [spedFile, setSpedFile] = useState<File | null>(null);
  const [cfopInput, setCfopInput] = useState<string>('6105');

  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [processError, setProcessError] = useState<string | null>(null);
  const [executionResult, setExecutionResult] =
    useState<SpedConfrontoExecutionResult | null>(null);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [persistedHeader, setPersistedHeader] = useState<ConsultaSpedHeader | null>(null);
  const [discrepancyFields, setDiscrepancyFields] = useState<string[]>([]);

  const frozenPayloadRef = useRef<FrozenSavePayload | null>(null);
  const activeRunTokenRef = useRef<number>(0);

  const clearPreviousResults = () => {
    activeRunTokenRef.current += 1;
    setExecutionResult(null);
    setProcessError(null);
    setSaveStatus('idle');
    setSaveError(null);
    setPersistedHeader(null);
    setDiscrepancyFields([]);
    frozenPayloadRef.current = null;
  };

  const handleSelectDominio = (files: File[]) => {
    if (!files || files.length === 0) return;
    setDominioFile(files[0]);
    clearPreviousResults();
  };

  const handleSelectSped = (files: File[]) => {
    if (!files || files.length === 0) return;
    setSpedFile(files[0]);
    clearPreviousResults();
  };

  const handleCfopChange = (value: string) => {
    const cleaned = value.replace(/[^0-9.\-]/g, '').slice(0, 6);
    setCfopInput(cleaned);
    if (executionResult) {
      clearPreviousResults();
    }
  };

  const executeRpcSave = async (payload: FrozenSavePayload, runToken: number) => {
    setSaveStatus('saving');
    setSaveError(null);

    const response = await saveConfrontoSpedRpc({
      execucaoId: payload.execucaoId,
      consulta: payload.consulta,
      resultados: payload.resultados,
      expectedSummary: payload.expectedSummary,
    });

    if (activeRunTokenRef.current !== runToken) return;

    if (response.success) {
      if (response.header) {
        setPersistedHeader(response.header);
      }
      if (response.discrepancyFields && response.discrepancyFields.length > 0) {
        setDiscrepancyFields(response.discrepancyFields);
      }
      setSaveStatus('saved');
    } else {
      setSaveStatus('failed');
      setSaveError(response.error || 'Falha ao salvar histórico.');
    }
  };

  const handleConfrontar = async () => {
    if (!dominioFile || !spedFile) {
      setProcessError(
        'Selecione o relatório Domínio (.xls/.xlsx) e o arquivo SPED (.txt) antes de confrontar.'
      );
      return;
    }

    const normalizedCfop = normalizeCfop(cfopInput);
    if (!normalizedCfop) {
      setProcessError('Informe um CFOP válido com 4 dígitos (ex.: 6105).');
      return;
    }

    const runToken = ++activeRunTokenRef.current;
    setIsProcessing(true);
    setProcessError(null);
    setExecutionResult(null);
    setSaveStatus('idle');
    setSaveError(null);
    setPersistedHeader(null);
    setDiscrepancyFields([]);
    frozenPayloadRef.current = null;

    try {
      const [domBuffer, spedBuffer] = await Promise.all([
        dominioFile.arrayBuffer(),
        spedFile.arrayBuffer(),
      ]);

      const dominioParsed = parseDominioSaidasWorkbook(domBuffer, dominioFile.name);
      const spedParsed = parseSpedTxt(spedBuffer);

      const result = confrontarDominioSped({
        dominio: dominioParsed,
        sped: spedParsed,
        cfop: normalizedCfop,
        arquivoDominioNome: dominioFile.name,
        arquivoSpedNome: spedFile.name,
      });

      if (activeRunTokenRef.current !== runToken) return;

      setExecutionResult(result);
      setIsProcessing(false);

      if (result.hasBlockingAmbiguity) {
        setSaveStatus('blocked');
        return;
      }

      const frozen: FrozenSavePayload = {
        execucaoId: crypto.randomUUID(),
        consulta: result.consulta,
        resultados: sanitizeResultadosPayload(result.resultados),
        expectedSummary: result.summary,
      };
      frozenPayloadRef.current = frozen;
      await executeRpcSave(frozen, runToken);
    } catch (err: any) {
      if (activeRunTokenRef.current !== runToken) return;
      setIsProcessing(false);
      setProcessError(
        err?.message || 'Não foi possível processar os arquivos selecionados.'
      );
    }
  };

  const handleRetrySave = async () => {
    const frozen = frozenPayloadRef.current;
    if (!frozen || saveStatus === 'saving') return;
    await executeRpcSave(frozen, activeRunTokenRef.current);
  };

  // Quando consultas_sped é lido de volta, usar os totais consolidados do banco
  const activeSummary: SpedConfrontoSummary | null = executionResult
    ? persistedHeader
      ? {
          quantidadeNotasDominio: persistedHeader.quantidade_notas_dominio,
          quantidadeNotasSped: persistedHeader.quantidade_notas_sped,
          quantidadeDivergenciasFinanceiras:
            persistedHeader.quantidade_divergencias_financeiras,
          quantidadeRevisao: persistedHeader.quantidade_revisao,
          quantidadeCanceladasSemImpacto:
            persistedHeader.quantidade_canceladas_sem_impacto,
          totalDominioCentavos: persistedHeader.total_dominio_centavos,
          totalC100Centavos: persistedHeader.total_c100_centavos,
          totalC190Centavos: persistedHeader.total_c190_centavos,
          diferencaCentavos: persistedHeader.diferenca_centavos,
          totalConferentes: executionResult.summary.totalConferentes,
        }
      : executionResult.summary
    : null;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Cabeçalho do Módulo */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-[#780000]/10 text-[#780000]">
              <FileSpreadsheet size={20} />
            </span>
            <div>
              <h1 className="text-xl font-bold text-slate-900">
                Confronto Domínio × SPED
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Auditoria de notas fiscais de saída entre o relatório Acompanhamento de Saídas (Domínio) e o SPED EFD ICMS/IPI (C100/C190).
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 px-3 py-2 rounded-lg shrink-0">
          <ShieldCheck size={15} className="text-[#780000] shrink-0" />
          <span>Arquivos processados no navegador. Resultados salvos no histórico da equipe.</span>
        </div>
      </div>

      {/* Formulário de Entrada */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-5">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl border border-slate-200 p-4 bg-slate-50/50">
            <div className="flex items-center gap-2 mb-3">
              <FileSpreadsheet size={18} className="text-[#780000]" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  1. Relatório Domínio (Saídas)
                </h2>
                <p className="text-xs text-slate-500">
                  Planilha &ldquo;Acompanhamento de Saídas&rdquo; em formato .xls ou .xlsx
                </p>
              </div>
            </div>
            <FileUpload
              label="Arquivo Domínio"
              accept=".xls,.xlsx"
              onFileSelect={handleSelectDominio}
              fileName={dominioFile?.name}
              disabled={isProcessing}
            />
          </div>

          <div className="rounded-xl border border-slate-200 p-4 bg-slate-50/50">
            <div className="flex items-center gap-2 mb-3">
              <FileText size={18} className="text-[#780000]" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  2. Arquivo SPED EFD ICMS/IPI
                </h2>
                <p className="text-xs text-slate-500">
                  Arquivo fiscal .txt contendo registros 0000, C100 e C190
                </p>
              </div>
            </div>
            <FileUpload
              label="Arquivo SPED (.txt)"
              accept=".txt"
              onFileSelect={handleSelectSped}
              fileName={spedFile?.name}
              disabled={isProcessing}
            />
          </div>
        </div>

        <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="w-full sm:w-56">
            <label
              htmlFor="cfop-input"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              CFOP de confronto
            </label>
            <input
              id="cfop-input"
              type="text"
              value={cfopInput}
              onChange={(e) => handleCfopChange(e.target.value)}
              placeholder="6105"
              disabled={isProcessing}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#780000]/30 focus:border-[#780000]"
            />
          </div>

          <div className="flex items-center gap-3">
            <Button
              type="button"
              onClick={handleConfrontar}
              disabled={isProcessing || !dominioFile || !spedFile}
              className="bg-[#780000] hover:bg-[#5f0000] active:bg-[#490000] text-white px-5 py-2.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              {isProcessing ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  Processando arquivos...
                </>
              ) : (
                <>
                  <Play size={16} />
                  Confrontar arquivos
                </>
              )}
            </Button>
          </div>
        </div>

        {processError && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 flex items-start gap-3 text-xs text-red-800">
            <XCircle size={17} className="text-red-600 shrink-0 mt-0.5" />
            <div>
              <strong className="block font-semibold">Erro na leitura dos arquivos</strong>
              <p className="mt-0.5">{processError}</p>
            </div>
          </div>
        )}
      </div>

      {/* Resultados do Confronto */}
      {executionResult && activeSummary && (
        <div className="space-y-4">
          {/* Barra de Identificação + Estado de Salvamento */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900">
                <span>{executionResult.consulta.empresa_nome}</span>
                {executionResult.consulta.empresa_cnpj && (
                  <>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="font-mono text-xs font-medium text-slate-600 tabular-nums">
                      CNPJ {formatCNPJ(executionResult.consulta.empresa_cnpj)}
                    </span>
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span>
                  Competência:{' '}
                  <strong className="text-slate-700 font-mono tabular-nums">
                    {formatIsoDateBr(executionResult.consulta.competencia_inicio)} a{' '}
                    {formatIsoDateBr(executionResult.consulta.competencia_fim)}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  CFOP:{' '}
                  <strong className="text-slate-700 font-mono tabular-nums">
                    {executionResult.consulta.cfop}
                  </strong>
                </span>
              </div>
            </div>

            {/* Indicador discreto de salvamento */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {saveStatus === 'saving' && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 bg-slate-100 border border-slate-200 px-3 py-1.5 rounded-lg">
                  <Loader2 size={14} className="animate-spin text-[#780000]" />
                  Salvando histórico
                </span>
              )}

              {saveStatus === 'saved' && (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-lg">
                  <CheckCircle2 size={14} className="text-emerald-600" />
                  Histórico salvo
                </span>
              )}

              {saveStatus === 'failed' && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-800 bg-red-50 border border-red-200 px-3 py-1.5 rounded-lg">
                    <AlertTriangle size={14} className="text-red-600" />
                    Falha ao salvar
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleRetrySave}
                    className="border-[#780000] text-[#780000] hover:bg-[#780000]/5 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <RefreshCw size={13} />
                    Tentar salvar novamente
                  </Button>
                </div>
              )}

              {saveStatus === 'blocked' && (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-lg">
                  <AlertTriangle size={14} className="text-amber-600" />
                  Salvamento bloqueado
                </span>
              )}
            </div>
          </div>

          {/* Erro de salvamento mantendo resultados em memória */}
          {saveStatus === 'failed' && saveError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800 flex items-start gap-2.5">
              <AlertTriangle size={16} className="text-red-600 shrink-0 mt-0.5" />
              <div>
                <strong className="font-semibold">Não foi possível gravar no histórico:</strong>{' '}
                {saveError} Os resultados do confronto permanecem preservados na tela.
              </div>
            </div>
          )}

          {/* Discrepância entre resumo local e cabeçalho retornado */}
          {discrepancyFields.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 flex items-start gap-2.5">
              <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
              <div>
                <strong className="font-semibold">
                  Divergência detectada na releitura do cabeçalho salvo:
                </strong>{' '}
                os campos consolidados no banco diferiram do cálculo local em:{' '}
                <span className="font-mono">{discrepancyFields.join(', ')}</span>. Os totais exibidos refletem o cabeçalho persistido.
              </div>
            </div>
          )}

          {/* Bloqueio por ambiguidade ou duplicidade */}
          {executionResult.hasBlockingAmbiguity && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-amber-900">
                <AlertTriangle size={16} className="text-amber-700 shrink-0" />
                <span>
                  Salvamento bloqueado para evitar gravação de valores não confiáveis
                </span>
              </div>
              <ul className="list-disc pl-5 space-y-1">
                {executionResult.blockingReasons.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Alertas de CNPJ / Competência / Leitura */}
          {executionResult.alerts.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-900 space-y-1">
              {executionResult.alerts.map((alertMsg, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                  <span>{alertMsg}</span>
                </div>
              ))}
            </div>
          )}

          {/* Tabela e Resumo de Resultados */}
          <SpedResultsTable
            resultados={executionResult.resultados}
            summary={activeSummary}
            cfop={executionResult.consulta.cfop}
            empresaNome={executionResult.consulta.empresa_nome}
            csvFileName={`confronto_dominio_sped_${executionResult.consulta.cfop}_${executionResult.consulta.competencia_inicio}.csv`}
            defaultFilter={
              executionResult.resultados.some(
                (r) => isRevisionItem(r) && !isDocumentoSemValorCfopNaoIdentificado(r)
              )
                ? 'revisao'
                : 'todas'
            }
          />
        </div>
      )}
    </div>
  );
};
