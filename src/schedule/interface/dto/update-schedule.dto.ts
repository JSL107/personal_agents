import {
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

import { ScheduleCategory, ScheduleStatus } from '../../domain/schedule.type';

export class UpdateScheduleDto {
  @ValidateIf(
    (input: UpdateScheduleDto) =>
      input.status !== undefined ||
      [
        input.title,
        input.dueDate,
        input.dueTime,
        input.startDate,
        input.remindAt,
        input.category,
      ].every((value) => value === undefined),
  )
  @IsEnum(ScheduleStatus)
  status?: ScheduleStatus;

  // `@IsOptional` 은 null 도 건너뛰어 저장된 분류를 지우는 값이 통과한다 — undefined 만 생략으로 본다.
  @ValidateIf((input: UpdateScheduleDto) => input.category !== undefined)
  @IsEnum(ScheduleCategory)
  category?: ScheduleCategory;

  @ValidateIf((input: UpdateScheduleDto) => input.title !== undefined)
  @IsString()
  @MaxLength(200)
  title?: string;

  @ValidateIf((input: UpdateScheduleDto) => input.dueDate !== undefined)
  @IsString()
  dueDate?: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  dueTime?: string | null;

  @IsOptional()
  @IsString()
  startDate?: string | null;

  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  )
  remindAt?: string | null;

  @ValidateIf(
    (input: UpdateScheduleDto) => input.preservePlanPeriod !== undefined,
  )
  @IsBoolean()
  preservePlanPeriod?: boolean;
}
