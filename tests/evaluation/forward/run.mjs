// Offline checks of application components. No model calls or changes to the independent screen.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { defaultTargetDateResolver as dates } from '../../../src/retrieval/targetDateResolver.ts';
import { evaluateSingaporeTaxPractical } from '../../../src/services/singaporeTaxCalculator.ts';
import { parseAccountingQuery } from '../../../src/engine/scenarioParser.ts';

const cases = [];
const check = (query, expected, actual) => cases.push({ query, expected, actual, pass: expected === actual });
for (const [query, expected] of [
  ['2027 CPF contribution schedule', '2027-06-30'],
  ['2027 GST registration rules', '2027-06-30'],
  ['2027 MOM salary requirements', '2027-06-30'],
  ['2027 ACRA filing requirements', '2027-06-30'],
  ['Corporate income tax for YA 2027', '2027-01-01'],
  ['What are the rules for YA: 2028?', '2028-01-01'],
  ['SGD 2027 GST inclusive', null],
  ['Compare 2026 CPF and 2027 CPF schedules', null]
]) {
  check(query, expected, dates.resolveAuthorityEvidenceDate(query, '2026-12-31').targetDate ?? null);
}
// IRAS Section 14N guide paragraph 5.3. Each fixed period has its own cap.
for (const [period, expected] of [
  ['YA 2027, FY 2026', 'YA 2025 to YA 2027'],
  ['YA 2028, FY 2027', 'YA 2028 to YA 2030'],
  ['YA 2031', 'YA 2031 to YA 2033'],
  ['YA 2027, FY 2027', null],
  ['YA 2027–2028', null],
  ['YA 2027, incurred on 2 February 2027', null],
  ['incurred on 2 February 2027', 'confirm the YA from the basis period']
]) {
  const query = 'Section 14N deduction for SGD 45000 in qualifying renovation costs, ' + period;
  const result = evaluateSingaporeTaxPractical(query).find(r => r.id === 'PRACTICAL_SECTION_14N_RR');
  check(query, expected, result ? result.conditionsAndAssumptions[1].match(/cap \(([^)]+)\)/)?.[1] : null);
}
const payroll = 'Calculate CPF and net pay for a Singapore citizen aged 58 earning SGD 4500 monthly for January 2027.';
const state = await parseAccountingQuery(payroll);
check(payroll, true, !state.directGroups?.length && state.missingFields.some(f => f.fieldKey === 'effectiveCpfYear'));
const report = {mode:'offline component checks', passed:cases.filter(r => r.pass).length, total:cases.length, cases};
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report,null,2));
console.log(report.passed, '/', report.total, cases.filter(r => !r.pass));
assert.equal(report.passed, report.total);
