import React from 'react';
import { Menu, PanelLeftClose, PanelLeftOpen, ShieldCheck, LogOut, User } from 'lucide-react';
import { AppRoute } from './Sidebar';

interface TopHeaderProps {
  currentRoute: AppRoute;
  onOpenMobileSidebar: () => void;
  isSidebarCollapsed: boolean;
  onToggleSidebarCollapse: () => void;
  userEmail?: string | null;
  onSignOut?: () => void;
}

export const TopHeader: React.FC<TopHeaderProps> = ({
  currentRoute,
  onOpenMobileSidebar,
  isSidebarCollapsed,
  onToggleSidebarCollapse,
  userEmail,
  onSignOut
}) => {
  const routeTitles: Record<AppRoute, { title: string; subtitle: string }> = {
    dashboard: {
      title: 'Portal de Ferramentas Fiscais',
      subtitle: 'Painel Central Uniconta'
    },
    notas: {
      title: 'Confronto de Notas Fiscais',
      subtitle: 'Auditoria de NF-e Contábil x e-Fisco SEFAZ'
    },
    editais: {
      title: 'Confronto de Editais SEFAZ',
      subtitle: 'Intimações, Débitos e Descredenciamentos'
    },
    'dominio-sped': {
      title: 'Confronto Domínio × SPED',
      subtitle: 'Auditoria de Saídas Domínio × SPED EFD ICMS/IPI'
    },
    clientes: {
      title: 'Base de Clientes',
      subtitle: 'Gerenciamento de Contribuintes e IEs'
    },
    historicos: {
      title: 'Históricos de confrontos',
      subtitle: 'Editais SEFAZ e Confrontos Domínio × SPED'
    },
    'historico-editais': {
      title: 'Históricos de confrontos',
      subtitle: 'Editais SEFAZ e Confrontos Domínio × SPED'
    },
    login: {
      title: 'Acesso ao Portal',
      subtitle: 'Uniconta Assessoria Contábil'
    }
  };

  const currentInfo = routeTitles[currentRoute] || routeTitles.dashboard;

  return (
    <header className="bg-white border-b border-gray-200/80 sticky top-0 z-20 shadow-2xs">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
        {/* Left: Mobile Toggle & Page Title */}
        <div className="flex items-center gap-3">
          {/* Mobile hamburger */}
          <button
            onClick={onOpenMobileSidebar}
            className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
            title="Abrir menu"
          >
            <Menu size={20} />
          </button>

          {/* Desktop Sidebar Toggle Shortcut */}
          <button
            onClick={onToggleSidebarCollapse}
            className="hidden lg:flex p-1.5 -ml-1.5 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
            title={isSidebarCollapsed ? "Expandir menu lateral" : "Recolher menu lateral"}
          >
            {isSidebarCollapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}
          </button>

          <div className="border-l border-gray-200 pl-3 hidden sm:block">
            <h1 className="text-sm font-bold text-slate-900 leading-tight">
              {currentInfo.title}
            </h1>
            <p className="text-[11px] text-slate-400 font-medium">
              {currentInfo.subtitle}
            </p>
          </div>

          <div className="sm:hidden">
            <span className="text-sm font-bold text-slate-900">
              {currentInfo.title}
            </span>
          </div>
        </div>

        {/* Right: User Email, Logout & Uniconta Badge */}
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-xs font-medium border border-slate-200">
            <ShieldCheck size={13} className="text-blue-600" />
            <span className="hidden md:inline">Uniconta</span>
            <span className="text-slate-400 hidden md:inline">•</span>
            <span>Caruaru/PE</span>
          </div>

          {userEmail && (
            <div className="hidden sm:flex items-center gap-1.5 text-xs text-slate-600 bg-slate-50 border border-slate-200 px-2.5 py-1 rounded-full">
              <User size={12} className="text-slate-400" />
              <span className="max-w-[150px] truncate font-medium text-slate-700" title={userEmail}>
                {userEmail}
              </span>
            </div>
          )}

          {onSignOut && (
            <button
              onClick={onSignOut}
              title="Sair da aplicação (Logout)"
              className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-red-600 bg-white hover:bg-red-50 border border-slate-200 hover:border-red-200 rounded-lg transition-colors cursor-pointer"
            >
              <LogOut size={13} className="text-slate-500 hover:text-red-600" />
              <span className="hidden sm:inline">Sair</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
