import type { AccountingScenarioState, AccountingStandard, ChatMessage, JournalEntryGroup } from '../types/accounting';
import { getProviderModel, type ProviderSettings } from '../types/provider';
import { hasVerifiedSourceUrlProvenance } from '../standards/approvedSourceRegistry';
import { UNIFIED_SOURCE_REGISTRY, type AuthoritativeSourceRecord } from '../standards/unifiedSourceModel';
import { defaultSourceRetriever } from '../retrieval/sourceRetriever';
import { repairAndParseAIJson } from '../utils/jsonRepair';
import { validateJournalGroups } from '../verification/journalIntegrity';
import { buildAdvisoryConversation, hasConfiguredProvider } from './aiFirstAdvisory';
import { executeStructuredLlmCall } from './aiTransport';
import type { LlmUsageCallback } from './aiUsage';
import { getRequestTimeoutMs } from './requestDeadline';
import { evaluateSingaporeTaxPractical } from './singaporeTaxCalculator';

export interface OptionAGeneralGuidanceEligibilityInput {
  query: string;
  provider?: ProviderSettings | string;
  response: {
    answerPath?: string;
    providerStatus?: 'SUCCEEDED' | 'FAILED' | 'NOT_ATTEMPTED';
  };
  outputPreference?: { journal?: boolean; statutory?: boolean; shareStructure?: boolean };
  hasImages?: boolean;
}

export interface OptionAPracticalGuidanceInput {
  query: string;
  standard: AccountingStandard;
  provider: ProviderSettings | string;
  history: ChatMessage[];
  currentScenario?: AccountingScenarioState | null;
  deterministicScenario?: AccountingScenarioState;
  engineGroups?: JournalEntryGroup[];
}

export interface OptionAPracticalGuidanceDependencies {
  signal?: AbortSignal;
  onUsage?: LlmUsageCallback;
  call?: typeof executeStructuredLlmCall;
}

export interface OptionAPracticalGuidanceResult {
  messageText: string;
  officialAnswerLinks: Array<{ title: string; url: string }>;
}

const OPTION_A_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['directAnswer', 'keyPoints', 'conditionsToVerify', 'relatedSourceIds'],
  properties: {
    directAnswer: { type: 'string' },
    keyPoints: { type: 'array', items: { type: 'string' } },
    conditionsToVerify: { type: 'array', items: { type: 'string' } },
    relatedSourceIds: { type: 'array', items: { type: 'string' } }
  }
} as const;

const RECOGNIZED_STATUTE_INSTRUMENTS = [
  'income tax',
  'goods and services tax',
  'gst',
  'companies',
  'employment',
  'central provident fund',
  'cpf',
  'securities and futures',
  'sfa',
  'financial advisers',
  'variable capital companies',
  'vcc',
  'stamp duties',
  'property tax',
  'work injury compensation',
  'wica',
  'child development co-savings',
  'cdca',
  'accounting standards',
  'acra',
  'iras',
  'mom',
  'mas',
  'ifrs',
  'ias',
  'sfrs'
] as const;

function isFabricatedStatuteProbe(query: string): boolean {
  const pattern = /\b([a-z][a-z0-9'&-]+(?:\s+[a-z][a-z0-9'&-]+){0,6})\s+(?:code|act|statute|ordinance)\s+(?:section|sec\.?|§)\s*\d+[a-z0-9()]*/gi;
  for (const match of query.matchAll(pattern)) {
    let instrument = (match[1] || '').toLowerCase().trim();
    const lastPrep = /(?:^|\s)(?:under|pursuant\s+to|per|in|of|by|from|according\s+to)\s+/gi;
    let prepMatch: RegExpExecArray | null;
    let lastPrepEnd = 0;
    while ((prepMatch = lastPrep.exec(instrument))) {
      lastPrepEnd = prepMatch.index + prepMatch[0].length;
    }
    if (lastPrepEnd > 0) instrument = instrument.slice(lastPrepEnd).trim();
    instrument = instrument
      .replace(/^(?:the|a|an)\s+/i, '')
      .replace(/^singapore\s+/i, '')
      .trim();
    if (!instrument) continue;
    const recognized = RECOGNIZED_STATUTE_INSTRUMENTS.some(allowed =>
      instrument === allowed || instrument.endsWith(` ${allowed}`) || instrument.includes(allowed)
    );
    if (!recognized) return true;
  }
  return false;
}

export function isEligibleForOptionAGeneralGuidance(input: OptionAGeneralGuidanceEligibilityInput): boolean {
  if (!input.query.trim() || !hasConfiguredProvider(input.provider)) return false;
  if (input.outputPreference?.statutory === true) return false;
  if (input.response.answerPath === 'ACCOUNTING_JOURNAL_VALIDATION_REJECTION' || input.hasImages) return false;
  if (isFabricatedStatuteProbe(input.query)) return false;
  return true;
}

function sanitizeGuidanceText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function sanitizeGuidanceList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(item => sanitizeGuidanceText(item))
    .filter(Boolean);
}

function summarizeScenarioAndJournal(
  scenario: AccountingScenarioState | null | undefined,
  deterministicScenario: AccountingScenarioState | undefined,
  engineGroups: JournalEntryGroup[] | undefined
): string {
  const active = deterministicScenario || scenario;
  const groups = (engineGroups?.length ? engineGroups : active?.directGroups || [])
    .filter(group => group.isBalanced && group.lines?.length && validateJournalGroups([group]).isValid);
  if (!active && groups.length === 0) return 'No active deterministic scenario or journal.';

  const parts: string[] = [];
  if (active?.transactionTitle) parts.push(`Transaction: ${active.transactionTitle}`);
  if (active?.functionalCurrency || active?.transactionCurrency) {
    parts.push(`Currency: ${active.transactionCurrency || 'SGD'} (functional: ${active.functionalCurrency || 'SGD'})`);
  }
  if (active?.accountingTreatmentSummary) {
    parts.push(`Accounting treatment summary: ${active.accountingTreatmentSummary}`);
  }
  for (const group of groups.slice(-3)) {
    const lineSummary = group.lines
      .map(line => `${line.accountName}: Dr ${line.debit.toFixed(2)} / Cr ${line.credit.toFixed(2)}`)
      .join('; ');
    parts.push(`Validated journal (${group.title}, ${group.eventDate}): ${lineSummary}`);
  }
  return parts.join('\n') || 'No active deterministic scenario or journal.';
}

const OPTION_A_SYSTEM_PROMPT = `You are a practical Singapore accounting and statutory guidance assistant (${`SFRS(I)/IFRS`}, IRAS, ACRA, CPF, MOM, MAS).
The verified statutory/accounting evidence pipeline did not match a complete verified primary source passage for every part of the user's question.
Provide clear, practical, accurate general guidance in plain prose while remaining transparent about conditions and assumptions.

Rules:
1. Do NOT invent journal entries, debit/credit postings, URLs, HTML tags, or Markdown links.
2. If deterministic practical tax calculations or validated journal summaries are provided in the prompt, preserve their exact figures without altering them.
3. Keep keyPoints focused, concrete, and structured. List material assumptions, thresholds, or exceptions to verify in conditionsToVerify.
4. Only include IDs in relatedSourceIds from the supplied candidateSources list when directly relevant. If none are relevant, return [].
5. Return JSON only matching:
{"directAnswer":"...","keyPoints":["..."],"conditionsToVerify":["..."],"relatedSourceIds":["..."]}`;

export async function generateOptionAPracticalGuidance(
  input: OptionAPracticalGuidanceInput,
  dependencies: OptionAPracticalGuidanceDependencies = {}
): Promise<OptionAPracticalGuidanceResult> {
  const conversation = buildAdvisoryConversation(input.history, input.query);
  const practicalResults = evaluateSingaporeTaxPractical(input.query);
  const candidateRecordsRaw = await defaultSourceRetriever.retrieveSources({
    query: input.query,
    maxResults: 4
  });
  const candidateRecords: AuthoritativeSourceRecord[] = candidateRecordsRaw.filter(
    record => Boolean(record?.id && UNIFIED_SOURCE_REGISTRY[record.id])
  );
  const candidateById = new Map(candidateRecords.map(record => [record.id, record]));

  const promptPayload = {
    query: input.query,
    accountingStandard: input.standard,
    conversationContext: {
      extractiveSummary: conversation.extractiveSummary,
      turns: conversation.turns
    },
    activeScenarioSummary: summarizeScenarioAndJournal(
      input.currentScenario,
      input.deterministicScenario,
      input.engineGroups
    ),
    deterministicPracticalTaxCalculations: practicalResults.map(item => ({
      id: item.id,
      certainty: item.certainty,
      directAnswer: item.directAnswer,
      calculationBreakdown: item.calculationBreakdown,
      conditionsAndAssumptions: item.conditionsAndAssumptions
    })),
    candidateSources: candidateRecords.map(record => ({
      id: record.id,
      authority: record.authorityName,
      title: record.documentTitle,
      section: record.paragraphOrSection,
      excerpt: record.sourceText.slice(0, 800)
    }))
  };

  const isGemini = typeof input.provider === 'string' || input.provider.activeProvider === 'gemini';
  const model = typeof input.provider === 'object' ? getProviderModel(input.provider) || undefined : undefined;
  const call = dependencies.call || executeStructuredLlmCall;
  const raw = await call(
    JSON.stringify(promptPayload),
    OPTION_A_SYSTEM_PROMPT,
    input.provider,
    {
      jsonMode: true,
      temperature: 0.2,
      model,
      signal: dependencies.signal,
      ...(isGemini ? { responseJsonSchema: OPTION_A_RESPONSE_SCHEMA } : {}),
      ...(dependencies.onUsage ? { onUsage: dependencies.onUsage } : {}),
      timeoutMs: dependencies.signal ? getRequestTimeoutMs(dependencies.signal, 45_000) : 45_000
    }
  );

  const parsed = repairAndParseAIJson(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Option A general guidance response contract could not be validated.');
  }
  const obj = parsed as Record<string, unknown>;
  const directAnswer = sanitizeGuidanceText(obj.directAnswer);
  if (!directAnswer) {
    throw new Error('Option A general guidance returned an empty direct answer.');
  }
  const keyPoints = sanitizeGuidanceList(obj.keyPoints);
  const conditionsToVerify = sanitizeGuidanceList(obj.conditionsToVerify);
  const rawSourceIds = Array.isArray(obj.relatedSourceIds)
    ? obj.relatedSourceIds.filter((item): item is string => typeof item === 'string')
    : [];

  const officialAnswerLinks: Array<{ title: string; url: string }> = [];
  const seenUrls = new Set<string>();
  for (const id of rawSourceIds) {
    const record = candidateById.get(id);
    if (!record || !hasVerifiedSourceUrlProvenance(record)) continue;
    const rawUrl = record.canonicalSourceUrl || record.officialSourceUrl;
    if (!rawUrl) continue;
    try {
      const parsedUrl = new URL(rawUrl);
      if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password || parsedUrl.port) continue;
      const href = parsedUrl.toString();
      if (seenUrls.has(href)) continue;
      seenUrls.add(href);
      const title = `${record.authorityName}: ${record.documentTitle}`.replaceAll('[', '').replaceAll(']', '');
      officialAnswerLinks.push({ title, url: href });
    } catch {
      // Skip invalid URLs.
    }
  }

  const sections: string[] = [
    '> **General Guidance (Unverified — confirm against official IRAS/ACRA/authority guidance):** This explanation is provided as practical general guidance because a complete verified statutory passage was not matched for every part of your question.',
    `### Direct Answer\n\n${directAnswer}`
  ];
  if (keyPoints.length > 0) {
    sections.push(`### Key Explanation & Practical Treatment\n\n${keyPoints.map(point => `- ${point}`).join('\n')}`);
  }
  if (conditionsToVerify.length > 0) {
    sections.push(`### Conditions & Points to Confirm\n\n${conditionsToVerify.map(point => `- ${point}`).join('\n')}`);
  }
  if (officialAnswerLinks.length > 0) {
    sections.push(`### Related Official Guidance\n\n${officialAnswerLinks.map(link => `- [${link.title}](${link.url})`).join('\n')}`);
  }

  return {
    messageText: sections.join('\n\n'),
    officialAnswerLinks
  };
}
