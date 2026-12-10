export const THREAT_MODEL_PATHS: readonly string[] = [
  'THREAT-MODEL.md',
  'THREAT_MODEL.md',
  'THREATMODEL.md',
  'threat-model.md',
  'docs/THREAT-MODEL.md',
  'docs/threat-model.md',
  'docs/security/threat-model.md',
  'security/THREAT-MODEL.md',
  'security/threat-model.md',
  '.security/threat-model.md',
  '.github/THREAT-MODEL.md',
  '.gitlab/THREAT-MODEL.md',
];

const ALWAYS_HEADINGS = [
  'System',
  'Principals',
  'Assets',
  'Wanted',
  'Not wanted',
  'Validation',
  'Global invariants',
];

export interface CollectChangedPathsInput {
  changedFiles: readonly string[];
  diff: string;
}

export interface ThreatModelSurface {
  id: string;
  heading: string;
  body: string;
  globs: string[];
}

export interface ParsedThreatModel {
  preamble: string;
  alwaysSections: string;
  surfaces: ThreatModelSurface[];
}

interface MarkdownSection {
  heading: string;
  body: string;
}

export const findThreatModelPath = (
  existingPaths: ReadonlySet<string>,
): string | undefined =>
  THREAT_MODEL_PATHS.find((path) => existingPaths.has(path));

export const globToRegExp = (glob: string): RegExp => {
  const pattern = glob.replace(/\*\*|\*|[\\^$.*+?()[\]{}|]/g, (token) => {
    if (token === '**') {
      return '.*';
    }
    if (token === '*') {
      return '[^/]*';
    }
    return `\\${token}`;
  });
  return new RegExp(`^${pattern}$`);
};

export const collectChangedPaths = ({
  changedFiles,
  diff,
}: CollectChangedPathsInput): string[] => {
  const paths = new Set(changedFiles);
  for (const line of diff.split(/\r?\n/)) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    const rename = /^rename from (.+)$/.exec(line);
    if (header) {
      paths.add(header[1]);
    }
    if (rename) {
      paths.add(rename[1]);
    }
  }
  return [...paths];
};

export const parseThreatModel = (
  markdown: string,
): ParsedThreatModel | null => {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!/<!--\s*threat-model-format:\s*1\s*-->/.test(normalized)) {
    return null;
  }
  const sections = extractSections(normalized);
  const surfaceSection = sections.find(
    (section) => section.heading === 'Surfaces',
  );
  if (!surfaceSection) {
    return null;
  }
  const alwaysSections = ALWAYS_HEADINGS.flatMap((heading) =>
    sections
      .filter((section) => section.heading === heading)
      .map((section) => section.body),
  ).join('\n\n');
  const firstHeading = /^## /m.exec(normalized);
  const preamble = normalized
    .slice(0, firstHeading?.index ?? normalized.length)
    .trim();
  return {
    preamble,
    alwaysSections,
    surfaces: extractSurfaces(surfaceSection.body),
  };
};

const extractSections = (markdown: string): MarkdownSection[] => {
  const headings = [...markdown.matchAll(/^## ([^\n]*)$/gm)];
  const sections = headings.map((match, index) => {
    const start = match.index;
    const end = headings[index + 1]?.index ?? markdown.length;
    return {
      heading: match[1].trim(),
      body: markdown.slice(start, end).trim(),
    };
  });
  return sections;
};

const extractSurfaces = (section: string): ThreatModelSurface[] => {
  const headings = [...section.matchAll(/^### ([^\n]*)$/gm)];
  const surfaces = headings.map((match, index) => {
    const heading = match[1].trim();
    const numbered = /^(S\d+)(?:[^\w\s]+)?(?:\s|$)/.exec(heading);
    const id = numbered?.[1] ?? `S${index + 1}`;
    const end = headings[index + 1]?.index ?? section.length;
    const body = section.slice(match.index, end).trim();
    const globs = body.split('\n').flatMap((line) => {
      if (!/^\s*(?:-\s*)?paths\s*:/i.test(line)) {
        return [];
      }
      const tokens = [...line.matchAll(/`([^`]+)`/g)].map((token) => token[1]);
      return tokens;
    });
    return { id, heading, body, globs };
  });
  return surfaces;
};
