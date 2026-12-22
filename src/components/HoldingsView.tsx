import React, { useMemo, useState } from 'react';
import {
  Plus,
  Pencil,
  Trash2,
  Search,
  X,
  Info,
  Building2,
} from 'lucide-react';
import {
  formatCurrency,
  formatPercent,
  formatShares,
  isValidTickerSymbol,
  normalizeTicker,
} from '../lib/portfolioMath.ts';
import {
  ACCOUNT_TYPE_LABELS,
  CALCULATION_ASSUMPTIONS,
  type AccountType,
  type HoldingLot,
  type PortfolioAccount,
  type PortfolioMetrics,
} from '../types/portfolio.ts';

interface HoldingsViewProps {
  accounts: PortfolioAccount[];
  metrics: PortfolioMetrics;
  isSampleMode: boolean;
  onSaveAccount: (input: {
    id?: string;
    name: string;
    type: AccountType;
    institution: string;
    notes: string;
  }) => Promise<void>;
  onDeleteAccount: (accountId: string) => Promise<void>;
  onSaveHolding: (input: {
    id?: string;
    accountId: string;
    ticker: string;
    companyName: string;
    quantity: number;
    purchasePrice: number;
    purchaseDate: string;
    fees: number;
    notes: string;
  }) => Promise<void>;
  onDeleteHolding: (holdingId: string) => Promise<void>;
  showAddHoldingModal: boolean;
  setShowAddHoldingModal: (open: boolean) => void;
}

export const HoldingsView: React.FC<HoldingsViewProps> = ({
  accounts,
  metrics,
  isSampleMode,
  onSaveAccount,
  onDeleteAccount,
  onSaveHolding,
  onDeleteHolding,
  showAddHoldingModal,
  setShowAddHoldingModal,
}) => {
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAssumptions, setShowAssumptions] = useState(false);

  const [editingLot, setEditingLot] = useState<HoldingLot | null>(null);
  const [showAccountModal, setShowAccountModal] = useState(false);

  // Holding form state
  const [lotAccountId, setLotAccountId] = useState<string>(accounts[0]?.id || '');
  const [lotTicker, setLotTicker] = useState('');
  const [lotCompany, setLotCompany] = useState('');
  const [lotQty, setLotQty] = useState('');
  const [lotPrice, setLotPrice] = useState('');
  const [lotDate, setLotDate] = useState(new Date().toISOString().slice(0, 10));
  const [lotFees, setLotFees] = useState('0');
  const [lotNotes, setLotNotes] = useState('');
  const [lotError, setLotError] = useState<string | null>(null);
  const [lotSaving, setLotSaving] = useState(false);

  // Account form state
  const [accName, setAccName] = useState('');
  const [accType, setAccType] = useState<AccountType>('taxable');
  const [accInst, setAccInst] = useState('');
  const [accNotes, setAccNotes] = useState('');
  const [accError, setAccError] = useState<string | null>(null);
  const [accSaving, setAccSaving] = useState(false);

  const openNewHolding = () => {
    setEditingLot(null);
    setLotAccountId(accounts[0]?.id || '');
    setLotTicker('');
    setLotCompany('');
    setLotQty('');
    setLotPrice('');
    setLotDate(new Date().toISOString().slice(0, 10));
    setLotFees('0');
    setLotNotes('');
    setLotError(null);
    setShowAddHoldingModal(true);
  };

  const openEditHolding = (lot: HoldingLot) => {
    setEditingLot(lot);
    setLotAccountId(lot.accountId);
    setLotTicker(lot.ticker);
    setLotCompany(lot.companyName);
    setLotQty(String(lot.quantity));
    setLotPrice(String(lot.purchasePrice));
    setLotDate(lot.purchaseDate);
    setLotFees(String(lot.fees));
    setLotNotes(lot.notes);
    setLotError(null);
    setShowAddHoldingModal(true);
  };

  const filteredLots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return metrics.lots.filter((l) => {
      if (accountFilter !== 'all' && l.holding.accountId !== accountFilter) {
        return false;
      }
      if (!q) return true;
      return (
        l.holding.ticker.toLowerCase().includes(q) ||
        l.holding.companyName.toLowerCase().includes(q) ||
        l.accountName.toLowerCase().includes(q)
      );
    });
  }, [metrics.lots, accountFilter, searchQuery]);

  const handleLotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLotError(null);

    const ticker = normalizeTicker(lotTicker);
    const qty = Number(lotQty);
    const price = Number(lotPrice);
    const fees = Number(lotFees || '0');

    if (!lotAccountId) {
      setLotError('Select or create an account first.');
      return;
    }
    if (!isValidTickerSymbol(ticker)) {
      setLotError('Enter a valid ticker symbol (1 to 10 letters, digits, dot, or hyphen).');
      return;
    }
    if (!Number.isFinite(qty) || qty <= 0 || qty > 10_000_000) {
      setLotError('Quantity must be a positive number up to 10,000,000.');
      return;
    }
    if (!Number.isFinite(price) || price <= 0 || price > 10_000_000) {
      setLotError('Purchase price must be greater than $0.00.');
      return;
    }
    if (!Number.isFinite(fees) || fees < 0 || fees > 1_000_000) {
      setLotError('Fees must be zero or a positive number.');
      return;
    }
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(lotDate)) {
      setLotError('Enter a valid purchase date (YYYY-MM-DD).');
      return;
    }

    setLotSaving(true);
    try {
      await onSaveHolding({
        id: editingLot?.id,
        accountId: lotAccountId,
        ticker,
        companyName: lotCompany.trim() || ticker,
        quantity: qty,
        purchasePrice: price,
        purchaseDate: lotDate,
        fees,
        notes: lotNotes.trim(),
      });
      setShowAddHoldingModal(false);
    } catch (err) {
      setLotError(err instanceof Error ? err.message : 'Unable to save holding.');
    } finally {
      setLotSaving(false);
    }
  };

  const handleAccountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccError(null);
    if (!accName.trim()) {
      setAccError('Account name is required.');
      return;
    }
    setAccSaving(true);
    try {
      await onSaveAccount({
        name: accName.trim(),
        type: accType,
        institution: accInst.trim(),
        notes: accNotes.trim(),
      });
      setAccName('');
      setAccInst('');
      setAccNotes('');
      setShowAccountModal(false);
    } catch (err) {
      setAccError(err instanceof Error ? err.message : 'Unable to save account.');
    } finally {
      setAccSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Accounts row */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-4 mb-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              Investment and retirement accounts
            </h2>
            <p className="text-xs text-[#64748B]">
              Each purchase lot links to an owned account for tax-wrapper tracking
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setAccError(null);
                setShowAccountModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap"
            >
              <Building2 className="w-3.5 h-3.5" />
              Add account
            </button>
            <button
              type="button"
              onClick={openNewHolding}
              disabled={accounts.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              Add holding lot
            </button>
          </div>
        </div>

        {accounts.length === 0 ? (
          <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 text-sm text-[#475569]">
            No accounts yet. Click &ldquo;Add account&rdquo; to create your first taxable
            brokerage, Roth IRA, or 401(k).
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {metrics.accountSummaries.map((sum) => (
              <div
                key={sum.account.id}
                className="bg-white border border-[#E2E8F0] rounded-lg p-5 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-1">
                    <h3 className="text-sm font-semibold text-[#0F172A]">
                      {sum.account.name}
                    </h3>
                    {sum.lotCount === 0 && (
                      <button
                        type="button"
                        onClick={() => onDeleteAccount(sum.account.id)}
                        aria-label={`Delete empty account ${sum.account.name}`}
                        className="p-1 text-[#64748B] hover:text-[#B91C1C] transition-colors rounded"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-[#64748B] mb-4">
                    {ACCOUNT_TYPE_LABELS[sum.account.type]}
                    {sum.account.institution ? ` · ${sum.account.institution}` : ''}
                  </p>
                </div>
                <div className="pt-3 border-t border-[#E2E8F0] flex items-baseline justify-between">
                  <span className="font-mono text-lg font-semibold text-[#0F172A] tabular-nums">
                    {formatCurrency(sum.marketValue)}
                  </span>
                  <span className="font-mono text-xs text-[#64748B] tabular-nums">
                    {sum.lotCount} {sum.lotCount === 1 ? 'lot' : 'lots'} ·{' '}
                    {sum.portfolioWeightPct.toFixed(1)}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Lots Ledger */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F1F5F9] rounded-md">
            <button
              type="button"
              onClick={() => setAccountFilter('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                accountFilter === 'all'
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              All accounts
            </button>
            {accounts.map((acc) => (
              <button
                key={acc.id}
                type="button"
                onClick={() => setAccountFilter(acc.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  accountFilter === acc.id
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {acc.name}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <label htmlFor="holding-search" className="sr-only">
                Search holdings
              </label>
              <input
                id="holding-search"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter ticker or company"
                className="pl-8 pr-3 py-1.5 text-xs border border-[#CBD5E1] rounded-md bg-white text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B] w-52"
              />
            </div>
            <button
              type="button"
              onClick={() => setShowAssumptions((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#475569] hover:text-[#0F172A] whitespace-nowrap"
            >
              <Info className="w-3.5 h-3.5" />
              Assumptions
            </button>
          </div>
        </div>

        {showAssumptions && (
          <div className="px-6 py-4 bg-[#F8FAFC] border-b border-[#E2E8F0]">
            <h3 className="text-xs font-semibold text-[#0F172A] mb-2">
              Deterministic calculation assumptions
            </h3>
            <ul className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-1 text-xs text-[#475569] list-disc list-inside">
              {CALCULATION_ASSUMPTIONS.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        )}

        {filteredLots.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-[#64748B]">
            No holding lots match your current filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-left text-xs font-medium text-[#64748B]">
                  <th className="py-3 px-6">Ticker</th>
                  <th className="py-3 px-4">Account</th>
                  <th className="py-3 px-4">Purchase date</th>
                  <th className="py-3 px-4 text-right">Shares</th>
                  <th className="py-3 px-4 text-right">Unit cost</th>
                  <th className="py-3 px-4 text-right">Fees</th>
                  <th className="py-3 px-4 text-right">Cost basis</th>
                  <th className="py-3 px-4 text-right">Market value</th>
                  <th className="py-3 px-4 text-right">Unrealized G/L</th>
                  <th className="py-3 px-6 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {filteredLots.map((lot) => {
                  const isGain = (lot.unrealizedGainLoss ?? 0) >= 0;
                  return (
                    <tr key={lot.holding.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3 px-6">
                        <div className="font-mono font-semibold text-[#0F172A]">
                          {lot.holding.ticker}
                        </div>
                        <div className="text-xs text-[#64748B] truncate max-w-[160px]">
                          {lot.holding.companyName}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs text-[#475569]">
                        {lot.accountName}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-[#475569] tabular-nums">
                        {lot.holding.purchaseDate}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-[#0F172A]">
                        {formatShares(lot.holding.quantity)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-[#475569]">
                        {formatCurrency(lot.holding.purchasePrice)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-[#64748B]">
                        {formatCurrency(lot.holding.fees)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-[#0F172A]">
                        {formatCurrency(lot.costBasis)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-medium tabular-nums text-[#0F172A]">
                        {formatCurrency(lot.marketValue)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono tabular-nums ${
                          lot.unrealizedGainLoss === null
                            ? 'text-[#64748B]'
                            : isGain
                            ? 'text-[#0F766E]'
                            : 'text-[#B91C1C]'
                        }`}
                      >
                        <div>{formatCurrency(lot.unrealizedGainLoss, true)}</div>
                        <div className="text-[11px]">
                          {formatPercent(lot.unrealizedGainLossPct)}
                        </div>
                      </td>
                      <td className="py-3 px-6 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditHolding(lot.holding)}
                            aria-label={`Edit ${lot.holding.ticker} lot from ${lot.holding.purchaseDate}`}
                            className="p-1.5 text-[#475569] hover:text-[#0B4F3B] hover:bg-[#F1F5F9] rounded transition-colors"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteHolding(lot.holding.id)}
                            aria-label={`Delete ${lot.holding.ticker} lot from ${lot.holding.purchaseDate}`}
                            className="p-1.5 text-[#475569] hover:text-[#B91C1C] hover:bg-[#FEF2F2] rounded transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Add / Edit Holding Modal */}
      {showAddHoldingModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="holding-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45"
        >
          <div className="bg-white border border-[#E2E8F0] rounded-lg w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h2 id="holding-modal-title" className="text-base font-semibold text-[#0F172A]">
                {editingLot ? 'Update holding lot' : 'Add holding lot'}
              </h2>
              <button
                type="button"
                onClick={() => setShowAddHoldingModal(false)}
                aria-label="Close modal"
                className="p-1 text-[#64748B] hover:text-[#0F172A]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleLotSubmit} className="p-6 space-y-4">
              {lotError && (
                <div
                  role="alert"
                  className="p-3 bg-[#FEF2F2] border border-[#FECACA] rounded text-xs text-[#991B1B]"
                >
                  {lotError}
                </div>
              )}

              <div>
                <label
                  htmlFor="lot-account"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  Account
                </label>
                <select
                  id="lot-account"
                  value={lotAccountId}
                  onChange={(e) => setLotAccountId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({ACCOUNT_TYPE_LABELS[a.type]})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="lot-ticker"
                    className="block text-xs font-medium text-[#334155] mb-1"
                  >
                    Ticker symbol
                  </label>
                  <input
                    id="lot-ticker"
                    type="text"
                    required
                    value={lotTicker}
                    onChange={(e) => setLotTicker(e.target.value.toUpperCase())}
                    placeholder="GOOGL"
                    className="w-full px-3 py-2 text-sm font-mono uppercase border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="lot-company"
                    className="block text-xs font-medium text-[#334155] mb-1"
                  >
                    Company name (optional)
                  </label>
                  <input
                    id="lot-company"
                    type="text"
                    value={lotCompany}
                    onChange={(e) => setLotCompany(e.target.value)}
                    placeholder="Alphabet Inc."
                    className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label
                    htmlFor="lot-qty"
                    className="block text-xs font-medium text-[#334155] mb-1"
                  >
                    Quantity
                  </label>
                  <input
                    id="lot-qty"
                    type="number"
                    step="any"
                    required
                    value={lotQty}
                    onChange={(e) => setLotQty(e.target.value)}
                    placeholder="10"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="lot-price"
                    className="block text-xs font-medium text-[#334155] mb-1"
                  >
                    Purchase price ($)
                  </label>
                  <input
                    id="lot-price"
                    type="number"
                    step="any"
                    required
                    value={lotPrice}
                    onChange={(e) => setLotPrice(e.target.value)}
                    placeholder="150.00"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="lot-fees"
                    className="block text-xs font-medium text-[#334155] mb-1"
                  >
                    Fees ($)
                  </label>
                  <input
                    id="lot-fees"
                    type="number"
                    step="any"
                    value={lotFees}
                    onChange={(e) => setLotFees(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="lot-date"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  Purchase date
                </label>
                <input
                  id="lot-date"
                  type="date"
                  required
                  value={lotDate}
                  onChange={(e) => setLotDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                />
              </div>

              <div>
                <label
                  htmlFor="lot-notes"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  Notes (optional)
                </label>
                <input
                  id="lot-notes"
                  type="text"
                  value={lotNotes}
                  onChange={(e) => setLotNotes(e.target.value)}
                  placeholder="Long-term core lot"
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                />
              </div>

              <p className="text-[11px] text-[#64748B]">
                {isSampleMode
                  ? 'Changes in sample mode update your local preview only. Sign in with Google to save permanently.'
                  : 'Submitting identical lot details uses a deterministic idempotency key so network retries will not create duplicate rows.'}
              </p>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowAddHoldingModal(false)}
                  className="px-4 py-2 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={lotSaving}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] disabled:opacity-60"
                >
                  {lotSaving
                    ? 'Saving...'
                    : editingLot
                    ? 'Save changes'
                    : 'Add holding'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Account Modal */}
      {showAccountModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="account-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45"
        >
          <div className="bg-white border border-[#E2E8F0] rounded-lg w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h2 id="account-modal-title" className="text-base font-semibold text-[#0F172A]">
                Add investment or retirement account
              </h2>
              <button
                type="button"
                onClick={() => setShowAccountModal(false)}
                aria-label="Close account modal"
                className="p-1 text-[#64748B] hover:text-[#0F172A]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAccountSubmit} className="p-6 space-y-4">
              {accError && (
                <div
                  role="alert"
                  className="p-3 bg-[#FEF2F2] border border-[#FECACA] rounded text-xs text-[#991B1B]"
                >
                  {accError}
                </div>
              )}

              <div>
                <label
                  htmlFor="acc-name"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  Account name
                </label>
                <input
                  id="acc-name"
                  type="text"
                  required
                  value={accName}
                  onChange={(e) => setAccName(e.target.value)}
                  placeholder="Joint Brokerage"
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                />
              </div>

              <div>
                <label
                  htmlFor="acc-type"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  Account type
                </label>
                <select
                  id="acc-type"
                  value={accType}
                  onChange={(e) => setAccType(e.target.value as AccountType)}
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                >
                  {Object.entries(ACCOUNT_TYPE_LABELS).map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="acc-inst"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  Custodian / institution
                </label>
                <input
                  id="acc-inst"
                  type="text"
                  value={accInst}
                  onChange={(e) => setAccInst(e.target.value)}
                  placeholder="Fidelity, Vanguard, Schwab"
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                />
              </div>

              <div>
                <label
                  htmlFor="acc-notes"
                  className="block text-xs font-medium text-[#334155] mb-1"
                >
                  Notes (optional)
                </label>
                <input
                  id="acc-notes"
                  type="text"
                  value={accNotes}
                  onChange={(e) => setAccNotes(e.target.value)}
                  placeholder="Long-term allocation"
                  className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowAccountModal(false)}
                  className="px-4 py-2 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={accSaving}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] disabled:opacity-60"
                >
                  {accSaving ? 'Saving...' : 'Create account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
