import type { AuthoritativeSourceRecord } from '../standards/unifiedSourceModel';
import type { SharedDocumentAdmissionOptions } from '../standards/sharedDocumentAdmission';
import {
  type ISourceRetriever,
  type SourceRetrievalQuery,
  isAnswerGroundingEligibleSource,
  matchesSourceRetrievalTopics
} from './sourceRetriever';
import { CompositeSourceRetriever, defaultCompositeSourceRetriever } from './compositeSourceRetriever';
import { ProvisionChunker, defaultProvisionChunker, type VerifiedChunk } from './provisionChunker';
import { DeterministicLocalEmbeddingService, defaultEmbeddingService } from './localVectorizer';
import { DeterministicVectorIndex, defaultVectorIndex, type VectorIndexSnapshotMetadata } from './vectorIndex';
import { HybridRetriever, type HybridSearchResult } from './hybridRetriever';
import { DeterministicReranker, defaultDeterministicReranker } from './deterministicReranker';
import { QueryTopicResolver, defaultQueryTopicResolver } from './queryTopicResolver';
import { RetrievalTelemetryRecorder, type RetrievalTelemetry } from './retrievalTelemetry';
import type { SourceVersioningManager } from '../standards/sourceVersioning';
import { SourceFreshnessManager } from '../standards/sourceFreshnessManager';
import { defaultTargetDateResolver } from './targetDateResolver';
import { evaluateEvidenceQuality, isIrasEvidenceRequest } from './evidenceQualityGate';

/**
 * Advanced Hybrid Source Retriever.
 *
 * Architecture:
 * 1. Coordinates CompositeSourceRetriever, ProvisionChunker, DeterministicVectorIndex,
 *    HybridRetriever, DeterministicReranker, and QueryTopicResolver.
 * 2. Admission & Hard Eligibility Gates: Only Phase 4 approved records/chunks enter index.
 * 3. Exact 55/45 + RRF Deterministic Reranking.
 * 4. Phase 4 Lifecycle Hook: refreshFromRegistry() keeps vector index in sync with
 *    immutable version ledger. Staged candidate packages remain strictly isolated.
 */
export class AdvancedSourceRetriever implements ISourceRetriever {
  private compositeRetriever: CompositeSourceRetriever;
  private chunker: ProvisionChunker;
  private embeddingService: DeterministicLocalEmbeddingService;
  private vectorIndex: DeterministicVectorIndex;
  private hybridRetriever: HybridRetriever;
  private reranker: DeterministicReranker;
  private topicResolver: QueryTopicResolver;
  private versioningManager: SourceVersioningManager;

  private allChunks: VerifiedChunk[] = [];
  private chunksByRecordId: Map<string, VerifiedChunk[]> = new Map();
  private lastTelemetry?: RetrievalTelemetry;

  constructor(
    compositeRetriever: CompositeSourceRetriever = defaultCompositeSourceRetriever,
    chunker: ProvisionChunker = defaultProvisionChunker,
    embeddingService: DeterministicLocalEmbeddingService = defaultEmbeddingService,
    vectorIndex: DeterministicVectorIndex = defaultVectorIndex,
    reranker: DeterministicReranker = defaultDeterministicReranker,
    topicResolver: QueryTopicResolver = defaultQueryTopicResolver,
    versioningManager: SourceVersioningManager = compositeRetriever.getVersioningManager()
  ) {
    this.compositeRetriever = compositeRetriever;
    this.chunker = chunker;
    this.embeddingService = embeddingService;
    this.vectorIndex = vectorIndex;
    this.reranker = reranker;
    this.topicResolver = topicResolver;
    this.versioningManager = versioningManager;

    this.hybridRetriever = new HybridRetriever(this.vectorIndex, this.embeddingService);

    // Initial build of vector index from currently approved registry
    this.refreshFromRegistry();
  }

  /**
   * Refreshes vector index and chunks from approved registry records.
   * Isolates staged candidates: only VERIFIED and valid historical records enter.
   */
  public refreshFromRegistry(
    customLedgerHeadHash?: string,
    customRegistryVersionId?: string
  ): VectorIndexSnapshotMetadata {
    // 1. Get approved records from composite retriever's active ledger
    const activeRecords = this.compositeRetriever.findSourcesByStandardOrAct('');
    const ledgerHeadHash = customLedgerHeadHash || this.versioningManager.getLedgerHeadHash();
    const registryVersionId = customRegistryVersionId || 'active-ledger-v1';

    // 2. Chunk eligible records
    this.allChunks = [];
    this.chunksByRecordId.clear();

    for (const record of activeRecords) {
      if (record.sourceStatus === 'VERIFIED' || record.sourceStatus === 'HISTORICAL') {
        const chunks = this.chunker.chunkRecord(record);
        this.allChunks.push(...chunks);
        this.chunksByRecordId.set(record.id, chunks);
      }
    }

    // 3. Build Vector Index
    const snapshot = this.vectorIndex.build(this.allChunks, ledgerHeadHash, registryVersionId);
    return snapshot;
  }

  public getVectorIndex(): DeterministicVectorIndex {
    return this.vectorIndex;
  }

  public getEmbeddingService(): DeterministicLocalEmbeddingService {
    return this.embeddingService;
  }

  public getSnapshotMetadata(): VectorIndexSnapshotMetadata {
    return this.vectorIndex.getSnapshotMetadata();
  }

  public getVersioningManager(): SourceVersioningManager {
    return this.versioningManager;
  }

  public getLastTelemetry(): RetrievalTelemetry | undefined {
    return this.lastTelemetry;
  }

  public getSourceById(
    id: string,
    admissionOptions: SharedDocumentAdmissionOptions = {}
  ): AuthoritativeSourceRecord | undefined {
    return this.compositeRetriever.getSourceById(id, admissionOptions);
  }

  public findSourcesByStandardOrAct(
    standardOrActCode: string,
    paragraphOrSection?: string,
    admissionOptions: SharedDocumentAdmissionOptions = {}
  ): AuthoritativeSourceRecord[] {
    return this.compositeRetriever.findSourcesByStandardOrAct(standardOrActCode, paragraphOrSection, admissionOptions);
  }

  /**
   * Executes advanced hybrid retrieval returning ranked chunks with exact scores and telemetry.
   */
  public async retrieveHybridChunks(
    retrievalQuery: SourceRetrievalQuery
  ): Promise<{ results: HybridSearchResult[]; lexicalRecords: AuthoritativeSourceRecord[]; telemetry: RetrievalTelemetry }> {
    const queryId = `q_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const snapshot = this.vectorIndex.getSnapshotMetadata();
    const recorder = new RetrievalTelemetryRecorder(
      queryId,
      snapshot.indexVersion,
      this.embeddingService.vectorizerVersion
    );

    if (retrievalQuery.semanticContext) {
      recorder.recordSemanticContext(retrievalQuery.semanticContext);
    }

    recorder.startTimer('total');

    // 1. Lexical Path via Composite Retriever
    recorder.startTimer('lexical');
    const lexicalRecords = await this.compositeRetriever.retrieveSources(retrievalQuery);

    // Map retrieved records to their verified chunks with scoring
    const lexicalMatches: Array<{
      chunk: VerifiedChunk;
      parentRecord: AuthoritativeSourceRecord;
      score: number;
    }> = [];

    lexicalRecords.forEach((rec, recIdx) => {
      const chunks = this.chunksByRecordId.get(rec.id) || this.chunker.chunkRecord(rec);
      const baseRecScore = Math.max(10, 100 - (recIdx * 10));

      chunks.forEach((chunk, chunkIdx) => {
        // Higher chunk score if chunk contains specific keywords from query
        let chunkScore = baseRecScore;
        const qLower = retrievalQuery.query.toLowerCase();
        const tokens = qLower.split(/[\s,.;:!?/()]+/).filter(token => token.length >= 3);
        if (chunk.chunkText.toLowerCase().includes(qLower) || tokens.some(token => chunk.chunkText.toLowerCase().includes(token))) {
          chunkScore += 20;
        }
        lexicalMatches.push({
          chunk,
          parentRecord: rec,
          score: chunkScore - chunkIdx
        });
      });
    });
    recorder.stopTimer('lexical');

    // 2. Hybrid Retrieval & RRF Fusion
    recorder.startTimer('fusion');
    const hybridOutput = this.hybridRetriever.retrieveHybridCandidates(
      {
        query: retrievalQuery.query,
        domain: retrievalQuery.domain,
        authorities: retrievalQuery.authorities,
        targetDate: retrievalQuery.targetDate,
        referenceDate: retrievalQuery.referenceDate,
        includeHistorical: retrievalQuery.includeHistorical
      },
      lexicalMatches,
      (id) => {
        const record = this.compositeRetriever.getSourceById(id);
        return record && matchesSourceRetrievalTopics(record, retrievalQuery.topicIds) ? record : undefined;
      }
    );
    recorder.stopTimer('fusion');

    // 3. Deterministic Reranker with Topic Coverage
    recorder.startTimer('rerank');
    const topicDecomp = this.topicResolver.decomposeQuery(retrievalQuery.query, retrievalQuery.semanticContext);
    // Explicit canonical topic hints from classification augment semantic/lexical matches.
    // The registry is metadata for routing and ranking only; source eligibility, provenance,
    // evidence tier, and temporal checks continue to come from the source lifecycle.
    const explicitTopics = this.topicResolver.resolveTopicIds(retrievalQuery.topicIds ?? []);
    const topicsById = new Map([...topicDecomp.topics, ...explicitTopics].map(topic => [topic.id, topic]));
    const reranked = this.reranker.rerank(hybridOutput.candidates, {
      query: retrievalQuery.query,
      targetDate: retrievalQuery.targetDate,
      referenceDate: retrievalQuery.referenceDate,
      topics: [...topicsById.values()],
      includeHistorical: retrievalQuery.includeHistorical,
      semanticContext: retrievalQuery.semanticContext
    });
    recorder.stopTimer('rerank');

    for (const item of reranked) {
      if (item.semanticScoreExplanation) {
        recorder.recordSemanticEvaluation(item.chunk.id, item.semanticScoreExplanation);
      }
    }

    recorder.stopTimer('total');

    recorder.recordCounters({
      lexicalCandidates: lexicalMatches.length,
      denseCandidates: this.vectorIndex.size(),
      fusedCandidates: hybridOutput.candidates.length,
      rerankedCandidates: reranked.length,
      excludedUnverified: hybridOutput.excludedUnverified,
      excludedTemporalMismatch: hybridOutput.excludedTemporalMismatch,
      vectorIndexSize: this.vectorIndex.size()
    });

    const telemetry = recorder.getTelemetry();
    this.lastTelemetry = telemetry;

    return {
      results: reranked,
      lexicalRecords,
      telemetry
    };
  }

  /**
   * ISourceRetriever interface implementation.
   * Maps advanced hybrid retrieval back to deduplicated, authoritative parent records.
   * Prioritizes verified hybrid results, then includes approved baseline curated summaries.
   */
  public async retrieveSources(retrievalQuery: SourceRetrievalQuery): Promise<AuthoritativeSourceRecord[]> {
    const { results, lexicalRecords } = await this.retrieveHybridChunks(retrievalQuery);

    const seenRecordIds = new Set<string>();
    const records: AuthoritativeSourceRecord[] = [];

    // 1. First priority: Reranked verified hybrid records
    for (const r of results) {
      if (!seenRecordIds.has(r.parentRecord.id)) {
        seenRecordIds.add(r.parentRecord.id);
        records.push(r.parentRecord);
      }
    }

    // 2. Second priority: Approved baseline curated summaries / guidance from lexical search
    // Strictly excluding any unapproved candidate/staged updates or rejected sources
    for (const rec of lexicalRecords) {
      if (!seenRecordIds.has(rec.id)) {
        const lifecycle = rec.lifecycleState;
        if (
          lifecycle !== 'CANDIDATE' &&
          lifecycle !== 'STAGED' &&
          lifecycle !== 'REJECTED' &&
          (rec.sourceStatus as string) !== 'REJECTED'
        ) {
          seenRecordIds.add(rec.id);
          records.push(rec);
        }
      }
    }

    const referenceDate = retrievalQuery.referenceDate ?? SourceFreshnessManager.DEFAULT_REFERENCE_DATE;
    const targetDate = retrievalQuery.targetDate ??
      defaultTargetDateResolver.resolveTargetDate(retrievalQuery.query, referenceDate).targetDate;
    const admissionOptions: SharedDocumentAdmissionOptions = {
      targetDate,
      referenceDate,
      expectedAuthority: retrievalQuery.authorities?.length === 1 ? retrievalQuery.authorities[0] : undefined,
      expectedDomain: retrievalQuery.domain,
      applicabilityTarget: retrievalQuery.applicabilityTarget
    };
    const admittedRecords = records.filter(record =>
      isAnswerGroundingEligibleSource(record, this.versioningManager, admissionOptions));

    if (retrievalQuery.topicIds !== undefined && isIrasEvidenceRequest(retrievalQuery)) {
      const assessment = evaluateEvidenceQuality({
        query: retrievalQuery.query,
        topicIds: retrievalQuery.topicIds || [],
        records: admittedRecords,
        missingFacts: [],
        domain: retrievalQuery.domain,
        authorities: retrievalQuery.authorities,
        targetDate: retrievalQuery.targetDate,
        referenceDate: retrievalQuery.referenceDate
      });
      return assessment.eligibleRecords.slice(0, retrievalQuery.maxResults || 6);
    }
    return admittedRecords.slice(0, retrievalQuery.maxResults || 6);
  }
}

export const defaultAdvancedSourceRetriever = new AdvancedSourceRetriever();
