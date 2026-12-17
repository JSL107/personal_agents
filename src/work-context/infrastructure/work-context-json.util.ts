import { Prisma } from '@prisma/client';

import { WorkContextDocument } from '../domain/work-context.type';

export const toWorkContextJson = (
  document: WorkContextDocument,
): Prisma.InputJsonObject => {
  const entries = document.entries.map((entry) => ({ ...entry }));
  const rules = document.rules.map((rule) => ({ ...rule }));
  return { entries, rules };
};
