import { describe, expect, it } from 'vitest';
import { comparePage, makeQualityReport } from '../apps/api/src/documents/quality';

describe('document quality checks', () => {
  it('flags missing protected numbering and low confidence without changing the source text', () => {
    const result = comparePage('Section 12.1 and case NWLR 14/2024', 'Section 12.2 and case NWLR 14/2024', ['provider warned'], 62);
    expect(result.flags).toContain('Low verification confidence (62%).');
    expect(result.flags.some((flag) => flag.includes('Protected number/numbering mismatch'))).toBe(true);
    expect(result.needsReview).toBe(true);
    expect(result.exactTextMatch).toBe(false);
  });

  it('never permits automated approval and reports incomplete page coverage', () => {
    const report = makeQualityReport([
      { pageNumber: 1, rawText: 'Original', verifiedText: 'Original', confidence: 99, flags: [] },
    ], 2);
    expect(report.missingPages).toEqual([2]);
    expect(report.readyForEngineApproval).toBe(false);
    expect(report.autoApprovalAllowed).toBe(false);
  });
});
