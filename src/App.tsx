import { resolvePaymentChoice } from './engine/paymentDraft';
import React, { lazy, Suspense, useState, useEffect, useRef } from 'react';
import type {
  AccountingStandard,
  AccountingScenarioState,
  ChatMessage,
  ChatImageAttachment
} from './types/accounting';
import { Header, type AppFontSize } from './components/Header';
import { ChatPanel } from './components/ChatPanel';
import { InputHandlerPanel } from './components/InputHandlerPanel';
import { JournalTable } from './components/JournalTable';
import { calculateDoubleEntries } from './engine/accountingEngine';
import type { OutputPreference } from './services/geminiService';
import { loadProviderSettings, saveProviderSettings, type ProviderSettings } from './types/provider';
import { FileSpreadsheet, BookCheck } from 'lucide-react';
import { WorkspaceEmptyState } from './components/WorkspaceEmptyState';
import { getSingaporeTimestamp } from './utils/dateUtils';
import { createChatPreview, extractOfficialAnswerLinks } from './utils/chatPresentation';
import { hasCurrentIrasEvidencePresentation } from './utils/irasEvidencePresentation';
import { hasCurrentAuthorityEvidencePresentation } from './utils/authorityEvidencePresentation';
import { runDueRegulatoryChecks } from './retrieval/regulatoryUpdateScheduler';
import { FeedbackDialog } from './components/FeedbackDialog';
import { assessConversationRelation, buildAnalysisConversationHistory, buildRetryConversationHistory, canRetryFailedAnswer, isJournalDisplayRequest } from './services/conversationBoundary';
import { getDisplayableUncommittedJournalGroups, selectAccountingScenarioForRequest, updateCommittedJournalScenario } from './services/committedJournal';
import { ImageEvidencePanel } from './components/ImageEvidencePanel';

const loadQueryModule = () => import('./services/geminiService');
const loadGuidanceModule = () => import('./components/ComplianceRationale');
const ComplianceRationale = lazy(() => loadGuidanceModule()
  .then(module => ({ default: module.ComplianceRationale })));
const ShareTransferCalculator = lazy(() => import('./components/ShareTransferCalculator')
  .then(module => ({ default: module.ShareTransferCalculator })));

export const App: React.FC = () => {
  // SFRS follows IFRS - unified standard framework
  const standard: AccountingStandard = 'SFRS_I';

  // Font Size Management (Default: bigger / 'large')
  const [fontSize, setFontSize] = useState<AppFontSize>(() => {
    return (localStorage.getItem('app_font_size') as AppFontSize) || 'large';
  });

  useEffect(() => {
    document.documentElement.classList.remove('font-normal', 'font-large', 'font-xl');
    document.documentElement.classList.add(`font-${fontSize}`);
    localStorage.setItem('app_font_size', fontSize);
  }, [fontSize]);

  useEffect(() => {
    void runDueRegulatoryChecks();

    const timer = window.setInterval(() => void runDueRegulatoryChecks(), 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  // An open tab can outlive its deployment. Load the matching modules after
  // the shell paints, while their hashed URLs are still available.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void Promise.allSettled([loadQueryModule(), loadGuidanceModule()]);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  // Theme Management (Dark mode default with light mode toggle)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    return (localStorage.getItem('app_theme') as 'light' | 'dark') || 'dark';
  });

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    localStorage.setItem('app_theme', theme);
  }, [theme]);

  const handleThemeToggle = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  // Provider Settings Management (Azure OpenAI, Gemini, OpenAI, Offline)
  const [providerSettings, setProviderSettings] = useState<ProviderSettings>(() => {
    return loadProviderSettings();
  });

  const handleProviderSettingsSave = (newSettings: ProviderSettings) => {
    setProviderSettings(newSettings);
    saveProviderSettings(newSettings);
  };

  const [scenario, setScenario] = useState<AccountingScenarioState | null>(null);
  const [committedJournalScenario, setCommittedJournalScenario] = useState<AccountingScenarioState | null>(null);
  const [currentJournalQuery, setCurrentJournalQuery] = useState<string | null>(null);
  const [analysisStartMessageId, setAnalysisStartMessageId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'entries' | 'compliance'>('entries');
  const [isLoading, setIsLoading] = useState(false);
  const requestControllerRef = useRef<AbortController | null>(null);
  const retainedCommittedJournalRef = useRef<AccountingScenarioState | null>(null);
  const [outputPreference, setOutputPreference] = useState<OutputPreference>({ journal: false, statutory: false });
  const [appliedOutputPreference, setAppliedOutputPreference] = useState<OutputPreference>({ journal: false, statutory: false });
  const [pendingRelation, setPendingRelation] = useState<{ text: string; userMessage: ChatMessage } | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome-msg',
      sender: 'assistant',
      timestamp: getSingaporeTimestamp(),
      text: 'Hello! Ask me about a transaction, payroll, tax, or compliance question. I can work through follow-ups with you and show the journal and sources alongside our chat.'
    }
  ]);

  const processMessage = async (
    text: string,
    activeScenario: AccountingScenarioState | null,
    userMsg: ChatMessage,
    retryHistory?: ChatMessage[],
    options?: { startNewScenario?: boolean; useProvidedScenario?: boolean }
  ) => {
    if (requestControllerRef.current) return;
    const requestBoundaryMessageId = options?.startNewScenario || !analysisStartMessageId
      ? userMsg.id
      : analysisStartMessageId;
    const requestController = new AbortController();
    requestControllerRef.current = requestController;
    if (requestBoundaryMessageId !== analysisStartMessageId) setAnalysisStartMessageId(requestBoundaryMessageId);
    if (options?.startNewScenario) {
      retainedCommittedJournalRef.current = committedJournalScenario;
      setScenario(null);
      if (committedJournalScenario) setActiveTab('entries');
    }
    setIsLoading(true);
    const isJournalRecall = isJournalDisplayRequest(text);
    if (!isJournalRecall) setCurrentJournalQuery(null);
    setAppliedOutputPreference(isJournalRecall ? { ...outputPreference, journal: true } : outputPreference);
    try {
      const recallEvidenceTexts = buildAnalysisConversationHistory(messages, requestBoundaryMessageId)
        .filter(message => message.sender === 'user')
        .map(message => message.text);
      const journalRecallGroups = isJournalRecall
        ? getDisplayableUncommittedJournalGroups(
            activeScenario,
            standard,
            { evidenceTexts: recallEvidenceTexts },
            null
          )
        : [];
      const journalRecallProposal = journalRecallGroups.length > 0 ? activeScenario || undefined : undefined;
      const retainedJournalIsCurrent = Boolean(committedJournalScenario &&
        retainedCommittedJournalRef.current === committedJournalScenario);
      const requestScenario = journalRecallProposal
        ? null
        : options?.useProvidedScenario
          ? activeScenario
          : selectAccountingScenarioForRequest(
            text,
            activeScenario,
            !isJournalRecall && (retainedJournalIsCurrent || (analysisStartMessageId && !activeScenario))
              ? null
              : committedJournalScenario,
            options?.startNewScenario
          );
      const history = retryHistory || (options?.startNewScenario
        ? [userMsg]
        : messages.some(message => message.id === userMsg.id)
          ? messages
          : [...messages, userMsg]);
      const relevantChatHistory = buildAnalysisConversationHistory(
        history,
        requestBoundaryMessageId
      );
      const requestedOutput = outputPreference.journal || outputPreference.statutory || outputPreference.shareStructure
        ? outputPreference
        : undefined;
      // Handle only the import here. Provider errors and cancellations follow
      // the normal request path, and no request is replayed on refresh.
      const loaded = await loadQueryModule().catch(() => null);
      requestController.signal.throwIfAborted();
      if (!loaded) {
        if (requestControllerRef.current !== requestController) return;
        setMessages(prev => [...prev, {
          id: 'module-' + Date.now(), sender: 'assistant', timestamp: getSingaporeTimestamp(),
          text: 'Part of the app couldn’t load. Check your connection and refresh. Your question hasn’t been sent to the AI provider.',
          recoveryMessageId: userMsg.id
        }]);
        return;
      }
      const { processAccountingQuery } = loaded;
      const response = await processAccountingQuery(
        text,
        requestScenario,
        standard,
        providerSettings,
        providerSettings.gemini.model,
        relevantChatHistory,
        requestedOutput,
        undefined,
        journalRecallProposal,
        requestController.signal
      );
      if (requestControllerRef.current !== requestController) return;
      if (requestController.signal.aborted) {
        const cancellationError = new Error('This request was canceled.');
        cancellationError.name = 'AbortError';
        throw cancellationError;
      }

      const responseBoundaryMessageId = response.conversationBoundaryMessageId || requestBoundaryMessageId;
      const responseChangedBoundary = responseBoundaryMessageId !== requestBoundaryMessageId;
      if (response.conversationBoundaryMessageId) setAnalysisStartMessageId(response.conversationBoundaryMessageId);
      if (responseChangedBoundary) {
        retainedCommittedJournalRef.current = committedJournalScenario;
      }

      if (response.providerStatus === 'FAILED' || response.imageAnalysisFailed || response.advisoryFailureStatus) {
        const responseScenario = response.scenarioState;
        const isCurrentResponseScenario = responseScenario.rawQuery.trim() === text.trim();
        const engineJournalScenario = response.deterministicJournalScenario;
        const committedResponseScenario = response.advisoryFailureStatus && response.providerStatus !== 'FAILED' &&
          engineJournalScenario?.rawQuery.trim() === text.trim() && engineJournalScenario.directGroups?.length
          ? engineJournalScenario
          : null;
        const hasValidatedConditionalJournal = Boolean(
          !committedResponseScenario &&
          response.advisoryFailureStatus &&
          response.providerStatus !== 'FAILED' &&
          isCurrentResponseScenario &&
          responseScenario.directGroups?.length &&
          responseScenario.directGroups.every(
            group => group.isBalanced && (group.authorityStatus === 'DETERMINISTIC' || group.authorityStatus === 'CONDITIONAL')
          )
        );
        const responseHasCurrentJournal = Boolean(committedResponseScenario);
        const responseHasCurrentFacts = Boolean(response.advisoryFailureStatus && response.providerStatus !== 'FAILED' &&
          isCurrentResponseScenario && (responseScenario.missingFields?.length || responseScenario.missingFacts?.length));
        const failureScenarioBase = responseHasCurrentJournal && engineJournalScenario
          ? { ...(isCurrentResponseScenario ? responseScenario : engineJournalScenario),
              directGroups: engineJournalScenario.directGroups,
              committedDirectGroups: engineJournalScenario.committedDirectGroups,
              projectedGroups: undefined,
              isHypothetical: false }
          : hasValidatedConditionalJournal
            ? responseScenario
            : responseHasCurrentFacts ? responseScenario : null;
        const failureScenario = failureScenarioBase
          ? {
            ...failureScenarioBase,
            officialAnswerLinks: responseScenario.officialAnswerLinks || extractOfficialAnswerLinks(response.messageText)
          }
          : responseChangedBoundary ? null : requestScenario;
        const failureHasUnresolvedJournalFacts = Boolean(!responseHasCurrentJournal && !responseScenario.isComplete &&
          (responseScenario.missingFacts?.length || responseScenario.missingFields?.length) &&
          responseScenario.directGroups?.some(group => group.lines.length > 0));
        const failureText = failureHasUnresolvedJournalFacts ? createChatPreview(response.messageText, responseScenario) : response.messageText;
        if (responseChangedBoundary) {
          setScenario(null);
          if (committedJournalScenario) setActiveTab('entries');
        }
        if ((responseHasCurrentJournal || hasValidatedConditionalJournal || responseHasCurrentFacts) && failureScenario) {
          setScenario(failureScenario);
          if (responseHasCurrentJournal && committedResponseScenario) {
            setCommittedJournalScenario(committedResponseScenario);
            setCurrentJournalQuery(engineJournalScenario?.rawQuery || null);
          }
          if (responseHasCurrentJournal || hasValidatedConditionalJournal) setActiveTab('entries');
        }
        setMessages((prev) => [...prev, {
          id: `asst-${Date.now()}`, sender: 'assistant', timestamp: getSingaporeTimestamp(),
          text: failureText,
          fullText: response.messageText,
          displayFullAnswer: response.displayFullAnswer && !failureHasUnresolvedJournalFacts,
          scenarioSnapshot: failureScenario || undefined,
          advisoryFailureStatus: response.advisoryFailureStatus,
          advisoryRetryPayload: response.advisoryFailureStatus
            ? { text, scenarioSnapshot: responseChangedBoundary ? null : requestScenario, originalUserMessageId: userMsg.id }
            : undefined,
          retryPayload: response.imageAnalysisFailed ? { text, images: userMsg.images || [] } : undefined
        }]);
        return;
      }

      const answerState: AccountingScenarioState = {
        ...response.scenarioState,
        officialAnswerLinks: response.scenarioState.officialAnswerLinks || extractOfficialAnswerLinks(response.messageText)
      };
      if (!response.conversationBoundaryMessageId && options?.startNewScenario) {
        setAnalysisStartMessageId(userMsg.id);
      }
      if (!isJournalRecall) {
        setScenario(answerState);
        const commitCandidate = response.deterministicJournalScenario ?? answerState;
        const nextCommittedScenario = updateCommittedJournalScenario(
          options?.startNewScenario ? null : committedJournalScenario,
          commitCandidate,
          standard,
          options?.startNewScenario,
          {
            rawQuery: text,
            clarificationScenario: requestScenario,
            evidenceTexts: relevantChatHistory
              .filter(message => message.sender === 'user')
              .map(message => message.text)
          }
        );
        setCommittedJournalScenario(nextCommittedScenario);
        setCurrentJournalQuery(nextCommittedScenario && nextCommittedScenario !== (options?.startNewScenario ? null : committedJournalScenario)
          ? (commitCandidate.rawQuery || answerState.rawQuery)
          : null);
      }

      if (isJournalRecall) setActiveTab('entries');
      else if (outputPreference.journal && !outputPreference.statutory) setActiveTab('entries');
      else if (outputPreference.statutory && !outputPreference.journal) setActiveTab('compliance');
      else if (
        answerState.queryIntent === 'STATUTORY_ADVISORY' ||
        (!answerState.directGroups?.some((g) => g.lines.length > 0) &&
          ((answerState.statutoryAdvisory && answerState.statutoryAdvisory.length > 0) ||
            answerState.accountingTreatmentSummary || answerState.singaporeTaxTreatmentSummary || answerState.regulatoryMandatesSummary))
      ) setActiveTab('compliance');
      else if (answerState.directGroups?.some((g) => g.lines.length > 0)) setActiveTab('entries');

      const hasUnresolvedJournalFacts = Boolean(!answerState.isComplete && !answerState.hasCompleteDeterministicJournal &&
        !response.deterministicJournalScenario && answerState.missingFacts?.length &&
        answerState.directGroups?.some(group => group.lines.length > 0));
      const displayFullAnswer = Boolean(response.displayFullAnswer && !hasUnresolvedJournalFacts);
      setMessages((prev) => [...prev, {
        id: `asst-${Date.now()}`, sender: 'assistant', timestamp: getSingaporeTimestamp(),
        text: displayFullAnswer ? response.messageText : createChatPreview(response.messageText, answerState, response.clarifications), fullText: response.messageText,
        scenarioSnapshot: answerState, clarificationPrompt: response.clarifications,
        displayFullAnswer,
        advisoryFailureStatus: response.advisoryFailureStatus,
        advisoryRetryPayload: response.advisoryFailureStatus
          ? { text, scenarioSnapshot: requestScenario, originalUserMessageId: userMsg.id }
          : undefined,
        retryPayload: response.imageAnalysisFailed ? { text, images: userMsg.images || [] } : undefined
      }]);
    } catch (err: any) {
      if (requestControllerRef.current !== requestController) return;
      if (requestController.signal.aborted || err?.name === 'RequestTimeoutError' || err?.name === 'AbortError') {
        const message = err?.name === 'RequestTimeoutError'
          ? 'This request exceeded its processing deadline. Your last committed journal was preserved.'
          : 'This request was canceled. Your last committed journal was preserved.';
        setMessages((prev) => [...prev, { id: `err-${Date.now()}`, sender: 'assistant', timestamp: getSingaporeTimestamp(), text: message }]);
        return;
      }
      setMessages((prev) => [...prev, { id: `err-${Date.now()}`, sender: 'assistant', timestamp: getSingaporeTimestamp(), text: `⚠️ **Processing Error**: ${err?.message || 'Unable to process query'}` }]);
    } finally {
      if (requestControllerRef.current === requestController) {
        requestControllerRef.current = null;
        setIsLoading(false);
      }
    }
  };

  const handleRetryAiAnswer = (text: string, scenarioSnapshot: AccountingScenarioState | null, originalUserMessageId: string) => {
    if (requestControllerRef.current || pendingRelation || isLoading || !canRetryFailedAnswer(messages, originalUserMessageId)) return;
    const currentAnalysisHistory = buildAnalysisConversationHistory(messages, analysisStartMessageId);
    if (!currentAnalysisHistory.some(message => message.id === originalUserMessageId && message.sender === 'user')) return;
    const retryHistory = buildRetryConversationHistory(messages, originalUserMessageId);
    const originalUserMessage = retryHistory.at(-1);
    if (!originalUserMessage) return;
    // Restore the scenario and conversation prefix captured before the failed turn.
    void processMessage(text, scenarioSnapshot, originalUserMessage, retryHistory, { useProvidedScenario: true });
  };

  const handleSendMessage = async (text: string, images: ChatImageAttachment[] = []) => {
    if (requestControllerRef.current || pendingRelation || isLoading) return;
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      sender: 'user',
      timestamp: getSingaporeTimestamp(),
      text,
      images: images.length > 0 ? images : undefined
    };

    setMessages((prev) => [...prev, userMsg]);
    const currentAnalysisHistory = buildAnalysisConversationHistory(messages, analysisStartMessageId);
    const latestAnalysisQuestion = [...currentAnalysisHistory].reverse().find(message => message.sender === 'user');
    const relationScenario: AccountingScenarioState | null = scenario || (latestAnalysisQuestion ? {
      scenarioType: 'UNRECOGNIZED',
      rawQuery: latestAnalysisQuestion.text,
      transactionTitle: 'Current analysis',
      functionalCurrency: 'SGD',
      transactionCurrency: 'SGD',
      directGroups: [],
      missingFields: [],
      isComplete: false
    } : null);
    const relation = assessConversationRelation(
      text,
      relationScenario,
      analysisStartMessageId ? null : committedJournalScenario
    );
    if (relation === 'AMBIGUOUS') {
      setPendingRelation({ text, userMessage: userMsg });
      setMessages((prev) => [...prev, {
        id: `relation-${Date.now()}`, sender: 'assistant', timestamp: getSingaporeTimestamp(), relationPrompt: true,
        text: 'Is this related to the previous transaction? I can continue its accounting treatment, or start a separate analysis.'
      }]);
      return;
    }
    const startNewScenario = relation === 'NEW';
    await processMessage(text, scenario, userMsg, undefined, { startNewScenario });
  };

  const handleResolveRelation = (isRelated: boolean) => {
    if (!pendingRelation || requestControllerRef.current || isLoading) return;
    const pending = pendingRelation;
    setPendingRelation(null);
    void processMessage(pending.text, isRelated ? scenario : null, pending.userMessage, undefined, { startNewScenario: !isRelated });
  };

  const handleSelectSuggestion = (fieldKey: string, value: number | string) => {
    if (!scenario || requestControllerRef.current || pendingRelation || isLoading) return;
    if (fieldKey === 'paymentCounterAccount' || (fieldKey === 'paymentMethod' && scenario.scenarioType === 'PAYMENT_REVIEW')) {
      const last = messages.at(-1);
      if (last?.scenarioSnapshot !== scenario || typeof value !== 'string') return;
      const draft = resolvePaymentChoice(scenario, value);
      if (!draft) return;
      setScenario(draft.scenarioState);
      setActiveTab('entries');
      const timestamp = getSingaporeTimestamp();
      const id = Date.now();
      setMessages(prev => [...prev,
        { id: `choice-${id}`, sender: 'user', timestamp, text: `Use ${value} for this draft.` },
        { id: `draft-${id}`, sender: 'assistant', timestamp, text: draft.messageText, displayFullAnswer: true,
          scenarioSnapshot: draft.scenarioState }
      ]);
      return;
    }
    void handleSendMessage(String(value));
  };

  const handleScenarioChange = (updated: AccountingScenarioState) => {
    setScenario(updated);
    const nextCommittedScenario = updateCommittedJournalScenario(committedJournalScenario, updated, standard);
    setCommittedJournalScenario(nextCommittedScenario);
    setCurrentJournalQuery(nextCommittedScenario && nextCommittedScenario !== committedJournalScenario ? updated.rawQuery : null);
  };

  const handleResetToDefaults = () => {
    if (requestControllerRef.current || isLoading) return;
    setScenario(null);
    setCommittedJournalScenario(null);
    setCurrentJournalQuery(null);
    retainedCommittedJournalRef.current = null;
    setAnalysisStartMessageId(null);
    setPendingRelation(null);
  };

  const handleCancelRequest = () => {
    requestControllerRef.current?.abort();
  };

  const computed = scenario
    ? calculateDoubleEntries(scenario, standard)
    : { groups: [], financialImpact: { totalAssetsDelta: 0, totalLiabilitiesDelta: 0, totalEquityDelta: 0, pnlImpact: 0, ociImpact: 0, functionalCurrency: 'SGD' } };
  const committedJournal = committedJournalScenario
    ? calculateDoubleEntries(committedJournalScenario, standard)
    : { groups: [], financialImpact: { totalAssetsDelta: 0, totalLiabilitiesDelta: 0, totalEquityDelta: 0, pnlImpact: 0, ociImpact: 0, functionalCurrency: 'SGD' } };
  const activeUserTexts = buildAnalysisConversationHistory(messages, analysisStartMessageId)
    .filter(message => message.sender === 'user')
    .map(message => message.text);
  const currentUncommittedGroups = getDisplayableUncommittedJournalGroups(
    scenario,
    standard,
    { evidenceTexts: activeUserTexts },
    null
  );
  const displayedJournalScenario = scenario?.isHypothetical || currentUncommittedGroups.length > 0
    ? scenario
    : committedJournalScenario;
  const isShowingPreviousJournal = Boolean(committedJournalScenario && displayedJournalScenario === committedJournalScenario &&
    currentJournalQuery !== committedJournalScenario.rawQuery);
  const displayedJournal = scenario?.isHypothetical
    ? computed
    : currentUncommittedGroups.length > 0
      ? { ...computed, groups: currentUncommittedGroups }
      : committedJournal;
  const hasJournal = displayedJournal.groups.some((group) => group.lines.length > 0);
  const showJournal = hasJournal && !(appliedOutputPreference.statutory && !appliedOutputPreference.journal);
  const showStatutory = !(appliedOutputPreference.journal && !appliedOutputPreference.statutory);
  const currentAuthorityPresentation = scenario && hasCurrentAuthorityEvidencePresentation(
    scenario.authorityEvidencePresentation, scenario.rawQuery
  ) ? scenario.authorityEvidencePresentation : undefined;
  const hasScenarioPanel = Boolean(scenario && (
    (scenario.statutoryAdvisory && scenario.statutoryAdvisory.length > 0) ||
    currentAuthorityPresentation ||
    hasCurrentIrasEvidencePresentation(scenario.irasEvidencePresentation, scenario.rawQuery, scenario.primaryDomain, scenario.queryIntent) ||
    scenario.accountingTreatmentSummary ||
    scenario.singaporeTaxTreatmentSummary ||
    scenario.regulatoryMandatesSummary
  ));

  return (
    <div className="min-h-screen bg-workspace-canvas text-workspace-text flex flex-col font-sans transition-colors duration-200">
      {/* App Header */}
      <Header
        theme={theme}
        onThemeToggle={handleThemeToggle}
        providerSettings={providerSettings}
        onProviderSettingsSave={handleProviderSettingsSave}
        fontSize={fontSize}
        onFontSizeChange={setFontSize}
      />

      {/* Main Container */}
      <main className="flex-1 max-w-[1504px] w-full mx-auto px-3 sm:px-6 lg:px-8 pt-4 sm:pt-5 pb-10 sm:pb-8 space-y-4 sm:space-y-5">
        <section className="space-y-1">
          <h2 className="text-2xl sm:text-[1.65rem] font-semibold tracking-tight text-workspace-text">Accounting workspace</h2>
          <p className="text-sm sm:text-base text-workspace-muted">Work through transactions, journals, and statutory guidance in one place.</p>
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6 items-stretch">
          <div className="h-[580px] sm:h-[680px] lg:h-[750px]">
            <ChatPanel
              messages={messages}
              onSendMessage={handleSendMessage}
              onRetryMessage={handleSendMessage}
              onRetryAiAnswer={handleRetryAiAnswer}
              onSelectSuggestion={handleSelectSuggestion}
              onResolveRelation={handleResolveRelation}
              onCancelRequest={handleCancelRequest}
              isLoading={isLoading}
              isAwaitingRelation={Boolean(pendingRelation)}
              outputPreference={outputPreference}
              onOutputPreferenceChange={setOutputPreference}
            />
          </div>

          <div className="min-w-0">
            {scenario || committedJournalScenario ? (
              <div className="space-y-5 sm:space-y-6">
                {/* Structured Parameters Panel */}
                {scenario && (
                  <InputHandlerPanel
                    scenario={scenario}
                    onScenarioChange={handleScenarioChange}
                    onResetToDefaults={handleResetToDefaults}
                    resetDisabled={isLoading}
                  />
                )}
                {scenario?.imageEvidence && scenario.imageEvidence.length > 0 && <ImageEvidencePanel evidence={scenario.imageEvidence} />}

                {/* View Switcher Tabs */}
                {(showJournal || hasScenarioPanel) && (
                  <div className="space-y-4">
                    <div className="flex items-center gap-1 sm:gap-2 border-b border-workspace-border dark:border-workspace-border bg-workspace-panel px-2 sm:px-3 pt-2 rounded-t-xl overflow-x-auto no-scrollbar shadow-xs">
                      {showJournal && (
                        <button
                          onClick={() => setActiveTab('entries')}
                          className={`flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 sm:py-2.5 text-xs font-semibold border-b-2 transition-all whitespace-nowrap ${
                            activeTab === 'entries'
                              ? 'border-workspace-accent text-workspace-accent-text dark:border-workspace-accent dark:text-workspace-accent-text'
                              : 'border-transparent text-workspace-muted dark:text-workspace-muted hover:text-slate-800 dark:hover:text-slate-200'
                          }`}
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                          Double Entry Journal
                        </button>
                      )}

                      {showStatutory && <button
                        onClick={() => setActiveTab('compliance')}
                        className={`flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 sm:py-2.5 text-xs font-semibold border-b-2 transition-all whitespace-nowrap ${
                          activeTab === 'compliance' || !hasJournal
                            ? 'border-workspace-accent text-workspace-accent-text dark:border-workspace-accent dark:text-workspace-accent-text'
                            : 'border-transparent text-workspace-muted dark:text-workspace-muted hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                      >
                        <BookCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                        Statutory Citations & Directives
                      </button>}
                    </div>

                    {/* Tab Content */}
                    {activeTab === 'entries' && showJournal && (
                      <JournalTable
                        groups={displayedJournal.groups}
                        standard={standard}
                        functionalCurrency={displayedJournalScenario?.functionalCurrency || 'SGD'}
                        scenarioType={displayedJournalScenario?.scenarioType}
                        assumptions={displayedJournalScenario?.assumptions}
                        previousJournal={isShowingPreviousJournal}
                      />
                    )}

                    {showStatutory && scenario && (activeTab === 'compliance' || !showJournal) && (
                      <Suspense fallback={<p role="status">Loading statutory guidance…</p>}>
                        <ComplianceRationale
                          citations={(() => {
                            const all = [
                              ...computed.groups.flatMap((g) => g.citations),
                              ...(scenario.directGroups?.[0]?.citations || [])
                            ];
                            const seen = new Set<string>();
                            return all.filter((c) => {
                              const k = `${(c.standard || '').toLowerCase()}-${(c.paragraph || '').toLowerCase()}-${(c.officialSourceUrl || '').toLowerCase()}`;
                              if (seen.has(k)) return false;
                              seen.add(k);
                              return true;
                            });
                          })()}
                          advisories={scenario.statutoryAdvisory}
                          officialAnswerLinks={scenario.officialAnswerLinks}
                          standard={standard}
                          classification={scenario.classification}
                          primaryDomain={scenario.primaryDomain}
                          assumptions={scenario.assumptions}
                          accountingTreatmentSummary={scenario.accountingTreatmentSummary}
                          singaporeTaxTreatmentSummary={scenario.singaporeTaxTreatmentSummary}
                          regulatoryMandatesSummary={scenario.regulatoryMandatesSummary}
                          effectiveDateOrTiming={scenario.effectiveDateOrTiming}
                          uncertaintyDisclaimer={scenario.uncertaintyDisclaimer}
                          irasEvidencePresentation={scenario.irasEvidencePresentation}
                          authorityEvidencePresentation={currentAuthorityPresentation}
                          rawQuery={scenario.rawQuery}
                          queryIntent={scenario.queryIntent}
                        />
                      </Suspense>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <WorkspaceEmptyState />
            )}
          </div>
        </div>
      </main>
      {outputPreference.shareStructure && (
        <div className="max-w-[1504px] w-full mx-auto px-3 sm:px-6 lg:px-8 pb-12">
          <Suspense fallback={<p role="status">Loading share-transfer calculator…</p>}>
            <ShareTransferCalculator scenario={scenario} />
          </Suspense>
        </div>
      )}

            {/* Footer */}
      <footer className="bg-white/80 dark:bg-workspace-panel border-t border-workspace-border dark:border-workspace-border py-4 text-center text-xs text-workspace-muted dark:text-workspace-muted">
        <div className="max-w-[1504px] mx-auto flex flex-col items-center justify-between gap-3 px-4 sm:flex-row">
        <p className="text-center sm:text-left">
          Universal Accounting & Singapore Statutory Engine • Grounded in IRAS, ACRA, CPF Board, MOM, MAS & Singapore Statutes • ECB Spot rates via Frankfurter API
        </p>
        <FeedbackDialog messages={messages} scenario={scenario} providerSettings={providerSettings} theme={theme} fontSize={fontSize} outputPreference={outputPreference} />
        </div>
      </footer>
    </div>
  );
};

export default App;
