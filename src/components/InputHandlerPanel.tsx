import { expenseCreditAccount } from '../engine/accountRoles';
import React, { useState } from 'react';
import type { AccountingScenarioState } from '../types/accounting';
import { RefreshCw, Layers, Sparkles, ChevronDown } from 'lucide-react';
import { getIrasDomainDisplayLabel, hasCurrentIrasEvidencePresentation } from '../utils/irasEvidencePresentation';
import { hasCurrentAuthorityEvidencePresentation } from '../utils/authorityEvidencePresentation';

interface InputHandlerPanelProps {
  scenario: AccountingScenarioState | null;
  onScenarioChange?: (updated: AccountingScenarioState) => void;
  onResetToDefaults: () => void;
  resetDisabled?: boolean;
  defaultExpanded?: boolean;
}

export const InputHandlerPanel: React.FC<InputHandlerPanelProps> = ({
  scenario,
  defaultExpanded = false,
  onResetToDefaults,
  resetDisabled = false
}) => {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  if (!scenario) {
    return null;
  }

  // Build facts list dynamically
  const facts = scenario.keyParameters && scenario.keyParameters.length > 0
    ? scenario.keyParameters
    : [
        ...(scenario.amount ? [{ label: 'Transaction Amount', value: `${scenario.functionalCurrency} ${scenario.amount.toLocaleString()}`, badge: 'P&L Amount' }] : []),
        ...(scenario.expenseAccountName ? [{ label: 'Expense Category', value: scenario.expenseAccountName, badge: 'Operating' }] : []),
        ...(scenario.paymentMethodAccountName ? [{ label: 'Settlement Account', value: scenario.paymentMethodAccountName, badge: expenseCreditAccount(scenario.paymentMethodAccountName).category === 'LIABILITY' ? 'Liability' : 'Disbursement' }] : []),
        ...(scenario.assetName ? [{ label: 'Asset / Security', value: scenario.assetName, badge: 'Instrument' }] : []),
        ...(scenario.purchaseAmountForeign ? [{ label: 'Cost / Value', value: `${scenario.transactionCurrency} ${scenario.purchaseAmountForeign.toLocaleString()}`, badge: 'Principal' }] : []),
        ...(scenario.purchaseFxRate ? [{ label: 'Purchase Spot Rate', value: `${scenario.purchaseFxRate} ${scenario.functionalCurrency}/${scenario.transactionCurrency}`, badge: 'FX Rate' }] : []),
        ...(scenario.saleAmountForeign ? [{ label: 'Disposal Proceeds', value: `${scenario.transactionCurrency} ${scenario.saleAmountForeign.toLocaleString()}`, badge: 'Sale Value' }] : []),
        ...(scenario.saleFxRate ? [{ label: 'Sale Spot Rate', value: `${scenario.saleFxRate} ${scenario.functionalCurrency}/${scenario.transactionCurrency}`, badge: 'FX Rate' }] : []),
        ...(scenario.leasePaymentMonthly ? [{ label: 'Monthly Rent', value: `${scenario.functionalCurrency} ${scenario.leasePaymentMonthly.toLocaleString()}`, badge: 'IFRS 16' }] : []),
        ...(scenario.leaseTermYears ? [{ label: 'Lease Term', value: `${scenario.leaseTermYears} Years`, badge: 'Duration' }] : [])
      ];
  const normalizeFact = (value: string) => value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const unmatchedMissingFacts = (scenario.missingFacts || []).filter(fact => {
    const normalizedFact = normalizeFact(fact);
    return !(scenario.missingFields || []).some(field =>
      [field.fieldKey, field.fieldName].some(identifier => {
        const normalizedIdentifier = normalizeFact(identifier);
        return normalizedIdentifier.length > 0 && normalizedFact.includes(normalizedIdentifier);
      })
    );
  });

  const getDomainBadge = (domain?: string) => {
    const currentAuthorityPresentation = hasCurrentAuthorityEvidencePresentation(
      scenario.authorityEvidencePresentation, scenario.rawQuery
    ) ? scenario.authorityEvidencePresentation : undefined;
    if (currentAuthorityPresentation) {
      const labels = [...new Set(currentAuthorityPresentation.workstreams.map(stream => stream.domainLabel))];
      return {
        label: labels.length ? labels.join(' + ') : 'Whole-question evidence review',
        color: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-800'
      };
    }
    switch (domain) {
      case 'ACCOUNTING_SFRS':
        return { label: 'SFRS(I) Standards', color: 'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-300 dark:border-indigo-800' };
      case 'IRAS_TAX':
        return { label: hasCurrentIrasEvidencePresentation(scenario.irasEvidencePresentation, scenario.rawQuery, scenario.primaryDomain, scenario.queryIntent)
          ? scenario.irasEvidencePresentation.domainLabel
          : getIrasDomainDisplayLabel(undefined, scenario.rawQuery, scenario.primaryDomain),
        color: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-800' };
      case 'IRAS_GST':
        return { label: 'IRAS GST', color: 'bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/70 dark:text-teal-300 dark:border-teal-800' };
      case 'ACRA_CORP':
        return { label: 'ACRA Companies Act', color: 'bg-purple-50 text-purple-800 border-purple-200 dark:bg-purple-950/70 dark:text-purple-300 dark:border-purple-800' };
      case 'MOM_EMPLOYMENT':
        return { label: 'MOM Employment Act', color: 'bg-orange-50 text-orange-800 border-orange-200 dark:bg-orange-950/70 dark:text-orange-300 dark:border-orange-800' };
      case 'CPF_BOARD':
        return { label: 'CPF Board Mandates', color: 'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/70 dark:text-blue-300 dark:border-blue-800' };
      case 'MULTI_AUTHORITY':
        return { label: 'Multi-Authority Scope', color: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-800' };
      default:
        return { label: 'Singapore Jurisdiction', color: 'bg-workspace-raised text-slate-800 border-workspace-border dark:bg-workspace-raised dark:text-workspace-secondary dark:border-workspace-border' };
    }
  };

  const domainBadge = getDomainBadge(scenario.primaryDomain);
  const openFactCount = (scenario.missingFields?.length || 0) + unmatchedMissingFacts.length;
  const openFactLabel = scenario.missingFields?.length
    ? `${scenario.missingFields.length} detail${scenario.missingFields.length === 1 ? '' : 's'} needed${unmatchedMissingFacts.length ? `; ${unmatchedMissingFacts.length} more fact${unmatchedMissingFacts.length === 1 ? '' : 's'} to confirm` : ''}`
    : `${openFactCount} fact${openFactCount === 1 ? '' : 's'} to confirm`;

  return (
    <div className="bg-workspace-panel rounded-2xl border border-workspace-border dark:border-workspace-border shadow-none overflow-hidden transition-colors duration-200">
      {/* Header */}
      <div className="p-4 border-b border-workspace-border dark:border-workspace-border bg-workspace-raised/80 dark:bg-workspace-panel">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-workspace-raised dark:bg-workspace-raised text-white flex items-center justify-center border border-slate-700/30 dark:border-workspace-border shadow-sm shrink-0">
              <Sparkles className="w-4 h-4 text-workspace-accent-text dark:text-workspace-accent-text" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider font-sans">
                  {scenario.queryIntent === 'STATUTORY_ADVISORY' ? 'Singapore Statutory Directives' : 'Transaction Facts & Extracted Parameters'}
                </h3>
                {scenario.primaryDomain && (
                  <span className={`px-2 py-0.5 border rounded-md text-[10px] font-semibold tracking-wide ${domainBadge.color}`}>
                    {domainBadge.label}
                  </span>
                )}
                {scenario.transactionTitle && (
                  <span className="px-2.5 py-0.5 bg-workspace-raised dark:bg-workspace-raised text-slate-800 dark:text-workspace-secondary border border-workspace-border dark:border-workspace-border rounded font-mono text-[11px] font-semibold">
                    {scenario.transactionTitle}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className={`inline-flex items-center gap-1.5 text-[11px] font-medium border px-2.5 py-1 rounded-lg ${openFactCount > 0
              ? 'text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60'
              : scenario.isComplete
                ? 'text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-workspace-panel border-emerald-200 dark:border-emerald-900/60'
                : 'text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60'}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${openFactCount > 0 || !scenario.isComplete ? 'bg-amber-500' : 'bg-ynab-green'}`}></span>
              {openFactCount > 0
                ? openFactLabel
                : scenario.isComplete ? 'Facts Synchronized' : 'Completeness unresolved'}
            </span>
            <button type="button" onClick={() => setIsExpanded(value => !value)}
              aria-expanded={isExpanded} aria-controls="transaction-facts-content"
              className="flex items-center gap-1 text-[11px] font-semibold text-workspace-accent-text dark:text-workspace-accent-text px-2 py-1 rounded-lg hover:bg-workspace-hover dark:hover:bg-workspace-hover">
              {isExpanded ? 'Hide facts' : 'Show facts'}
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
            </button>
            <button
              onClick={onResetToDefaults}
              disabled={resetDisabled}
              className="text-workspace-muted hover:text-slate-800 dark:hover:text-white p-1.5 rounded-lg hover:bg-workspace-hover dark:hover:bg-workspace-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              title="Reset scenario"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Dynamic Key Facts Grid - Standardized Shapes & Fully Displayed Words */}
      {isExpanded && <div id="transaction-facts-content" className="p-4 space-y-3">
        {facts.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {facts.map((fact, idx) => (
              <div
                key={idx}
                className={`p-3.5 rounded-xl border flex flex-col justify-between min-h-[84px] overflow-hidden transition-all shadow-xs ${
                  fact.highlight
                    ? 'border-amber-300 bg-amber-50/60 dark:border-amber-600/60 dark:bg-workspace-raised'
                    : 'bg-workspace-raised/70 dark:bg-workspace-input border-workspace-border dark:border-workspace-border hover:border-slate-300 dark:hover:border-workspace-border'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-1.5 min-w-0">
                  <span className="text-[11px] font-semibold text-workspace-muted dark:text-workspace-muted uppercase tracking-wider leading-snug break-words min-w-0">
                    {fact.label}
                  </span>
                  {fact.badge && (
                    <span className="inline-flex items-center text-[10px] font-mono px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-workspace-raised text-slate-700 dark:text-workspace-secondary border border-workspace-border dark:border-workspace-border font-medium leading-none whitespace-nowrap">
                      {fact.badge}
                    </span>
                  )}
                </div>
                <div className="text-sm font-bold font-mono text-slate-900 dark:text-white tracking-tight break-words mt-2.5">
                  {fact.value}
                </div>
              </div>
            ))}
          </div>
        ) : openFactCount === 0 ? (
          <div className="p-6 bg-workspace-raised dark:bg-workspace-input rounded-xl border border-workspace-border dark:border-workspace-border text-center text-xs text-workspace-muted dark:text-workspace-muted">
            {scenario.isComplete ? 'Transaction facts synchronized with accounting journal.' : 'Scenario completeness has not been established.'}
          </div>
        ) : <div className="p-3 bg-workspace-raised dark:bg-workspace-panel rounded-xl border border-workspace-border dark:border-workspace-border text-xs text-workspace-muted dark:text-workspace-muted">No transaction facts have been extracted yet.</div>}

        {(scenario.missingFields?.length || unmatchedMissingFacts.length) ? (
          <div className="p-3 bg-amber-50/70 dark:bg-amber-950/30 rounded-xl border border-amber-200 dark:border-amber-900/60 text-xs text-amber-950 dark:text-amber-200">
            <h4 className="font-semibold mb-1">Facts to confirm</h4>
            <ul className="list-disc pl-5 space-y-1">
              {(scenario.missingFields || []).map(field => <li key={field.fieldKey}>{field.prompt}</li>)}
              {unmatchedMissingFacts.map((fact, index) => <li key={`${index}-${fact}`}>{fact}</li>)}
            </ul>
          </div>
        ) : null}

        {/* Transaction / Statutory Summary Footer */}
        {scenario.directGroups && scenario.directGroups.length > 0 && scenario.directGroups.some(g => (g.lines?.length || 0) > 0) ? (
          <div className="p-3 bg-workspace-raised dark:bg-workspace-panel rounded-xl border border-workspace-border dark:border-workspace-border flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-slate-700 dark:text-workspace-secondary">
              <Layers className="w-4 h-4 text-workspace-accent-text dark:text-workspace-accent-text" />
              <span>
                <strong>{scenario.directGroups.length}</strong> Journal Entry {scenario.directGroups.length === 1 ? 'Group' : 'Groups'} Generated
              </span>
            </div>
            <div className="font-mono text-workspace-muted dark:text-workspace-muted text-xs">
              Currency: <strong className="text-slate-800 dark:text-white">{scenario.functionalCurrency}</strong>
            </div>
          </div>
        ) : null}
      </div>}
    </div>
  );
};
