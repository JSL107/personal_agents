export interface ReviewDryCliOptions {
  prRef: string;
  out?: string;
  diffFile?: string;
  threatModelFile?: string;
  repoRead: boolean;
}

const USAGE =
  '사용법: pnpm review:dry <owner/repo#N> [--out <path>] [--diff-file <patch>] [--threat-model-file <path|none>] [--repo-read]';
const VALUE_OPTIONS = new Set(['--out', '--diff-file', '--threat-model-file']);

export const parseReviewDryCli = (
  argv: readonly string[],
): ReviewDryCliOptions => {
  const prRef = argv[0];
  if (prRef === undefined || prRef.startsWith('--')) {
    throw new Error(USAGE);
  }

  const options: ReviewDryCliOptions = { prRef, repoRead: false };
  const args = argv.slice(1);
  while (args.length > 0) {
    const option = args.shift();
    if (option === undefined) {
      break;
    }
    if (option === '--repo-read') {
      options.repoRead = true;
      continue;
    }
    if (!VALUE_OPTIONS.has(option)) {
      throw new Error(`알 수 없는 옵션: ${option}`);
    }
    const value = args.shift();
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${option} 옵션에 값이 필요합니다.`);
    }
    if (option === '--out') {
      options.out = value;
    } else if (option === '--diff-file') {
      options.diffFile = value;
    } else {
      options.threatModelFile = value;
    }
  }
  return options;
};
