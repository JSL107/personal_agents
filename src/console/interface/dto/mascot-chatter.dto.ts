import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
} from 'class-validator';

// 오늘 [나중에]를 누른 후보. 서버가 실제 제안 후보와 교집합으로 걸러 쓴다.
export class MascotChatterDto {
  @IsOptional()
  @IsIn(['IDLE', 'EVENTS', 'RETURN', 'PROGRESS'])
  trigger?: 'IDLE' | 'EVENTS' | 'RETURN' | 'PROGRESS';

  @IsOptional()
  @IsISO8601()
  since?: string;

  // 이 시각 전에 끝난 실행만 읽는다. 앱이 "여기까지 알렸다" 로 적는 시각과 같아야 중복이 없다.
  @IsOptional()
  @IsISO8601()
  until?: string;

  // 우사기에게 직접 시켜 답장으로 결과를 받는 실행.
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(20)
  excludeRunIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(20)
  declinedAgentTypes?: string[];
}
