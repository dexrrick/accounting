import { mock } from 'node:test';

// These fixture suites exercise the October/November 2026 rule snapshots.
// Each runs in its own process. Keep actual timers, deadlines and production
// applicability checks intact. The separate rollover suite crosses into 2027.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-02T04:00:00Z') });
