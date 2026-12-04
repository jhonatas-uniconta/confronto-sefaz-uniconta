import React from 'react';
import { FileCheck2, FileSpreadsheet, History } from 'lucide-react';
import { HistoricoEditaisView } from './HistoricoEditaisView';
import { HistoricoSpedTab } from './HistoricoSpedTab';

export type HistoricoTab = 'editais' | 'sped';

interface HistoricosConfrontosViewProps {
  activeTab: HistoricoTab;
  onTabChange: (tab: HistoricoTab) => void;
}

export const HistoricosConfrontosView: React.FC<HistoricosConfrontosViewProps> = ({
  activeTab,
  onTabChange,
}) => {
  return (
    <div className="space-y-5 animate-fade-in">
      {/* Cabeçalho e Abas da Central de Históricos */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-[#780000]/10 text-[#780000] shrink-0">
            <History size={20} />
          </span>
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Históricos de confrontos
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Central compartilhada de consultas salvas pela equipe Uniconta.
            </p>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Tipo de histórico"
          className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start md:self-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'editais'}
            onClick={() => onTabChange('editais')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'editais'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileCheck2 size={14} />
            Editais
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sped'}
            onClick={() => onTabChange('sped')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'sped'
                ? 'bg-[#780000] text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileSpreadsheet size={14} />
            Domínio × SPED
          </button>
        </div>
      </div>

      {/* Conteúdo da Aba Selecionada */}
      {activeTab === 'editais' ? (
        <HistoricoEditaisView />
      ) : (
        <HistoricoSpedTab />
      )}
    </div>
  );
};
