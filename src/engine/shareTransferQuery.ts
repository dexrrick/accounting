import type { AccountingScenarioState } from '../types/accounting';

const number = (raw: string) => /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)
  ? Number(raw.replace(/,/g, ''))
  : NaN;
const fmt = (value: number) => new Intl.NumberFormat('en-SG', { maximumFractionDigits: 2 }).format(value);
const TARGET_CONTROL_PATTERN = /(?:total of|to)\s+(\d+(?:\.\d+)?)%\s+(?:control|holding)/i;

/** Parses the common group-exchange phrasing into an ownership analysis. */
export function answerShareStructureQuery(query: string, currentScenario?: AccountingScenarioState | null): { messageText: string; scenarioState: AccountingScenarioState } | null {
  const q = query.replace(/\s+/g, ' ').trim();
  const followUp = /^(?:(what\s+if|if|could|would|should|suppose(?:\s+that)?|assuming(?:\s+that)?)\s+)?(?:then\s+)?company\s+([a-z0-9]+)\s+(?:then\s+)?trades?\s+([\d,]+)\s+units?\s+of\s+company\s+([a-z0-9]+)['’]?s?\s+shares?\s+for\s+([\d,]+)\s+units?\s+of\s+company\s+([a-z0-9]+)['’]?s?\s+shares?[.!?]?$/i.exec(q);
  if (followUp && currentScenario?.shareTransferAnalysis) {
    const pendingFields = currentScenario.missingFields ?? [];
    if (pendingFields.some(field => field.fieldKey === 'targetControlPercent') ||
        (currentScenario.isComplete === false && pendingFields.length === 0 && TARGET_CONTROL_PATTERN.test(currentScenario.rawQuery))) {
      return {
        messageText: '### Share Structure Follow-up — Clarification Required\n\nThe previous trade quantities and requested control percentage disagree. Please confirm the corrected quantities or target percentage before applying another trade.',
        scenarioState: currentScenario
      };
    }
    const [, hypotheticalLead, holderCode, rawSurrendered, sourceCode, rawReceived, destinationCode] = followUp;
    const isProjection = Boolean(hypotheticalLead) || q.endsWith('?');
    const holder = `Company ${holderCode.toUpperCase()}`;
    const sourceCompany = `Company ${sourceCode.toUpperCase()}`;
    const destinationCompany = `Company ${destinationCode.toUpperCase()}`;
    const surrendered = number(rawSurrendered);
    const received = number(rawReceived);
    if (!Number.isSafeInteger(surrendered) || !Number.isSafeInteger(received) || surrendered <= 0 || received <= 0) {
      return {
        messageText: '### Share Structure Follow-up\n\nPlease state positive whole-share counts for both legs of the exchange.',
        scenarioState: currentScenario
      };
    }
    const priorRows = currentScenario.shareTransferAnalysis.rows.map(row => ({ ...row }));
    // An excessive trade leaves the prior rows untouched. A corrected trade
    // can be checked against those same rows, including their issuer totals.
    const hasUnresolvedPriorStructure = currentScenario.missingFields?.some(field => field.fieldKey !== 'issuedShares');
    const isUnitsOnlyDirectTransfer =
      currentScenario.isComplete === false &&
      (currentScenario.missingFields?.length ?? 0) === 0 &&
      priorRows.every(r => r.beforePercent === 0 && r.afterPercent === 0);
    const hasInvalidStartingPercent = priorRows.some(
      r =>
        (r.company.toLowerCase() === sourceCompany.toLowerCase() ||
          r.company.toLowerCase() === destinationCompany.toLowerCase()) &&
        (r.beforePercent < 0 ||
          r.beforePercent > 100 ||
          (!isUnitsOnlyDirectTransfer && r.beforeShares > 0 && r.beforePercent <= 0))
    );
    if (hasUnresolvedPriorStructure || hasInvalidStartingPercent) {
      return {
        messageText: `### Share Structure Follow-up — Clarification Required\n\n> ⚠️ **Unresolved pre-transfer ownership percentages / issued-share denominators:** Pre-transfer ownership percentages and issued-share denominators for both ${sourceCompany} and ${destinationCompany} must be resolved before applying a follow-up trade.\n\nNo journal entry or statutory conclusion has been created.`,
        scenarioState: isProjection ? currentScenario : {
          ...currentScenario,
          rawQuery: query,
          transactionTitle: 'Group Share Transfer and Holding Analysis',
          scenarioType: 'GROUP_SHARE_TRANSFER_ANALYSIS',
          isComplete: false,
          missingFields: hasUnresolvedPriorStructure ? currentScenario.missingFields : [{
            fieldKey: 'ownershipPercentage',
            fieldName: 'Pre-transfer ownership percentages and issued-share denominators',
            prompt: `Confirm valid pre-transfer ownership percentages (greater than 0% and at most 100% for positive shareholdings) and issued-share denominators for both ${sourceCompany} and ${destinationCompany} before applying this follow-up trade.`,
            whyNeeded: 'Pre-transfer ownership percentages and issued-share denominators for both issuers must be resolved before applying a follow-up trade.'
          }]
        }
      };
    }
    const findEstablishedIssuerTotal = (companyName: string): { total: number; conflict: boolean } => {
      const rows = priorRows.filter(row => row.company.toLowerCase() === companyName.toLowerCase());
      const validRows = rows.filter(row => row.beforeShares > 0 && row.beforePercent > 0 && row.beforePercent <= 100);
      if (new Set(rows.map(row => row.holder.toLowerCase())).size !== rows.length) {
        return { total: NaN, conflict: true };
      }
      if (validRows.length === 0) return { total: 0, conflict: false };
      const impliedTotals = validRows.map(r => r.beforeShares / (r.beforePercent / 100));
      const firstTotal = impliedTotals[0];
      if (impliedTotals.some(t => !Number.isFinite(t) || Math.abs(t - firstTotal) > 1e-4)) {
        return { total: NaN, conflict: true };
      }
      return { total: firstTotal, conflict: false };
    };

    const source = priorRows.find(row => row.company.toLowerCase() === sourceCompany.toLowerCase() && row.holder.toLowerCase() === holder.toLowerCase());
    if (!source || source.afterShares < surrendered) {
      return { messageText: `### Share Structure Follow-up\n\nI cannot apply this trade because the active share structure does not show ${holder} holding at least ${fmt(surrendered)} ${sourceCompany} shares. Please confirm the pre-trade balance.`, scenarioState: currentScenario };
    }
    const destination = priorRows.find(row => row.company.toLowerCase() === destinationCompany.toLowerCase() && row.holder.toLowerCase() === holder.toLowerCase());
    const destTotalInfo = findEstablishedIssuerTotal(destinationCompany);
    const sourceTotalInfo = findEstablishedIssuerTotal(sourceCompany);
    if (sourceCompany === destinationCompany || destTotalInfo.conflict || sourceTotalInfo.conflict) {
      const conflictedCompany = destTotalInfo.conflict ? destinationCompany : sourceCompany;
      return {
        messageText: `### Share Structure Follow-up — Clarification Required\n\n> ⚠️ **Conflicting issued-share denominator:** Prior rows for ${conflictedCompany} imply conflicting total issued shares. Please confirm the reconciled issued-share total and share classes for ${conflictedCompany} before applying any follow-up transfer.\n\nNo journal entry or statutory conclusion has been created.`,
        scenarioState: isProjection ? currentScenario : {
          ...currentScenario,
          rawQuery: query,
          transactionTitle: 'Group Share Transfer and Holding Analysis',
          scenarioType: 'GROUP_SHARE_TRANSFER_ANALYSIS',
          isComplete: false,
          missingFields: [{
            fieldKey: 'issuedShares',
            fieldName: 'Reconciled issued-share total',
            prompt: `Confirm the reconciled total issued shares (and any distinct share classes) for ${conflictedCompany} before applying this follow-up transfer.`,
            whyNeeded: 'Prior holdings for the same issuer imply contradictory issued-share totals, so post-transfer ownership percentages cannot be calculated reliably.'
          }]
        }
      };
    }
    const destTotal = destTotalInfo.total;
    const sourceTotal = sourceTotalInfo.total;
    const currentDestHolderShares = destination ? destination.afterShares : 0;
    const currentDestAllHoldersShares = priorRows
      .filter(r => r.company.toLowerCase() === destinationCompany.toLowerCase())
      .reduce((sum, r) => sum + r.afterShares, 0);
    if (
      destTotal > 0 &&
      (currentDestHolderShares + received > destTotal + 1e-6 || currentDestAllHoldersShares + received > destTotal + 1e-6)
    ) {
      const attemptedTotal = Math.max(currentDestHolderShares + received, currentDestAllHoldersShares + received);
      return {
        messageText: `### Share Structure Follow-up — Clarification Required\n\n> ⚠️ **Issued-share total exceeded:** Adding ${fmt(received)} ${destinationCompany} shares would result in ${fmt(attemptedTotal)} shares held against ${destinationCompany}'s established issued total of ${fmt(destTotal)} shares (>100%). Please confirm whether ${destinationCompany} is issuing new shares (changing total issued shares) or identify which existing holder transferred those shares.\n\nNo journal entry or statutory conclusion has been created.`,
        scenarioState: isProjection ? currentScenario : {
          ...currentScenario,
          rawQuery: query,
          transactionTitle: 'Group Share Transfer and Holding Analysis',
          scenarioType: 'GROUP_SHARE_TRANSFER_ANALYSIS',
          isComplete: false,
          missingFields: [{
            fieldKey: 'issuedShares',
            fieldName: 'Updated issued-share total / new issuance confirmation',
            prompt: `Confirm whether ${destinationCompany} issued new shares (increasing total issued shares beyond ${fmt(destTotal)}) or identify the transferring holder for the ${fmt(received)}-share acquisition leg.`,
            whyNeeded: 'Retained holdings across all shareholders cannot exceed 100% of established issued shares without a new share issuance changing the denominator.'
          }]
        }
      };
    }

    source.afterShares -= surrendered;
    source.afterPercent = sourceTotal > 0 ? (source.afterShares / sourceTotal) * 100 : 0;

    if (destination) {
      destination.afterShares += received;
      destination.afterPercent = destTotal > 0 ? (destination.afterShares / destTotal) * 100 : 0;
    } else {
      priorRows.push({
        company: destinationCompany,
        holder,
        beforeShares: 0,
        afterShares: received,
        beforePercent: 0,
        afterPercent: destTotal > 0 ? (received / destTotal) * 100 : 0
      });
    }
    const updatedDestRow = priorRows.find(row => row.company.toLowerCase() === destinationCompany.toLowerCase() && row.holder.toLowerCase() === holder.toLowerCase());
    const pctSummary = sourceTotal > 0 && destTotal > 0 && updatedDestRow
      ? ` Updated percentages from established issued shares: ${sourceCompany} ${source.afterPercent.toFixed(2)}%, ${destinationCompany} ${updatedDestRow.afterPercent.toFixed(2)}%.`
      : ' Percentages remain unavailable where issued shares and all holders are not established.';
    if (isProjection) {
      return {
        messageText: `### Hypothetical Group Share Transfer\n\n${holder} would hold ${fmt(source.afterShares)} ${sourceCompany} shares and ${fmt(updatedDestRow?.afterShares ?? received)} ${destinationCompany} shares after the exchange.${pctSummary}`,
        scenarioState: currentScenario
      };
    }
    const analysis = { eventSummary: `${holder} trades ${fmt(surrendered)} ${sourceCompany} shares for ${fmt(received)} ${destinationCompany} shares.`, rows: priorRows, notes: [...currentScenario.shareTransferAnalysis.notes, `Follow-up applied: ${sourceCompany} decreases by ${fmt(surrendered)} and ${destinationCompany} increases by ${fmt(received)}.${pctSummary}`] };
    return {
      messageText: `### Share Structure Follow-up Applied\n\nThe trade has been added to the active group share structure. The updated holdings are shown in the Group Share-Transfer Calculator below.\n\nNo journal entry or statutory conclusion has been created.`,
      scenarioState: {
        ...currentScenario,
        rawQuery: query,
        transactionTitle: 'Group Share Transfer and Holding Analysis',
        shareTransferAnalysis: analysis,
        scenarioType: 'GROUP_SHARE_TRANSFER_ANALYSIS',
        isComplete: sourceTotal > 0 && destTotal > 0,
        missingFields: []
      }
    };
  }
  const directTransfer = /company\s+([a-z0-9]+)\s+holds?\s+([\d,]+)\s+units?\s+of\s+company\s+([a-z0-9]+)['’]s?\s+shares?,?\s*transfer\s+([\d,]+)\s+units?\s+of\s+company\s+\3['’]?s?\s+shares?\s+to\s+company\s+([a-z0-9]+).*?now\s+company\s+\1\s+holds?\s+([\d,]+)\s+units?\s+of\s+company\s+\3.*?and\s+([\d,]+)\s+units?\s+of\s+company\s+\5/i.exec(q);
  if (directTransfer) {
    const holder = `Company ${directTransfer[1].toUpperCase()}`;
    const transferredCompany = `Company ${directTransfer[3].toUpperCase()}`;
    const recipient = `Company ${directTransfer[5].toUpperCase()}`;
    const before = number(directTransfer[2]); const transferred = number(directTransfer[4]);
    const afterTransferred = number(directTransfer[6]); const afterRecipient = number(directTransfer[7]);
    if (![before, transferred, afterTransferred, afterRecipient].every(Number.isSafeInteger)) return null;
    const notes = [
      `${holder}'s stated ${transferredCompany} balance changes from ${fmt(before)} to ${fmt(afterTransferred)}; the stated transfer is ${fmt(transferred)}.`,
      `The prompt states that ${holder} now holds ${fmt(afterRecipient)} ${recipient} shares, but does not identify who transferred those shares to ${holder}.`,
      'Add the counterparty’s before/after holdings and each exchange leg to calculate every holder’s percentage and verify all issued-share totals.'
    ];
    const messageText = `### Group Share Transfer — Stated Holding Changes\n\nThe stated holdings have been loaded into the Group Share-Transfer Calculator below.\n\n> ⚠️ **Counterparty leg is missing.** The request says ${holder} transfers ${fmt(transferred)} ${transferredCompany} shares to ${recipient}, but does not state how ${holder} obtains the ${fmt(afterRecipient)} ${recipient} shares. Percentages cannot be calculated without each company’s issued shares and the other holders’ positions.\n\nThis is a share-structure analysis only; no journal has been created.`;
    return { messageText, scenarioState: { scenarioType: 'GROUP_SHARE_TRANSFER_ANALYSIS', rawQuery: query, transactionTitle: 'Group Share Transfer and Holding Analysis', functionalCurrency: 'SGD', transactionCurrency: 'SGD', queryIntent: 'STATUTORY_ADVISORY', primaryDomain: 'GENERAL', directGroups: [], keyParameters: [{ label: 'Calculation', value: 'Share holdings and control only', badge: 'No Journal' }], shareTransferAnalysis: { eventSummary: `${holder} transfers ${fmt(transferred)} ${transferredCompany} shares to ${recipient}.`, rows: [{ company: transferredCompany, holder, beforeShares: before, afterShares: afterTransferred, beforePercent: 0, afterPercent: 0 }, { company: recipient, holder, beforeShares: 0, afterShares: afterRecipient, beforePercent: 0, afterPercent: 0 }], notes }, isComplete: false, missingFields: [] } };
  }
  const holdingB = /company\s+([a-z0-9]+)\s+holds\s+(\d+(?:\.\d+)?)%\s*,?\s*([\d,]+)\s+units?\s+of\s+company\s+([a-z0-9]+)['’]s?\s+shares?/i.exec(q);
  const holdingC = /company\s+([a-z0-9]+)\s+holds\s+(\d+(?:\.\d+)?)%\s*,?\s*([\d,]+)\s+units?\s+of\s+company\s+([a-z0-9]+)['’]s?\s+shares?/i.exec(q.slice(holdingB?.index !== undefined ? holdingB.index + holdingB[0].length : 0));
  const exchange = /(?:company\s+([a-z0-9]+)\s+)?trade\s+(?:company\s+(?:(?![\d,]+\s+units?\b)([a-z0-9]+)\s+)?)?([\d,]+)\s+units?\s+of\s+company\s+([a-z0-9]+)['’]?s?\s+shares?\s+for\s+([\d,]+)\s+units?\s+of\s+company\s+([a-z0-9]+)['’]?s?\s+shares?/i.exec(q);
  if (!holdingB || !holdingC || !exchange) return null;

  const holderBCode = holdingB[1].toUpperCase();
  const holderCCode = holdingC[1].toUpperCase();
  const traderCode = (exchange[1] || holderBCode).toUpperCase();
  const holder = `Company ${holderBCode}`;
  const holderC = `Company ${holderCCode}`;
  const trader = `Company ${traderCode}`;
  const companyB = `Company ${holdingB[4].toUpperCase()}`;
  const companyC = `Company ${holdingC[4].toUpperCase()}`;
  const bBeforePct = number(holdingB[2]); const bBeforeUnits = number(holdingB[3]);
  const cBeforePct = number(holdingC[2]); const cBeforeUnits = number(holdingC[3]);
  const cTransferred = number(exchange[3]); const bReceived = number(exchange[5]);
  if (![bBeforeUnits, cBeforeUnits, cTransferred, bReceived].every(value => Number.isSafeInteger(value) && value > 0)) return null;
  if (exchange[4].toUpperCase() !== holdingC[4].toUpperCase() || exchange[6].toUpperCase() !== holdingB[4].toUpperCase()) return null;

  // Validate that the trading company actually holds the shares being surrendered.
  if (holderBCode !== holderCCode || traderCode !== holderCCode || traderCode !== holderBCode) {
    return {
      messageText: `### Group Share Transfer — Clarification Required\n\n> ⚠️ **Holder mismatch:** ${trader} cannot surrender ${fmt(cTransferred)} ${companyC} shares because the prompt states ${holderC} holds ${companyC} (${fmt(cBeforeUnits)} shares) while ${holder} holds ${companyB} (${fmt(bBeforeUnits)} shares). Please confirm which company holds each shareholding and who is trading each leg.\n\nThis is a share-structure analysis only; no journal has been created.`,
      scenarioState: {
        scenarioType: 'GROUP_SHARE_TRANSFER_ANALYSIS',
        rawQuery: query,
        transactionTitle: 'Group Share Transfer and Holding Analysis',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        queryIntent: 'STATUTORY_ADVISORY',
        primaryDomain: 'GENERAL',
        directGroups: [],
        keyParameters: [{ label: 'Calculation', value: 'Share holdings and control only', badge: 'No Journal' }],
        shareTransferAnalysis: {
          eventSummary: `Clarification required: ${trader} asked to trade ${companyC} shares held by ${holderC}.`,
          rows: [
            { company: companyB, holder, beforeShares: bBeforeUnits, afterShares: bBeforeUnits, beforePercent: bBeforePct, afterPercent: bBeforePct },
            { company: companyC, holder: holderC, beforeShares: cBeforeUnits, afterShares: cBeforeUnits, beforePercent: cBeforePct, afterPercent: cBeforePct }
          ],
          notes: [`Holder mismatch: ${trader} is not listed as holding ${companyC} shares (${holderC} is).`]
        },
        isComplete: false,
        missingFields: [{
          fieldKey: 'shareholderIdentity',
          fieldName: 'Shareholder holder identity',
          prompt: `Please confirm which company holds the ${companyC} shares being traded by ${trader}.`,
          whyNeeded: 'A company cannot transfer shares held by a different legal entity without establishing ownership or transfer authority.'
        }]
      }
    };
  }
  if (cTransferred > cBeforeUnits) return null;

  if (bBeforePct <= 0 || bBeforePct > 100 || cBeforePct <= 0 || cBeforePct > 100 || bBeforeUnits <= 0 || cBeforeUnits <= 0) {
    return {
      messageText: `### Group Share Transfer — Clarification Required\n\n> ⚠️ **Invalid starting ownership percentage:** Starting ownership percentages must be greater than 0% and at most 100% for positive shareholdings (stated: ${companyB} ${bBeforePct}% for ${fmt(bBeforeUnits)} units; ${companyC} ${cBeforePct}% for ${fmt(cBeforeUnits)} units). Please confirm the valid pre-transfer percentages and issued-share totals before applying the exchange.\n\nThis is a share-structure analysis only; no journal has been created.`,
      scenarioState: {
        scenarioType: 'GROUP_SHARE_TRANSFER_ANALYSIS',
        rawQuery: query,
        transactionTitle: 'Group Share Transfer and Holding Analysis',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        queryIntent: 'STATUTORY_ADVISORY',
        primaryDomain: 'GENERAL',
        directGroups: [],
        keyParameters: [{ label: 'Calculation', value: 'Share holdings and control only', badge: 'No Journal' }],
        shareTransferAnalysis: {
          eventSummary: `Clarification required: invalid starting ownership percentage (${companyB} ${bBeforePct}%, ${companyC} ${cBeforePct}%).`,
          rows: [
            { company: companyB, holder, beforeShares: bBeforeUnits, afterShares: bBeforeUnits, beforePercent: bBeforePct, afterPercent: bBeforePct },
            { company: companyC, holder, beforeShares: cBeforeUnits, afterShares: cBeforeUnits, beforePercent: cBeforePct, afterPercent: cBeforePct }
          ],
          notes: [`Invalid starting ownership percentage: percentages for positive shareholdings must be within (0%, 100%].`]
        },
        isComplete: false,
        missingFields: [{
          fieldKey: 'ownershipPercentage',
          fieldName: 'Valid starting ownership percentages',
          prompt: `Confirm valid pre-transfer ownership percentages (greater than 0% and at most 100%) for ${companyB} and ${companyC}.`,
          whyNeeded: 'A valid issued-share denominator cannot be derived from a 0% or >100% starting ownership percentage.'
        }]
      }
    };
  }

  const bTotal = bBeforeUnits / (bBeforePct / 100);
  const cTotal = cBeforeUnits / (cBeforePct / 100);
  if (companyB.toLowerCase() === companyC.toLowerCase()) {
    const denominatorConflict = Math.abs(bTotal - cTotal) > 1e-4;
    return {
      messageText: `### Group Share Transfer — Clarification Required\n\n> ⚠️ **${denominatorConflict ? 'Conflicting issued-share denominators' : 'Same-issuer shareholding conflict'}:** ${denominatorConflict ? `The stated holdings for ${companyB} imply conflicting issued-share totals (${fmt(bTotal)} shares from ${bBeforePct}% = ${fmt(bBeforeUnits)} vs ${fmt(cTotal)} shares from ${cBeforePct}% = ${fmt(cBeforeUnits)}).` : `Both stated holdings refer to ${holder} holding ${companyB} shares without distinct share classes.`} Please confirm ${companyB}'s total issued shares, share classes, and ${holder}'s reconciled pre-transfer holding before applying any exchange.\n\nThis is a share-structure analysis only; no journal has been created.`,
      scenarioState: {
        scenarioType: 'GROUP_SHARE_TRANSFER_ANALYSIS',
        rawQuery: query,
        transactionTitle: 'Group Share Transfer and Holding Analysis',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        queryIntent: 'STATUTORY_ADVISORY',
        primaryDomain: 'GENERAL',
        directGroups: [],
        keyParameters: [{ label: 'Calculation', value: 'Share holdings and control only', badge: 'No Journal' }],
        shareTransferAnalysis: {
          eventSummary: `Clarification required: conflicting ${companyB} pre-transfer holdings (${fmt(bBeforeUnits)} at ${bBeforePct}% vs ${fmt(cBeforeUnits)} at ${cBeforePct}%).`,
          rows: [
            { company: companyB, holder, beforeShares: bBeforeUnits, afterShares: bBeforeUnits, beforePercent: bBeforePct, afterPercent: bBeforePct },
            { company: companyC, holder, beforeShares: cBeforeUnits, afterShares: cBeforeUnits, beforePercent: cBeforePct, afterPercent: cBeforePct }
          ],
          notes: [
            denominatorConflict
              ? `Conflicting issued-share totals for ${companyB}: ${fmt(bTotal)} vs ${fmt(cTotal)}.`
              : `Same issuer and same holder (${holder} in ${companyB}) requires share-class and total issued-share clarification.`
          ]
        },
        isComplete: false,
        missingFields: [{
          fieldKey: 'issuedShares',
          fieldName: 'Reconciled issued-share total and share classes',
          prompt: `Confirm ${companyB}'s total issued shares and any distinct share classes for ${holder}'s stated holdings (${fmt(bBeforeUnits)} at ${bBeforePct}% and ${fmt(cBeforeUnits)} at ${cBeforePct}%).`,
          whyNeeded: 'A single issuer cannot have contradictory total issued-share denominators or an unreconciled same-holder same-class exchange.'
        }]
      }
    };
  }

  const bAfterUnits = bBeforeUnits + bReceived;
  if (bTotal > 0 && bAfterUnits > bTotal + 1e-6) {
    return {
      messageText: `### Group Share Transfer — Clarification Required\n\n> ⚠️ **Issued-share total exceeded:** Acquiring ${fmt(bReceived)} additional ${companyB} shares on top of ${holder}'s existing ${fmt(bBeforeUnits)} shares (${bBeforePct}%) would result in ${fmt(bAfterUnits)} shares against ${companyB}'s established issued total of ${fmt(bTotal)} shares (>100%). Please confirm whether ${companyB} is issuing new shares (which increases the issued-share denominator) or correct the exchange share counts.\n\nThis is a share-structure analysis only; no journal has been created.`,
      scenarioState: {
        scenarioType: 'GROUP_SHARE_TRANSFER_ANALYSIS',
        rawQuery: query,
        transactionTitle: 'Group Share Transfer and Holding Analysis',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        queryIntent: 'STATUTORY_ADVISORY',
        primaryDomain: 'GENERAL',
        directGroups: [],
        keyParameters: [{ label: 'Calculation', value: 'Share holdings and control only', badge: 'No Journal' }],
        shareTransferAnalysis: {
          eventSummary: `Clarification required: ${holder} acquiring ${fmt(bReceived)} ${companyB} shares exceeds ${fmt(bTotal)} established issued shares.`,
          rows: [
            { company: companyB, holder, beforeShares: bBeforeUnits, afterShares: bBeforeUnits, beforePercent: bBeforePct, afterPercent: bBeforePct },
            { company: companyC, holder, beforeShares: cBeforeUnits, afterShares: cBeforeUnits, beforePercent: cBeforePct, afterPercent: cBeforePct }
          ],
          notes: [`Issued-share total exceeded: ${fmt(bAfterUnits)} shares exceeds ${companyB}'s implied ${fmt(bTotal)} issued shares (100%). Confirm if a new share issuance changes the denominator.`]
        },
        isComplete: false,
        missingFields: [{
          fieldKey: 'issuedShares',
          fieldName: 'Updated issued-share total / new issuance confirmation',
          prompt: `Confirm whether ${companyB} is issuing new shares (increasing total issued shares beyond ${fmt(bTotal)}) or correct the ${fmt(bReceived)}-share leg.`,
          whyNeeded: 'Ownership cannot exceed 100% of established issued shares without a new issuance changing the denominator.'
        }]
      }
    };
  }
  const bAfterPct = bAfterUnits / bTotal * 100;
  const cAfterUnits = cBeforeUnits - cTransferred;
  const cAfterPct = cTotal > 0 ? cAfterUnits / cTotal * 100 : 0;
  const requestedControl = TARGET_CONTROL_PATTERN.exec(q)?.[1];
  const targetPercent = requestedControl === undefined ? undefined : number(requestedControl);
  const mismatch = targetPercent !== undefined && Math.abs(targetPercent - bAfterPct) > 0.01;
  const targetIssuedShares = targetPercent !== undefined && targetPercent > 0 && targetPercent <= 100
    ? bAfterUnits / (targetPercent / 100)
    : undefined;
  const targetExplanation = targetIssuedShares === undefined || !Number.isFinite(targetIssuedShares)
    ? 'Please confirm a target percentage consistent with a positive holding and finite issued shares.'
    : `To end at ${requestedControl}% with ${fmt(bAfterUnits)} units, ${companyB} would need ${fmt(targetIssuedShares)} issued shares. Then ${fmt(bBeforeUnits)} units would have been ${(bBeforeUnits / targetIssuedShares * 100).toFixed(2)}%.`;
  const caveat = mismatch
    ? `\n\n> ⚠️ **Input inconsistency:** Using the stated ${bBeforePct}% = ${fmt(bBeforeUnits)} units, ${holder}'s post-transfer holding is **${bAfterPct.toFixed(2)}%**. The requested target is ${requestedControl}%. ${targetExplanation}`
    : '';

  const messageText = `### Group Share Transfer — Ownership Analysis\n\nThe before/after holdings and percentages are shown in the Group Share-Transfer Calculator below.\n\n- Implied ${companyB} issued shares: ${fmt(bTotal)} (${fmt(bBeforeUnits)} ÷ ${bBeforePct}%).\n- ${companyB} post-transfer holding: **${fmt(bAfterUnits)} shares (${bAfterPct.toFixed(2)}%)**.\n- ${companyC} post-transfer holding: **${fmt(cAfterUnits)} shares (${cAfterPct.toFixed(2)}%)**.\n\n> **Counterparty needed for a full group schedule:** the prompt does not say who receives the ${companyC} shares or transfers the ${companyB} shares. The calculator therefore shows ${holder}'s position only and does not invent the counterparty leg.\n\nThis is a share-structure calculation only. It does not determine consideration value, accounting entries, tax, or whether shareholder approvals are required.${caveat}`;
  const missingFields = mismatch ? [{
    fieldKey: 'targetControlPercent',
    fieldName: 'Target control percentage',
    prompt: `Confirm the share counts or target ownership for ${companyB}. The stated exchange yields ${bAfterPct.toFixed(2)}%, while the requested target is ${requestedControl}%.`,
    whyNeeded: 'A follow-up trade needs a confirmed starting position.'
  }] : [];
  return { messageText, scenarioState: { scenarioType: 'GROUP_SHARE_TRANSFER_ANALYSIS', rawQuery: query, transactionTitle: 'Group Share Transfer and Holding Analysis', functionalCurrency: 'SGD', transactionCurrency: 'SGD', queryIntent: 'STATUTORY_ADVISORY', primaryDomain: 'GENERAL', directGroups: [], keyParameters: [{ label: 'Calculation', value: 'Share holdings and control only', badge: 'No Journal' }], shareTransferAnalysis: { eventSummary: `${holder} transfers ${fmt(cTransferred)} ${companyC} shares and receives ${fmt(bReceived)} ${companyB} shares.`, rows: [{ company: companyB, holder, beforeShares: bBeforeUnits, afterShares: bAfterUnits, beforePercent: bBeforePct, afterPercent: bAfterPct }, { company: companyC, holder, beforeShares: cBeforeUnits, afterShares: cAfterUnits, beforePercent: cBeforePct, afterPercent: cAfterPct }], notes: [mismatch ? `Stated ${requestedControl}% control conflicts with the calculated ${bAfterPct.toFixed(2)}%.` : 'All stated ownership percentages reconcile.', 'Add the transfer counterparty and its pre-transfer position to show the complete group schedule.'] }, isComplete: !mismatch, missingFields } };
}
