import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Put,
  Query,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

import { LoopbackOnlyGuard } from '../../common/guard/loopback-only.guard';
import { isRecord } from '../../common/util/type-guard.util';
import { ConsoleReadGuard } from '../../console/interface/console-read.guard';
import { SaveWorkGroupDecisionUsecase } from '../application/save-work-group-decision.usecase';
import {
  WORK_GROUP_DECISION_REPOSITORY_PORT,
  WorkGroupDecisionRepositoryPort,
  WorkGroupDecisionSaveResult,
} from '../domain/port/work-group-decision.repository.port';
import { WorkGroupKind } from '../domain/work-group';
import {
  snapshotWorkGroupCandidate,
  WorkGroupDecisionChoice,
  WorkGroupDecisionMember,
} from '../domain/work-group-decision';

interface GroupVersion {
  version: number;
}

@Controller('v1/console/work-context/reports')
export class WorkGroupConsoleController {
  constructor(
    private readonly config: ConfigService,
    private readonly saveDecision: SaveWorkGroupDecisionUsecase,
    @Inject(WORK_GROUP_DECISION_REPOSITORY_PORT)
    private readonly repository: WorkGroupDecisionRepositoryPort,
  ) {}

  @Get('group-version')
  @UseGuards(ConsoleReadGuard)
  async version(@Query('key') groupKey: string): Promise<GroupVersion> {
    if (
      typeof groupKey !== 'string' ||
      !/^schedule:[1-9][0-9]*(,[1-9][0-9]*)+$/.test(groupKey)
    ) {
      throw new BadRequestException('같은 일 식별자가 올바르지 않습니다.');
    }
    const found = await this.repository.findCurrent({
      ownerUserId: this.owner(),
      groupKey,
    });
    return { version: found?.version ?? 0 };
  }

  @Put(':reportListId/groups')
  @UseGuards(LoopbackOnlyGuard)
  async save(@Req() request: Request): Promise<WorkGroupDecisionSaveResult> {
    const rawListId = request.params.reportListId;
    const body: unknown = request.body;
    const reportListId = Number(rawListId);
    const invalidList =
      !Number.isSafeInteger(reportListId) ||
      reportListId < 1 ||
      String(reportListId) !== rawListId;
    if (invalidList || !isRecord(body)) {
      throw new BadRequestException('같은 일 결정 요청이 올바르지 않습니다.');
    }
    const { key, members, choice, requestId, expectedVersion } = body;
    const invalidFields =
      typeof key !== 'string' ||
      !Array.isArray(members) ||
      typeof requestId !== 'string' ||
      typeof expectedVersion !== 'number';
    if (invalidFields) {
      throw new BadRequestException('같은 일 결정 요청이 올바르지 않습니다.');
    }
    if (
      choice !== WorkGroupDecisionChoice.CONFIRMED &&
      choice !== WorkGroupDecisionChoice.SEPARATE
    ) {
      throw new BadRequestException('같은 일 결정이 올바르지 않습니다.');
    }
    const parsed: WorkGroupDecisionMember[] = members.map((member: unknown) => {
      if (!isRecord(member)) {
        throw new BadRequestException('같은 일 원본 정보가 올바르지 않습니다.');
      }
      if (
        typeof member.scheduleItemId !== 'number' ||
        typeof member.signalRevision !== 'string'
      ) {
        throw new BadRequestException('같은 일 원본 정보가 올바르지 않습니다.');
      }
      return {
        scheduleItemId: member.scheduleItemId,
        signalRevision: member.signalRevision,
      };
    });
    const candidate = {
      kind: WorkGroupKind.CANDIDATE as const,
      key,
      members: parsed,
    };
    const invalidRequest = !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId);
    const invalidVersion =
      !Number.isSafeInteger(expectedVersion) || expectedVersion < 0;
    const invalidCandidate = !snapshotWorkGroupCandidate(candidate);
    const invalidPayload = invalidCandidate || invalidRequest || invalidVersion;
    if (invalidPayload) {
      throw new BadRequestException('같은 일 결정 요청이 올바르지 않습니다.');
    }
    const ownerUserId = this.owner();
    return this.saveDecision.execute({
      ownerUserId,
      reportListId,
      candidate,
      choice,
      requestId,
      expectedVersion,
    });
  }

  private owner(): string {
    const ownerUserId = this.config
      .get<string>('CONSOLE_OWNER_SLACK_USER_ID')
      ?.trim();
    if (!ownerUserId) {
      throw new ServiceUnavailableException(
        '업무 노트 사용자가 설정되지 않았습니다.',
      );
    }
    return ownerUserId;
  }
}
