import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Param,
  Put,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { LoopbackOnlyGuard } from '../../common/guard/loopback-only.guard';
import { SyncClaudeScheduleUsecase } from '../application/sync-claude-schedule.usecase';
import { ScheduleItemRecord } from '../domain/schedule.type';
import {
  ClaudeScheduleIdentityDto,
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
      throw new BadRequestException('예약 제목과 작업 ID 가 필요합니다.');
    }
    return await this.syncClaudeSchedule.upsert({
      kind: dto.kind,
      taskId: dto.taskId,
      sessionId: dto.sessionId,
      repoRemote: dto.repoRemote,
      title,
      dueDate: parsePlainDateParam(dto.dueDate, 'dueDate'),
      dueTime: dto.dueTime,
      memo: dto.memo?.trim(),
      slackUserId: this.requireOwner(),
    });
  }

  @Delete('claude-schedules')
  async delete(@Query() dto: ClaudeScheduleIdentityDto): Promise<void> {
    await this.syncClaudeSchedule.delete({
      kind: dto.kind,
      taskId: dto.taskId,
      sessionId: dto.sessionId,
      slackUserId: this.requireOwner(),
    });
  }

  @Delete('claude-sessions/:sessionId')
  async deleteSession(@Param('sessionId') sessionId: string): Promise<void> {
    if (!sessionId.trim() || sessionId.length > 256) {
      throw new BadRequestException('유효한 세션 ID 가 필요합니다.');
    }
    await this.syncClaudeSchedule.deleteSession({
      sessionId,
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
