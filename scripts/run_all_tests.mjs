import { spawn } from 'child_process';
import os from 'node:os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const tsxCli = path.join(projectRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const testSuites = [
  { name: 'Advisory claim scope', file: 'test_advisory_claim_scope.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Book only contract', file: 'test_book_only_contract.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Borrowing evidence', file: 'test_borrowing_evidence.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Cash and accrual boundaries', file: 'test_cash_and_accrual_boundaries.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Economic events', file: 'test_economic_events.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Financial position context', file: 'test_financial_position_context.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Gst calculation recovery', file: 'test_gst_calculation_recovery.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Iras trading expenses', file: 'test_iras_trading_expenses.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Journal clarifications', file: 'test_journal_clarifications.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Mixed book guidance', file: 'test_mixed_book_guidance.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Mixed rule context', file: 'test_mixed_rule_context.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Partial collection', file: 'test_partial_collection.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Payment draft corrections', file: 'test_payment_draft_corrections.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Posting safety', file: 'test_posting_safety.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Proposal replacement', file: 'test_proposal_replacement.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Regulatory rollover', file: 'test_regulatory_rollover.mjs', layer: 'regulatory-updates', tier: 'full' },
  { name: 'AI-first Advisory Foundation', file: 'test_ai_first_advisory_phase1.mjs', layer: 'provider-resilience', tier: 'smoke' },
  { name: 'Whole-Request Deadline and Gemini Proxy Cancellation', file: 'test_request_deadline.mjs', layer: 'provider-resilience', tier: 'smoke' },
  { name: 'Evidence-Grounded Synthesis Claim Review', file: 'test_evidence_grounded_synthesis.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Evidence-Grounded Synthesis Production Pipeline', file: 'test_evidence_grounded_synthesis_pipeline.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Synthesis Numeric Provenance', file: 'test_synthesis_numeric_provenance.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Basic Bookkeeping Journal Templates', file: 'test_basic_bookkeeping.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Phase 1 Bookkeeping Stability & Multi-Turn Context', file: 'test_phase1_bookkeeping_stability.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Share Structure & Group Transfer Queries', file: 'test_share_structure_query.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Configured Provider Journal Independence', file: 'test_configured_journal_advisory_boundary.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Development Live Routing Regressions', file: 'test_development_live_routing.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Malformed Tax Response Safety', file: 'test_malformed_tax_response.mjs', layer: 'provider-resilience', tier: 'smoke' },
  { name: 'Double-Entry Reliability & Journal Integrity', file: 'test_double_entry_reliability.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Step 1 PPE, Trade Discount & Integrity Validation', file: 'test_step1_ppe_discount_integrity.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Step 1 Payroll & CPF Rate Accuracy', file: 'test_step1_payroll_cpf_accuracy.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Step 1 Lease Dates & IFRS 16 Accuracy', file: 'test_step1_lease_dates.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'FX Missing Facts and Rate Provenance', file: 'test_fx_missing_fact_integrity.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'AI Semantic Extraction & Schema Validation Gate', file: 'test_ai_semantic_extraction.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Semantic Question Understanding & Guarded Routing', file: 'test_semantic_question_understanding.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Statutory Review Topic Routing', file: 'test_statutory_review_topic_routing_20261028.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Statutory Review Application Routing', file: 'test_statutory_review_application_routing_20261028.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Statutory Review Date Roles', file: 'test_statutory_review_date_roles_20261028.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Statutory Review Fallback Intent', file: 'test_statutory_review_fallback_20261028.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Phase 6B Statutory Evidence and Offline Fallback', file: 'test_phase6_statutory_evidence.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Authority Evidence General Rule Status', file: 'test_authority_evidence_general_status_20261028.mjs', layer: 'ux-resilience', tier: 'smoke' },
  { name: 'Per-Issue Semantic Operation Contracts', file: 'test_semantic_operations.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Semantic Operation Intent Boundaries', file: 'test_semantic_intent_boundaries.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Semantic Intent Follow-Up Runner', file: 'test_semantic_intent_followup_runner.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Semantic Authority & Relief Evaluation Safety', file: 'test_semantic_authority_relief_evaluation.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'IRAS-First Release Gate', file: 'test_iras_first_release_gate.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'IRAS-First Runner Safety', file: 'test_iras_first_runner_safety.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Semantic Authority & Relief Contract', file: 'test_semantic_authority_relief_contract.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'IRAS-First Semantic Contract', file: 'test_iras_first_semantic_contract.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'CPF Relief Context and Private Expense Enumeration', file: 'test_iras_cpf_context_private_enumeration.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Routing Clause Topic Ownership', file: 'test_routing_clause_ownership.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Application-Derived Semantic Specificity', file: 'test_derived_semantic_specificity.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'IRAS Natural-Language Topic Resolution', file: 'test_iras_natural_language_resolution.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Factual Conjunction Residual Safety', file: 'test_factual_conjunction_residual.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Shared Whole-Question Residual Safety', file: 'test_shared_question_residuals.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'IRAS V2 Measurement and Timeout Safety', file: 'test_iras_v2_measurement_safety.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Versioned Semantic Question Wire Contract', file: 'test_semantic_wire_contract.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Semantic Provider JSON Schema & Wire Contract', file: 'test_semantic_provider_schema.mjs', layer: 'provider-resilience', tier: 'smoke' },
  { name: 'Semantic Wire-Format Evaluation Profile Safety', file: 'test_semantic_wire_format_evaluation.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Semantic Contract Follow-Up Runner', file: 'test_semantic_contract_followup_runner.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Material Issue Decomposition & Authority Ownership', file: 'test_material_issue_decomposition.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Authority Workstream Evidence Isolation & Coverage', file: 'test_authority_workstreams.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Phase 5 Gemini Baseline MOM and MAS', file: 'test_phase5_mom_mas_baseline.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Authority Semantic Concept Ownership', file: 'test_authority_semantic_concept_ownership.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Bounded Statutory Advisory Support', file: 'test_statutory_advisory_support.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS and ACRA Practical Rule Explanations', file: 'test_iras_acra_practical_rules.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'CPF and MAS Practical Rule Explanations', file: 'test_cpf_mas_practical_rules.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS GST Filing and CPF Contribution Practical Coverage', file: 'test_iras_cpf_coverage_rules.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'MOM Salary, ACRA Audit, and MAS VCFM Practical Coverage', file: 'test_mom_acra_mas_coverage_rules.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS and CPF Statutory Rule Expansion', file: 'test_iras_cpf_expansion_rules.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Statutory General-Rule Answerability', file: 'test_statutory_answerability_20261027.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'ACRA and MOM Practical Rule Development', file: 'test_acra_mom_practical_20261027.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS CPF and MAS Practical Rule Development', file: 'test_iras_cpf_mas_practical_20261027.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Statutory Knowledge Production Path', file: 'test_statutory_knowledge_pipeline_20261027.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'ACRA and MOM Source-backed Knowledge', file: 'test_acra_mom_knowledge_20261027b.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Five-family Statutory Workflow Source Proof', file: 'test_statutory_workflows_20261029.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Expanded Statutory Workflow Source Proof', file: 'test_statutory_workflow_expansions_20261030.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Statutory Multipart Request and Source Isolation', file: 'test_statutory_multipart_issue_refinements_20261030.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Mixed Goods Sale and MOM Journal Safety', file: 'test_mixed_sales_mom_journal_safety_20261101.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'CPF New PR and OW/AW Answerability', file: 'test_statutory_cpf_expansion_20261101.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Practical Statutory Router Refinements', file: 'test_statutory_practical_router_refinements_20261030.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Declared Commencement Source Scope Full Applications', file: 'test_statutory_commencement_scope_20261030.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Statutory Actual Answer Routing Repairs', file: 'test_statutory_review_application_answer_repairs_20261029.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Statutory Existing Rule Actual Application Mappings', file: 'test_statutory_review_application_existing_rule_mappings_20261029.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Statutory Practical Source Expansion Full Applications', file: 'test_statutory_priority3_source_expansions_20261030.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS and MAS Source-backed Knowledge', file: 'test_iras_mas_knowledge_20261027b.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Native WHT Filing and Treaty Production Proof', file: 'test_iras_wht_filing_treaty_production.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS General Rule Actual Application Path', file: 'test_iras_general_rule_actual_path_20261029.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'CPF Native Tables and Payroll Calculations', file: 'test_cpf_payroll_knowledge_20261027b.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Statutory Knowledge Native Production Path', file: 'test_statutory_knowledge_production_20261027b.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'MOM, ACRA and MAS Statutory Rule Expansion', file: 'test_mom_acra_mas_expansion_rules.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Statutory Expansion Production Path', file: 'test_statutory_expansion_pipeline.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Statutory Practical Rule Issue Binding', file: 'test_statutory_practical_issue_binding.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Five-authority Statutory Coverage Benchmark', file: 'test_statutory_coverage_benchmark.mjs', layer: 'coverage-governance', tier: 'smoke' },
  { name: 'Five-authority Statutory Coverage Fixture Replay', file: 'test_statutory_coverage_replay.mjs', layer: 'coverage-governance', tier: 'smoke' },
  { name: 'MOM Part IV Coverage Concept Support', file: 'test_mom_part_iv_concept_support.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Fetched Statutory Qualification Retention', file: 'test_statutory_fetched_qualification_retention.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Unmapped Accounting Rule Gap Fallback', file: 'test_unmapped_accounting_rule_gap_fallback.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Exact-Query Request Completeness Diagnostics', file: 'test_request_completeness_diagnostics.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Prospective Current Scope V2 Compatibility (Archived V4/V5/V8/V9 Controls)', file: 'test_current_scope_v2_archived_compatibility.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Semantic Residency Subject Diagnostic V4', file: 'test_semantic_residency_subject_diagnostic_v4.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'IRAS Mapped Evidence Diagnostic V4', file: 'test_iras_mapped_evidence_diagnostic_v4.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'IRAS Public GST Selection V3', file: 'test_iras_public_gst_selection_v3.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'IRAS Public GST Selection V4', file: 'test_iras_public_gst_selection_v4.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'IRAS Source Term Compatibility', file: 'test_iras_source_term_compatibility.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS General Rule Concept Support', file: 'test_iras_rule_concept_support.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Phase 5 Gemini Baseline Replay — IRAS', file: 'test_phase5_iras_gemini_baseline.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Private Expense Scoped Local-to-Mapped Fallback', file: 'test_private_expense_scoped_fallback.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Public Rule Forms', file: 'test_iras_public_rule_forms.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Defined Foreign-income Rule', file: 'test_iras_foreign_defined_income_rule.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS GST Opening Locator', file: 'test_iras_gst_opening_locator.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Supported Rule Quote Priority', file: 'test_iras_rule_quote_priority.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS WHT Overview Topic Binding', file: 'test_iras_wht_overview_topic_binding_current_scope.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS WHT Topicless Concept Ownership', file: 'test_iras_wht_topicless_concept_ownership.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Scoped Concept Coverage', file: 'test_iras_scoped_concept_coverage.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Requested Concept Fallback', file: 'test_iras_requested_concept_fallback.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Individual CPF Cash Top-up Workstream', file: 'test_iras_cpf_cash_top_up_individual_workstream.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Shared Page Claim Bindings', file: 'test_iras_shared_page_claim_bindings.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Multi-authority Issue Scoring', file: 'test_multi_authority_issue_scoring.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Prospective Multi-authority Issue Scoring V2', file: 'test_multi_authority_issue_scoring_v2.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Multi-authority Evaluation Runner Output Safety', file: 'test_multi_authority_runner_safety.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Semantic Reliability Experiment Harness', file: 'test_semantic_reliability_experiment.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Semantic Residency Diagnostic V3 Safety', file: 'test_semantic_residency_diagnostic.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Semantic Contract Diagnostics & Capture Runner Safety', file: 'test_semantic_contract_diagnostics.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Verification Receipt Export Durability & Integrity', file: 'test_verification_receipt_exporter.mjs', layer: 'evaluation-safety', tier: 'full' },
  { name: 'Cloudflare R2 Verification Receipt Sink Durability & Recovery', file: 'test_cloudflare_verification_receipt_sink.mjs', layer: 'evaluation-safety', tier: 'full' },
  { name: 'Reviewed Legacy R2 Harness Preparation Safety', file: 'test_r2_verification_harness.mjs', layer: 'evaluation-safety', tier: 'full' },
  { name: 'Resolver Coverage Contract & Compound Issue Isolation', file: 'test_resolver_coverage_contract.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Whole-Question Authority Evidence Presentation', file: 'test_authority_evidence_presentation.mjs', layer: 'ux-resilience', tier: 'smoke' },
  { name: 'Semantic Understanding & Routing', file: 'test_sidequest2_semantic_understanding.mjs', layer: 'input-understanding', tier: 'full' },
  { name: 'Multi-Turn Accounting State & Follow-Ups', file: 'test_followup_accounting_state.mjs', layer: 'conversation-state', tier: 'smoke' },
  { name: 'Phase 5 Integration & Semantics', file: 'test_sidequest2_phase5_integration.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Topic Resolver Semantics & Provenance Separation', file: 'test_topic_resolver_and_provenance.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Projection Builder No-Fabrication Invariants', file: 'test_projection_builder_invariants.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Payroll Amount Correction & CPF Journal', file: 'test_payroll_followup_correction.mjs', layer: 'conversation-state', tier: 'full' },
  { name: 'Conversational Payroll and Chat Presentation', file: 'test_conversational_payroll_and_chat.mjs', layer: 'ux-resilience', tier: 'smoke' },
  { name: 'Generic Fact Amendment Resolution', file: 'test_fact_amendment_service.mjs', layer: 'conversation-state', tier: 'full' },
  { name: 'Own-Equity versus Payroll Routing', file: 'test_own_equity_routing.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Semantic Routing Priority', file: 'test_semantic_routing_priority.mjs', layer: 'input-understanding', tier: 'full' },
  { name: 'MAS / IRAS Multi-authority Fund Incentive Routing', file: 'test_mas_funds_routing.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'Share Capital Consideration & Settlement', file: 'test_share_capital_payment_followup.mjs', layer: 'conversation-state', tier: 'full' },
  { name: 'Phase 5 Advanced Hybrid Retrieval & Vector Index', file: 'test_phase5_advanced_retrieval.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Authority and Domain Conjunctive Retrieval', file: 'test_retrieval_authority_domain_conjunction.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Labelled Retrieval Quality Evaluation', file: 'test_retrieval_quality_evaluation.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Provider Boundary Safety', file: 'test_provider_boundary_safety.mjs', layer: 'provider-resilience', tier: 'smoke' },
  { name: 'Gemini Provider Diagnostics Safety', file: 'test_gemini_provider_diagnostics.mjs', layer: 'provider-resilience', tier: 'smoke' },
  { name: 'Gemini Failure Chain Attribution', file: 'test_gemini_failure_diagnostics.mjs', layer: 'provider-resilience', tier: 'smoke' },
  { name: 'Latest Gemini Retained Offline Diagnostic', file: 'test_latest_gemini_offline_diagnostic.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Gemini Downstream V4 Semantic and Ownership Boundaries', file: 'test_gemini_downstream_repair_boundaries.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'Latest Nine-response Gemini Downstream Offline Replay', file: 'test_gemini_downstream_repair_replay.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'IRAS Scoped Fallback Evidence Reuse', file: 'test_iras_scoped_fallback_reuse.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Feedback Build Metadata', file: 'test_feedback_build_metadata.mjs', layer: 'ux-resilience', tier: 'smoke' },
  { name: 'iOS Small-Screen Input Focus Zoom', file: 'test_ios_focus_zoom.mjs', layer: 'ux-resilience', tier: 'smoke' },
  { name: 'Official Source Failure Safety', file: 'test_official_source_failure_safety.mjs', layer: 'provider-resilience', tier: 'smoke' },
  { name: 'Official Source Same-Origin Proxy & Feedback Diagnostics', file: 'test_official_source_proxy.mjs', layer: 'provider-resilience', tier: 'smoke' },
  { name: 'Shared Official Document Extraction', file: 'test_official_document_extraction.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Controlled Official Document Capture', file: 'test_official_document_capture.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'MAS Transport Investigation Diagnostic', file: 'test_mas_transport_diagnostic.mjs', layer: 'regulatory-updates', tier: 'smoke' },
  { name: 'Tagged PDF Paragraph Geometry', file: 'test_pdf_tagged_paragraphs.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Explicitly Bounded PDF Subsections and Linked Notes', file: 'test_pdf_bounded_subsections.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'MAS Bounded Subsection Preview Lifecycle', file: 'test_mas_subsection_preview_lifecycle.mjs', layer: 'regulatory-updates', tier: 'smoke' },
  { name: 'MAS Byte-backed Regulatory Update Lifecycle', file: 'test_mas_regulatory_lifecycle.mjs', layer: 'regulatory-updates', tier: 'smoke' },
  { name: 'Reviewed MAS Source Response Captures', file: 'test_reviewed_mas_documents.mjs', layer: 'regulatory-updates', tier: 'smoke' },
  { name: 'Targeted MAS Exact-byte Acceptance Recheck', file: 'test_mas_targeted_acceptance.mjs', layer: 'regulatory-updates', tier: 'smoke' },
  { name: 'Genuine MAS IID 04/2025 PDF Acceptance Checkpoint', file: 'test_mas_genuine_pdf_acceptance.mjs', layer: 'regulatory-updates', tier: 'smoke' },
  { name: 'Genuine MAS HTTP Provenance and Controlled Lifecycle Acceptance', file: 'test_mas_genuine_transport_lifecycle.mjs', layer: 'regulatory-updates', tier: 'smoke' },
  { name: 'Shared Approved Document Admission & Citations', file: 'test_shared_document_admission.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'ACRA B2 Captured Source Admission and Deadline Replay', file: 'test_acra_b2_managed_admission.mjs', layer: 'regulatory-updates', tier: 'smoke' },
  { name: 'ACRA Annual Return Filing Duty Evidence Scope', file: 'test_acra_annual_return_filing_duty_evidence_scope.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Phase 7 Coverage Registry', file: 'test_phase7_coverage_registry.mjs', layer: 'coverage-governance', tier: 'full' },
  { name: 'Singapore Knowledge Routing Benchmark', file: 'test_singapore_knowledge_benchmark.mjs', layer: 'coverage-governance', tier: 'smoke' },
  { name: 'Singapore Knowledge Foundation Registry and Routing', file: 'test_singapore_knowledge_foundation.mjs', layer: 'coverage-governance', tier: 'smoke' },
  { name: 'Singapore Consolidation Source Map and Local Routing', file: 'test_singapore_consolidation_source_map.mjs', layer: 'coverage-governance', tier: 'smoke' },
  { name: 'Verified Official Citation and Source-Map Fallback', file: 'test_verified_official_citation_fallback.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'SFRS(I) 9 Reviewed Knowledge Pack', file: 'test_sfrsi9_knowledge_pack.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Corporate Tax Treatment Pack', file: 'test_corporate_tax_treatment.mjs', layer: 'corporate-tax', tier: 'smoke' },
  { name: 'Phase 7 Remaining Topic Packs', file: 'test_phase7_remaining_packs.mjs', layer: 'coverage-governance', tier: 'full' },
  { name: 'Regulatory Update Scheduler', file: 'test_regulatory_update_scheduler.mjs', layer: 'regulatory-updates', tier: 'smoke' },
  { name: 'Personal Fine Conversation Boundary', file: 'test_conversation_boundary_personal_fine.mjs', layer: 'conversation-state', tier: 'smoke' },
  { name: 'Personal Fine Clarification & Journal Follow-Ups', file: 'test_director_personal_fine_followup.mjs', layer: 'conversation-state', tier: 'smoke' },
  { name: 'Conversation Relation Failsafe', file: 'test_conversation_relation_failsafe.mjs', layer: 'conversation-state', tier: 'smoke' },
  { name: 'GST Registration Measurement-Basis Follow-Up', file: 'test_gst_registration_measurement_basis.mjs', layer: 'conversation-state', tier: 'smoke' },
  { name: 'Deferred Tax Standards Boundary', file: 'test_deferred_tax_boundary.mjs', layer: 'conversation-state', tier: 'smoke' },
  { name: 'Official Tax Source Links', file: 'test_official_tax_source_links.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Missing Fact Guards', file: 'test_iras_missing_fact_guards.mjs', layer: 'input-understanding', tier: 'smoke' },
  { name: 'IRAS Verified Source Map and Fallback', file: 'test_iras_source_map.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Mapped Source Diagnostic V3 Safety', file: 'test_iras_mapped_source_diagnostic.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'CPF Sitemap Discovery', file: 'test_cpf_sitemap_discovery.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'ACRA Sitemap Discovery', file: 'test_acra_sitemap_discovery.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'MOM and MAS Official Sitemap Discovery', file: 'test_statutory_source_discovery.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'MAS CMS General Rule Evidence Support', file: 'test_mas_cms_rule_support.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Authority-level Discovery Progression', file: 'test_iras_authority_discovery.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS End-to-End Routing and Retrieval', file: 'test_iras_e2e_routing.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Evidence Quality Gate and Ranking', file: 'test_iras_evidence_quality_gate.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Claim-to-Evidence Verification', file: 'test_iras_claim_evidence_verifier.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS HTML Evidence Boundaries', file: 'test_iras_html_evidence_boundaries.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS Evidence Policy Pipeline', file: 'test_iras_evidence_pipeline.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'IRAS V4 Retained-response Offline Regression', file: 'test_iras_v4_retained_response_replay.mjs', layer: 'evaluation-safety', tier: 'smoke' },
  { name: 'IRAS Deterministic Applications', file: 'test_iras_application_evaluator.mjs', layer: 'corporate-tax', tier: 'smoke' },
  { name: 'Verified Source-Driven GST Calculation', file: 'test_verified_gst_calculation.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'IRAS Provisional Answer Pipeline', file: 'test_iras_end_to_end_provisional.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Business Equipment Acquisition', file: 'test_business_equipment_acquisition.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Inventory Event Sequence', file: 'test_event_sequence_inventory.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Sale and Leaseback Event Sequence', file: 'test_sale_leaseback_sequence.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Mixed-Domain Event Sequence', file: 'test_mixed_event_sequence.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Investment Event Sequence', file: 'test_investment_event_sequence.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Dated Investment Event Sequence', file: 'test_dated_investment_sequence.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Phase 4 Live Retrieval & Source Versioning', file: 'test_phase4_live_retrieval.mjs', layer: 'regulatory-updates', tier: 'full' },
  { name: 'Coverage & Temporal Invariants', file: 'test_phase3_coverage.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Sidequest Correction Pass', file: 'test_sidequest_correction.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Fast-Path Grounding', file: 'test_sidequest_1_1.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Advisory quality', file: 'test_advisory_quality.mjs', layer: 'ux-resilience', tier: 'full' },
  { name: 'Registry review and public guidance', file: 'test_registry_review.mjs', layer: 'ux-resilience', tier: 'full' },
  { name: 'Module recovery drafts', file: 'test_module_recovery.mjs', layer: 'ux-resilience', tier: 'full' },
  { name: 'Performance Architecture & Telemetry', file: 'test_performance_architecture.mjs', layer: 'ux-resilience', tier: 'full' },
  { name: 'Grounded Reasoning & Citations', file: 'test_grounded_reasoning.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Source-Backed Foundation', file: 'test_source_backed_architecture.mjs', layer: 'retrieval-evidence', tier: 'full' },
  { name: 'Singapore Statutory Engine', file: 'test_statutory_engine.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Universal Accounting Engine & FX', file: 'test_universal.mjs', layer: 'accounting-invariants', tier: 'full' },
  { name: 'Practical Statutory Synthesis Acceptance', file: 'test_synthesis_practical_answers.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Practical IRAS/GST Calculators & Option A Tiered Provenance', file: 'test_practical_iras_gst_and_option_a.mjs', layer: 'retrieval-evidence', tier: 'smoke' },
  { name: 'Journal coverage and payment direction', file: 'test_journal_coverage.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Asset measurement and references', file: 'test_asset_measurement.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Offline payment drafts', file: 'test_payment_draft.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Expense lifecycle', file: 'test_expense_lifecycle.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Source-bound journal events and conversation state', file: 'test_journal_plan.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Phase 6A Bookkeeping Lifecycle & Boundary Isolation', file: 'test_phase6_bookkeeping_lifecycle.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Multi-Event Accounting Engine V2 & FS Impact', file: 'test_multi_event_accounting_engine.mjs', layer: 'accounting-invariants', tier: 'smoke' },
  { name: 'Conversational Accounting Intelligence & Provider Resilience', file: 'test_conversational_accounting_intelligence.mjs', layer: 'provider-resilience', tier: 'smoke' }
];

function runSuite(suite) {
  return new Promise(resolve => {
    const start = performance.now();
    const output = [];
    const child = spawn(process.execPath, [tsxCli, path.join('tests', 'regression', suite.file)], {
      cwd: projectRoot,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    child.stdout.setEncoding('utf8').on('data', text => output.push(text));
    child.stderr.setEncoding('utf8').on('data', text => output.push(text));
    child.on('error', error => output.push(`Failed to start ${suite.file}: ${error.message}\n`));
    child.on('close', (code, signal) => {
      const duration = `${((performance.now() - start) / 1000).toFixed(2)}s`;
      const passed = code === 0;
      const status = passed
        ? `✅ PASSED: ${suite.name} [${duration}]`
        : `❌ FAILED: ${suite.name} (${suite.file}, ${signal || `exit ${code}`})`;
      process.stdout.write([
        '',
        '----------------------------------------------------------------',
        `▶ Running: [${suite.layer}] ${suite.name} (${suite.file})`,
        '----------------------------------------------------------------',
        output.join('').trimEnd(),
        '',
        status,
        ''
      ].join('\n'));
      resolve({ ...suite, passed, duration });
    });
  });
}

async function main() {
  const tierArgument = process.argv.find(arg => arg.startsWith('--tier='));
  const requestedTier = tierArgument?.split('=')[1] || 'full';
  if (!['smoke', 'full'].includes(requestedTier)) {
    console.error(`Unknown test tier '${requestedTier}'. Use --tier=smoke or --tier=full.`);
    process.exit(2);
  }
  const concurrencyArgument = process.argv.find(arg => arg.startsWith('--concurrency='));
  const configuredConcurrency = concurrencyArgument?.slice('--concurrency='.length) ?? process.env.TEST_CONCURRENCY;
  const concurrency = configuredConcurrency === undefined
    ? Math.max(1, Math.min(4, os.availableParallelism?.() ?? os.cpus().length))
    : Number(configuredConcurrency);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    console.error('Test concurrency must be a positive integer. Use --concurrency=N or TEST_CONCURRENCY.');
    process.exitCode = 2;
    return;
  }
  const suitesToRun = requestedTier === 'smoke'
    ? testSuites.filter(suite => suite.tier === 'smoke')
    : testSuites;
  const workerCount = Math.min(concurrency, suitesToRun.length);

  console.log('================================================================');
  console.log(`🚀 RUNNING ${requestedTier.toUpperCase()} ACCOUNTING & STATUTORY REGRESSION SUITE (${workerCount} concurrent)`);
  console.log('================================================================\n');

  const startTime = performance.now();
  const results = [];
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < suitesToRun.length) {
      const index = nextIndex++;
      results[index] = await runSuite(suitesToRun[index]);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, runWorker));

  const totalDuration = ((performance.now() - startTime) / 1000).toFixed(2);
  const allPassed = results.every(r => r.passed);

  console.log('\n================================================================');
  console.log('📊 REGRESSION SUITE EXECUTION SUMMARY');
  console.log('================================================================');
  for (const r of results) {
    const status = r.passed ? '✅ PASS' : '❌ FAIL';
    console.log(`${status} | ${r.layer.padEnd(22)} | ${r.name.padEnd(42)} | ${r.duration.padStart(6)}`);
  }
  console.log('----------------------------------------------------------------');
  console.log(`Total Duration: ${totalDuration}s`);
  console.log(`Final Status: ${allPassed ? 'ALL SUITES PASSED (100% GREEN) 🎉' : 'FAILURES DETECTED ❌'}`);
  console.log('================================================================\n');

  if (!allPassed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exitCode = 1;
});
