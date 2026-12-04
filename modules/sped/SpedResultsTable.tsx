import React, { useMemo, useState, useEffect } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Search,
  AlertTriangle,
  CheckCircle2,
  Info,
} from 'lucide-react';
import {
  SITUACAO_SPED_LABELS,
  SituacaoSpedCode,
  SpedConfrontoSummary,
  SpedResultadoViewItem,
} from '../../types';
import {
  downloadConfrontoSpedCsv,
  formatCentsBr,
  formatIsoDateBr,
  isDocumentoSemValorCfopNaoIdentificado,
  isFinancialDivergenceItem,
  isRevisionItem,
} from '../../services/dominioSpedConfrontoService';
import { Button } from '../../components/ui';

export type SpedResultFilterMode =
  | 'revisao'
  | 'financeiras'
  | 'todas'
  | 'conferentes'
  | 'observacoes'
  | 'canceladas';

interface SpedResultsTableProps {
  resultados: SpedResultadoViewItem[];
  summary: SpedConfrontoSummary;
  cfop: string;
  empresaNome: string;
  csvFileName: string;
  defaultFilter?: SpedResultFilterMode;
}

function getSituacaoStyle(situacao: SituacaoSpedCode): string {
  switch (situacao) {
    case 'CONFERENTE':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'CANCELADA_SEM_IMPACTO':
      return 'bg-slate-100 text-slate-700 border-slate-200';
    case 'MULTIPLOS_CFOPS':
      return 'bg-sky-50 text-sky-800 border-sky-200';
    case 'VALOR_DIVERGENTE_CFOP':
    case 'TOTAL_NOTA_DIVERGENTE':
    case 'CANCELADA_COM_VALOR':
    case 'DUPLICIDADE_OU_AMBIGUIDADE':
      return 'bg-red-50 text-red-800 border-red-200';
    case 'SOMENTE_DOMINIO':
    case 'SOMENTE_SPED':
    case 'CFOP_DIFERENTE_SPED':
    case 'DENEGADA':
    case 'INUTILIZADA':
    default:
      return 'bg-amber-50 text-amber-800 border-amber-200';
  }
}

export const SpedResultsTable: React.FC<SpedResultsTableProps> = ({
  resultados,
  summary,
  cfop,
  empresaNome,
  csvFileName,
  defaultFilter = 'revisao',
}) => {
  const [filterMode, setFilterMode] = useState<SpedResultFilterMode>(defaultFilter);
  const [searchText, setSearchText] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 50;

  useEffect(() => {
    setFilterMode(defaultFilter);
    setCurrentPage(1);
  }, [defaultFilter, resultados]);

  useEffect(() => {
    setCurrentPage(1);
  }, [filterMode, searchText]);

  const counts = useMemo(() => {
    let revisao = 0;
    let financeiras = 0;
    let conferentes = 0;
    let observacoes = 0;
    let canceladas = 0;
    for (const r of resultados) {
      const isDocSemValor = isDocumentoSemValorCfopNaoIdentificado(r);
      if (isDocSemValor) {
        observacoes++;
      } else if (isRevisionItem(r)) {
        revisao++;
      }
      if (isFinancialDivergenceItem(r)) financeiras++;
      if (r.situacao === 'CONFERENTE') conferentes++;
      if (
        !isDocSemValor &&
        (r.situacao === 'CANCELADA_SEM_IMPACTO' ||
          r.situacao === 'CANCELADA_COM_VALOR' ||
          r.situacao === 'DENEGADA' ||
          r.situacao === 'INUTILIZADA')
      ) {
        canceladas++;
      }
    }
    return {
      todas: resultados.length,
      revisao,
      financeiras,
      conferentes,
      observacoes,
      canceladas,
    };
  }, [resultados]);

  const filteredRows = useMemo(() => {
    const term = searchText.trim().toLowerCase();
    return resultados.filter((r) => {
      const isDocSemValor = isDocumentoSemValorCfopNaoIdentificado(r);
      if (filterMode === 'revisao' && (!isRevisionItem(r) || isDocSemValor)) return false;
      if (filterMode === 'financeiras' && !isFinancialDivergenceItem(r)) return false;
      if (filterMode === 'conferentes' && r.situacao !== 'CONFERENTE') return false;
      if (filterMode === 'observacoes' && !isDocSemValor) return false;
      if (
        filterMode === 'canceladas' &&
        (isDocSemValor ||
          (r.situacao !== 'CANCELADA_SEM_IMPACTO' &&
            r.situacao !== 'CANCELADA_COM_VALOR' &&
            r.situacao !== 'DENEGADA' &&
            r.situacao !== 'INUTILIZADA'))
      ) {
        return false;
      }

      if (!term) return true;
      const label = (SITUACAO_SPED_LABELS[r.situacao] || r.situacao).toLowerCase();
      const docSemValorTerm = isDocSemValor
        ? 'documento sem valor - cfop não identificado cfop nao identificado'
        : '';
      return (
        r.numero_nota.toLowerCase().includes(term) ||
        r.serie.toLowerCase().includes(term) ||
        (r.cliente_nome && r.cliente_nome.toLowerCase().includes(term)) ||
        (r.chave_nfe && r.chave_nfe.toLowerCase().includes(term)) ||
        (r.cod_sit_sped && r.cod_sit_sped.toLowerCase().includes(term)) ||
        label.includes(term) ||
        docSemValorTerm.includes(term)
      );
    });
  }, [resultados, filterMode, searchText]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / itemsPerPage));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (safePage - 1) * itemsPerPage;
    return filteredRows.slice(start, start + itemsPerPage);
  }, [filteredRows, safePage]);

  const startIdx = filteredRows.length === 0 ? 0 : (safePage - 1) * itemsPerPage + 1;
  const endIdx = Math.min(safePage * itemsPerPage, filteredRows.length);

  return (
    <div className="space-y-5">
      {/* Resumo consolidado */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-xs font-medium text-slate-500 block">
            Total Domínio ({summary.quantidadeNotasDominio} notas com valor)
          </span>
          <span className="mt-1 text-xl font-bold text-slate-900 tabular-nums font-mono block">
            {formatCentsBr(summary.totalDominioCentavos)}
          </span>
          <span className="mt-1 text-[11px] text-slate-500 block">
            CFOP {cfop} no relatório de saídas
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-xs font-medium text-slate-500 block">
            Total SPED C100 (Doc. completos)
          </span>
          <span className="mt-1 text-xl font-bold text-slate-900 tabular-nums font-mono block">
            {formatCentsBr(summary.totalC100Centavos)}
          </span>
          <span className="mt-1 text-[11px] text-slate-500 block">
            Inclui toda a nota quando há vários CFOPs
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-xs font-medium text-slate-500 block">
            Total SPED C190 ({summary.quantidadeNotasSped} notas com C190)
          </span>
          <span className="mt-1 text-xl font-bold text-slate-900 tabular-nums font-mono block">
            {formatCentsBr(summary.totalC190Centavos)}
          </span>
          <span className="mt-1 text-[11px] text-slate-500 block">
            Soma exata do CFOP {cfop} no C190
          </span>
        </div>

        <div
          className={`rounded-xl border p-4 ${
            summary.quantidadeDivergenciasFinanceiras > 0 || summary.diferencaCentavos !== 0
              ? 'bg-red-50/70 border-red-200'
              : 'bg-emerald-50/60 border-emerald-200'
          }`}
        >
          <span className="text-xs font-medium text-slate-600 block">
            Diferença (Domínio − C190)
          </span>
          <span
            className={`mt-1 text-xl font-bold tabular-nums font-mono block ${
              summary.diferencaCentavos !== 0 ? 'text-[#780000]' : 'text-emerald-700'
            }`}
          >
            {formatCentsBr(summary.diferencaCentavos)}
          </span>
          <span className="mt-1 text-[11px] text-slate-600 block tabular-nums">
            {summary.quantidadeDivergenciasFinanceiras} divergência(s) financeira(s) ·{' '}
            {counts.observacoes} obs. documental(is) sem valor
          </span>
        </div>
      </div>

      {/* Nota explicativa sobre C100 x C190, filtro CFOP e observações documentais */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs text-slate-600">
        <div className="flex items-start gap-2">
          <Info size={15} className="text-[#780000] shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <span className="block">
              Em notas com múltiplos CFOPs, o registro <strong className="text-slate-800">C100</strong>{' '}
              reflete o valor total do documento fiscal, enquanto o confronto do CFOP{' '}
              <strong className="text-slate-800">{cfop}</strong> compara o Domínio contra o{' '}
              <strong className="text-slate-800">C190</strong> correspondente.
            </span>
            <span className="block text-[11px] text-slate-500">
              O CFOP <strong className="text-slate-700">{cfop}</strong> no cabeçalho indica o{' '}
              <strong className="text-slate-700">filtro da consulta</strong>, não uma atribuição fiscal
              individual. Documentos sem valor e sem C190 no SPED ficam separados como observação
              documental (CFOP não identificado) e não entram nos totais monetários nem como notas faltantes.
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0 tabular-nums text-slate-700 font-medium">
          <span className="inline-flex items-center gap-1">
            <CheckCircle2 size={13} className="text-emerald-600" />
            Conferentes: {summary.totalConferentes}
          </span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1">
            <AlertTriangle size={13} className="text-amber-600" />
            Em revisão: {counts.revisao}
          </span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1 text-slate-600">
            Obs. documentais: {counts.observacoes}
          </span>
        </div>
      </div>

      {/* Barra de filtros, busca e exportação CSV */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1 rounded-lg">
            <button
              type="button"
              onClick={() => setFilterMode('revisao')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === 'revisao'
                  ? 'bg-[#780000] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Divergências e Revisão ({counts.revisao})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('financeiras')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === 'financeiras'
                  ? 'bg-[#780000] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Financeiras ({counts.financeiras})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('todas')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === 'todas'
                  ? 'bg-[#780000] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Todas as Notas ({counts.todas})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('conferentes')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === 'conferentes'
                  ? 'bg-[#780000] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Conferentes ({counts.conferentes})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('observacoes')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === 'observacoes'
                  ? 'bg-[#780000] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Obs. Documentais ({counts.observacoes})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('canceladas')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === 'canceladas'
                  ? 'bg-[#780000] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Canceladas c/ Valor ({counts.canceladas})
            </button>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search size={14} className="absolute left-3 top-2.5 text-slate-400" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Buscar nota, série, cliente..."
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#780000]/30 focus:border-[#780000]"
              />
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => downloadConfrontoSpedCsv(resultados, csvFileName, cfop)}
              disabled={resultados.length === 0}
              title={`Exportar todas as ${resultados.length} notas em CSV`}
              className="whitespace-nowrap shrink-0 border-slate-300 hover:border-[#780000] hover:text-[#780000]"
            >
              <Download size={14} />
              Exportar CSV ({resultados.length})
            </Button>
          </div>
        </div>

        {/* Tabela de resultados */}
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200 select-none">
              <tr>
                <th className="px-3.5 py-3 whitespace-nowrap">Nota</th>
                <th className="px-3 py-3 whitespace-nowrap">Série</th>
                <th className="px-3 py-3 whitespace-nowrap">Data</th>
                <th className="px-3 py-3 min-w-[170px]">Cliente</th>
                <th className="px-3 py-3 text-right whitespace-nowrap">Valor Domínio</th>
                <th className="px-3 py-3 text-right whitespace-nowrap">Valor SPED C100</th>
                <th className="px-3 py-3 text-right whitespace-nowrap">
                  Valor SPED C190 ({cfop})
                </th>
                <th className="px-3 py-3 text-right whitespace-nowrap">
                  Diferença (Dom − C190)
                </th>
                <th className="px-3 py-3 min-w-[175px]">Situação</th>
                <th className="px-3.5 py-3 whitespace-nowrap">Linhas TXT / Planilha</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedRows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-6 py-10 text-center text-slate-500">
                    {filterMode === 'revisao' && resultados.length > 0 && !searchText
                      ? `Nenhuma divergência ou item em revisão encontrado para ${empresaNome}. Alterne para "Todas as Notas" para consultar os ${resultados.length} documentos.`
                      : 'Nenhum documento encontrado para os filtros atuais.'}
                  </td>
                </tr>
              ) : (
                paginatedRows.map((row, index) => {
                  const hasFinDiv = isFinancialDivergenceItem(row);
                  const isDocSemValor = isDocumentoSemValorCfopNaoIdentificado(row);
                  const situacaoLabel = SITUACAO_SPED_LABELS[row.situacao] || row.situacao;
                  return (
                    <tr
                      key={`${row.numero_nota}-${row.serie}-${index}`}
                      className={`transition-colors ${
                        hasFinDiv ? 'bg-red-50/35 hover:bg-red-50/60' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {row.numero_nota}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                        {row.serie !== '' ? row.serie : '-'}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                        {formatIsoDateBr(row.data_documento)}
                      </td>
                      <td
                        className="px-3 py-2.5 text-slate-800 max-w-[220px] truncate"
                        title={row.cliente_nome || undefined}
                      >
                        {row.cliente_nome || '-'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                        {formatCentsBr(row.valor_dominio_centavos, '-')}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatCentsBr(row.valor_c100_centavos, '-')}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900 font-medium whitespace-nowrap">
                        {formatCentsBr(row.valor_c190_centavos, '-')}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono tabular-nums font-bold whitespace-nowrap ${
                          row.diferenca_centavos !== 0
                            ? 'text-[#780000]'
                            : 'text-slate-500 font-normal'
                        }`}
                      >
                        {formatCentsBr(row.diferenca_centavos, 'R$ 0,00')}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-col gap-0.5">
                          <span
                            className={`inline-flex items-center w-fit px-2 py-0.5 rounded border text-[11px] font-semibold ${
                              isDocSemValor
                                ? 'bg-slate-100 text-slate-700 border-slate-200'
                                : getSituacaoStyle(row.situacao)
                            }`}
                          >
                            {isDocSemValor
                              ? 'Documento sem valor - CFOP não identificado'
                              : situacaoLabel}
                          </span>
                          {isDocSemValor && (
                            <span className="text-[10px] text-slate-500">
                              {situacaoLabel} (COD_SIT {row.cod_sit_sped}) · CFOP real não preenchido
                            </span>
                          )}
                          {!isDocSemValor &&
                            row.cfops_encontrados.length > 0 &&
                            (row.situacao === 'MULTIPLOS_CFOPS' ||
                              row.situacao === 'CFOP_DIFERENTE_SPED') && (
                              <span className="text-[10px] text-slate-500 font-mono">
                                CFOPs: {row.cfops_encontrados.join(', ')}
                              </span>
                            )}
                          {!isDocSemValor &&
                            row.observacao &&
                            row.situacao !== 'MULTIPLOS_CFOPS' &&
                            row.situacao !== 'CFOP_DIFERENTE_SPED' && (
                              <span className="text-[10px] text-slate-500">
                                {row.observacao}
                              </span>
                            )}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                        <div className="flex flex-col">
                          {row.linha_c100 !== null && (
                            <span>
                              C100: {row.linha_c100}
                              {row.linhas_c190.length > 0
                                ? ` · C190: ${row.linhas_c190.join(', ')}`
                                : ''}
                            </span>
                          )}
                          {row.linha_dominio !== null && (
                            <span className="text-slate-400">
                              Domínio: L{row.linha_dominio}
                            </span>
                          )}
                          {row.linha_c100 === null && row.linha_dominio === null && '-'}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Paginação */}
        {filteredRows.length > 0 && (
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
            <span className="tabular-nums">
              Exibindo <strong>{startIdx}</strong> a <strong>{endIdx}</strong> de{' '}
              <strong>{filteredRows.length}</strong> registro(s)
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={safePage <= 1}
                className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer flex items-center gap-1"
              >
                <ChevronLeft size={14} />
                Anterior
              </button>
              <span className="px-2 font-mono tabular-nums">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={safePage >= totalPages}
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
