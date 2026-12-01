import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

import { ClaudeScheduleKind } from '../../application/sync-claude-schedule.usecase';

export class ClaudeScheduleIdentityDto {
  @IsEnum(ClaudeScheduleKind)
  kind!: ClaudeScheduleKind;

  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  taskId!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  sessionId?: string;
}

export class SyncClaudeScheduleDto extends ClaudeScheduleIdentityDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  repoRemote?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsString()
  dueDate!: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  dueTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  memo?: string;
}

export class ClaudeSessionParamDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(256)
  sessionId!: string;
}
