import { DomainException } from '../../common/exception/domain.exception';
import { DomainStatus } from '../../common/exception/domain-status.enum';
import { HerdrErrorCode } from './herdr-error-code.enum';

interface HerdrExceptionOptions {
  message: string;
  code: HerdrErrorCode;
  status: DomainStatus;
}

export class HerdrException extends DomainException {
  readonly errorCode: string;
  readonly status: DomainStatus;

  constructor({ message, code, status }: HerdrExceptionOptions) {
    super(message);
    this.name = new.target.name;
    this.errorCode = code;
    this.status = status;
  }
}
