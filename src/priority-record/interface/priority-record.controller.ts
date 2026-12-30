import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { LoopbackOnlyGuard } from '../../common/guard/loopback-only.guard';
import { PriorityRecordConsoleService } from '../application/priority-record-console.service';
import {
  ConsolePriorityCard,
  ConsolePriorityExport,
  ConsolePriorityMessage,
  ConsolePriorityRecord,
} from '../domain/priority-record-console.type';
import { PreparePriorityCardDto } from './dto/prepare-priority-card.dto';

// 콘솔 「우선순위」 탭. 결정 내용을 그대로 싣는 표면이라 읽기까지 같은 컴퓨터에서만 연다.
@Controller('v1/console/priority-records')
@UseGuards(LoopbackOnlyGuard)
export class PriorityRecordController {
  constructor(
    private readonly config: ConfigService,
    private readonly service: PriorityRecordConsoleService,
  ) {}

  @Get()
  async list(): Promise<ConsolePriorityRecord[]> {
    const slackUserId = this.getOwner();
    return this.service.list(slackUserId);
  }

  @Get('export')
  async export(
    @Query('number', new ParseIntPipe({ optional: true })) number?: number,
  ): Promise<ConsolePriorityExport> {
    const slackUserId = this.getOwner();
    const markdown = await this.service.export({
      slackUserId,
      number: number ?? null,
    });
    return { markdown };
  }

  @Post('cards')
  @HttpCode(200)
  async prepare(
    @Body() dto: PreparePriorityCardDto,
  ): Promise<ConsolePriorityCard> {
    const slackUserId = this.getOwner();
    const card = await this.service.prepare({
      slackUserId,
      command: dto.command,
      number: dto.number ?? null,
      lines: dto.lines,
      now: new Date(),
    });
    return card;
  }

  @Post('cards/:previewId/apply')
  @HttpCode(200)
  async apply(
    @Param('previewId') previewId: string,
  ): Promise<ConsolePriorityMessage> {
    const slackUserId = this.getOwner();
    const message = await this.service.apply({ slackUserId, previewId });
    return { message };
  }

  @Post('cards/:previewId/cancel')
  @HttpCode(200)
  async cancel(
    @Param('previewId') previewId: string,
  ): Promise<ConsolePriorityMessage> {
    const slackUserId = this.getOwner();
    await this.service.cancel({ slackUserId, previewId });
    return { message: '취소했어요.' };
  }

  private getOwner(): string {
    const owner = this.config.get<string>('CONSOLE_OWNER_SLACK_USER_ID');
    if (!owner?.trim()) {
      throw new ServiceUnavailableException(
        '콘솔 사용자(CONSOLE_OWNER_SLACK_USER_ID)가 설정되지 않았어요.',
      );
    }
    return owner;
  }
}
