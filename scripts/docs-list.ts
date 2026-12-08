#!/usr/bin/env bun

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const DOCS_DIR = process.argv[2] || join(process.cwd(), 'docs');

// Receipts and finished work, not guidance. Listing them buried the real docs:
// one repository's evidence tree made this index 1.17 MB.
const EXCLUDED_DIRS = new Set(['archive', 'evidence', 'research']);
const skippedDirs = new Set<string>();

// A repository opts in with docs/.docs-list.json: {"hide_dated_after_days": 45}.
// A file whose name carries a date (YYYY-MM-DD) older than that is a record of
// finished work, so it leaves the index by itself; `pinned: true` in its front
// matter keeps it listed. Nothing is moved or deleted.
function readHideAfterDays(): number | null {
  try {
    const config = JSON.parse(readFileSync(join(DOCS_DIR, '.docs-list.json'), 'utf8')) as {
      hide_dated_after_days?: unknown;
    };
    const days = config.hide_dated_after_days;
    return typeof days === 'number' && Number.isFinite(days) && days > 0 ? days : null;
  } catch {
    return null;
  }
}

function today(): number {
  const override = process.env.DOCS_LIST_TODAY;
  const parsed = override ? Date.parse(`${override}T00:00:00Z`) : NaN;
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

function ageInDays(relativePath: string, now: number): number | null {
  const name = relativePath.split('/').pop() ?? '';
  const matches = [...name.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)];
  const last = matches[matches.length - 1];
  if (!last) {
    return null;
  }
  const dated = Date.parse(`${last[1]}-${last[2]}-${last[3]}T00:00:00Z`);
  return Number.isNaN(dated) ? null : Math.floor((now - dated) / 86_400_000);
}

function isPinned(fullPath: string): boolean {
  const content = readFileSync(fullPath, 'utf8');
  if (!content.startsWith('---')) {
    return false;
  }
  const end = content.indexOf('\n---', 3);
  return end !== -1 && /^pinned:\s*true\s*$/m.test(content.slice(3, end));
}

function compactStrings(values: unknown[]): string[] {
  const result: string[] = [];
  for (const value of values) {
    if (value === null || value === undefined) {
      continue;
    }
    const normalized = String(value).trim();
    if (normalized.length > 0) {
      result.push(normalized);
    }
  }
  return result;
}

function walkMarkdownFiles(dir: string, base: string = dir): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) {
        skippedDirs.add(relative(base, fullPath));
        continue;
      }
      files.push(...walkMarkdownFiles(fullPath, base));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(relative(base, fullPath));
    }
  }
  return files.sort((a, b) => a.localeCompare(b));
}

function extractMetadata(fullPath: string): {
  summary: string | null;
  readWhen: string[];
  error?: string;
} {
  const content = readFileSync(fullPath, 'utf8');

  if (!content.startsWith('---')) {
    return { summary: null, readWhen: [], error: 'missing front matter' };
  }

  const endIndex = content.indexOf('\n---', 3);
  if (endIndex === -1) {
    return { summary: null, readWhen: [], error: 'unterminated front matter' };
  }

  const frontMatter = content.slice(3, endIndex).trim();
  const lines = frontMatter.split('\n');

  let summaryLine: string | null = null;
  const readWhen: string[] = [];
  let collectingField: 'read_when' | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (line.startsWith('summary:')) {
      summaryLine = line;
      collectingField = null;
      continue;
    }

    if (line.startsWith('read_when:')) {
      collectingField = 'read_when';
      const inline = line.slice('read_when:'.length).trim();
      if (inline.startsWith('[') && inline.endsWith(']')) {
        try {
          const parsed = JSON.parse(inline.replace(/'/g, '"')) as unknown;
          if (Array.isArray(parsed)) {
            readWhen.push(...compactStrings(parsed));
          }
        } catch {
          // ignore malformed inline arrays
        }
      }
      continue;
    }

    if (collectingField === 'read_when') {
      if (line.startsWith('- ')) {
        const hint = line.slice(2).trim();
        if (hint) {
          readWhen.push(hint);
        }
      } else if (line === '') {
      } else {
        collectingField = null;
      }
    }
  }

  if (!summaryLine) {
    return { summary: null, readWhen, error: 'summary key missing' };
  }

  const summaryValue = summaryLine.slice('summary:'.length).trim();
  const normalized = summaryValue
    .replace(/^['"]|['"]$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) {
    return { summary: null, readWhen, error: 'summary is empty' };
  }

  return { summary: normalized, readWhen };
}

console.log('Listing all markdown files in docs folder:');

const markdownFiles = walkMarkdownFiles(DOCS_DIR);
const hideAfterDays = readHideAfterDays();
const now = today();
let hiddenDated = 0;

for (const relativePath of markdownFiles) {
  const fullPath = join(DOCS_DIR, relativePath);
  if (hideAfterDays !== null) {
    const age = ageInDays(relativePath, now);
    if (age !== null && age > hideAfterDays && !isPinned(fullPath)) {
      hiddenDated += 1;
      continue;
    }
  }
  const { summary, readWhen, error } = extractMetadata(fullPath);
  if (summary) {
    console.log(`${relativePath} - ${summary}`);
    if (readWhen.length > 0) {
      console.log(`  Read when: ${readWhen.join('; ')}`);
    }
  } else {
    const reason = error ? ` - [${error}]` : '';
    console.log(`${relativePath}${reason}`);
  }
}

if (skippedDirs.size > 0) {
  const names = [...skippedDirs].sort((a, b) => a.localeCompare(b)).join(', ');
  console.log(`\nNot listed (receipts and archives; search them when needed): ${names}`);
}

if (hiddenDated > 0) {
  console.log(
    `\nNot listed: ${hiddenDated} dated records older than ${hideAfterDays} days. They are still in docs/; find one with git grep. Add "pinned: true" to a document's front matter to keep it listed.`
  );
}

console.log(
  '\nReminder: keep docs up to date as behavior changes. When your task matches any "Read when" hint above (React hooks, cache directives, database work, tests, etc.), read that doc before coding, and suggest new coverage when it is missing.'
);
