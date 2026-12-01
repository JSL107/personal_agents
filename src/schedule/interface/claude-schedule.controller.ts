import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { DomainStatus } from '../../common/exception/domain-status.enum';
import { LoopbackOnlyGuard } from '../../common/guard/loopback-only.guard';
import {
  SyncClaudeScheduleInput,
  SyncClaudeScheduleUsecase,
} from '../application/sync-claude-schedule.usecase';
import { ScheduleException } from '../domain/schedule.exception';
import { ScheduleItemRecord } from '../domain/schedule.type';
import { ScheduleErrorCode } from '../domain/schedule-error-code.enum';
import {
  ClaudeScheduleIdentityDto,
  ClaudeScheduleSessionParamsDto,
  SyncClaudeScheduleDto,
} from './dto/claude-schedule.dto';
import { parsePlainDateParam } from './parse-date-param';

@Controller('v1/console')
@UseGuards(LoopbackOnlyGuard)
export class ClaudeScheduleController {
  constructor(
    private readonly syncClaudeSchedule: SyncClaudeScheduleUsecase,
    private readonly configService: ConfigService,
  ) {}

  @Put('claude-schedules')
  async upsert(
    @Body() dto: SyncClaudeScheduleDto,
  ): Promise<ScheduleItemRecord> {
    const title = dto.title.trim();
    if (!title || !dto.taskId.trim()) {
      throw new ScheduleException({
        code: ScheduleErrorCode.INPUT_REQUIRED,
        status: DomainStatus.BAD_REQUEST,
        message: '예약 제목과 작업 ID 가 필요합니다.',
      });
    }
    const input: SyncClaudeScheduleInput = {
      kind: dto.kind,
      taskId: dto.taskId,
      sessionId: dto.sessionId,
      repoRemote: dto.repoRemote,
      title,
      dueDate: parsePlainDateParam(dto.dueDate, 'dueDate'),
      dueTime: dto.dueTime,
      memo: dto.memo?.trim(),
      slackUserId: this.requireOwner(),
    };
    return this.syncClaudeSchedule.upsert(input);
  }

  @Delete('claude-schedules')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@Query() dto: ClaudeScheduleIdentityDto): Promise<void> {
    await this.syncClaudeSchedule.delete({
      kind: dto.kind,
      taskId: dto.taskId,
      sessionId: dto.sessionId,
      slackUserId: this.requireOwner(),
    });
  }

  @Delete('claude-sessions/:sessionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteSession(
    @Param() params: ClaudeScheduleSessionParamsDto,
  ): Promise<void> {
    await this.syncClaudeSchedule.deleteSession({
      sessionId: params.sessionId,
      slackUserId: this.requireOwner(),
    });
  }

  private requireOwner(): string {
    const owner = this.configService.get<string>('CONSOLE_OWNER_SLACK_USER_ID');
    if (!owner) {
      throw new ServiceUnavailableException(
        'CONSOLE_OWNER_SLACK_USER_ID 가 설정되지 않아 일정 기능을 쓸 수 없습니다.',
      );
    }
    return owner;
  }
}
