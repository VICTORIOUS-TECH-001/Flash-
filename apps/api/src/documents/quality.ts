export type QualityPageInput = {
  pageNumber: number;
  rawText: string;
  verifiedText: string;
  confidence: number | null;
  flags: string[];
};

const numberTokens = (text: string): string[] => text.match(/\b(?:\d+(?:\.\d+)?|\d+\([A-Za-z0-9ivx]+\))\b/g) || [];
const citationTokens = (text: string): string[] => text.match(/\b(?:NWLR|LPELR|SC|CA|All FWLR|FHC|CH|WACA)\b[^\n,;]{0,70}/gi) || [];

export function comparePage(rawText: string, verifiedText: string, providerFlags: string[] = [], confidence: number | null = null) {
  const flags = new Set<string>(providerFlags.map((flag) => flag.slice(0, 240)));
  if (!rawText.trim() && !verifiedText.trim()) flags.add('No readable text was extracted from this page. Compare with the source image.');
  if (confidence !== null && confidence < 85) flags.add(`Low verification confidence (${confidence}%).`);
  if (rawText && verifiedText && rawText !== verifiedText) {
    const rawNumbers = numberTokens(rawText);
    const verifiedNumbers = numberTokens(verifiedText);
    const missingNumbers = rawNumbers.filter((token) => !verifiedNumbers.includes(token));
    if (missingNumbers.length) flags.add(`Protected number/numbering mismatch: ${missingNumbers.slice(0, 8).join(', ')}.`);
    const rawCitations = citationTokens(rawText);
    if (rawCitations.some((citation) => !verifiedText.includes(citation))) flags.add('A citation-like string differs from the original text extraction; verify against the page image.');
  }
  return {
    flags: [...flags],
    exactTextMatch: rawText === verifiedText,
    confidence,
    needsReview: flags.size > 0 || !rawText.trim() || !verifiedText.trim(),
  };
}

export function makeQualityReport(pages: QualityPageInput[], expectedPageCount: number) {
  const pageNumbers = new Set(pages.map((page) => page.pageNumber));
  const missingPages = Array.from({ length: expectedPageCount }, (_, index) => index + 1).filter((number) => !pageNumbers.has(number));
  const flaggedPages = pages.filter((page) => page.flags.length).map((page) => ({ page: page.pageNumber, flags: page.flags }));
  const emptyPages = pages.filter((page) => !page.verifiedText.trim()).map((page) => page.pageNumber);
  const minimumConfidence = pages.reduce<number | null>((minimum, page) => page.confidence === null ? minimum : minimum === null ? page.confidence : Math.min(minimum, page.confidence), null);
  return {
    expectedPageCount,
    receivedPageCount: pages.length,
    missingPages,
    flaggedPages,
    emptyPages,
    minimumConfidence,
    exactSourceTextMatch: pages.every((page) => page.rawText === page.verifiedText),
    readyForHumanReview: true,
    readyForEngineApproval: missingPages.length === 0 && pages.length === expectedPageCount,
    autoApprovalAllowed: false,
  };
}
