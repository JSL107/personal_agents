import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { PriorityCardCommand } from '../../application/prepare-priority-card.usecase';
import {
  PriorityCommand,
  PriorityField,
} from '../../domain/priority-record.type';

const CARD_COMMANDS: PriorityCardCommand[] = [
  PriorityCommand.RECORD,
  PriorityCommand.RESULT,
  PriorityCommand.CORRECT,
  PriorityCommand.REDACT,
];

export class PriorityLineDto {
  @IsIn(Object.values(PriorityField))
  field!: PriorityField;

  @IsString()
  @MaxLength(1000)
  value!: string;
}

export class PreparePriorityCardDto {
  @IsIn(CARD_COMMANDS)
  command!: PriorityCardCommand;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  number?: number;

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PriorityLineDto)
  lines!: PriorityLineDto[];
}
