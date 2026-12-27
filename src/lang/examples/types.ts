export interface ExampleFile {
  name: string;
  content: string;
}

export type ExampleVerificationKind = 'console' | 'dom' | 'error';

export interface ExampleProgram {
  id: string;
  name: string;
  category: string;
  description: string;
  title?: string;
  code?: string;
  files?: ExampleFile[];
  expectsErrors?: boolean;
  verificationKind?: ExampleVerificationKind;
  expectedStdout?: string[];
  expectedSubstrings?: string[];
}
