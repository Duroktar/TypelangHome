// ============================================================================
// Client-side ZIP exporter for TypeLang IDE workspaces
// Uses fflate (zero-dependency, browser-safe) to bundle all project files
// inside a clean top-level folder so the archive unzips ready to open locally.
// ============================================================================

import { zipSync, strToU8, Zippable } from 'fflate';

export interface ProjectZipArchive {
  filename: string;
  folderName: string;
  bytes: Uint8Array;
  fileCount: number;
}

export function sanitizeArchiveName(rawName: string): string {
  const cleaned = (rawName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'typelang-project';
}

function normalizeRelativeZipPath(relPath: string): string | null {
  const parts = (relPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(seg => seg && seg !== '.' && seg !== '..');
  if (parts.length === 0) return null;
  return parts.join('/');
}

export function buildProjectZipArchive(
  projectName: string,
  projectFiles: Record<string, string>
): ProjectZipArchive {
  const folderName = sanitizeArchiveName(projectName);
  const filename = `${folderName}.zip`;
  const entries: Zippable = {};
  let fileCount = 0;

  const sortedPaths = Object.keys(projectFiles).sort((a, b) => a.localeCompare(b));
  for (const rawPath of sortedPaths) {
    const safeRel = normalizeRelativeZipPath(rawPath);
    if (!safeRel) continue;
    entries[`${folderName}/${safeRel}`] = [strToU8(projectFiles[rawPath] ?? ''), { level: 6 }];
    fileCount++;
  }

  const bytes = zipSync(entries, { level: 6 });
  return { filename, folderName, bytes, fileCount };
}

export function downloadProjectZip(
  projectName: string,
  projectFiles: Record<string, string>
): ProjectZipArchive {
  const archive = buildProjectZipArchive(projectName, projectFiles);
  const blob = new Blob([archive.bytes as unknown as BlobPart], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = archive.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Defer revocation slightly so slower browsers finish initiating the download
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return archive;
}
