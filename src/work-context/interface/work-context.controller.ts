import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Put,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { LoopbackOnlyGuard } from '../../common/guard/loopback-only.guard';
import { utcMidnightOf } from '../../common/util/kst-date.util';
import { isRecord } from '../../common/util/type-guard.util';
import { ConsoleReadGuard } from '../../console/interface/console-read.guard';
import { DeleteWorkContextVersionUsecase } from '../application/delete-work-context-version.usecase';
import { DeleteWorkCorrectionUsecase } from '../application/delete-work-correction.usecase';
import { ReadWorkCorrectionUsecase } from '../application/read-work-correction.usecase';
import { renderWorkContext } from '../application/render-work-context';
import { SaveWorkContextUsecase } from '../application/save-work-context.usecase';
import { SaveWorkCorrectionUsecase } from '../application/save-work-correction.usecase';
import {
  WORK_CONTEXT_REPOSITORY_PORT,
  WorkContextRepositoryPort,
} from '../domain/port/work-context.repository.port';
import {
  WorkCorrectionReport,
  WorkCorrectionReportItem,
} from '../domain/port/work-context.unit-of-work.port';
import { parseWorkContextDocument } from '../domain/work-context.parser';
import {
  ActiveWorkContext,
  DeleteWorkCorrectionResult,
  SaveWorkCorrectionResult,
  WorkContextApprovalResult,
  WorkContextDocument,
  WorkContextVersionPage,
  WorkCorrectionChoice,
} from '../domain/work-context.type';
import { WORK_CONTEXT_MAX_BYTES } from '../domain/work-context-load.type';

interface SaveWorkContextRequest {
  baseVersion: number;
  document: WorkContextDocument;
  requestId: string;
}

interface DeleteWorkContextVersionResult {
  deleted: boolean;
}

interface SaveCorrectionRequest {
  signalRevision: string;
  expectedVersion: number;
  requestId: string;
  choice: WorkCorrectionChoice;
  note: string | null;
}

interface DeleteCorrectionRequest {
  signalRevision: string | null;
  expectedVersion: number;
  requestId: string;
}

interface ReportItemParams {
  reportListId: string;
  scheduleItemId: string;
}

@Controller('v1/console/work-context')
export class WorkContextController {
  constructor(
    private readonly config: ConfigService,
    @Inject(WORK_CONTEXT_REPOSITORY_PORT)
    private readonly repository: WorkContextRepositoryPort,
    private readonly saveWorkContext: SaveWorkContextUsecase,
    private readonly deleteWorkContextVersion: DeleteWorkContextVersionUsecase,
    private readonly readWorkCorrection: ReadWorkCorrectionUsecase,
    private readonly saveWorkCorrection: SaveWorkCorrectionUsecase,
    private readonly deleteWorkCorrection: DeleteWorkCorrectionUsecase,
  ) {}

  @Get('reports')
  @UseGuards(ConsoleReadGuard)
  async report(
    @Query('date') rawDate: string,
  ): Promise<WorkCorrectionReport | null> {
    const kstDate = parseKstDate(rawDate);
    const ownerUserId = this.getOwner();
    const report = await this.readWorkCorrection.report({
      ownerUserId,
      kstDate,
    });
    return report;
  }

  @Get('reports/:reportListId/items/:scheduleItemId')
  @UseGuards(ConsoleReadGuard)
  async reportItem(
    @Param() params: ReportItemParams,
  ): Promise<WorkCorrectionReportItem | null> {
    const ownerUserId = this.getOwner();
    const reportListId = parsePositiveId(params.reportListId);
    const scheduleItemId = parsePositiveId(params.scheduleItemId);
    const item = await this.readWorkCorrection.item({
      ownerUserId,
      reportListId,
      scheduleItemId,
    });
    return item;
  }

  @Put('reports/:reportListId/items/:scheduleItemId')
  @UseGuards(LoopbackOnlyGuard)
  // eslint-disable-next-line no-restricted-syntax -- Nest route params와 body는 각 decorator로 받는다.
  async correctReportItem(
    @Param() params: ReportItemParams,
    @Body() body: unknown,
  ): Promise<SaveWorkCorrectionResult> {
    const reportListId = parsePositiveId(params.reportListId);
    const scheduleItemId = parsePositiveId(params.scheduleItemId);
    const request = parseCorrectionRequest(body);
    const ownerUserId = this.getOwner();
    const result = await this.saveWorkCorrection.execute({
      ownerUserId,
      itemId: `schedule:${scheduleItemId}`,
      reportRunId: reportListId,
      ...request,
    });
    return result;
  }

  @Delete('reports/:reportListId/items/:scheduleItemId/corrections')
  @UseGuards(LoopbackOnlyGuard)
  // eslint-disable-next-line no-restricted-syntax -- Nest route params와 body는 각 decorator로 받는다.
  async deleteReportItemCorrections(
    @Param() params: ReportItemParams,
    @Body() body: unknown,
  ): Promise<DeleteWorkCorrectionResult> {
    const reportListId = parsePositiveId(params.reportListId);
    const scheduleItemId = parsePositiveId(params.scheduleItemId);
    const request = parseCorrectionDeleteRequest(body);
    const ownerUserId = this.getOwner();
    const result = await this.deleteWorkCorrection.execute({
      ownerUserId,
      itemId: `schedule:${scheduleItemId}`,
      reportRunId: reportListId,
      ...request,
    });
    return result;
  }

  @Get()
  @UseGuards(ConsoleReadGuard)
  async get(): Promise<ActiveWorkContext | null> {
    const ownerUserId = this.getOwner();
    return this.repository.findActive({ ownerUserId });
  }

  @Get('versions')
  @UseGuards(ConsoleReadGuard)
  async versions(
    @Query('before') rawBefore?: string,
  ): Promise<WorkContextVersionPage> {
    const ownerUserId = this.getOwner();
    const before = parseBefore(rawBefore);
    return this.repository.findVersions({ ownerUserId, before });
  }

  @Get('versions/:version')
  @UseGuards(ConsoleReadGuard)
  async version(
    @Param('version') rawVersion: string,
  ): Promise<ActiveWorkContext | null> {
    const ownerUserId = this.getOwner();
    const version = parseVersion(rawVersion);
    return this.repository.findVersion({ ownerUserId, version });
  }

  @Delete('versions/:version')
  @UseGuards(LoopbackOnlyGuard)
  async deleteVersion(
    @Param('version') rawVersion: string,
  ): Promise<DeleteWorkContextVersionResult> {
    const version = parseVersion(rawVersion);
    const deleted = await this.deleteWorkContextVersion.execute({
      ownerUserId: this.getOwner(),
      version,
    });
    return { deleted };
  }

  @Put()
  @UseGuards(LoopbackOnlyGuard)
  async save(@Body() body: unknown): Promise<WorkContextApprovalResult> {
    const ownerUserId = this.getOwner();
    const request = parseSaveRequest(body);
    if (
      Buffer.byteLength(renderWorkContext(request.document), 'utf8') >
      WORK_CONTEXT_MAX_BYTES
    ) {
      throw new BadRequestException(
        '업무 노트 크기가 허용 한도를 초과했습니다.',
      );
    }
    return this.saveWorkContext.execute({ ownerUserId, ...request });
  }

  private getOwner(): string {
    const ownerUserId = this.config.get<string>('CONSOLE_OWNER_SLACK_USER_ID');
    if (!ownerUserId?.trim()) {
      throw new ServiceUnavailableException(
        '업무 노트 사용자가 설정되지 않았습니다.',
      );
    }
    return ownerUserId;
  }
}

const parseVersion = (rawVersion: string): number => {
  const version = Number(rawVersion);
  const canonical = String(version) === rawVersion;
  const positiveInteger = Number.isSafeInteger(version) && version >= 1;
  if (!positiveInteger || !canonical) {
    throw new BadRequestException('업무 노트 버전이 올바르지 않습니다.');
  }
  return version;
};

const parsePositiveId = (rawId: string): number => {
  const id = Number(rawId);
  const canonicalPositive =
    Number.isSafeInteger(id) && id > 0 && String(id) === rawId;
  if (!canonicalPositive) {
    throw new BadRequestException('보고 항목 식별자가 올바르지 않습니다.');
  }
  return id;
};

const parseKstDate = (rawDate: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
    throw new BadRequestException('보고 날짜가 올바르지 않습니다.');
  }
  const parsed = utcMidnightOf(rawDate);
  const [year, month, day] = rawDate.split('-').map(Number);
  const validCalendarDate =
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day;
  if (!validCalendarDate) {
    throw new BadRequestException('보고 날짜가 올바르지 않습니다.');
  }
  return rawDate;
};

const parseCorrectionRequest = (body: unknown): SaveCorrectionRequest => {
  if (!isRecord(body)) {
    throw new BadRequestException('정정 요청이 올바르지 않습니다.');
  }
  const { signalRevision, expectedVersion, requestId, choice, note } = body;
  if (typeof signalRevision !== 'string') {
    throw new BadRequestException('판정 기준이 올바르지 않습니다.');
  }
  if (signalRevision.length < 1 || signalRevision.length > 128) {
    throw new BadRequestException('판정 기준이 올바르지 않습니다.');
  }
  if (typeof expectedVersion !== 'number') {
    throw new BadRequestException('정정 버전이 올바르지 않습니다.');
  }
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw new BadRequestException('정정 버전이 올바르지 않습니다.');
  }
  if (
    typeof requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)
  ) {
    throw new BadRequestException('정정 요청 식별자가 올바르지 않습니다.');
  }
  const validChoice = Object.values(WorkCorrectionChoice).find(
    (value) => value === choice,
  );
  if (!validChoice) {
    throw new BadRequestException('정정 선택이 올바르지 않습니다.');
  }
  if (note !== null && typeof note !== 'string') {
    throw new BadRequestException('정정 의견이 올바르지 않습니다.');
  }
  if (typeof note === 'string' && note.length > 2000) {
    throw new BadRequestException('정정 의견이 올바르지 않습니다.');
  }
  return {
    signalRevision,
    expectedVersion,
    requestId,
    choice: validChoice,
    note,
  };
};

const parseCorrectionDeleteRequest = (
  body: unknown,
): DeleteCorrectionRequest => {
  if (!isRecord(body)) {
    throw new BadRequestException('정정 삭제 요청이 올바르지 않습니다.');
  }
  const { signalRevision, expectedVersion, requestId } = body;
  if (signalRevision !== null && typeof signalRevision !== 'string') {
    throw new BadRequestException('판정 기준이 올바르지 않습니다.');
  }
  if (typeof signalRevision === 'string' && signalRevision.length > 128) {
    throw new BadRequestException('판정 기준이 올바르지 않습니다.');
  }
  if (typeof expectedVersion !== 'number') {
    throw new BadRequestException('정정 버전이 올바르지 않습니다.');
  }
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw new BadRequestException('정정 버전이 올바르지 않습니다.');
  }
  if (typeof requestId !== 'string') {
    throw new BadRequestException('정정 삭제 요청 식별자가 올바르지 않습니다.');
  }
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) {
    throw new BadRequestException('정정 삭제 요청 식별자가 올바르지 않습니다.');
  }
  return { signalRevision, expectedVersion, requestId };
};

const parseBefore = (rawBefore: string | undefined): number | null => {
  if (rawBefore === undefined) {
    return null;
  }
  return parseVersion(rawBefore);
};

const parseSaveRequest = (body: unknown): SaveWorkContextRequest => {
  if (!isRecord(body)) {
    throw new BadRequestException('업무 노트 버전이 올바르지 않습니다.');
  }
  if (
    typeof body.baseVersion !== 'number' ||
    !Number.isSafeInteger(body.baseVersion)
  ) {
    throw new BadRequestException('업무 노트 버전이 올바르지 않습니다.');
  }
  if (body.baseVersion < 0) {
    throw new BadRequestException('업무 노트 버전이 올바르지 않습니다.');
  }
  if (
    typeof body.requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(body.requestId)
  ) {
    throw new BadRequestException('업무 노트 저장 요청이 올바르지 않습니다.');
  }
  try {
    const document = parseWorkContextDocument(body.document);
    return {
      baseVersion: body.baseVersion,
      document,
      requestId: body.requestId,
    };
  } catch {
    throw new BadRequestException('업무 노트 형식이 올바르지 않습니다.');
  }
};
