import type { EngineDocument, EngineUser } from '../types';

const page = (pageNumber: number, rawText: string, verifiedText = rawText, flags: string[] = []) => ({
  pageNumber,
  rawText,
  verifiedText,
  confidence: flags.length ? 76 : 98,
  flags,
});

export const demoUser: EngineUser = {
  id: 'demo-admin',
  name: 'Larry Adisa',
  email: 'larry.adisa@example.test',
  role: 'engine_admin',
};

export const demoDocuments: EngineDocument[] = [
  {
    id: 'doc-101', title: 'Evidence Law Textbook.pdf', category: 'Textbook', source: 'Google Drive',
    status: 'needs_review', progress: 100, submittedAt: '8 min ago', pageCount: 24,
    subject: 'Evidence Law', level: '300 Level', quality: 'Review',
    rawText: 'EVIDENCE LAW IN NIGERIA\n\nCHAPTER ONE\nGENERAL PRINCIPLES\n\n1.1 Introduction\nEvidence is the means by which the truth is established in a court of law. The rules of evidence ensure that only relevant and reliable information is presented before the court.\n\n[Page 12]\nThe standard of proof is determined by the nature of the proceedings. [UNCERTAIN: exact wording needs comparison with the source page.]',
    verifiedText: 'EVIDENCE LAW IN NIGERIA\n\nCHAPTER ONE\nGENERAL PRINCIPLES\n\n1.1 Introduction\nEvidence is the means by which the truth is established in a court of law. The rules of evidence ensure that only relevant and reliable information is presented before the court.\n\n[Page 12]\nThe standard of proof is determined by the nature of the proceedings. [UNCERTAIN: exact wording needs comparison with the source page.]',
    flags: ['Page 12 — unclear text', 'Page 18 — low OCR confidence'],
    pages: [
      page(1, 'EVIDENCE LAW IN NIGERIA\nCHAPTER ONE\nGENERAL PRINCIPLES\n\n1.1 Introduction\nEvidence is the means by which the truth is established in a court of law. The rules of evidence ensure that only relevant and reliable information is presented before the court.'),
      page(12, 'The standard of proof is determined by the nature of the proceedings.', 'The standard of proof is determined by the nature of the proceedings.', ['unclear text']),
      page(18, 'Evidence of identification must be considered with care.', 'Evidence of identification must be considered with care.', ['low OCR confidence']),
    ],
  },
  {
    id: 'doc-102', title: '2024 LAW 101 Past Question.pdf', category: 'Past Questions', source: 'Google Drive',
    status: 'processing', progress: 68, submittedAt: '2 min ago', pageCount: 6,
    subject: 'Introduction to Law', level: '100 Level', quality: 'Unknown',
    rawText: 'UNIVERSITY EXAMINATION\nLAW 101 — INTRODUCTION TO LAW\n2024\n\nINSTRUCTIONS: Answer question one and any other two questions.\n\n1(a) Explain the sources of Nigerian law. (10 marks)\n1(b) Distinguish a statute from a subsidiary instrument. (10 marks)',
    verifiedText: '', flags: [], pages: [],
  },
  {
    id: 'doc-103', title: 'Nigerian Constitution.pdf', category: 'Legislation', source: 'Website',
    status: 'processing', progress: 45, submittedAt: '5 min ago', pageCount: 52,
    subject: 'Constitutional Law', level: 'All levels', quality: 'Unknown',
    rawText: 'CONSTITUTION OF THE FEDERAL REPUBLIC OF NIGERIA\n\nCHAPTER IV\nFUNDAMENTAL RIGHTS\n\n33. (1) Every person has a right to life...', verifiedText: '', flags: [], pages: [],
  },
  {
    id: 'doc-104', title: 'Supreme Court Judgment.pdf', category: 'Judgment', source: 'Website',
    status: 'processing', progress: 72, submittedAt: '10 min ago', pageCount: 37,
    subject: 'Civil Procedure', level: 'Law library', quality: 'Unknown',
    rawText: 'IN THE SUPREME COURT OF NIGERIA\n\nBETWEEN\n\nPARTY A\n\nAND\n\nPARTY B\n\nJUDGMENT', verifiedText: '', flags: [], pages: [],
  },
  {
    id: 'doc-105', title: 'Criminal Law Notes.pdf', category: 'Lecture Notes', source: 'Google Drive',
    status: 'engine_approved', progress: 100, submittedAt: '12 min ago', pageCount: 32,
    subject: 'Criminal Law', level: '200 Level', quality: 'Good',
    rawText: 'CRIMINAL LAW\n\nGENERAL PRINCIPLES\n\nThe prosecution bears the burden of proving the elements of the offence beyond reasonable doubt.',
    verifiedText: 'CRIMINAL LAW\n\nGENERAL PRINCIPLES\n\nThe prosecution bears the burden of proving the elements of the offence beyond reasonable doubt.',
    flags: [], pages: [page(1, 'CRIMINAL LAW\nGENERAL PRINCIPLES')],
  },
];
