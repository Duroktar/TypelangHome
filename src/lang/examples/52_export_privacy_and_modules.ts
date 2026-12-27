import { ExampleProgram } from './types';

const MANIFEST_TOML = `# Strict Export Privacy & Multi-File Project
name = "privacy-vault"
version = "0.1.0"
entry = "src/main.tl"

[paths]
"@/*" = "src/*"
`;

const VAULT_CODE = `// Private internal helper & secret salt (not exported outside vault.tl)
let internalSalt = 97;

function internalMix(code: number): number {
  (code * 31 + internalSalt) % 997
}

export type AccessTier =
  | Admin(level: number): AccessTier
  | Member(id: number): AccessTier
  | Guest: AccessTier

export function issueChecksum(userId: number): number {
  internalMix(userId + 7)
}

export function describeTier(tier: AccessTier): string {
  match (tier) {
    Admin(lvl) => concat("Admin L", to_string(lvl))
    Member(id) => concat("Member #", to_string(id))
    Guest => "Guest"
  }
}
`;

const AUDIT_CODE = `import { AccessTier, describeTier, issueChecksum } from "@/vault";

export function formatAuditLine(tier: AccessTier, userId: number): string {
  let label = describeTier(tier);
  let check = issueChecksum(userId);
  concat(label, concat(" checksum=", to_string(check)))
}
`;

const MAIN_CODE = `import { Admin, Member, Guest } from "./vault";
import * as Audit from "@/audit";

println("=== Strict Export Privacy & Multi-File Modules ===");
println(Audit.formatAuditLine(Admin(3), 10));
println(Audit.formatAuditLine(Member(42), 20));
println(Audit.formatAuditLine(Guest, 0));
`;

export const example52ExportPrivacyAndModules: ExampleProgram = {
  id: 'export_privacy_and_modules',
  name: '52. Strict Export Privacy & Multi-File Modules',
  category: 'Advanced Modules',
  description: 'Demonstrates per-file export privacy boundaries where unexported helpers stay encapsulated while ADTs, constructors, and namespace aliases cross files cleanly.',
  verificationKind: 'console',
  expectedStdout: [
    '=== Strict Export Privacy & Multi-File Modules ===',
    'Admin L3 checksum=624',
    'Member #42 checksum=934',
    'Guest checksum=314',
  ],
  files: [
    { name: 'typelang.toml', content: MANIFEST_TOML },
    { name: 'src/vault.tl', content: VAULT_CODE },
    { name: 'src/audit.tl', content: AUDIT_CODE },
    { name: 'src/main.tl', content: MAIN_CODE },
  ],
  code: MAIN_CODE,
};
