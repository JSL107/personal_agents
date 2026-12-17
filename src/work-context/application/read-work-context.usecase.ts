import { Inject, Injectable } from '@nestjs/common';

import {
  WORK_CONTEXT_REPOSITORY_PORT,
  WorkContextRepositoryPort,
} from '../domain/port/work-context.repository.port';
import {
  ReadWorkContextInput,
  WorkContextLoadResult,
  WorkContextLoadStatus,
} from '../domain/work-context-load.type';
import { renderWorkContext } from './render-work-context';

@Injectable()
export class ReadWorkContextUsecase {
  constructor(
    @Inject(WORK_CONTEXT_REPOSITORY_PORT)
    private readonly repository: WorkContextRepositoryPort,
  ) {}

  async execute({
    ownerUserId,
    maxBytes,
  }: ReadWorkContextInput): Promise<WorkContextLoadResult> {
    try {
      const active = await this.repository.findActive({ ownerUserId });
      if (!active) {
        return {
          status: WorkContextLoadStatus.MISSING,
          version: null,
          block: null,
        };
      }
      const entries = active.document.entries.filter(
        (entry) => !entry.scope?.startsWith('agent-run:'),
      );
      const block = renderWorkContext({ ...active.document, entries });
      if (Buffer.byteLength(block, 'utf8') > maxBytes) {
        return {
          status: WorkContextLoadStatus.TOO_LARGE,
          version: active.version,
          block: null,
        };
      }
      return {
        status: WorkContextLoadStatus.READY,
        version: active.version,
        block,
      };
    } catch {
      return {
        status: WorkContextLoadStatus.UNAVAILABLE,
        version: null,
        block: null,
      };
    }
  }
}
