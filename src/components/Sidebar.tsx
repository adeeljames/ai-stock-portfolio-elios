import React from 'react';
import {
  LayoutDashboard,
  Layers,
  TrendingUp,
  FileSearch,
  Plug,
  BookOpen,
  LogOut,
  X,
  LogIn,
  ArrowLeft,
} from 'lucide-react';
import type { ActiveTab } from '../types/portfolio.ts';

interface SidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  userDisplayName: string;
  userEmail: string;
  isSampleMode: boolean;
  onSignOut: () => void;
  onSignIn: () => void;
  onExitSample: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'holdings', label: 'Holdings', icon: Layers },
  { id: 'research', label: 'Research', icon: TrendingUp },
  { id: 'agent', label: 'Agent', icon: FileSearch },
  { id: 'mcp', label: 'MCP', icon: Plug },
  { id: 'docs', label: 'Documentation', icon: BookOpen },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  userDisplayName,
  userEmail,
  isSampleMode,
  onSignOut,
  onSignIn,
  onExitSample,
  mobileOpen,
  onCloseMobile,
}) => {
  const navContent = (
    <div className="flex flex-col h-full bg-white border-r border-[#E2E8F0]">
      <div className="h-16 px-6 flex items-center justify-between border-b border-[#E2E8F0]">
        <button
          type="button"
          onClick={() => {
            if (isSampleMode) {
              onExitSample();
            } else {
              onSelectTab('overview');
            }
            onCloseMobile();
          }}
          title={isSampleMode ? 'Return to home page' : 'Go to overview'}
          className="text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0B4F3B] rounded"
        >
          <span className="font-display text-base font-bold tracking-tight text-[#0F172A] whitespace-nowrap">
            Meridian Ledger
          </span>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 text-[#475569] hover:text-[#0F172A] rounded"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 px-3 py-5 space-y-1" aria-label="Primary navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectTab(item.id);
                onCloseMobile();
              }}
              aria-current={active ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B4F3B] ${
                active
                  ? 'bg-[#0B4F3B]/8 text-[#0B4F3B] font-semibold'
                  : 'text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A] font-medium'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  active ? 'text-[#0B4F3B]' : 'text-[#64748B]'
                }`}
              />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-[#E2E8F0]">
        <div className="mb-3 px-1">
          <p className="text-sm font-semibold text-[#0F172A] truncate">
            {userDisplayName}
          </p>
          <p className="text-xs text-[#64748B] truncate font-mono">
            {isSampleMode ? 'Read-only preview' : userEmail}
          </p>
        </div>
        {isSampleMode ? (
          <div className="space-y-2">
            <button
              type="button"
              onClick={onSignIn}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] transition-colors whitespace-nowrap"
            >
              <LogIn className="w-3.5 h-3.5" />
              Sign in with Google
            </button>
            <button
              type="button"
              onClick={() => {
                onExitSample();
                onCloseMobile();
              }}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-[#475569] border border-[#E2E8F0] rounded-md hover:bg-[#F8FAFC] hover:text-[#0F172A] transition-colors whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to home
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onSignOut}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-[#475569] border border-[#E2E8F0] rounded-md hover:bg-[#F8FAFC] hover:text-[#0F172A] transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
        )}
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-60 shrink-0 h-screen sticky top-0">
        {navContent}
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#0F172A]/40"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-64 max-w-[82vw] h-full">
            {navContent}
          </aside>
        </div>
      )}
    </>
  );
};
