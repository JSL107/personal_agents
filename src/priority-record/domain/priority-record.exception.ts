import { DomainException } from '../../common/exception/domain.exception';
import { DomainStatus } from '../../common/exception/domain-status.enum';
import { PriorityRecordErrorCode } from './priority-record-error-code.enum';

interface PriorityRecordExceptionOptions {
  message: string;
  code: PriorityRecordErrorCode;
  status?: DomainStatus;
}

// cause 를 받지 않는다. DB 오류 원문에는 저장하려던 내용이 들어 있고, 예외는 로그와 카드 기록에 남는다.
export class PriorityRecordException extends DomainException {
  readonly errorCode: string;
  readonly status: DomainStatus;

  constructor({
    message,
    code,
    status = DomainStatus.INTERNAL,
  }: PriorityRecordExceptionOptions) {
    super(message);
    this.name = new.target.name;
    this.errorCode = code;
    this.status = status;
  }
}
