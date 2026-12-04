import React, { useState, useEffect, useCallback } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Eye,
  Filter,
  Loader2,
  RefreshCw,
  Search,
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
} from 'lucide-react';
import {
  ConsultaSpedHeader,
  ResultadoSpedRow,
  SpedConfrontoSummary,
  SpedHistoryFilters,
} from '../../types';
import {
  getConsultaSpedDetalhe,
  listConsultasSped,
} from '../../services/spedHistoryService';
import {
  formatCentsBr,
  formatIsoDateBr,
  formatTimestampSaoPaulo,
  isDocumentoSemValorCfopNaoIdentificado,
  isRevisionItem,
} from '../../services/dominioSpedConfrontoService';
import { formatCNPJ } from '../../utils';
import { Button } from '../../components/ui';
import { SpedResultsTable } from '../sped/SpedResultsTable';

export const HistoricoSpedTab: React.FC = () => {
  const [items, setItems] = useState<ConsultaSpedHeader[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const pageSize = 20;

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [listError, setListError] = useState<string | null>(null);

  // Filtros controlados e aplicados
  const [empresaInput, setEmpresaInput] = useState<string>('');
  const [competenciaInput, setCompetenciaInput] = useState<string>('');
  const [cfopInput, setCfopInput] = useState<string>('');
  const [divergenciaInput, setDivergenciaInput] = useState<'todas' | 'com' | 'sem'>('todas');
  const [appliedFilters, setAppliedFilters] = useState<SpedHistoryFilters>({
    divergencia: 'todas',
  });

  // Reabertura em modo somente leitura
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [openedDetail, setOpenedDetail] = useState<{
    header: ConsultaSpedHeader;
    resultados: ResultadoSpedRow[];
  } | null>(null);

  const fetchList = useCallback(async () => {
    setIsLoading(true);
    setListError(null);
    const res = await listConsultasSped({
      page,
      pageSize,
      filters: appliedFilters,
    });
    setItems(res.items);
    setTotalCount(res.totalCount);
    if (res.error) {
      setListError(res.error);
    }
    setIsLoading(false);
  }, [page, pageSize, appliedFilters]);

  useEffect(() => {
    fetchList();
  }, [fetchList]);

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedFilters({
      empresaOuCnpj: empresaInput.trim() || undefined,
      competencia: competenciaInput.trim() || undefined,
      cfop: cfopInput.trim() || undefined,
      divergencia: divergenciaInput,
    });
  };

  const handleClearFilters = () => {
    setEmpresaInput('');
    setCompetenciaInput('');
    setCfopInput('');
    setDivergenciaInput('todas');
    setPage(1);
    setAppliedFilters({ divergencia: 'todas' });
  };

  const handleOpenConfronto = async (consultaId: string) => {
    setLoadingDetailId(consultaId);
    setDetailError(null);
    const res = await getConsultaSpedDetalhe({ consultaId });
    setLoadingDetailId(null);

    if (res.error || !res.header) {
      setDetailError(res.error || 'Não foi possível carregar o detalhe deste confronto.');
      return;
    }

    setOpenedDetail({
      header: res.header,
      resultados: res.resultados,
    });
  };

  // Visualização somente leitura de um confronto reaberto
  if (openedDetail) {
    const { header, resultados } = openedDetail;
    const totalConferentes = resultados.filter((r) => r.situacao === 'CONFERENTE').length;
    const savedSummary: SpedConfrontoSummary = {
      quantidadeNotasDominio: header.quantidade_notas_dominio,
      quantidadeNotasSped: header.quantidade_notas_sped,
      quantidadeDivergenciasFinanceiras: header.quantidade_divergencias_financeiras,
      quantidadeRevisao: header.quantidade_revisao,
      quantidadeCanceladasSemImpacto: header.quantidade_canceladas_sem_impacto,
      totalDominioCentavos: header.total_dominio_centavos,
      totalC100Centavos: header.total_c100_centavos,
      totalC190Centavos: header.total_c190_centavos,
      diferencaCentavos: header.diferenca_centavos,
      totalConferentes,
    };

    return (
      <div className="space-y-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setOpenedDetail(null)}
                className="cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArrowLeft size={14} />
                Voltar para listagem
              </Button>
              <span className="text-sm font-bold text-slate-900">{header.empresa_nome}</span>
              {header.empresa_cnpj && (
                <span className="text-xs font-mono text-slate-600 tabular-nums">
                  · CNPJ {formatCNPJ(header.empresa_cnpj)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>
                Competência:{' '}
                <strong className="text-slate-700 font-mono tabular-nums">
                  {formatIsoDateBr(header.competencia_inicio)} a{' '}
                  {formatIsoDateBr(header.competencia_fim)}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                CFOP:{' '}
                <strong className="text-slate-700 font-mono tabular-nums">{header.cfop}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Salvo em{' '}
                <strong className="text-slate-700 font-mono tabular-nums">
                  {formatTimestampSaoPaulo(header.criado_em)}
                </strong>
              </span>
              {header.responsavel_nome && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Responsável: <strong className="text-slate-700">{header.responsavel_nome}</strong>
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="text-xs text-slate-500 flex flex-col sm:items-end shrink-0">
            <span className="truncate max-w-xs" title={header.arquivo_dominio_nome}>
              Domínio: <strong className="text-slate-700">{header.arquivo_dominio_nome}</strong>
            </span>
            <span className="truncate max-w-xs" title={header.arquivo_sped_nome}>
              SPED: <strong className="text-slate-700">{header.arquivo_sped_nome}</strong>
            </span>
          </div>
        </div>

        <SpedResultsTable
          resultados={resultados}
          summary={savedSummary}
          cfop={header.cfop}
          empresaNome={header.empresa_nome}
          csvFileName={`historico_sped_${header.cfop}_${header.competencia_inicio}.csv`}
          defaultFilter={
            resultados.some(
              (r) => isRevisionItem(r) && !isDocumentoSemValorCfopNaoIdentificado(r)
            )
              ? 'revisao'
              : 'todas'
          }
        />
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return (
    <div className="space-y-4">
      {/* Barra de Filtros */}
      <form
        onSubmit={handleApplyFilters}
        className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Empresa ou CNPJ
            </label>
            <div className="relative">
              <Search size={14} className="absolute left-3 top-2.5 text-slate-400" />
              <input
                type="text"
                value={empresaInput}
                onChange={(e) => setEmpresaInput(e.target.value)}
                placeholder="Razão social ou CNPJ..."
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#780000]/30 focus:border-[#780000]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Competência (Mês/Ano)
            </label>
            <input
              type="month"
              value={competenciaInput}
              onChange={(e) => setCompetenciaInput(e.target.value)}
              className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#780000]/30 focus:border-[#780000]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">CFOP</label>
            <input
              type="text"
              value={cfopInput}
              onChange={(e) => setCfopInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="Ex.: 6105"
              className="w-full px-3 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#780000]/30 focus:border-[#780000]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Divergência financeira
            </label>
            <select
              value={divergenciaInput}
              onChange={(e) =>
                setDivergenciaInput(e.target.value as 'todas' | 'com' | 'sem')
              }
              className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#780000]/30 focus:border-[#780000]"
            >
              <option value="todas">Todas</option>
              <option value="com">Com divergência financeira</option>
              <option value="sem">Sem divergência financeira</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-xs text-slate-500 tabular-nums">
            {totalCount} confronto(s) registrado(s) no histórico
          </span>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleClearFilters}
              className="cursor-pointer whitespace-nowrap shrink-0"
            >
              Limpar filtros
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={fetchList}
              disabled={isLoading}
              className="cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} />
              Atualizar
            </Button>
            <Button
              type="submit"
              size="sm"
              className="bg-[#780000] hover:bg-[#5f0000] text-white cursor-pointer whitespace-nowrap shrink-0"
            >
              <Filter size={13} />
              Filtrar
            </Button>
          </div>
        </div>
      </form>

      {(listError || detailError) && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800 flex items-center gap-2">
          <AlertCircle size={15} className="text-red-600 shrink-0" />
          <span>{detailError || listError}</span>
        </div>
      )}

      {/* Tabela de Listagem */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200 select-none">
              <tr>
                <th className="px-4 py-3 whitespace-nowrap">Data e Hora (BRT)</th>
                <th className="px-4 py-3 min-w-[200px]">Empresa / CNPJ</th>
                <th className="px-4 py-3 whitespace-nowrap">Competência</th>
                <th className="px-4 py-3 text-center whitespace-nowrap">CFOP</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Total Domínio</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Total C190</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Diferença</th>
                <th className="px-4 py-3 whitespace-nowrap">Situação</th>
                <th className="px-4 py-3 whitespace-nowrap">Responsável</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isLoading ? (
                <tr>
                  <td colSpan={10} className="px-6 py-12 text-center text-slate-500">
                    <div className="flex flex-col items-center gap-2">
                      <Loader2 size={22} className="animate-spin text-[#780000]" />
                      <span>Carregando histórico Domínio × SPED...</span>
                    </div>
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-6 py-12 text-center text-slate-500">
                    <div className="flex flex-col items-center gap-2">
                      <FileSpreadsheet size={24} className="text-slate-300" />
                      <span>Nenhum confronto Domínio × SPED encontrado para os filtros informados.</span>
                    </div>
                  </td>
                </tr>
              ) : (
                items.map((item) => {
                  const hasFinDiv = item.quantidade_divergencias_financeiras > 0;
                  const hasPendingReview = item.quantidade_revisao > 0;

                  return (
                    <tr key={item.id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                        {formatTimestampSaoPaulo(item.criado_em)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900 max-w-[260px] truncate" title={item.empresa_nome}>
                          {item.empresa_nome}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                          {item.empresa_cnpj ? formatCNPJ(item.empresa_cnpj) : 'CNPJ não informado'}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                        {formatIsoDateBr(item.competencia_inicio)} a{' '}
                        {formatIsoDateBr(item.competencia_fim)}
                      </td>
                      <td className="px-4 py-3 text-center font-mono font-semibold text-slate-800 tabular-nums">
                        {item.cfop}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                        {formatCentsBr(item.total_dominio_centavos)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                        {formatCentsBr(item.total_c190_centavos)}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums font-bold whitespace-nowrap ${
                          item.diferenca_centavos !== 0
                            ? 'text-[#780000]'
                            : 'text-slate-600 font-normal'
                        }`}
                      >
                        {formatCentsBr(item.diferenca_centavos)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {hasFinDiv ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded border text-[11px] font-semibold bg-red-50 text-red-800 border-red-200 tabular-nums">
                            <AlertCircle size={12} />
                            {item.quantidade_divergencias_financeiras} divergência(s)
                          </span>
                        ) : hasPendingReview ? (
                          <span
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded border text-[11px] font-semibold bg-amber-50 text-amber-800 border-amber-200 tabular-nums"
                            title={`${item.quantidade_revisao} item(ns) para revisão sem divergência financeira`}
                          >
                            Sem divergência financeira ({item.quantidade_revisao} revisão)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded border text-[11px] font-semibold bg-emerald-50 text-emerald-800 border-emerald-200">
                            <CheckCircle2 size={12} />
                            Sem pendências
                          </span>
                        )}
                      </td>
                      <td
                        className="px-4 py-3 text-slate-600 max-w-[140px] truncate"
                        title={item.responsavel_nome || undefined}
                      >
                        {item.responsavel_nome || '-'}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => handleOpenConfronto(item.id)}
                          disabled={loadingDetailId === item.id}
                          className="border-slate-300 hover:border-[#780000] hover:text-[#780000] cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {loadingDetailId === item.id ? (
                            <Loader2 size={13} className="animate-spin text-[#780000]" />
                          ) : (
                            <Eye size={13} />
                          )}
                          Ver confronto
                        </Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Paginação da Listagem */}
        {totalCount > 0 && (
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
            <span className="tabular-nums">
              Página <strong>{page}</strong> de <strong>{totalPages}</strong> ·{' '}
              <strong>{totalCount}</strong> registro(s)
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || isLoading}
                className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer flex items-center gap-1"
              >
                <ChevronLeft size={14} />
                Anterior
              </button>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages || isLoading}
                className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer flex items-center gap-1"
              >
                Próxima
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
